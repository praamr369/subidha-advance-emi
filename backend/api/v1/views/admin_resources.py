# backend/api/v1/views/admin_resources.py

import csv
import io
import os
import re
from decimal import Decimal, InvalidOperation
from urllib import request

from django.conf import settings
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.core.exceptions import ValidationError as DjangoValidationError
from django.http import FileResponse, Http404
from django.db import models, transaction
from django.db.models import Count, F, Prefetch, Q, Sum, Value, DecimalField, IntegerField, OuterRef, Subquery
from django.db.models.functions import Coalesce
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.crypto import get_random_string
from django.utils.text import slugify

from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action, throttle_classes
from rest_framework.exceptions import ValidationError as DRFValidationError
from rest_framework.response import Response
from rest_framework.parsers import JSONParser, MultiPartParser, FormParser

from accounts.models import User, UserRole
from accounts.capabilities import require_capability
from accounting.services.finance_account_readiness import FinanceAccountPostingReadinessError
from api.v1.pagination import AdminListPagination, AdminOptInPagination, get_page_params
from api.v1.permissions import IsAdmin
from api.v1.throttles.auth_password_reset import PaymentMutationThrottle
from api.v1.serializers.admin_resources import (
    AdminPaymentCollectSerializer,
    AdminPaymentReverseSerializer,
    BatchAdminSerializer,
    CustomerAdminSerializer,
    EmiAdminSerializer,
    LuckyDrawAdminSerializer,
    LuckyIdAdminSerializer,
    PartnerAdminSerializer,
    PaymentAdminSerializer,
    ProductAdminSerializer,
    ProductCategoryMasterSerializer,
    ProductInventoryProfilePrepareSerializer,
    ProductRelationshipSerializer,
    ProductSearchSerializer,
    ProductSubcategoryMasterSerializer,
    ProductUnitOfMeasureMasterSerializer,
    CustomerKycDecisionSerializer,
)
from api.v1.serializers.operational_cancellation import OperationalCancellationActionSerializer
from api.v1.serializers.admin_resources import (
    SubscriptionAdminSerializer,
    SubscriptionAdminDetailSerializer,
)
from api.v1.serializers.inventory import InventoryItemSerializer
from api.v1.serializers.contracts import (
    ContractReturnAssessmentSerializer,
    SubscriptionDocumentUploadSerializer,
)
from products_pim.serializers import operational_product_prefetch_paths

from api.v1.views import customer
from products.services.catalog_master_service import (
    build_product_catalog_options,
)
from products_core.services.product_timeline_service import (
    build_all_products_timeline_overview,
    build_product_timeline_sheet,
)
from inventory.services.inventory_profile_service import prepare_inventory_profile_for_product
from subscriptions.models import (
    AuditLog,
    Batch,
    Commission,
    CommissionStatus,
    Customer,
    Emi,
    EmiStatus,
    FinancialLedger,
    LedgerEntryType,
    LuckyDraw,
    LuckyId,
    LuckyIdStatus,
    MONEY_ZERO,
    Payment,
    PlanType,
    Product,
    ProductCategoryMaster,
    ProductRelationship,
    ProductSubcategoryMaster,
    ProductUnitOfMeasureMaster,
    Subscription,
    SubscriptionDelivery,
    SubscriptionDocument,
    SubscriptionStatus,
    KycStatus,
    BatchStatus,
)
from lucky_plan.services.lucky_draw_service import (
    create_lucky_draw_commit,
    reveal_and_execute_draw,
)
from lucky_plan.services.batch_service import BATCH_STATUS_TRANSITIONS
from payments.services.payment_service import (
    record_emi_payment,
    reverse_payment_for_admin,
)
from subscriptions.services.audit_service import log_audit, log_customer_kyc_decision
from customers.services.customer_account_service import (
    build_catalog_product_posture,
    build_customer_operational_profile,
    build_customer_product_posture,
)
from lucky_plan.services.batch_draw_coordination_service import (
    build_control_center,
    commit_batch_draw,
    execute_batch_draw,
    lock_batch_for_draw,
)
from deliveries.services.delivery_service import get_subscription_delivery_prefetch
from subscriptions.services.subscription_financial_service import (
    build_reconciliation_attention_payload,
    get_subscription_detail_queryset,
)
from lucky_plan.services.winner_state_service import (
    get_subscription_winner_evidence,
    sync_winner_state,
    winner_history_q,
)
from lucky_plan.services.lucky_id_release_service import PRE_LOCK_BATCH_STATUSES
from core.services.operational_visibility import (
    subscription_batch_active_q,
    subscription_collectible_q,
    subscription_draw_eligible_q,
    direct_sale_active_q,
    invoice_active_q,
)

# ... rest of the file


def _serialize_audit_queryset(queryset):
    return [
        {
            "id": item.id,
            "action_type": item.action_type,
            "model_name": item.model_name,
            "object_id": item.object_id,
            "performed_by": item.performed_by.username if item.performed_by else None,
            "metadata": item.metadata,
            "created_at": item.created_at,
        }
        for item in queryset
    ]


def _base_username_from_name(name: str) -> str:
    seed = slugify(name or "customer").replace("-", "")[:20]
    return seed or "customer"


def _next_available_username(base: str) -> str:
    candidate = base
    index = 1
    while User.objects.filter(username=candidate).exists():
        index += 1
        candidate = f"{base}{index}"
    return candidate


def _parse_customer_rows(uploaded_file):
    decoded = uploaded_file.read().decode("utf-8-sig", errors="ignore")
    reader = csv.DictReader(io.StringIO(decoded))
    headers = reader.fieldnames or []
    rows = list(reader)
    return headers, rows


def _validate_customer_import_rows(rows):
    seen_phones = set()
    seen_emails = set()
    validation_rows = []

    for index, row in enumerate(rows, start=2):
        name = (row.get("name") or "").strip()
        phone = (row.get("phone") or "").strip()
        email = (row.get("email") or "").strip()

        errors = []
        if not name:
            errors.append("name is required")
        if not phone:
            errors.append("phone is required")
        if not email:
            errors.append("email is required")

        if phone and phone in seen_phones:
            errors.append("duplicate phone in upload")
        if phone:
            seen_phones.add(phone)

        if email and email.lower() in seen_emails:
            errors.append("duplicate email in upload")
        if email:
            seen_emails.add(email.lower())

        existing_customer = Customer.objects.filter(phone=phone).first() if phone else None
        if existing_customer:
            errors.append("customer with this phone already exists")
        existing_email = User.objects.filter(email__iexact=email).first() if email else None
        if existing_email:
            errors.append("user with this email already exists")

        validation_rows.append({
            "row_number": index,
            "name": name,
            "phone": phone,
            "email": email,
            "valid": len(errors) == 0,
            "errors": errors,
        })

    return validation_rows


def _build_customer_preview_response(headers, validation_rows):
    errors = [
        {
            "row_number": row["row_number"],
            "phone": row["phone"],
            "email": row["email"],
            "errors": row["errors"],
        }
        for row in validation_rows
        if not row["valid"]
    ]
    preview_rows = [
        {
            "row_number": row["row_number"],
            "name": row["name"],
            "phone": row["phone"],
            "email": row["email"],
            "valid": row["valid"],
        }
        for row in validation_rows[:20]
    ]
    valid_count = sum(1 for row in validation_rows if row["valid"])

    return {
        "columns": headers,
        "preview_rows": preview_rows,
        "errors": errors,
        "valid_count": valid_count,
        "invalid_count": len(validation_rows) - valid_count,
    }


class AdminOnlyModelViewSet(viewsets.ModelViewSet):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get_object(self):
        try:
            return super().get_object()
        except (ValueError, TypeError):
            raise Http404("Not found.")


class AdminOnlyCatalogMasterViewSet(AdminOnlyModelViewSet):
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def destroy(self, request, *args, **kwargs):
        try:
            return super().destroy(request, *args, **kwargs)
        except models.ProtectedError:
            return Response(
                {"detail": "Cannot delete this master record because products or records are linked to it. You can deactivate it instead."},
                status=status.HTTP_400_BAD_REQUEST,
            )


# =====================================================
# BATCH
# =====================================================

class BatchAdminViewSet(AdminOnlyModelViewSet):
    queryset = Batch.objects.all().order_by("-created_at")
    serializer_class = BatchAdminSerializer

    def get_queryset(self):
        queryset = (
            super()
            .get_queryset()
            .annotate(
                subscription_count=Count("subscriptions", distinct=True),
                lucky_id_count=Count("lucky_ids", distinct=True),
                winner_count=Count(
                    "lucky_ids",
                    filter=Q(lucky_ids__status=LuckyIdStatus.WON),
                    distinct=True,
                ),
                _available_slots=Count(
                    "lucky_ids",
                    filter=Q(lucky_ids__status=LuckyIdStatus.AVAILABLE),
                    distinct=True,
                ),
            )
        )

        status_filter = self.request.query_params.get("status")
        q = self.request.query_params.get("q", "").strip()

        if status_filter:
            queryset = queryset.filter(status=status_filter)

        if q:
            queryset = queryset.filter(batch_code__icontains=q)

        return queryset

    def _validate_status_transition(self, batch, next_status: str):
        current_status = (batch.status or "").strip().upper()
        next_status = (next_status or "").strip().upper()

        supported_statuses = {choice[0] for choice in BatchStatus.choices}
        allowed_transitions = {
            status: set(transitions)
            for status, transitions in BATCH_STATUS_TRANSITIONS.items()
        }

        if next_status not in supported_statuses:
            raise DRFValidationError(
                {"status": f"Unsupported batch status: {next_status}."}
            )

        if next_status not in allowed_transitions.get(current_status, set()):
            raise DRFValidationError(
                {
                    "status": (
                        f"Invalid batch status transition from {current_status} to {next_status}."
                    )
                }
            )

        lucky_count = batch.lucky_ids.count()
        available_lucky_count = batch.lucky_ids.filter(
            status=LuckyIdStatus.AVAILABLE
        ).count()
        draw_count = batch.lucky_draws.count()

        if next_status == "OPEN":
            if batch.total_slots != 100:
                raise DRFValidationError(
                    {"status": "Batch can move to OPEN only when total slots is exactly 100."}
                )
            if lucky_count != batch.total_slots:
                raise DRFValidationError(
                    {
                        "status": (
                            f"Batch can move to OPEN only after all Lucky IDs are prepared. "
                            f"Expected {batch.total_slots}, found {lucky_count}."
                        )
                    }
                )

        if next_status == "FULL":
            if lucky_count != batch.total_slots:
                raise DRFValidationError(
                    {
                        "status": (
                            f"Batch can move to FULL only when Lucky IDs match total slots. "
                            f"Expected {batch.total_slots}, found {lucky_count}."
                        )
                    }
                )
            if available_lucky_count > 0:
                raise DRFValidationError(
                    {
                        "status": (
                            "Batch can move to FULL only when no Lucky IDs remain available."
                        )
                    }
                )

        if next_status == "DRAW_IN_PROGRESS":
            if lucky_count != batch.total_slots:
                raise DRFValidationError(
                    {
                        "status": (
                            f"Batch can move to DRAW_IN_PROGRESS only when Lucky IDs match total slots. "
                            f"Expected {batch.total_slots}, found {lucky_count}."
                        )
                    }
                )

        if next_status == "COMPLETED":
            if draw_count <= 0:
                raise DRFValidationError(
                    {"status": "Batch can move to COMPLETED only after at least one draw record exists."}
                )

    def perform_update(self, serializer):
        batch = serializer.instance
        next_status = serializer.validated_data.get("status", batch.status)

        if next_status != batch.status:
            guarded = {
                BatchStatus.LOCKED,
                BatchStatus.DRAW_COMMITTED,
                BatchStatus.DRAW_COMPLETED,
            }
            if next_status in guarded:
                raise DRFValidationError(
                    {
                        "status": (
                            "This status is managed only through coordination endpoints: "
                            "lock/, commit-draw/, execute-draw/."
                        )
                    }
                )
            self._validate_status_transition(batch, next_status)

        serializer.save()

    @action(detail=True, methods=["post"], url_path="transition-status")
    def transition_status(self, request, pk=None):
        batch = self.get_object()
        next_status = (request.data.get("status") or "").strip().upper()
        transition_allowed_targets = {
            BatchStatus.OPEN,
            BatchStatus.FULL,
            BatchStatus.DRAW_IN_PROGRESS,
            BatchStatus.COMPLETED,
            BatchStatus.CLOSED,
        }

        if not next_status:
            return Response(
                {"status": ["Target status is required."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if next_status not in transition_allowed_targets:
            return Response(
                {"status": [f"\"{next_status}\" is not a valid choice."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if next_status in {
            BatchStatus.LOCKED,
            BatchStatus.DRAW_COMMITTED,
            BatchStatus.DRAW_COMPLETED,
        }:
            return Response(
                {
                    "status": [
                        "Use POST …/lock/, commit-draw/, or execute-draw/ instead of transition-status."
                    ]
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = self.get_serializer(
            batch,
            data={"status": next_status},
            partial=True,
        )
        serializer.is_valid(raise_exception=True)
        self.perform_update(serializer)

        return Response(self.get_serializer(batch).data)

    @action(detail=True, methods=["get"], url_path="summary")
    def summary(self, request, pk=None):
        batch = self.get_object()

        subscriptions_qs = Subscription.objects.filter(batch=batch)
        active_subscriptions_qs = subscriptions_qs.filter(subscription_batch_active_q())
        historical_subscriptions_qs = subscriptions_qs.exclude(subscription_batch_active_q())

        subscription_count = subscriptions_qs.count()
        active_subscription_count = active_subscriptions_qs.count()
        won_subscription_count = Subscription.objects.filter(
            batch=batch,
        ).filter(winner_history_q()).distinct().count()

        lucky_qs = LuckyId.objects.filter(batch=batch)
        available_lucky_ids = lucky_qs.filter(status=LuckyIdStatus.AVAILABLE).count()
        cancelled_holder_lucky_ids = list(
            subscriptions_qs.filter(status=SubscriptionStatus.CANCELLED, lucky_id__isnull=False).values_list(
                "lucky_id_id", flat=True
            )
        )
        assigned_lucky_ids = lucky_qs.filter(status=LuckyIdStatus.ASSIGNED).exclude(
            id__in=cancelled_holder_lucky_ids
        ).count()
        won_lucky_ids = lucky_qs.filter(status=LuckyIdStatus.WON).count()
        draw_eligible_count = subscriptions_qs.filter(subscription_draw_eligible_q()).count()

        monthly_booked_value = active_subscriptions_qs.aggregate(total=Sum("monthly_amount"))["total"] or MONEY_ZERO
        active_contract_value = active_subscriptions_qs.aggregate(total=Sum("total_amount"))["total"] or MONEY_ZERO
        historical_subscription_count = historical_subscriptions_qs.count()
        cancelled_subscription_count = historical_subscriptions_qs.filter(
            status=SubscriptionStatus.CANCELLED
        ).count()
        archived_subscription_count = historical_subscriptions_qs.filter(
            status__in=[SubscriptionStatus.CLOSED, SubscriptionStatus.COMPLETED]
        ).count()
        historical_monthly_booked_value = (
            historical_subscriptions_qs.aggregate(total=Sum("monthly_amount"))["total"] or MONEY_ZERO
        )

        return Response(
            {
                "id": batch.id,
                "batch_code": batch.batch_code,
                "status": batch.status,
                "duration_months": batch.duration_months,
                "total_slots": batch.total_slots,
                "draw_day": batch.draw_day,
                "start_date": batch.start_date,
                "subscription_count": subscription_count,
                "active_subscription_count": active_subscription_count,
                "won_subscription_count": won_subscription_count,
                "available_lucky_ids": available_lucky_ids,
                "assigned_lucky_ids": assigned_lucky_ids,
                "won_lucky_ids": won_lucky_ids,
                "monthly_booked_value": str(monthly_booked_value),
                "active_monthly_booked_value": str(monthly_booked_value),
                "active_contract_value": str(active_contract_value),
                "draw_eligible_count": draw_eligible_count,
                "historical_subscription_count": historical_subscription_count,
                "cancelled_subscription_count": cancelled_subscription_count,
                "archived_subscription_count": archived_subscription_count,
                "historical_monthly_booked_value": str(historical_monthly_booked_value),
                "draw_count": batch.lucky_draws.count(),
            }
        )

    @action(detail=True, methods=["post"], url_path="create-commit")
    @require_capability("draw.commit")
    def create_commit(self, request, pk=None):
        batch = self.get_object()

        try:
            draw, secret_seed = create_lucky_draw_commit(batch=batch)
        except ValidationError as exc:
            message = exc.messages[0] if getattr(exc, "messages", None) else "Unable to create draw commitment."
            return Response({"detail": message}, status=status.HTTP_400_BAD_REQUEST)

        return Response(
            {
                "id": draw.id,
                "batch": batch.id,
                "draw_month": draw.draw_month,
                "committed_hash": draw.committed_hash,
                "admin_seed_store_securely": secret_seed,
                "is_revealed": draw.is_revealed,
            },
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=["post"], url_path="lock")
    @require_capability("batch.lock")
    def lock_batch(self, request, pk=None):
        batch = self.get_object()
        minimum_active = request.data.get("minimum_active")
        try:
            min_int = int(minimum_active) if minimum_active is not None else None
        except (TypeError, ValueError):
            return Response(
                {"detail": "minimum_active must be an integer when provided."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            payload = lock_batch_for_draw(
                batch=batch,
                user=request.user,
                minimum_active=min_int,
            )
        except ValidationError as exc:
            message = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": message}, status=status.HTTP_400_BAD_REQUEST)
        return Response(payload, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path="commit-draw")
    @require_capability("draw.commit")
    def commit_draw(self, request, pk=None):
        batch = self.get_object()
        try:
            payload = commit_batch_draw(batch=batch, user=request.user)
        except ValidationError as exc:
            message = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": message}, status=status.HTTP_400_BAD_REQUEST)
        return Response(payload, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path="execute-draw")
    @require_capability("draw.complete")
    def execute_draw(self, request, pk=None):
        batch = self.get_object()
        revealed_seed = (request.data.get("revealed_seed") or "").strip()
        try:
            payload = execute_batch_draw(
                batch=batch,
                revealed_seed=revealed_seed or request.data.get("seed") or "",
                performed_by=request.user,
            )
        except ValidationError as exc:
            message = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": message}, status=status.HTTP_400_BAD_REQUEST)
        return Response(payload, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"], url_path="control-center")
    def control_center(self, request, pk=None):
        batch = self.get_object()
        return Response(build_control_center(batch))

    @action(detail=True, methods=["get"], url_path="odds")
    def odds_disclosure(self, request, pk=None):
        """CTRL-LP-12 — Return draw odds for this batch (1-in-N per eligible slot)."""
        batch = self.get_object()
        total = batch.total_slots or 1
        enrolled = batch.lucky_ids.exclude(status=LuckyIdStatus.AVAILABLE).count()
        return Response({
            "batch_code": batch.batch_code,
            "total_slots": total,
            "enrolled_count": enrolled,
            "odds_ratio": f"1:{total}",
            "odds_percentage": round(100 / total, 4),
            "description": (
                f"One winner is drawn per batch regardless of batch size. "
                f"Each participant's chance is 1 in {total} ({round(100/total, 4)}%). "
                f"Draw odds do not change as the draw date approaches (CTRL-LP-12)."
            ),
        })

# =====================================================
# CUSTOMER
# =====================================================

from crm.services.party_service import (
    ensure_partner_profile,
    save_party_media_from_request,
    serialize_party_media,
    sync_party_for_partner,
)
from core.upload_security import IMAGE_KINDS, IMAGE_PDF_KINDS, UploadValidationError, validate_upload
from core.services.operational_visibility import (  # noqa: E402
    LIVE_RENT_LEASE_SUBSCRIPTION_STATUSES as LIVE_RENT_LEASE_STATUSES,
)

# backend/api/v1/views/admin_resources.py

# already imported, but ensure it's there

class CustomerAdminViewSet(AdminOnlyModelViewSet):
    queryset = (
        Customer.objects.select_related("user", "kyc_reviewed_by")
        .all()
        .order_by("-created_at")
    )
    serializer_class = CustomerAdminSerializer
    pagination_class = AdminListPagination
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def get_queryset(self):
        zero_money = Value(
            Decimal("0.00"),
            output_field=DecimalField(max_digits=12, decimal_places=2),
        )
        zero_count = Value(0, output_field=IntegerField())

        subscription_base = Subscription.objects.filter(customer_id=OuterRef("pk"))
        # A rent/lease contract stays live while the customer holds the asset
        # (HANDED_OVER / RETURN_PENDING), which the EMI batch-active statuses
        # don't cover — without this every rented customer read as "historical".
        live_contract_q = subscription_batch_active_q() | Q(
            plan_type__in=[PlanType.RENT, PlanType.LEASE],
            status__in=list(LIVE_RENT_LEASE_STATUSES),
        )
        active_subscription_base = subscription_base.filter(live_contract_q)
        historical_subscription_base = subscription_base.exclude(live_contract_q)
        cancelled_subscription_base = subscription_base.filter(
            status=SubscriptionStatus.CANCELLED
        )

        active_due_base = (
            Emi.objects.filter(subscription__customer_id=OuterRef("pk"))
            .filter(subscription_collectible_q("subscription__"))
            .filter(status=EmiStatus.PENDING)
        )

        # Use per-domain subqueries to avoid cross-join multiplication between
        # subscriptions, EMIs, invoices, and direct-sales aggregates.
        queryset = super().get_queryset().annotate(
            active_subscription_count=Coalesce(
                Subquery(
                    active_subscription_base.values("customer_id")
                    .annotate(total=Count("id"))
                    .values("total")[:1]
                ),
                zero_count,
            ),
            historical_subscription_count=Coalesce(
                Subquery(
                    historical_subscription_base.values("customer_id")
                    .annotate(total=Count("id"))
                    .values("total")[:1]
                ),
                zero_count,
            ),
            cancelled_subscription_count=Coalesce(
                Subquery(
                    cancelled_subscription_base.values("customer_id")
                    .annotate(total=Count("id"))
                    .values("total")[:1]
                ),
                zero_count,
            ),
            total_subscription_value=Coalesce(
                Subquery(
                    subscription_base.values("customer_id")
                    .annotate(total=Sum("total_amount"))
                    .values("total")[:1]
                ),
                zero_money,
            ),
            historical_contract_value=Coalesce(
                Subquery(
                    historical_subscription_base.values("customer_id")
                    .annotate(total=Sum("total_amount"))
                    .values("total")[:1]
                ),
                zero_money,
            ),
            active_contract_value=Coalesce(
                Subquery(
                    active_subscription_base.values("customer_id")
                    .annotate(total=Sum("total_amount"))
                    .values("total")[:1]
                ),
                zero_money,
            ),
            active_subscription_due=Coalesce(
                Subquery(
                    active_due_base.values("subscription__customer_id")
                    .annotate(total=Sum("amount"))
                    .values("total")[:1]
                ),
                zero_money,
            ),
            active_direct_sale_outstanding=Coalesce(
                Subquery(
                    Customer.objects.filter(pk=OuterRef("pk"))
                    .annotate(
                        total=Sum(
                            "direct_sales__balance_total",
                            filter=direct_sale_active_q("direct_sales__"),
                        )
                    )
                    .values("total")[:1]
                ),
                zero_money,
            ),
            active_invoice_outstanding=Coalesce(
                Subquery(
                    Customer.objects.filter(pk=OuterRef("pk"))
                    .annotate(
                        total=Sum(
                            "billing_invoices__balance_total",
                            filter=invoice_active_q("billing_invoices__")
                            & Q(
                                billing_invoices__direct_sale__isnull=True,
                                billing_invoices__subscription__isnull=True,
                            ),
                        )
                    )
                    .values("total")[:1]
                ),
                zero_money,
            ),
        )

        # Universal contract posture: per-plan counts and rent/lease money, so
        # the customer row reflects every product line, not just Advance EMI.
        from billing.models import DirectSale as _DirectSale
        from payments.models import RentLeaseBillingDemand, RentLeaseCollection

        today = timezone.localdate()

        def _plan_count(plan_type):
            return Coalesce(
                Subquery(
                    active_subscription_base.filter(plan_type=plan_type)
                    .values("customer_id")
                    .annotate(total=Count("id"))
                    .values("total")[:1]
                ),
                zero_count,
            )

        rent_lease_open_demands = (
            RentLeaseBillingDemand.objects.filter(subscription__customer_id=OuterRef("pk"))
            .filter(
                subscription__plan_type__in=[PlanType.RENT, PlanType.LEASE],
                subscription__status__in=list(LIVE_RENT_LEASE_STATUSES),
            )
            .exclude(demand_type="SECURITY_DEPOSIT")
            .exclude(status__in=["CANCELLED", "WAIVED", "PAID"])
        )
        outstanding_expr = Sum(
            F("amount") - F("collected_amount"),
            output_field=DecimalField(max_digits=12, decimal_places=2),
        )

        queryset = queryset.annotate(
            active_emi_count=_plan_count(PlanType.EMI),
            active_rent_count=_plan_count(PlanType.RENT),
            active_lease_count=_plan_count(PlanType.LEASE),
            active_direct_sale_count=Coalesce(
                Subquery(
                    _DirectSale.objects.filter(customer_id=OuterRef("pk"))
                    .filter(direct_sale_active_q())
                    .values("customer_id")
                    .annotate(total=Count("id"))
                    .values("total")[:1]
                ),
                zero_count,
            ),
            rent_lease_due=Coalesce(
                Subquery(
                    rent_lease_open_demands.values("subscription__customer_id")
                    .annotate(total=outstanding_expr)
                    .values("total")[:1]
                ),
                zero_money,
            ),
            rent_lease_overdue=Coalesce(
                Subquery(
                    rent_lease_open_demands.filter(due_date__lt=today)
                    .values("subscription__customer_id")
                    .annotate(total=outstanding_expr)
                    .values("total")[:1]
                ),
                zero_money,
            ),
            emi_overdue=Coalesce(
                Subquery(
                    active_due_base.filter(due_date__lt=today)
                    .values("subscription__customer_id")
                    .annotate(total=Sum("amount"))
                    .values("total")[:1]
                ),
                zero_money,
            ),
            deposit_held=Coalesce(
                Subquery(
                    RentLeaseBillingDemand.objects.filter(
                        subscription__customer_id=OuterRef("pk"),
                        demand_type="SECURITY_DEPOSIT",
                        subscription__status__in=list(LIVE_RENT_LEASE_STATUSES),
                    )
                    .values("subscription__customer_id")
                    .annotate(total=Sum("held_amount"))
                    .values("total")[:1]
                ),
                zero_money,
            ),
            last_emi_payment_date=Subquery(
                Payment.objects.filter(customer_id=OuterRef("pk"))
                .exclude(allocation_metadata__reversal__is_reversed=True)
                .order_by("-payment_date", "-id")
                .values("payment_date")[:1]
            ),
            last_rent_lease_collection_date=Subquery(
                RentLeaseCollection.objects.filter(customer_id=OuterRef("pk"), status="ACTIVE")
                .order_by("-payment_date", "-id")
                .values("payment_date")[:1]
            ),
        )

        # Advance EMI posture: contract value, net paid (payments − reversals) and
        # next pending EMI due date, mirroring the rent/lease and direct lines.
        emi_ledger_base = FinancialLedger.objects.filter(
            emi__subscription__customer_id=OuterRef("pk"),
            emi__subscription__plan_type=PlanType.EMI,
        ).filter(subscription_batch_active_q("emi__subscription__"))

        def _emi_ledger_total(entry_type):
            return Coalesce(
                Subquery(
                    emi_ledger_base.filter(entry_type=entry_type)
                    .values("emi__subscription__customer_id")
                    .annotate(total=Sum("amount"))
                    .values("total")[:1]
                ),
                zero_money,
            )

        queryset = queryset.annotate(
            emi_value=Coalesce(
                Subquery(
                    active_subscription_base.filter(plan_type=PlanType.EMI)
                    .values("customer_id")
                    .annotate(total=Sum("total_amount"))
                    .values("total")[:1]
                ),
                zero_money,
            ),
            emi_paid=_emi_ledger_total(LedgerEntryType.EMI_PAYMENT)
            - _emi_ledger_total(LedgerEntryType.PAYMENT_REVERSAL),
            next_emi_due_date=Subquery(
                active_due_base.order_by("due_date", "id").values("due_date")[:1]
            ),
        )

        # Rent/lease posture: contract value, rent received and next due date, so
        # a rent/lease customer row carries the same summary as a direct sale.
        live_rent_lease_subs = subscription_base.filter(
            plan_type__in=[PlanType.RENT, PlanType.LEASE],
            status__in=list(LIVE_RENT_LEASE_STATUSES),
        )
        queryset = queryset.annotate(
            rent_lease_value=Coalesce(
                Subquery(
                    live_rent_lease_subs.values("customer_id")
                    .annotate(total=Sum("total_amount"))
                    .values("total")[:1]
                ),
                zero_money,
            ),
            rent_lease_received=Coalesce(
                Subquery(
                    RentLeaseBillingDemand.objects.filter(subscription__customer_id=OuterRef("pk"))
                    .filter(
                        subscription__plan_type__in=[PlanType.RENT, PlanType.LEASE],
                        subscription__status__in=list(LIVE_RENT_LEASE_STATUSES),
                    )
                    .exclude(demand_type="SECURITY_DEPOSIT")
                    .exclude(status="CANCELLED")
                    .values("subscription__customer_id")
                    .annotate(total=Sum("collected_amount"))
                    .values("total")[:1]
                ),
                zero_money,
            ),
            next_rent_lease_due_date=Subquery(
                rent_lease_open_demands.order_by("due_date", "id").values("due_date")[:1]
            ),
        )

        # Direct-sale posture: value, received, last sale and last receipt date,
        # so a walk-in / direct-sale-only customer row carries the same detail
        # as a contract customer. Direct sales carry no due date → no overdue.
        from billing.models import ReceiptDocument as _ReceiptDocument
        from core.services.operational_visibility import receipt_active_q

        active_direct_sales = _DirectSale.objects.filter(customer_id=OuterRef("pk")).filter(
            direct_sale_active_q()
        )
        queryset = queryset.annotate(
            direct_sale_value=Coalesce(
                Subquery(
                    active_direct_sales.values("customer_id")
                    .annotate(total=Sum("grand_total"))
                    .values("total")[:1]
                ),
                zero_money,
            ),
            direct_sale_received=Coalesce(
                Subquery(
                    active_direct_sales.values("customer_id")
                    .annotate(total=Sum("received_total"))
                    .values("total")[:1]
                ),
                zero_money,
            ),
            last_direct_sale_date=Subquery(
                _DirectSale.objects.filter(customer_id=OuterRef("pk"))
                .order_by("-sale_date", "-id")
                .values("sale_date")[:1]
            ),
            last_direct_sale_receipt_date=Subquery(
                _ReceiptDocument.objects.filter(
                    direct_sale__customer_id=OuterRef("pk"),
                )
                .filter(receipt_active_q())
                .order_by("-receipt_date", "-id")
                .values("receipt_date")[:1]
            ),
        )

        # Performance: resolve latest non-empty GSTIN via subqueries so the
        # serializer reads annotations instead of querying direct_sales and
        # billing_invoices per customer row (function-level import avoids any
        # cross-app circular import at module load).
        from billing.models import BillingInvoice, DirectSale
        from subscriptions.models import (
            SubscriptionDelivery,
            DeliveryStatus,
            CustomerSupportRequest,
            SupportRequestStatus,
        )

        active_delivery_sq = (
            SubscriptionDelivery.objects.filter(subscription__customer_id=OuterRef("pk"))
            .filter(
                status__in=[
                    DeliveryStatus.PENDING,
                    DeliveryStatus.SCHEDULED,
                    DeliveryStatus.DISPATCHED,
                    DeliveryStatus.OUT_FOR_DELIVERY,
                    DeliveryStatus.RETURN_REQUESTED,
                    DeliveryStatus.BLOCKED_STOCK_UNAVAILABLE,
                ]
            )
            .values("subscription__customer_id")
            .annotate(total=Count("id"))
            .values("total")[:1]
        )

        open_support_sq = (
            CustomerSupportRequest.objects.filter(customer_id=OuterRef("pk"))
            .exclude(status=SupportRequestStatus.CLOSED)
            .values("customer_id")
            .annotate(total=Count("id"))
            .values("total")[:1]
        )

        gstin_from_sales_sq = (
            DirectSale.objects.filter(customer_id=OuterRef("pk"))
            .exclude(customer_gstin__isnull=True)
            .exclude(customer_gstin__exact="")
            .order_by("-id")
            .values("customer_gstin")[:1]
        )
        gstin_from_invoices_sq = (
            BillingInvoice.objects.filter(customer_id=OuterRef("pk"))
            .exclude(customer_gstin__isnull=True)
            .exclude(customer_gstin__exact="")
            .order_by("-id")
            .values("customer_gstin")[:1]
        )
        queryset = queryset.annotate(
            gstin_from_sales=Subquery(gstin_from_sales_sq),
            gstin_from_invoices=Subquery(gstin_from_invoices_sq),
            active_delivery_count=Coalesce(Subquery(active_delivery_sq), zero_count),
            open_service_ticket_count=Coalesce(Subquery(open_support_sq), zero_count),
        )

        search = (
            self.request.query_params.get("search", "").strip()
            or self.request.query_params.get("q", "").strip()
        )
        kyc_status = self.request.query_params.get("kyc_status")
        status_filter = (self.request.query_params.get("status") or "").strip().upper()

        if kyc_status:
            queryset = queryset.filter(kyc_status=kyc_status)

        if status_filter == "ACTIVE":
            queryset = queryset.filter(user__is_active=True)
        elif status_filter == "INACTIVE":
            queryset = queryset.filter(user__is_active=False)

        if search:
            search_filter = (
                Q(name__icontains=search)
                | Q(phone__icontains=search)
                | Q(user__email__icontains=search)
                | Q(user__username__icontains=search)
                | Q(customer_code__icontains=search)
                | Q(direct_sales__customer_gstin__icontains=search.upper())
                | Q(billing_invoices__customer_gstin__icontains=search.upper())
            )
            if search.isdigit():
                search_filter = search_filter | Q(id=int(search))
            token_filter = None
            for token in [item.strip() for item in search.split() if item.strip()]:
                token_digits = re.sub(r"\D", "", token)
                per_token = (
                    Q(name__icontains=token)
                    | Q(user__email__icontains=token)
                    | Q(user__username__icontains=token)
                    | Q(customer_code__icontains=token)
                    | Q(direct_sales__customer_gstin__icontains=token.upper())
                    | Q(billing_invoices__customer_gstin__icontains=token.upper())
                )
                if token_digits:
                    per_token = per_token | Q(phone__icontains=token_digits)
                    if token_digits.isdigit():
                        per_token = per_token | Q(id=int(token_digits))
                elif token.isdigit():
                    per_token = per_token | Q(id=int(token))
                token_filter = per_token if token_filter is None else (token_filter & per_token)

            if token_filter is not None:
                search_filter = search_filter | token_filter
            queryset = queryset.filter(search_filter).distinct()

        return queryset

    # ... rest of the view unchanged ...
    
    @action(detail=True, methods=["post"], url_path="kyc-decision")
    @transaction.atomic
    def kyc_decision(self, request, pk=None):
        from customers.services.customer_service import approve_kyc, reject_kyc

        customer = self.get_object()
        serializer = CustomerKycDecisionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        new_status = serializer.validated_data["status"]
        reason = serializer.validated_data.get("reason", "")

        if new_status in (KycStatus.APPROVED, KycStatus.VERIFIED):
            customer = approve_kyc(customer, performed_by=request.user)
        elif new_status == KycStatus.REJECTED:
            customer = reject_kyc(customer, reason=reason, performed_by=request.user)
        else:
            # PENDING / SUBMITTED – direct status update
            old_status = customer.kyc_status
            customer.kyc_status = new_status
            customer.kyc_reviewed_by = request.user
            customer.kyc_reviewed_at = timezone.now()
            customer.kyc_rejection_reason = ""
            customer.kyc_photo_verified = False
            customer.kyc_signature_verified = False
            customer.kyc_documents_verified = False
            customer.save(
                update_fields=[
                    "kyc_status",
                    "kyc_reviewed_by",
                    "kyc_reviewed_at",
                    "kyc_rejection_reason",
                    "kyc_photo_verified",
                    "kyc_signature_verified",
                    "kyc_documents_verified",
                ]
            )
            log_customer_kyc_decision(
                customer=customer,
                performed_by=request.user,
                old_status=old_status,
                new_status=new_status,
                reason=reason,
            )

        return Response(
            {
                "id": customer.id,
                "kyc_status": customer.kyc_status,
                "kyc_reviewed_by_username": request.user.username,
                "kyc_reviewed_at": customer.kyc_reviewed_at,
                "kyc_rejection_reason": customer.kyc_rejection_reason,
            },
            status=status.HTTP_200_OK,
        )

    @action(detail=False, methods=["get"], url_path="search")
    def search(self, request):
        queryset = self.get_queryset()[:20]
        serializer = self.get_serializer(queryset, many=True)
        return Response(
            {
                "results": serializer.data,
                "count": len(serializer.data),
            }
        )

    @action(detail=True, methods=["get"], url_path="profile-summary")
    def profile_summary(self, request, pk=None):
        customer = self.get_object()

        subscriptions = Subscription.objects.filter(customer=customer)
        payments = Payment.objects.filter(customer=customer)
        emis = Emi.objects.filter(subscription__customer=customer)

        return Response(
            {
                "customer_id": customer.id,
                "name": customer.name,
                "phone": customer.phone,
                "kyc_status": customer.kyc_status,
                "total_subscriptions": subscriptions.count(),
                "active_subscriptions": subscriptions.filter(
                    status=SubscriptionStatus.ACTIVE
                ).count(),
                "won_subscriptions": subscriptions.filter(winner_history_q()).distinct().count(),
                "total_paid": str(
                    payments.aggregate(total=Sum("amount"))["total"] or MONEY_ZERO
                ),
                "pending_emis": emis.filter(status=EmiStatus.PENDING).count(),
                "paid_emis": emis.filter(status=EmiStatus.PAID).count(),
                "waived_emis": emis.filter(status=EmiStatus.WAIVED).count(),
            }
        )

    @action(detail=True, methods=["get"], url_path="operational-profile")
    def operational_profile(self, request, pk=None):
        customer = self.get_object()
        return Response(
            build_customer_operational_profile(customer),
            status=status.HTTP_200_OK,
        )

    @action(detail=True, methods=["get"], url_path="product-posture")
    def product_posture(self, request, pk=None):
        """Lightweight per-product money summary (Advance EMI / rent-lease /
        direct sale) for surfaces that only need this block — e.g. the direct
        sale workspace's selected-customer panel — without the full, much
        heavier operational profile."""
        customer = self.get_object()
        return Response(build_customer_product_posture(customer), status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"], url_path="kyc-documents")
    def kyc_documents(self, request, pk=None):
        from api.v1.serializers.customers import CustomerKycDocumentReadSerializer
        from subscriptions.models import CustomerKycDocument

        customer = self.get_object()
        docs = (
            CustomerKycDocument.objects.filter(customer=customer)
            .select_related("reviewed_by", "uploaded_by")
            .order_by("-created_at")
        )
        return Response(
            {
                "count": docs.count(),
                "kyc_status": customer.kyc_status,
                "results": CustomerKycDocumentReadSerializer(
                    docs, many=True, context={"request": request}
                ).data,
            }
        )

    @action(
        detail=True,
        methods=["post"],
        url_path=r"kyc-documents/(?P<document_id>\d+)/approve",
    )
    @transaction.atomic
    def approve_kyc_document(self, request, pk=None, document_id=None):
        from subscriptions.models import CustomerKycDocument, CustomerKycDocumentStatus
        from customers.services.customer_service import approve_kyc

        customer = self.get_object()
        document = get_object_or_404(
            CustomerKycDocument.objects.select_for_update(),
            pk=document_id,
            customer=customer,
        )
        document.status = CustomerKycDocumentStatus.APPROVED
        document.reviewed_by = request.user
        document.reviewed_at = timezone.now()
        document.rejection_reason = ""
        document.save(update_fields=["status", "reviewed_by", "reviewed_at", "rejection_reason"])
        approve_kyc(customer, performed_by=request.user, document_id=document.id)
        return Response({"updated": True})

    @action(
        detail=True,
        methods=["post"],
        url_path=r"kyc-documents/(?P<document_id>\d+)/reject",
    )
    @transaction.atomic
    def reject_kyc_document(self, request, pk=None, document_id=None):
        from subscriptions.models import CustomerKycDocument, CustomerKycDocumentStatus
        from customers.services.customer_service import reject_kyc

        reason = (request.data.get("reason") or "").strip()
        if not reason:
            return Response({"reason": ["Reason is required when rejecting KYC document."]}, status=status.HTTP_400_BAD_REQUEST)

        customer = self.get_object()
        document = get_object_or_404(
            CustomerKycDocument.objects.select_for_update(),
            pk=document_id,
            customer=customer,
        )
        document.status = CustomerKycDocumentStatus.REJECTED
        document.reviewed_by = request.user
        document.reviewed_at = timezone.now()
        document.rejection_reason = reason
        document.save(update_fields=["status", "reviewed_by", "reviewed_at", "rejection_reason"])
        reject_kyc(customer, performed_by=request.user, document_id=document.id, reason=reason)
        return Response({"updated": True})

    @action(
        detail=True,
        methods=["get"],
        url_path=r"kyc-documents/(?P<document_id>\d+)/download",
    )
    def download_kyc_document(self, request, pk=None, document_id=None):
        from subscriptions.models import CustomerKycDocument

        customer = self.get_object()
        document = get_object_or_404(
            CustomerKycDocument.objects.select_related("customer"),
            pk=document_id,
            customer=customer,
        )
        if not document.file:
            raise Http404("Document file missing.")

        AuditLog.objects.create(
            action_type=AuditLog.ActionType.USER_UPDATED,
            model_name="CustomerKycDocument",
            object_id=document.id,
            performed_by=request.user,
            metadata={
                "event": "KYC_DOCUMENT_DOWNLOADED",
                "customer_id": customer.id,
                "document_type": document.document_type,
            },
        )
        filename = (document.original_filename or os.path.basename(document.file.name) or f"kyc-{document.id}").strip()
        inline = str(request.query_params.get("inline") or "").strip().lower() in ("1", "true", "yes")
        return FileResponse(document.file.open("rb"), as_attachment=not inline, filename=filename)

    @action(
        detail=True,
        methods=["post"],
        url_path="media",
        parser_classes=[MultiPartParser, FormParser, JSONParser],
    )
    def media(self, request, pk=None):
        customer = self.get_object()
        try:
            payload = save_party_media_from_request(request, customer, performed_by=request.user)
        except ValidationError as exc:
            msg = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": msg}, status=status.HTTP_400_BAD_REQUEST)
        return Response(payload, status=status.HTTP_200_OK)

    @action(
        detail=True,
        methods=["post"],
        url_path="photo",
        parser_classes=[MultiPartParser, FormParser],
    )
    def photo(self, request, pk=None):
        customer = self.get_object()
        try:
            payload = save_party_media_from_request(
                request,
                customer,
                require_photo=True,
                performed_by=request.user,
            )
        except ValidationError as exc:
            msg = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": msg}, status=status.HTTP_400_BAD_REQUEST)
        return Response({"detail": "Customer profile photo updated.", **payload}, status=status.HTTP_200_OK)

    @action(
        detail=True,
        methods=["post"],
        url_path="signature",
        parser_classes=[MultiPartParser, FormParser, JSONParser],
    )
    def signature(self, request, pk=None):
        customer = self.get_object()
        try:
            payload = save_party_media_from_request(
                request,
                customer,
                require_signature=True,
                performed_by=request.user,
            )
        except ValidationError as exc:
            msg = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": msg}, status=status.HTTP_400_BAD_REQUEST)
        return Response({"detail": "Customer signature updated.", **payload}, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"], url_path="contract-readiness")
    def contract_readiness(self, request, pk=None):
        """KYC / document readiness for a Rent / Lease / EMI (or direct sale) contract.

        Query params: ``plan_type`` (EMI/RENT/LEASE/DIRECT_SALE), optional
        ``subscription`` id, optional ``delivery_address_differs`` (truthy),
        optional ``deposit_required`` (truthy/falsey), optional ``high_value``.
        """
        from subscriptions.models import Subscription
        from customers.services.kyc_readiness_service import (
            get_contract_kyc_readiness,
        )

        customer = self.get_object()
        plan_type = (request.query_params.get("plan_type") or "").strip().upper()

        subscription = None
        subscription_id = request.query_params.get("subscription")
        if subscription_id:
            subscription = (
                Subscription.objects.filter(pk=subscription_id, customer=customer)
                .select_related("rent_profile", "lease_profile")
                .first()
            )
            if subscription is not None and not plan_type:
                plan_type = subscription.plan_type

        def _truthy(value):
            return str(value or "").strip().lower() in {"1", "true", "yes", "on"}

        deposit_param = request.query_params.get("deposit_required")
        readiness = get_contract_kyc_readiness(
            customer,
            plan_type,
            subscription,
            delivery_address_differs=_truthy(
                request.query_params.get("delivery_address_differs")
            ),
            deposit_required=(_truthy(deposit_param) if deposit_param is not None else None),
            high_value=_truthy(request.query_params.get("high_value")),
        )
        # Additive (P0): when a concrete contract exists, also surface the
        # activation/handover milestone readiness (deposit receipt + lease
        # condition proof). Computation only — never enforced here.
        if subscription is not None:
            from contracts.services.contract_activation_readiness_service import (
                evaluate_contract_activation_readiness,
            )

            readiness["activation_milestone"] = evaluate_contract_activation_readiness(
                subscription
            )
        return Response(readiness, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path="kyc-exception-approve")
    @transaction.atomic
    def kyc_exception_approve(self, request, pk=None):
        """Admin-only audited KYC exception override (requires a reason)."""
        from customers.services.customer_service import exception_approve_kyc

        reason = (request.data.get("reason") or "").strip()
        if not reason:
            return Response(
                {"reason": ["A reason is required for a KYC exception approval."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        customer = self.get_object()
        customer = exception_approve_kyc(
            customer, reason=reason, performed_by=request.user
        )
        return Response(
            {
                "id": customer.id,
                "kyc_status": customer.kyc_status,
                "kyc_reviewed_by_username": getattr(request.user, "username", None),
                "kyc_reviewed_at": customer.kyc_reviewed_at,
            },
            status=status.HTTP_200_OK,
        )

    @action(detail=True, methods=["get"], url_path="referrals")
    def referrals(self, request, pk=None):
        from api.v1.serializers.customers import CustomerReferralReadSerializer
        from subscriptions.models import CustomerReferral

        customer = self.get_object()
        referrals = (
            CustomerReferral.objects.filter(referrer=customer)
            .select_related("referred", "referred__user")
            .order_by("-created_at")
        )
        return Response(
            {
                "count": referrals.count(),
                "results": CustomerReferralReadSerializer(referrals, many=True).data,
            }
        )

    @action(detail=False, methods=["post"], url_path="import-preview")
    def import_preview(self, request):
        uploaded = request.FILES.get("file")
        if not uploaded:
            return Response({"detail": "CSV file is required."}, status=status.HTTP_400_BAD_REQUEST)

        headers, rows = _parse_customer_rows(uploaded)
        required_headers = ["name", "phone", "email"]
        missing_headers = [item for item in required_headers if item not in headers]

        if missing_headers:
            return Response(
                {
                    "valid": False,
                    "missing_headers": missing_headers,
                    "required_headers": required_headers,
                    "rows": [],
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        validation_rows = _validate_customer_import_rows(rows)
        valid_count = sum(1 for row in validation_rows if row["valid"])

        return Response(
            {
                "valid": valid_count == len(validation_rows),
                "required_headers": required_headers,
                "missing_headers": [],
                "row_count": len(validation_rows),
                "valid_row_count": valid_count,
                "invalid_row_count": len(validation_rows) - valid_count,
                "rows": validation_rows,
            }
        )

    @action(detail=False, methods=["post"], url_path="import/preview")
    def import_preview_v2(self, request):
        uploaded = request.FILES.get("file")
        if not uploaded:
            return Response({"detail": "CSV file is required."}, status=status.HTTP_400_BAD_REQUEST)

        headers, rows = _parse_customer_rows(uploaded)
        required_headers = ["name", "phone", "email"]
        missing_headers = [item for item in required_headers if item not in headers]
        if missing_headers:
            return Response(
                {
                    "columns": headers,
                    "preview_rows": [],
                    "errors": [{"row_number": None, "errors": [f"missing headers: {', '.join(missing_headers)}"]}],
                    "valid_count": 0,
                    "invalid_count": 0,
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        validation_rows = _validate_customer_import_rows(rows)
        return Response(_build_customer_preview_response(headers, validation_rows))

    @action(detail=False, methods=["post"], url_path="import-csv")
    def import_csv(self, request):
        uploaded = request.FILES.get("file")
        if not uploaded:
            return Response({"detail": "CSV file is required."}, status=status.HTTP_400_BAD_REQUEST)

        headers, rows = _parse_customer_rows(uploaded)
        required_headers = ["name", "phone", "email"]
        missing_headers = [item for item in required_headers if item not in headers]

        if missing_headers:
            return Response(
                {"created": 0, "skipped": 0, "missing_headers": missing_headers, "rows": []},
                status=status.HTTP_400_BAD_REQUEST,
            )

        validation_rows = _validate_customer_import_rows(rows)
        created = 0
        skipped = 0
        result_rows = []

        with transaction.atomic():
            for row in validation_rows:
                if not row["valid"]:
                    skipped += 1
                    result_rows.append({**row, "created_customer_id": None})
                    continue

                base_username = _base_username_from_name(row["name"])
                username = _next_available_username(base_username)
                generated_password = get_random_string(12)

                user = User.objects.create_user(
                    username=username,
                    password=generated_password,
                    role=UserRole.CUSTOMER,
                    phone=row["phone"],
                    email=row["email"],
                    first_name=row["name"],
                )
                customer = Customer.objects.create(user=user, name=row["name"], phone=row["phone"])

                created += 1
                result_rows.append(
                    {
                        **row,
                        "created_customer_id": customer.id,
                        "created_user_id": user.id,
                        "generated_username": username,
                    }
                )

        return Response(
            {
                "created": created,
                "skipped": skipped,
                "row_count": len(validation_rows),
                "rows": result_rows,
            },
            status=status.HTTP_201_CREATED,
        )
    @action(detail=True, methods=['post'], url_path='toggle-user-status')
    def toggle_user_status(self, request, pk=None):
        customer = self.get_object()
        if not customer.user:
            return Response({"detail": "No user linked to this customer."}, status=400)
        requested_state = request.data.get("is_active", None)
        if requested_state is None:
            next_state = not customer.user.is_active
        elif isinstance(requested_state, bool):
            next_state = requested_state
        else:
            next_state = str(requested_state).strip().lower() in {"true", "1", "yes"}

        if not next_state:
            # Check for existing audit logs before allowing deactivation
            from subscriptions.models import AuditLog
            has_logs = AuditLog.objects.filter(
                models.Q(performed_by=customer.user) | 
                models.Q(object_id=str(customer.user.id), model_name='User') |
                models.Q(object_id=str(customer.id), model_name='Customer')
            ).exists()
            if has_logs:
                return Response(
                    {"detail": "Cannot deactivate account with existing audit logs (financial, accounting, inventory, lead, subscriptions, etc)."},
                    status=400
                )

        customer.user.is_active = next_state
        customer.user.save(update_fields=["is_active"])
        AuditLog.objects.create(
            action_type=(
                AuditLog.ActionType.USER_ACTIVATED
                if next_state
                else AuditLog.ActionType.USER_DEACTIVATED
            ),
            model_name="User",
            object_id=customer.user_id,
            performed_by=request.user,
            metadata={
                "origin": "ADMIN_CUSTOMER_WORKFLOW",
                "customer_id": customer.id,
            },
        )
        return Response({"is_active": customer.user.is_active})

    @action(detail=True, methods=["get", "post"], url_path="documents", parser_classes=[MultiPartParser, FormParser, JSONParser])
    def documents(self, request, pk=None):
        customer = self.get_object()

        def _file_url(file_field):
            if not file_field:
                return None
            try:
                url = file_field.url
            except Exception:
                return None
            return request.build_absolute_uri(url)

        if request.method == "GET":
            from subscriptions.models import CustomerKycDocument, SubscriptionDocument
            kyc_docs = CustomerKycDocument.objects.filter(customer=customer).select_related("uploaded_by").order_by("-created_at")
            sub_docs = SubscriptionDocument.objects.filter(subscription__customer=customer).select_related("uploaded_by").order_by("-created_at")
            
            results = []
            for doc in kyc_docs:
                results.append({
                    "id": f"kyc_{doc.id}",
                    "document_type": doc.document_type,
                    "verification_status": doc.status,
                    "notes": doc.notes,
                    "file_url": _file_url(doc.file),
                    "uploaded_by_username": getattr(getattr(doc, "uploaded_by", None), "username", None),
                    "created_at": doc.created_at,
                    "source": "kyc"
                })
            for doc in sub_docs:
                results.append({
                    "id": f"sub_{doc.id}",
                    "document_type": doc.document_type,
                    "verification_status": doc.verification_status,
                    "notes": doc.notes,
                    "file_url": _file_url(doc.file),
                    "uploaded_by_username": getattr(getattr(doc, "uploaded_by", None), "username", None),
                    "created_at": doc.created_at,
                    "source": "subscription",
                    "subscription_id": doc.subscription_id
                })
                
            results.sort(key=lambda x: x["created_at"], reverse=True)
            return Response({"count": len(results), "results": results})

        # POST: Upload a KYC document directly to the customer profile
        from api.v1.serializers.customer import CustomerKycDocumentUploadSerializer
        serializer = CustomerKycDocumentUploadSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        doc = serializer.save(customer=customer, uploaded_by=request.user)
        if customer.kyc_status != "VERIFIED":
            customer.kyc_status = "VERIFIED"
            customer.save(update_fields=["kyc_status"])
        return Response({"detail": "KYC document uploaded successfully.", "id": doc.id})

    @action(detail=True, methods=['post'], url_path='change-user-password')
    def change_user_password(self, request, pk=None):
        customer = self.get_object()
        user = getattr(customer, "user", None)
        if user is None:
            return Response({"detail": "This customer has no login account."}, status=400)

        new_password = (request.data.get("password") or "").strip()
        if not new_password:
            return Response({"detail": "Password is required."}, status=400)
        try:
            validate_password(new_password, user)
        except ValidationError as exc:
            return Response({"password": list(exc.messages)}, status=400)

        user.set_password(new_password)
        user.save(update_fields=["password"])

        # Audited; the plaintext password is never stored or echoed back.
        AuditLog.objects.create(
            action_type=AuditLog.ActionType.USER_PASSWORD_RESET,
            model_name="User",
            object_id=customer.user_id,
            performed_by=request.user,
            metadata={
                "origin": "ADMIN_CUSTOMER_WORKFLOW",
                "customer_id": customer.id,
            },
        )
        return Response({"detail": "Password updated successfully."}, status=200)

    @action(detail=False, methods=["get"], url_path="operational-summary")
    def operational_summary(self, request):
        from django.db.models import Sum
        from decimal import Decimal
        from subscriptions.models import (
            Customer,
            Subscription,
            PlanType,
            KycStatus,
            Emi,
            EmiStatus,
            CustomerSupportRequest,
            SupportRequestStatus,
            SubscriptionDelivery,
            DeliveryStatus,
        )
        from billing.models import DirectSale, BillingInvoice
        from core.services.operational_visibility import (
            subscription_batch_active_q,
            subscription_collectible_q,
            direct_sale_active_q,
            invoice_active_q,
        )

        total_customers = Customer.objects.count()
        active_users = Customer.objects.filter(user__is_active=True).count()

        # KYC breakdown
        kyc_verified_or_approved = Customer.objects.filter(
            kyc_status__in=[
                KycStatus.VERIFIED,
                KycStatus.APPROVED,
                KycStatus.EXCEPTION_APPROVED,
            ]
        ).count()
        kyc_not_approved = total_customers - kyc_verified_or_approved
        kyc_pending = Customer.objects.filter(
            kyc_status__in=[
                KycStatus.PENDING,
                KycStatus.SUBMITTED,
                KycStatus.NOT_PROVIDED,
            ]
        ).count()
        kyc_rejected = Customer.objects.filter(kyc_status=KycStatus.REJECTED).count()

        # Active Contracts (by plan type)
        active_subs = Subscription.objects.filter(subscription_batch_active_q())
        total_active_subs = active_subs.count()
        active_emi_subs = active_subs.filter(plan_type=PlanType.EMI).count()
        active_rent_subs = active_subs.filter(plan_type=PlanType.RENT).count()
        active_lease_subs = active_subs.filter(plan_type=PlanType.LEASE).count()

        # Financial Outstandings across all modules
        emi_due_total = (
            Emi.objects.filter(
                subscription_collectible_q("subscription__"),
                status=EmiStatus.PENDING,
            ).aggregate(total=Sum("amount"))["total"]
            or Decimal("0.00")
        )
        direct_sales_due = (
            DirectSale.objects.filter(direct_sale_active_q(""))
            .aggregate(total=Sum("balance_total"))["total"]
            or Decimal("0.00")
        )
        invoices_due = (
            BillingInvoice.objects.filter(
                invoice_active_q(""),
                direct_sale__isnull=True,
                subscription__isnull=True,
            )
            .aggregate(total=Sum("balance_total"))["total"]
            or Decimal("0.00")
        )
        total_outstanding = emi_due_total + direct_sales_due + invoices_due

        # Operational queues
        open_tickets = CustomerSupportRequest.objects.exclude(
            status=SupportRequestStatus.CLOSED
        ).count()
        active_deliveries = SubscriptionDelivery.objects.filter(
            status__in=[
                DeliveryStatus.PENDING,
                DeliveryStatus.SCHEDULED,
                DeliveryStatus.DISPATCHED,
                DeliveryStatus.OUT_FOR_DELIVERY,
            ]
        ).count()

        return Response(
            {
                "total_customers": total_customers,
                "active_users": active_users,
                "kyc": {
                    "approved_count": kyc_verified_or_approved,
                    "not_approved_count": kyc_not_approved,
                    "pending_count": kyc_pending,
                    "rejected_count": kyc_rejected,
                },
                "contracts": {
                    "total_active": total_active_subs,
                    "emi": active_emi_subs,
                    "rent": active_rent_subs,
                    "lease": active_lease_subs,
                },
                "outstandings": {
                    "total_due": str(total_outstanding),
                    "emi_due": str(emi_due_total),
                    "direct_sales_due": str(direct_sales_due),
                    "invoices_due": str(invoices_due),
                },
                "operations": {
                    "open_tickets": open_tickets,
                    "active_deliveries": active_deliveries,
                },
            }
        )

# =====================================================
# EMI
# =====================================================

class EmiAdminViewSet(AdminOnlyModelViewSet):
    queryset = (
        Emi.objects.select_related(
            "subscription",
            "subscription__customer",
            "subscription__batch",
            "subscription__lucky_id",
        )
        .all()
        .order_by("due_date", "id")
    )
    serializer_class = EmiAdminSerializer
    pagination_class = AdminOptInPagination

    def get_queryset(self):
        queryset = super().get_queryset()

        # Performance: precompute net-paid via two correlated subqueries so the
        # serializer reads annotations instead of running aggregate queries per
        # row. Mirrors Emi.net_paid_amount() = Σ(EMI_PAYMENT) − Σ(PAYMENT_REVERSAL).
        zero_money = Value(
            Decimal("0.00"),
            output_field=DecimalField(max_digits=12, decimal_places=2),
        )
        ledger_base = FinancialLedger.objects.filter(emi_id=OuterRef("pk"))
        paid_subquery = (
            ledger_base.filter(entry_type=LedgerEntryType.EMI_PAYMENT)
            .values("emi_id")
            .annotate(total=Sum("amount"))
            .values("total")[:1]
        )
        reversal_subquery = (
            ledger_base.filter(entry_type=LedgerEntryType.PAYMENT_REVERSAL)
            .values("emi_id")
            .annotate(total=Sum("amount"))
            .values("total")[:1]
        )
        queryset = queryset.annotate(
            paid_ledger_total=Coalesce(Subquery(paid_subquery), zero_money),
            reversal_ledger_total=Coalesce(Subquery(reversal_subquery), zero_money),
        )

        subscription_id = self.request.query_params.get("subscription")
        customer_id = self.request.query_params.get("customer")
        status_filter = self.request.query_params.get("status")
        overdue_only = self.request.query_params.get("overdue_only")
        date_from = self.request.query_params.get("date_from")
        date_to = self.request.query_params.get("date_to")

        if subscription_id:
            queryset = queryset.filter(subscription_id=subscription_id)

        if customer_id:
            queryset = queryset.filter(subscription__customer_id=customer_id)

        if status_filter:
            queryset = queryset.filter(status=status_filter)

        if overdue_only in {"true", "1"}:
            queryset = queryset.filter(
                status=EmiStatus.PENDING,
                due_date__lt=timezone.now().date(),
            )

        if date_from:
            queryset = queryset.filter(due_date__gte=date_from)

        if date_to:
            queryset = queryset.filter(due_date__lte=date_to)

        return queryset


# =====================================================
# LUCKY DRAW
# =====================================================

class LuckyDrawAdminViewSet(AdminOnlyModelViewSet):
    queryset = (
        LuckyDraw.objects.select_related(
            "batch",
            "draw_commit",
            "winner_lucky_id",
            "winner_subscription",
            "winner_subscription__customer",
        )
        .prefetch_related(
            Prefetch(
                "winner_subscription__emis",
                queryset=Emi.objects.order_by("month_no", "id"),
            ),
            Prefetch(
                "winner_subscription__deliveries",
                queryset=SubscriptionDelivery.objects.order_by("-id"),
            ),
        )
        .all()
        .order_by("-draw_date", "-id")
    )
    serializer_class = LuckyDrawAdminSerializer

    def get_queryset(self):
        queryset = super().get_queryset()
        batch_id = self.request.query_params.get("batch")
        revealed = self.request.query_params.get("is_revealed")

        if batch_id:
            queryset = queryset.filter(batch_id=batch_id)

        if revealed in {"true", "false"}:
            queryset = queryset.filter(is_revealed=(revealed == "true"))

        return queryset

    @action(detail=False, methods=["get"], url_path="winners")
    def winners(self, request):
        """Dedicated winner register: GET /admin/lucky-draws/winners/"""
        qs = self.get_queryset().filter(is_revealed=True, winner_subscription__isnull=False)
        batch_id = request.query_params.get("batch")
        if batch_id:
            qs = qs.filter(batch_id=batch_id)
        page = self.paginate_queryset(qs)
        if page is not None:
            return self.get_paginated_response(self.get_serializer(page, many=True).data)
        return Response(self.get_serializer(qs[:200], many=True).data)

    @action(detail=True, methods=["get"], url_path="timeline")
    def timeline(self, request, pk=None):
        draw = self.get_object()
        items = AuditLog.objects.select_related("performed_by").filter(
            model_name="LuckyDraw",
            object_id=draw.id,
        )
        return Response(
            {
                "results": _serialize_audit_queryset(items),
                "count": items.count(),
            }
        )

    @action(detail=True, methods=["get"], url_path="winner-settlement")
    def winner_settlement(self, request, pk=None):
        draw = self.get_object()

        winner_subscription = draw.winner_subscription
        waived_emis_payload = []

        if winner_subscription:
            waived_emis = (
                winner_subscription.emis.filter(
                    status=EmiStatus.WAIVED,
                    month_no__gt=draw.draw_month,
                )
                .order_by("month_no", "id")
            )

            waived_emis_payload = [
                {
                    "id": emi.id,
                    "month_no": emi.month_no,
                    "due_date": emi.due_date,
                    "amount": str(emi.amount),
                    "status": emi.status,
                }
                for emi in waived_emis
            ]

        return Response(
            {
                "draw_id": draw.id,
                "is_revealed": draw.is_revealed,
                "revealed_at": draw.revealed_at,
                "winner_lucky_id": draw.winner_lucky_id_id,
                "winner_lucky_number": (
                    draw.winner_lucky_id.lucky_number
                    if draw.winner_lucky_id_id
                    else None
                ),
                "winner_subscription_id": (
                    winner_subscription.id if winner_subscription else None
                ),
                "winner_subscription_number": (
                    getattr(winner_subscription, "subscription_number", None)
                    or getattr(winner_subscription, "contract_reference", None)
                    or (f"SUB-{winner_subscription.id}" if winner_subscription else None)
                ),
                "winner_customer_name": (
                    winner_subscription.customer.name
                    if winner_subscription and winner_subscription.customer_id
                    else None
                ),
                "waived_emi_count": draw.waived_emi_count,
                "waived_amount": str(draw.waived_amount),
                "waiver_scope": draw.waiver_scope,
                "waived_emis": waived_emis_payload,
            }
        )

    @action(detail=True, methods=["post"], url_path="reveal")
    def reveal(self, request, pk=None):
        revealed_seed = (request.data.get("revealed_seed") or "").strip()
        if not revealed_seed:
            return Response(
                {"revealed_seed": ["Reveal seed is required."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            payload = reveal_and_execute_draw(
                draw_id=int(pk),
                revealed_seed=revealed_seed,
                performed_by=request.user,
            )
        except LuckyDraw.DoesNotExist:
            return Response(
                {"detail": "Lucky draw not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        except ValidationError as exc:
            message = (
                exc.messages[0]
                if getattr(exc, "messages", None)
                else "Unable to reveal draw."
            )
            return Response(
                {"detail": message},
                status=status.HTTP_400_BAD_REQUEST,
            )

        return Response(payload, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path="verify-winner")
    def verify_winner(self, request, pk=None):
        """Verify or reject a lucky draw winner"""
        action = (request.data.get("action") or "").strip().lower()
        notes = (request.data.get("notes") or "").strip()

        if action not in ["approve", "reject"]:
            return Response(
                {"action": ["Action must be 'approve' or 'reject'."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            draw = self.get_object()
        except LuckyDraw.DoesNotExist:
            return Response(
                {"detail": "Lucky draw not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        if draw.winner_subscription_id is None:
            return Response(
                {"detail": "Draw has no winner to verify."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if action == "approve":
            draw.winner_status = LuckyDraw.WinnerStatus.VERIFIED
            draw.winner_verified_at = timezone.now()
            draw.winner_verified_by = request.user
            draw.winner_rejected_reason = ""
            draw.save(
                update_fields=[
                    "winner_status",
                    "winner_verified_at",
                    "winner_verified_by",
                    "winner_rejected_reason",
                    "updated_at",
                ]
            )
            message = "Winner verified successfully"
        else:
            draw.winner_status = LuckyDraw.WinnerStatus.REJECTED
            draw.winner_rejected_reason = notes
            draw.save(
                update_fields=["winner_status", "winner_rejected_reason", "updated_at"]
            )
            message = "Winner rejected"

        AuditLog.objects.create(
            action_type=AuditLog.ActionType.WINNER_STATE_SYNCED,
            model_name="LuckyDraw",
            object_id=draw.id,
            performed_by=request.user,
            metadata={
                "event": f"WINNER_{action.upper()}",
                "winner_status": draw.winner_status,
                "notes": notes,
            },
        )

        return Response({
            "detail": message,
            "draw_id": draw.id,
            "winner_status": draw.winner_status,
            "verified_at": draw.winner_verified_at
        }, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path="settle-winner")
    def settle_winner(self, request, pk=None):
        """Process winner waiver settlement (create accounting entry)"""
        try:
            draw = self.get_object()
        except LuckyDraw.DoesNotExist:
            return Response(
                {"detail": "Lucky draw not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        if draw.winner_status != LuckyDraw.WinnerStatus.VERIFIED:
            return Response(
                {"detail": "Winner must be verified before settlement."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if draw.settlement_status == LuckyDraw.SettlementStatus.SETTLED:
            return Response(
                {"detail": "Winner already settled."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            waived_emi_ids = []
            if draw.winner_subscription_id is not None:
                waived_emi_ids = list(
                    draw.winner_subscription.emis.filter(status="WAIVED").values_list(
                        "id", flat=True
                    )
                )

            settlement_data = {
                "draw_id": draw.id,
                "waived_emi_count": draw.waived_emi_count,
                "waived_amount": str(draw.waived_amount),
                "emis_settled": waived_emi_ids,
            }

            draw.settlement_status = LuckyDraw.SettlementStatus.SETTLED
            draw.save(update_fields=["settlement_status", "updated_at"])

            AuditLog.objects.create(
                action_type=AuditLog.ActionType.WINNER_WAIVER_APPLIED,
                model_name="LuckyDraw",
                object_id=draw.id,
                performed_by=request.user,
                metadata={
                    "event": "WINNER_SETTLED",
                    "waived_emi_count": draw.waived_emi_count,
                    "waived_amount": str(draw.waived_amount),
                    "emis_settled": waived_emi_ids,
                },
            )

            return Response({
                "detail": "Winner settled successfully",
                "settlement_data": settlement_data,
                "status": "SETTLED"
            }, status=status.HTTP_200_OK)

        except Exception as exc:
            return Response(
                {"detail": f"Settlement failed: {str(exc)}"},
                status=status.HTTP_400_BAD_REQUEST,
            )


# =====================================================
# LUCKY ID
# =====================================================

class LuckyIdAdminViewSet(AdminOnlyModelViewSet):
    queryset = (
        LuckyId.objects.select_related("batch")
        .prefetch_related(
            # Performance: prefetch linked subscriptions (ordered, with customer)
            # so the serializer resolves active/latest assignment from cache
            # instead of querying per row.
            Prefetch(
                "subscriptions",
                queryset=Subscription.objects.select_related("customer").order_by(
                    "-created_at", "-id"
                ),
            )
        )
        .all()
        .order_by("batch_id", "lucky_number")
    )
    serializer_class = LuckyIdAdminSerializer
    pagination_class = AdminListPagination

    def get_queryset(self):
        queryset = super().get_queryset()

        batch_param = (
            self.request.query_params.get("batch_id")
            or self.request.query_params.get("batch")
            or ""
        ).strip()

        status_filter = (self.request.query_params.get("status") or "").strip()

        if batch_param:
            if batch_param.isdigit():
                queryset = queryset.filter(batch_id=int(batch_param))
            else:
                queryset = queryset.none()

        if status_filter:
            queryset = queryset.filter(status=status_filter)

        return queryset

    @action(detail=False, methods=["get"], url_path="available")
    def available(self, request):
        queryset = self.get_queryset().filter(
            status=LuckyIdStatus.AVAILABLE,
            batch__status__in=PRE_LOCK_BATCH_STATUSES,
        )[:100]
        serializer = self.get_serializer(queryset, many=True)
        return Response(
            {
                "results": serializer.data,
                "count": len(serializer.data),
            }
        )

    @action(detail=False, methods=["get"], url_path="search")
    def search(self, request):
        q = (request.query_params.get("q") or "").strip()
        queryset = self.get_queryset()

        if q:
            if q.isdigit():
                numeric_value = int(q)
                queryset = queryset.filter(
                    Q(id=numeric_value) | Q(lucky_number=numeric_value)
                ).distinct()
            else:
                queryset = queryset.none()

        queryset = queryset[:20]
        serializer = self.get_serializer(queryset, many=True)
        return Response(
            {
                "results": serializer.data,
                "count": len(serializer.data),
            }
        )

    @action(detail=False, methods=["post"], url_path="bulk-assign")
    def bulk_assign(self, request):
        """Bulk assign lucky IDs to unassigned EMIs in a batch"""
        batch_id = (request.data.get("batch_id") or "").strip()
        lucky_ids = request.data.get("lucky_ids") or []

        if not batch_id or not lucky_ids:
            return Response(
                {"detail": "batch_id and lucky_ids are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            batch_id = int(batch_id)
        except (ValueError, TypeError):
            return Response(
                {"detail": "batch_id must be a valid integer."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            emis = Emi.objects.filter(
                batch_id=batch_id,
                lucky_id__isnull=True
            )[:len(lucky_ids)]

            lucky_id_objects = LuckyId.objects.filter(id__in=lucky_ids)

            if lucky_id_objects.count() != len(lucky_ids):
                return Response(
                    {"detail": "Some lucky IDs not found."},
                    status=status.HTTP_404_NOT_FOUND,
                )

            assignments = []
            for emi, lucky_id in zip(emis, lucky_id_objects):
                emi.lucky_id = lucky_id
                assignments.append(emi)

            Emi.objects.bulk_update(assignments, ["lucky_id"])

            AuditLog.objects.create(
                action_type=AuditLog.ActionType.LUCKY_ID_BULK_ASSIGNED,
                model_name="Batch",
                object_id=batch_id,
                performed_by=request.user,
                metadata={
                    "assigned_count": len(assignments),
                    "lucky_ids": list(lucky_id_objects.values_list("id", flat=True)),
                },
            )

            return Response({
                "detail": f"Assigned {len(assignments)} lucky IDs successfully",
                "assigned_count": len(assignments),
                "batch_id": batch_id
            }, status=status.HTTP_200_OK)

        except Exception as exc:
            return Response(
                {"detail": f"Bulk assignment failed: {str(exc)}"},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=True, methods=["post"], url_path="reassign")
    def reassign(self, request, pk=None):
        """Reassign a lucky ID from one EMI to another"""
        new_emi_id = request.data.get("emi_id")

        if not new_emi_id:
            return Response(
                {"detail": "emi_id is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            lucky_id = self.get_object()
            old_emi = Emi.objects.filter(lucky_id=lucky_id).first()

            new_emi = Emi.objects.get(id=new_emi_id)

            if old_emi:
                old_emi.lucky_id = None
                old_emi.save()

            new_emi.lucky_id = lucky_id
            new_emi.save()

            AuditLog.objects.create(
                action_type=AuditLog.ActionType.LUCKY_ID_REASSIGNED,
                model_name="LuckyId",
                object_id=lucky_id.id,
                performed_by=request.user,
                metadata={
                    "old_emi_id": old_emi.id if old_emi else None,
                    "new_emi_id": new_emi.id,
                },
            )

            return Response({
                "detail": "Lucky ID reassigned successfully",
                "lucky_id": lucky_id.id,
                "old_emi_id": old_emi.id if old_emi else None,
                "new_emi_id": new_emi.id
            }, status=status.HTTP_200_OK)

        except Emi.DoesNotExist:
            return Response(
                {"detail": "EMI not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        except Exception as exc:
            return Response(
                {"detail": f"Reassignment failed: {str(exc)}"},
                status=status.HTTP_400_BAD_REQUEST,
            )


# =====================================================
# PAYMENT
# =====================================================

class PaymentAdminViewSet(AdminOnlyModelViewSet):
    queryset = (
        Payment.objects.select_related(
            "customer",
            "branch",
            "cash_counter",
            "finance_account",
            "subscription",
            "subscription__product",
            "subscription__batch",
            "subscription__partner",
            "subscription__lucky_id",
            "emi",
            "collected_by",
            "verified_by",
            "receipt_document",
        )
        .all()
        .order_by("-payment_date", "-id")
    )
    serializer_class = PaymentAdminSerializer

    def _reversal_lookup(self) -> str:
        return "allocation_metadata__reversal__is_reversed"

    def _payment_summary(self, queryset):
        reversed_lookup = self._reversal_lookup()

        reversed_qs = queryset.filter(**{reversed_lookup: True})
        active_qs = queryset.exclude(**{reversed_lookup: True})

        gross_amount = queryset.aggregate(total=Sum("amount"))["total"] or MONEY_ZERO
        reversed_amount = (
            reversed_qs.aggregate(total=Sum("amount"))["total"] or MONEY_ZERO
        )
        active_amount = (
            active_qs.aggregate(total=Sum("amount"))["total"] or MONEY_ZERO
        )

        return {
            "visible_payments": queryset.count(),
            "gross_amount": str(gross_amount),
            "active_payments": active_qs.count(),
            "active_amount": str(active_amount),
            "reversed_payments": reversed_qs.count(),
            "reversed_amount": str(reversed_amount),
            "net_collected_amount": str(active_amount),
        }

    def get_queryset(self):
        queryset = super().get_queryset()

        q = (self.request.query_params.get("q") or "").strip()
        subscription_id = (self.request.query_params.get("subscription") or "").strip()
        customer_id = (self.request.query_params.get("customer") or "").strip()
        batch_id = (self.request.query_params.get("batch") or "").strip()
        partner_id = (self.request.query_params.get("partner") or "").strip()
        emi_id = (self.request.query_params.get("emi") or "").strip()
        from branch_control.services.branch_service import resolve_request_branch_id
        resolved_branch = resolve_request_branch_id(self.request)
        branch_id = str(resolved_branch) if resolved_branch else ""
        cash_counter_id = (self.request.query_params.get("cash_counter") or "").strip()
        method = (self.request.query_params.get("method") or "").strip()
        date_from = (self.request.query_params.get("date_from") or "").strip()
        date_to = (self.request.query_params.get("date_to") or "").strip()
        reversal_state = (
            self.request.query_params.get("reversal_state", "")
            or ""
        ).strip().lower()
        receipt_state = (
            self.request.query_params.get("receipt_state", "")
            or ""
        ).strip().lower()

        reversed_lookup = self._reversal_lookup()

        if subscription_id:
            if subscription_id.isdigit():
                queryset = queryset.filter(subscription_id=int(subscription_id))
            else:
                queryset = queryset.none()

        if customer_id:
            if customer_id.isdigit():
                queryset = queryset.filter(customer_id=int(customer_id))
            else:
                queryset = queryset.none()

        if batch_id:
            if batch_id.isdigit():
                queryset = queryset.filter(subscription__batch_id=int(batch_id))
            else:
                queryset = queryset.none()

        if partner_id:
            if partner_id.isdigit():
                queryset = queryset.filter(subscription__partner_id=int(partner_id))
            else:
                queryset = queryset.none()

        if emi_id:
            if emi_id.isdigit():
                queryset = queryset.filter(emi_id=int(emi_id))
            else:
                queryset = queryset.none()

        if branch_id:
            if branch_id.isdigit():
                queryset = queryset.filter(branch_id=int(branch_id))
            else:
                queryset = queryset.none()

        if cash_counter_id:
            if cash_counter_id.isdigit():
                queryset = queryset.filter(cash_counter_id=int(cash_counter_id))
            else:
                queryset = queryset.none()

        if method:
            queryset = queryset.filter(method=method)

        if date_from:
            queryset = queryset.filter(payment_date__gte=date_from)

        if date_to:
            queryset = queryset.filter(payment_date__lte=date_to)

        if reversal_state == "reversed":
            queryset = queryset.filter(**{reversed_lookup: True})
        elif reversal_state == "active":
            queryset = queryset.exclude(**{reversed_lookup: True})

        if receipt_state == "missing":
            queryset = queryset.filter(receipt_document__isnull=True)
        elif receipt_state == "linked":
            queryset = queryset.filter(receipt_document__isnull=False)

        if q:
            search_filter = (
                Q(reference_no__icontains=q)
                | Q(customer__name__icontains=q)
                | Q(customer__phone__icontains=q)
                | Q(subscription__product__name__icontains=q)
                | Q(subscription__product__product_code__icontains=q)
                | Q(subscription__batch__batch_code__icontains=q)
                | Q(subscription__contract_reference__icontains=q)
            )

            if q.isdigit():
                numeric_value = int(q)
                search_filter = (
                    search_filter
                    | Q(id=numeric_value)
                    | Q(subscription_id=numeric_value)
                    | Q(customer_id=numeric_value)
                    | Q(emi_id=numeric_value)
                    | Q(subscription__lucky_id__lucky_number=numeric_value)
                )

            queryset = queryset.filter(search_filter).distinct()

        return queryset

    def list(self, request, *args, **kwargs):
        queryset = self.filter_queryset(self.get_queryset())
        summary = self._payment_summary(queryset)

        page = self.paginate_queryset(queryset)
        if page is not None:
            serializer = self.get_serializer(page, many=True)
            resp = self.get_paginated_response(serializer.data)
            resp.data["summary"] = summary
            return resp

        serializer = self.get_serializer(queryset, many=True)
        return Response(
            {
                "count": len(serializer.data),
                "results": serializer.data,
                "summary": summary,
            }
        )

    @action(detail=False, methods=["get"], url_path="summary")
    def summary(self, request):
        queryset = self.filter_queryset(self.get_queryset())
        return Response(self._payment_summary(queryset))

    def create(self, request, *args, **kwargs):
        return Response(
            {
                "detail": (
                    "Direct payment creation is disabled. "
                    "Use /admin/payments/collect/."
                )
            },
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    def update(self, request, *args, **kwargs):
        return Response(
            {
                "detail": (
                    "Direct payment update is disabled. "
                    "Payments are financial records and must remain immutable."
                )
            },
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    def partial_update(self, request, *args, **kwargs):
        return Response(
            {
                "detail": (
                    "Direct payment partial update is disabled. "
                    "Use explicit admin actions only."
                )
            },
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    def destroy(self, request, *args, **kwargs):
        return Response(
            {
                "detail": (
                    "Direct payment deletion is disabled. "
                    "Payments are financial records and must remain auditable."
                )
            },
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    @action(detail=False, methods=["post"], url_path="collect")
    @require_capability("billing.collect")
    @throttle_classes([PaymentMutationThrottle])
    def collect(self, request):
        serializer = AdminPaymentCollectSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        validated = serializer.validated_data
        emi_obj = validated["emi"]
        amount = validated["amount"]
        payment_method = validated["payment_method"]
        branch_id = validated.get("branch_id")
        cash_counter_id = validated.get("cash_counter_id")
        finance_account = validated["finance_account"]
        reference_no = validated.get("reference_no")
        notes = validated.get("notes")

        try:
            result = record_emi_payment(
                emi_id=emi_obj.id,
                amount=amount,
                collected_by=request.user,
                method=payment_method,
                reference_no=reference_no or None,
                note=notes or None,
                branch_id=branch_id,
                cash_counter_id=cash_counter_id,
                finance_account_id=finance_account.id,
            )
        except ValidationError as exc:
            message = (
                exc.messages[0]
                if getattr(exc, "messages", None)
                else str(exc)
            )
            return Response(
                {"detail": message},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except ValueError as exc:
            if isinstance(exc, FinanceAccountPostingReadinessError):
                return Response(
                    exc.as_payload(),
                    status=status.HTTP_400_BAD_REQUEST,
                )
            return Response(
                {"detail": str(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except Exception as exc:
            return Response(
                {"detail": f"Payment collection failed: {str(exc)}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        payment_obj = result["payment"]
        emi_obj = result["emi"]
        subscription_obj = result["subscription"]
        finance_account = result.get("finance_account")
        reconciliation = result.get("reconciliation")

        payment_data = self.get_serializer(payment_obj).data

        effective_paid = (
            FinancialLedger.objects.filter(
                emi=emi_obj,
                entry_type=LedgerEntryType.EMI_PAYMENT,
            ).aggregate(total=Sum("amount"))["total"]
            or MONEY_ZERO
        )

        reversal_total = (
            FinancialLedger.objects.filter(
                emi=emi_obj,
                entry_type=LedgerEntryType.PAYMENT_REVERSAL,
            ).aggregate(total=Sum("amount"))["total"]
            or MONEY_ZERO
        )

        net_paid = Decimal(str(effective_paid)) - Decimal(str(reversal_total))
        if net_paid < MONEY_ZERO:
            net_paid = MONEY_ZERO

        outstanding_amount = Decimal(str(emi_obj.amount)) - net_paid
        if outstanding_amount < MONEY_ZERO:
            outstanding_amount = MONEY_ZERO

        return Response(
            {
                "message": (
                    "Payment collected successfully."
                    if result.get("created", True)
                    else "Duplicate reference detected; existing payment returned."
                ),
                "created": result.get("created", True),
                "payment": payment_data,
                "emi": {
                    "id": emi_obj.id,
                    "status": emi_obj.status,
                    "amount": str(emi_obj.amount),
                    "paid_amount": str(net_paid),
                    "outstanding_amount": str(outstanding_amount),
                },
                "subscription": {
                    "id": subscription_obj.id,
                    "subscription_number": f"SUB-{subscription_obj.id}",
                    "status": subscription_obj.status,
                },
                "finance_account": (
                    {
                        "id": finance_account.id,
                        "name": finance_account.name,
                        "kind": finance_account.kind,
                        "chart_account_id": finance_account.chart_account_id,
                        "chart_account_code": finance_account.chart_account.code,
                    }
                    if finance_account is not None
                    else None
                ),
                "reconciliation_status": getattr(reconciliation, "status", None),
            },
            status=(
                status.HTTP_201_CREATED
                if result.get("created", True)
                else status.HTTP_200_OK
            ),
        )

    @action(detail=True, methods=["get"], url_path="timeline")
    def timeline(self, request, pk=None):
        payment = self.get_object()

        payment_data = self.get_serializer(
            payment,
            context={"request": request},
        ).data

        metadata = payment.allocation_metadata or {}
        reversal_metadata = metadata.get("reversal") or {}

        direct_ledger_entries = FinancialLedger.objects.filter(
            payment=payment
        ).order_by("created_at", "id")

        direct_ledger_payload = [
            {
                "id": entry.id,
                "emi_id": entry.emi_id,
                "amount": str(entry.amount),
                "entry_type": entry.entry_type,
                "entry_direction": entry.entry_direction,
                "allocation_context": entry.allocation_context or {},
                "created_at": entry.created_at,
            }
            for entry in direct_ledger_entries
        ]

        reversal_ledger_entries = FinancialLedger.objects.filter(
            entry_type=LedgerEntryType.PAYMENT_REVERSAL,
            emi_id=payment.emi_id,
            allocation_context__reversed_payment_id=payment.id,
        ).order_by("created_at", "id")

        reversal_ledger_payload = [
            {
                "id": entry.id,
                "emi_id": entry.emi_id,
                "amount": str(entry.amount),
                "entry_type": entry.entry_type,
                "entry_direction": entry.entry_direction,
                "allocation_context": entry.allocation_context or {},
                "created_at": entry.created_at,
            }
            for entry in reversal_ledger_entries
        ]

        audit_queryset = (
            AuditLog.objects.filter(object_id=str(payment.id))
            .order_by("created_at", "id")
        )

        audit_payload = []
        for log in audit_queryset:
            model_name = getattr(log, "model_name", None)
            if model_name and str(model_name).lower() != "payment":
                continue

            audit_payload.append(
                {
                    "id": log.id,
                    "action_type": getattr(log, "action_type", ""),
                    "performed_by": getattr(
                        getattr(log, "performed_by", None),
                        "username",
                        None,
                    ),
                    "metadata": getattr(log, "metadata", {}) or {},
                    "created_at": log.created_at,
                }
            )

        timeline_events = []

        for entry in direct_ledger_entries:
            timeline_events.append(
                {
                    "kind": "ledger",
                    "timestamp": entry.created_at,
                    "payload": {
                        "id": entry.id,
                        "entry_type": entry.entry_type,
                        "entry_direction": entry.entry_direction,
                        "amount": str(entry.amount),
                        "allocation_context": entry.allocation_context or {},
                    },
                }
            )

        for entry in reversal_ledger_entries:
            timeline_events.append(
                {
                    "kind": "reversal_ledger",
                    "timestamp": entry.created_at,
                    "payload": {
                        "id": entry.id,
                        "entry_type": entry.entry_type,
                        "entry_direction": entry.entry_direction,
                        "amount": str(entry.amount),
                        "allocation_context": entry.allocation_context or {},
                    },
                }
            )

        for log in audit_payload:
            timeline_events.append(
                {
                    "kind": "audit",
                    "timestamp": log["created_at"],
                    "payload": log,
                }
            )

        timeline_events.sort(key=lambda item: (item["timestamp"], item["kind"]))

        return Response(
            {
                "payment": payment_data,
                "flags": {
                    "is_reversed": bool(reversal_metadata.get("is_reversed")),
                },
                "reversal": reversal_metadata,
                "ledger_entries": direct_ledger_payload,
                "reversal_ledger_entries": reversal_ledger_payload,
                "audit_logs": audit_payload,
                "timeline": timeline_events,
            }
        )

    @action(detail=True, methods=["post"], url_path="reverse")
    @require_capability("billing.override_allocation")
    @throttle_classes([PaymentMutationThrottle])
    def reverse(self, request, pk=None):
        payment_obj = self.get_object()

        serializer = AdminPaymentReverseSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            result = reverse_payment_for_admin(
                payment_id=payment_obj.id,
                reversed_by=request.user,
                reason=serializer.validated_data["reason"],
            )
        except ValidationError as exc:
            message = (
                exc.messages[0]
                if getattr(exc, "messages", None)
                else str(exc)
            )
            return Response(
                {"detail": message},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except ValueError as exc:
            return Response(
                {"detail": str(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except Exception as exc:
            message = str(exc)
            if "already reversed" in message.lower():
                return Response(
                    {"detail": "Payment is already reversed."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            return Response(
                {"detail": f"Payment reversal failed: {message}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        payment_data = self.get_serializer(result["payment"]).data
        emi_obj = result["emi"]
        subscription_obj = result["subscription"]

        effective_paid = (
            FinancialLedger.objects.filter(
                emi=emi_obj,
                entry_type=LedgerEntryType.EMI_PAYMENT,
            ).aggregate(total=Sum("amount"))["total"]
            or MONEY_ZERO
        )

        reversal_total = (
            FinancialLedger.objects.filter(
                emi=emi_obj,
                entry_type=LedgerEntryType.PAYMENT_REVERSAL,
            ).aggregate(total=Sum("amount"))["total"]
            or MONEY_ZERO
        )

        net_paid = Decimal(str(effective_paid)) - Decimal(str(reversal_total))
        if net_paid < MONEY_ZERO:
            net_paid = MONEY_ZERO

        outstanding_amount = Decimal(str(emi_obj.amount)) - net_paid
        if outstanding_amount < MONEY_ZERO:
            outstanding_amount = MONEY_ZERO

        return Response(
            {
                "detail": result["detail"],
                "payment": payment_data,
                "emi": {
                    "id": emi_obj.id,
                    "status": emi_obj.status,
                    "amount": str(emi_obj.amount),
                    "paid_amount": str(net_paid),
                    "outstanding_amount": str(outstanding_amount),
                },
                "subscription": {
                    "id": subscription_obj.id,
                    "subscription_number": f"SUB-{subscription_obj.id}",
                    "status": subscription_obj.status,
                },
            },
            status=status.HTTP_200_OK,
        )

# =====================================================
# PARTNER
# =====================================================

class PartnerAdminListViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]
    serializer_class = PartnerAdminSerializer

    def get_queryset(self):
        referred_customers_count = (
            Subscription.objects.filter(partner=OuterRef("pk"))
            .values("partner")
            .annotate(total=Count("customer", distinct=True))
            .values("total")[:1]
        )
        active_subscriptions_count = (
            Subscription.objects.filter(
                partner=OuterRef("pk"),
                status=SubscriptionStatus.ACTIVE,
            )
            .values("partner")
            .annotate(total=Count("id"))
            .values("total")[:1]
        )
        subscription_monthly_sum = (
            Subscription.objects.filter(partner=OuterRef("pk"))
            .values("partner")
            .annotate(total=Coalesce(Sum("monthly_amount"), Value(MONEY_ZERO, output_field=DecimalField(max_digits=12, decimal_places=2))))
            .values("total")[:1]
        )
        subscription_contract_sum = (
            Subscription.objects.filter(partner=OuterRef("pk"))
            .values("partner")
            .annotate(total=Coalesce(Sum("total_amount"), Value(MONEY_ZERO, output_field=DecimalField(max_digits=12, decimal_places=2))))
            .values("total")[:1]
        )
        commission_total_sum = (
            Commission.objects.filter(partner=OuterRef("pk"))
            .exclude(status=CommissionStatus.REVERSED)
            .values("partner")
            .annotate(total=Coalesce(Sum("commission_amount"), Value(MONEY_ZERO, output_field=DecimalField(max_digits=12, decimal_places=2))))
            .values("total")[:1]
        )

        queryset = (
            User.objects.filter(role=UserRole.PARTNER)
            .annotate(
                referred_customers_count=Coalesce(
                    Subquery(
                        referred_customers_count,
                        output_field=IntegerField(),
                    ),
                    Value(0),
                ),
                active_subscriptions_count=Coalesce(
                    Subquery(
                        active_subscriptions_count,
                        output_field=IntegerField(),
                    ),
                    Value(0),
                ),
                total_monthly_book_value=Coalesce(
                    Subquery(
                        subscription_monthly_sum,
                        output_field=DecimalField(max_digits=12, decimal_places=2),
                    ),
                    Value(MONEY_ZERO, output_field=DecimalField(max_digits=12, decimal_places=2)),
                ),
                total_contract_value_amount=Coalesce(
                    Subquery(
                        subscription_contract_sum,
                        output_field=DecimalField(max_digits=12, decimal_places=2),
                    ),
                    Value(MONEY_ZERO, output_field=DecimalField(max_digits=12, decimal_places=2)),
                ),
                total_commission_amount=Coalesce(
                    Subquery(
                        commission_total_sum,
                        output_field=DecimalField(max_digits=12, decimal_places=2),
                    ),
                    Value(MONEY_ZERO, output_field=DecimalField(max_digits=12, decimal_places=2)),
                ),
            )
            .order_by("-id")
        )

        q = (self.request.query_params.get("q") or "").strip()
        is_active = (self.request.query_params.get("is_active") or "").strip().lower()

        if q:
            queryset = queryset.filter(
                Q(username__icontains=q)
                | Q(email__icontains=q)
                | Q(phone__icontains=q)
            )

        if is_active == "true":
            queryset = queryset.filter(is_active=True)
        elif is_active == "false":
            queryset = queryset.filter(is_active=False)

        return queryset

    def _serialize_partner(self, partner):
        profile = ensure_partner_profile(partner)
        media = serialize_party_media(profile, request=self.request)
        party = sync_party_for_partner(partner)
        return {
            "id": partner.id,
            "partner_profile_id": getattr(profile, "id", None),
            "party_id": getattr(party, "id", None),
            "username": partner.username,
            "name": (getattr(profile, "name", "") or "").strip() or (partner.get_full_name() or "").strip() or partner.username,
            "email": getattr(partner, "email", "") or getattr(profile, "email", "") or "",
            "phone": getattr(partner, "phone", "") or getattr(profile, "phone", "") or "",
            "address": getattr(profile, "address", "") or "",
            "gstin": getattr(profile, "gstin", "") or "",
            "pan": getattr(profile, "pan", "") or "",
            "is_active": partner.is_active,
            **media,
            "referred_customers": int(
                getattr(partner, "referred_customers_count", 0) or 0
            ),
            "active_subscriptions": int(
                getattr(partner, "active_subscriptions_count", 0) or 0
            ),
            "total_monthly_book": str(
                getattr(partner, "total_monthly_book_value", None) or MONEY_ZERO
            ),
            "total_contract_value": str(
                getattr(partner, "total_contract_value_amount", None) or MONEY_ZERO
            ),
            "total_commission": str(
                getattr(partner, "total_commission_amount", None) or MONEY_ZERO
            ),
        }

    @action(
        detail=True,
        methods=["post"],
        url_path="media",
        parser_classes=[MultiPartParser, FormParser, JSONParser],
    )
    def media(self, request, pk=None):
        partner = self.get_object()
        try:
            payload = save_party_media_from_request(request, partner, performed_by=request.user)
        except ValidationError as exc:
            msg = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": msg}, status=status.HTTP_400_BAD_REQUEST)
        return Response(payload, status=status.HTTP_200_OK)

    @action(detail=True, methods=["patch"], url_path="profile")
    def update_profile(self, request, pk=None):
        partner = self.get_object()
        profile = ensure_partner_profile(partner)
        updates = []
        for field in ("name", "phone", "email", "address", "gstin", "pan", "notes"):
            if field in request.data and profile is not None:
                val = request.data.get(field)
                if field == "gstin":
                    val = (str(val or "").strip().upper() or None)
                elif field == "pan":
                    val = str(val or "").strip().upper()
                else:
                    val = str(val or "").strip()
                setattr(profile, field, val)
                updates.append(field)
        if updates and profile is not None:
            profile.save(update_fields=[*updates, "updated_at"])
        sync_party_for_partner(partner, performed_by=request.user)
        return Response(self._serialize_partner(partner), status=status.HTTP_200_OK)

    def list(self, request, *args, **kwargs):
        queryset = self.filter_queryset(self.get_queryset())

        page = self.paginate_queryset(queryset)
        if page is not None:
            results = [self._serialize_partner(p) for p in page]
            return self.get_paginated_response(results)

        results = [self._serialize_partner(p) for p in queryset]
        return Response({"count": len(results), "results": results})

    def retrieve(self, request, *args, **kwargs):
        partner = self.get_object()
        return Response(self._serialize_partner(partner), status=status.HTTP_200_OK)


# =====================================================
# PRODUCT
# =====================================================

class ProductAdminViewSet(AdminOnlyModelViewSet):
    queryset = (
        Product.objects.select_related(
            "category_master",
            "subcategory_master",
            "catalog_category",
            "unit_of_measure_master",
            "inventory_profile",
            "pim_variant",
            "pim_variant__product",
        )
        .prefetch_related(*operational_product_prefetch_paths())
        .all()
        .order_by("name")
    )
    serializer_class = ProductAdminSerializer
    # Multipart required for image/video file uploads
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    @action(detail=True, methods=["get"], url_path="posture")
    def posture(self, request, pk=None):
        """This product across Advance EMI, rent/lease and direct sale — the
        product counterpart of the customer per-product money breakdown.
        Direct-sale paid/due are allocated pro-rata by line value."""
        product = self.get_object()
        return Response(build_catalog_product_posture(product.id), status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"], url_path="timeline")
    def timeline(self, request, pk=None):
        """Complete sourcing, manufacturing, selling, price-trend, and P&L timeline sheet."""
        product = self.get_object()
        event_type = request.query_params.get("event_type", "").strip() or None
        date_from = request.query_params.get("date_from", "").strip() or None
        date_to = request.query_params.get("date_to", "").strip() or None
        payload = build_product_timeline_sheet(
            product,
            event_type=event_type,
            date_from=date_from,
            date_to=date_to,
        )
        return Response(payload, status=status.HTTP_200_OK)

    @action(detail=False, methods=["get"], url_path="timeline-overview")
    def timeline_overview(self, request):
        """Catalog-wide Price, Sourcing, Manufacturing & P&L overview across all product types."""
        q = request.query_params.get("q", "").strip()
        item_type = request.query_params.get("item_type", "").strip()
        payload = build_all_products_timeline_overview(q=q, item_type=item_type)
        return Response(payload, status=status.HTTP_200_OK)

    def get_queryset(self):
        queryset = super().get_queryset()
        q = self.request.query_params.get("q", "").strip()
        category = self.request.query_params.get("category", "").strip()
        subcategory = self.request.query_params.get("subcategory", "").strip()
        unit_of_measure = self.request.query_params.get("unit_of_measure", "").strip()

        if q:
            for token in [t for t in q.split() if t]:
                queryset = queryset.filter(
                    Q(name__icontains=token)
                    | Q(product_code__icontains=token)
                    | Q(sku__icontains=token)
                    | Q(unit_of_measure__icontains=token)
                    | Q(category__icontains=token)
                    | Q(subcategory__icontains=token)
                    | Q(description__icontains=token)
                    | Q(base_specs__icontains=token)
                    | Q(pim_variant__variant_name__icontains=token)
                    | Q(pim_variant__attribute_values__value_text__icontains=token)
                    | Q(pim__attributes__value_text__icontains=token)
                )
            queryset = queryset.distinct()

        if category:
            queryset = queryset.filter(category__icontains=category)

        if subcategory:
            queryset = queryset.filter(subcategory__icontains=subcategory)

        if unit_of_measure:
            queryset = queryset.filter(unit_of_measure__icontains=unit_of_measure)

        return queryset

    @action(detail=False, methods=["get"], url_path="search")
    def search(self, request):
        queryset = self.get_queryset()[:20]
        serializer = self.get_serializer(queryset, many=True)
        return Response(
            {
                "results": serializer.data,
                "count": len(serializer.data),
            }
        )

    @action(detail=False, methods=["get"], url_path="catalog-options")
    def catalog_options(self, request):
        payload = build_product_catalog_options()
        return Response(
            {
                "categories": payload.categories,
                "subcategories": payload.subcategories,
                "unit_of_measure_masters": payload.unit_of_measure_masters,
                "unit_of_measure_options": payload.unit_of_measure_options,
                "item_type_choices": payload.item_type_choices,
                "stock_type_choices": payload.stock_type_choices,
            }
        )

    @action(detail=True, methods=["post"], url_path="prepare-inventory-profile")
    def prepare_inventory_profile(self, request, pk=None):
        serializer = ProductInventoryProfilePrepareSerializer(data=request.data or {})
        serializer.is_valid(raise_exception=True)
        product = self.get_object()
        inventory_profile, created = prepare_inventory_profile_for_product(
            product_id=product.id,
            actor=request.user,
        )
        default_stock_location = serializer.validated_data.get("default_stock_location")
        if default_stock_location and inventory_profile.default_stock_location_id != default_stock_location.id:
            inventory_profile.default_stock_location = default_stock_location
            inventory_profile.save(update_fields=["default_stock_location", "updated_at"])
        AuditLog.objects.create(
            action_type=AuditLog.ActionType.PRODUCT_INVENTORY_PROFILE_PREPARED,
            model_name="InventoryItem",
            object_id=inventory_profile.id,
            performed_by=request.user,
            metadata={
                "event": "PRODUCT_INVENTORY_PROFILE_PREPARED",
                "product_id": product.id,
                "created": created,
            },
        )
        payload = InventoryItemSerializer(inventory_profile, context={"request": request})
        return Response({"created": created, "inventory_profile": payload.data})

    def _build_product_code(self, name: str) -> str:
        base = slugify(name).upper().replace("-", "")[:12] or "PRODUCT"
        existing_codes = (
            Product.objects.filter(product_code__startswith=f"{base}-")
            .values_list("product_code", flat=True)
        )

        next_seq = 1
        used = set()

        for code in existing_codes:
            try:
                used.add(int(str(code).split("-")[-1]))
            except (TypeError, ValueError):
                continue

        while next_seq in used:
            next_seq += 1

        return f"{base}-{next_seq:04d}"

    def _clean_text(self, value):
        return (value or "").strip()

    def _clean_decimal(self, value):
        raw = (value or "").strip()
        if not raw:
            return None
        try:
            return Decimal(raw)
        except (InvalidOperation, TypeError, ValueError):
            return None

    def _row_subcategory(self, row):
        return self._clean_text(
            row.get("sub_category")
            or row.get("subcategory")
            or row.get("sub-category")
        )

    def _row_image(self, row):
        return self._clean_text(
            row.get("image")
            or row.get("image_path")
            or row.get("image_name")
        )

    def _resolve_existing_product(self, product_code: str, name: str):
        if product_code:
            existing = Product.objects.filter(product_code=product_code).first()
            if existing:
                return existing

        if name:
            existing = Product.objects.filter(name__iexact=name).first()
            if existing:
                return existing

        return None

    def _build_defaults(self, row, existing=None):
        """
        Additive, safe update behavior:
        - create: use CSV values directly
        - update: do not erase existing values with blank CSV cells
        """
        name = self._clean_text(row.get("name"))
        category = self._clean_text(row.get("category"))
        subcategory = self._row_subcategory(row)
        sku = self._clean_text(row.get("sku")).upper()
        unit_of_measure = self._clean_text(
            row.get("unit_of_measure") or row.get("uom") or row.get("unit")
        ).upper()
        description = self._clean_text(row.get("description"))
        image_value = self._row_image(row)

        price = self._clean_decimal(row.get("base_price") or row.get("price"))

        defaults = {
            "name": name if name else (existing.name if existing else ""),
            "category": category if category else (existing.category if existing else ""),
            "subcategory": (
                subcategory if subcategory else (existing.subcategory if existing else "")
            ),
            "sku": sku if sku else (existing.sku if existing else None),
            "unit_of_measure": (
                unit_of_measure
                if unit_of_measure
                else (existing.unit_of_measure if existing else "PCS")
            ),
            "description": (
                description if description else (existing.description if existing else "")
            ),
            "base_price": price if price is not None else (existing.base_price if existing else None),
        }

        if image_value:
            defaults["image"] = image_value
        elif existing and existing.image:
            defaults["image"] = existing.image

        if existing:
            defaults["is_active"] = existing.is_active
            defaults["is_emi_enabled"] = existing.is_emi_enabled
            defaults["is_rent_enabled"] = existing.is_rent_enabled
            defaults["is_lease_enabled"] = existing.is_lease_enabled
            defaults["plan_type_default"] = existing.plan_type_default

        return defaults

    def _validate_csv_headers(self, fieldnames):
        normalized = {str(name).strip() for name in (fieldnames or []) if name}
        required = {"name", "base_price"}
        if not required.issubset(normalized):
            return False, (
                "CSV must include at least these headers: "
                "name, base_price. Optional headers: "
                "product_code, category, sub_category, sku, unit_of_measure, description, image."
            )
        return True, None

    def _import_rows(self, reader):
        created = 0
        updated = 0
        skipped = 0
        errors = []

        fieldnames = getattr(reader, "fieldnames", None)
        is_valid, header_error = self._validate_csv_headers(fieldnames)
        if not is_valid:
            raise ValueError(header_error)

        with transaction.atomic():
            for index, row in enumerate(reader, start=2):
                try:
                    name = self._clean_text(row.get("name"))
                    price_raw = self._clean_text(row.get("base_price") or row.get("price"))
                    product_code = self._clean_text(row.get("product_code")).upper()
                    category = self._clean_text(row.get("category"))
                    subcategory = self._row_subcategory(row)
                    description = self._clean_text(row.get("description"))
                    image_value = self._row_image(row)

                    if not name:
                        skipped += 1
                        errors.append(f"Row {index}: missing name.")
                        continue

                    price = self._clean_decimal(price_raw)
                    if price is None:
                        skipped += 1
                        errors.append(
                            f"Row {index}: invalid base_price '{price_raw or ''}'."
                        )
                        continue

                    existing = self._resolve_existing_product(product_code, name)

                    if not product_code:
                        if existing:
                            product_code = existing.product_code
                        else:
                            product_code = self._build_product_code(name)

                    defaults = self._build_defaults(
                        {
                            "name": name,
                            "category": category,
                            "sub_category": subcategory,
                            "sku": self._clean_text(row.get("sku")).upper(),
                            "unit_of_measure": self._clean_text(
                                row.get("unit_of_measure") or row.get("uom") or row.get("unit")
                            ).upper(),
                            "description": description,
                            "base_price": str(price),
                            "image": image_value,
                        },
                        existing=existing,
                    )

                    product, was_created = Product.objects.update_or_create(
                        product_code=product_code,
                        defaults=defaults,
                    )

                    if was_created:
                        created += 1
                    else:
                        updated += 1

                except Exception as exc:
                    skipped += 1
                    errors.append(f"Row {index}: {str(exc)}")

        return {
            "created": created,
            "updated": updated,
            "skipped": skipped,
            "errors": errors[:100],
            "message": "Product CSV import completed.",
        }

    def _preview_rows(self, reader):
        fieldnames = getattr(reader, "fieldnames", None)
        is_valid, header_error = self._validate_csv_headers(fieldnames)
        if not is_valid:
            raise ValueError(header_error)

        preview_rows = []
        errors = []

        for index, row in enumerate(reader, start=2):
            name = self._clean_text(row.get("name"))
            price_raw = self._clean_text(row.get("base_price") or row.get("price"))
            product_code = self._clean_text(row.get("product_code")).upper()
            existing = self._resolve_existing_product(product_code, name)
            row_errors = []

            if not name:
                row_errors.append("name is required")

            price = self._clean_decimal(price_raw)
            if price is None:
                row_errors.append(f"invalid base_price '{price_raw or ''}'")

            resolved_code = product_code
            if not resolved_code and not row_errors:
                resolved_code = existing.product_code if existing else self._build_product_code(name)

            payload = {
                "row_number": index,
                "name": name,
                "input_product_code": product_code,
                "resolved_product_code": resolved_code,
                "category": self._clean_text(row.get("category")),
                "subcategory": self._row_subcategory(row),
                "sku": self._clean_text(row.get("sku")).upper(),
                "unit_of_measure": self._clean_text(
                    row.get("unit_of_measure") or row.get("uom") or row.get("unit")
                ).upper(),
                "base_price": price_raw,
                "action": "update" if existing else "create",
                "valid": not row_errors,
                "errors": row_errors,
            }
            preview_rows.append(payload)
            if row_errors:
                errors.append(payload)

        valid_rows = [row for row in preview_rows if row["valid"]]
        return {
            "columns": list(fieldnames or []),
            "preview_rows": preview_rows[:25],
            "errors": errors[:100],
            "valid_count": len(valid_rows),
            "invalid_count": len(preview_rows) - len(valid_rows),
            "create_candidates": sum(1 for row in valid_rows if row["action"] == "create"),
            "update_candidates": sum(1 for row in valid_rows if row["action"] == "update"),
        }

    @action(detail=False, methods=["post"], url_path="import-preview")
    def import_preview(self, request):
        uploaded = request.FILES.get("file")
        if not uploaded:
            return Response({"detail": "CSV file is required."}, status=status.HTTP_400_BAD_REQUEST)

        try:
            decoded_text = uploaded.read().decode("utf-8-sig", errors="ignore")
            reader = csv.DictReader(io.StringIO(decoded_text))
            return Response(self._preview_rows(reader), status=status.HTTP_200_OK)
        except Exception as exc:
            return Response(
                {"detail": f"CSV preview failed: {exc}"},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["post"], url_path="import-csv")
    def import_csv(self, request):
        uploaded = request.FILES.get("file")

        try:
            if uploaded:
                decoded_text = uploaded.read().decode("utf-8-sig", errors="ignore")
                reader = csv.DictReader(io.StringIO(decoded_text))
                result = self._import_rows(reader)
                result["source"] = "uploaded"
                return Response(result, status=status.HTTP_200_OK)

            csv_path = os.path.join(settings.BASE_DIR, "products.csv")
            if not os.path.exists(csv_path):
                return Response(
                    {"message": f"CSV file not found at {csv_path}"},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            with open(csv_path, newline="", encoding="utf-8-sig") as csv_file:
                reader = csv.DictReader(csv_file)
                result = self._import_rows(reader)

            result["source"] = "server_default"
            return Response(result, status=status.HTTP_200_OK)

        except Exception as exc:
            return Response(
                {"message": f"CSV import failed: {exc}"},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=True, methods=["get"], url_path="related-products")
    def related_products(self, request, pk=None):
        from api.v1.serializers.admin_resources import ProductRelationshipSerializer
        product = self.get_object()
        relationships = ProductRelationship.objects.filter(product=product).select_related("related_product", "parent_variant", "related_variant")
        serializer = ProductRelationshipSerializer(relationships, many=True)
        return Response({"results": serializer.data, "count": len(serializer.data)})

    @action(detail=True, methods=["post"], url_path="add-related-product")
    def add_related_product(self, request, pk=None):
        from api.v1.serializers.admin_resources import ProductRelationshipSerializer
        product = self.get_object()
        data = {**request.data, "product": product.id}
        serializer = ProductRelationshipSerializer(data=data)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data, status=status.HTTP_201_CREATED)
        import logging
        logging.error(f"Failed to add related product: {serializer.errors} | Data: {data}")
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=True, methods=["delete"], url_path="remove-related-product/(?P<related_id>[0-9]+)")
    def remove_related_product(self, request, pk=None, related_id=None):
        product = self.get_object()
        try:
            relationship = ProductRelationship.objects.get(product=product, id=related_id)
            relationship.delete()
            return Response({"message": "Related product removed."}, status=status.HTTP_200_OK)
        except ProductRelationship.DoesNotExist:
            return Response({"message": "Relationship not found."}, status=status.HTTP_404_NOT_FOUND)

    @action(detail=True, methods=["patch"], url_path="update-related-product/(?P<related_id>[0-9]+)")
    def update_related_product(self, request, pk=None, related_id=None):
        from api.v1.serializers.admin_resources import ProductRelationshipSerializer
        product = self.get_object()
        try:
            relationship = ProductRelationship.objects.get(product=product, id=related_id)
        except ProductRelationship.DoesNotExist:
            return Response({"message": "Relationship not found."}, status=status.HTTP_404_NOT_FOUND)

        if "quantity" in request.data:
            from decimal import Decimal, InvalidOperation
            try:
                qty = Decimal(str(request.data["quantity"]))
                if qty > 0:
                    relationship.quantity = qty
            except (InvalidOperation, TypeError):
                pass
        if "notes" in request.data:
            relationship.notes = str(request.data["notes"] or "").strip()
        if "is_price_included_in_parent" in request.data:
            relationship.is_price_included_in_parent = bool(request.data["is_price_included_in_parent"])
        if "charge_mode" in request.data:
            cm = str(request.data["charge_mode"] or "").strip().upper()
            if cm in {"FREE", "CHARGEABLE"}:
                relationship.charge_mode = cm
        if "sale_price" in request.data:
            from decimal import Decimal, InvalidOperation
            try:
                sp = Decimal(str(request.data["sale_price"]))
                if sp >= Decimal("0.00"):
                    relationship.sale_price = sp
            except (InvalidOperation, TypeError):
                pass
        if "sourcing_type" in request.data:
            st = str(request.data["sourcing_type"] or "").strip().upper()
            if st in {"SUPPLIED_WITH_PARENT", "OUTSOURCED_SEPARATE", "INTERNAL_STOCK"}:
                relationship.sourcing_type = st
        if "sourcing_vendor" in request.data or "sourcing_vendor_id" in request.data:
            v_id = request.data.get("sourcing_vendor_id") or request.data.get("sourcing_vendor")
            try:
                relationship.sourcing_vendor_id = int(v_id) if v_id else None
            except (ValueError, TypeError):
                relationship.sourcing_vendor_id = None
        if "isolation_mode" in request.data:
            im = str(request.data["isolation_mode"] or "").strip().upper()
            if im in {"SHARED_POOL", "DEDICATED_KIT"}:
                relationship.isolation_mode = im
        relationship.save()
        serializer = ProductRelationshipSerializer(relationship)
        return Response(serializer.data, status=status.HTTP_200_OK)

    @action(detail=False, methods=["get"], url_path="search-for-attachment")
    def search_for_attachment(self, request):
        from api.v1.serializers.admin_resources import ProductSearchSerializer
        q = request.query_params.get("q", "").strip()
        exclude_id = request.query_params.get("exclude_id", "").strip()

        queryset = (
            Product.objects.select_related("pim_variant", "pim_variant__product")
            .prefetch_related(*operational_product_prefetch_paths())
            .filter(is_active=True)
            .order_by("name")
        )

        if exclude_id:
            try:
                queryset = queryset.exclude(id=int(exclude_id))
            except (ValueError, TypeError):
                pass

        if q:
            for token in [t for t in q.split() if t]:
                queryset = queryset.filter(
                    Q(name__icontains=token)
                    | Q(product_code__icontains=token)
                    | Q(sku__icontains=token)
                    | Q(category__icontains=token)
                    | Q(subcategory__icontains=token)
                    | Q(base_specs__icontains=token)
                    | Q(pim_variant__variant_name__icontains=token)
                    | Q(pim_variant__attribute_values__value_text__icontains=token)
                    | Q(pim__attributes__value_text__icontains=token)
                )

        queryset = queryset.distinct()[:30]
        serializer = ProductSearchSerializer(queryset, many=True, context={"request": request})
        return Response({"results": serializer.data, "count": len(serializer.data)})

    @action(detail=True, methods=["patch"], url_path="inventory-costs")
    def update_inventory_costs(self, request, pk=None):
        from inventory.models import InventoryItem
        product = self.get_object()

        # Get or create inventory profile
        try:
            inventory_item = InventoryItem.objects.get(product=product)
        except InventoryItem.DoesNotExist:
            return Response(
                {"message": "Inventory profile not found. Create it first from the product page."},
                status=status.HTTP_404_NOT_FOUND,
            )

        # Update costs
        errors = {}
        for field in [
            "purchase_unit_cost",
            "standard_unit_cost",
            "manufacturing_raw_material_cost",
            "manufacturing_labour_cost",
            "manufacturing_overhead_cost",
        ]:
            value = request.data.get(field)
            if value is not None:
                try:
                    setattr(inventory_item, field, value)
                except (ValueError, TypeError) as e:
                    errors[field] = str(e)

        if errors:
            return Response({"errors": errors}, status=status.HTTP_400_BAD_REQUEST)

        try:
            inventory_item.save()
            AuditLog.objects.create(
                action_type=AuditLog.ActionType.INVENTORY_ITEM_UPDATED,
                model_name="InventoryItem",
                object_id=inventory_item.id,
                performed_by=request.user,
                metadata={"event": "INVENTORY_COSTS_UPDATED", "product_id": product.id},
            )
            return Response(
                {"message": "Inventory costs updated.", "product_id": product.id},
                status=status.HTTP_200_OK,
            )
        except Exception as e:
            return Response(
                {"message": f"Failed to update costs: {str(e)}"},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=True, methods=["post"], url_path="clone-relationships")
    def clone_relationships(self, request, pk=None):
        source_product = self.get_object()
        target_ids = request.data.get("target_ids", [])
        
        if not target_ids or not isinstance(target_ids, list):
            return Response(
                {"error": "target_ids must be a non-empty list of product IDs."},
                status=status.HTTP_400_BAD_REQUEST,
            )
            
        from subscriptions.models import Product, ProductRelationship
        
        source_relationships = ProductRelationship.objects.filter(product=source_product)
        if not source_relationships.exists():
            return Response(
                {"message": "No related products found to clone."},
                status=status.HTTP_400_BAD_REQUEST,
            )
            
        target_products = Product.objects.filter(id__in=target_ids).exclude(id=source_product.id)
        
        created_count = 0
        for target in target_products:
            for rel in source_relationships:
                # Use get_or_create/update_or_create to avoid unique constraint errors
                # on (product, related_product, relationship_type)
                _, created = ProductRelationship.objects.update_or_create(
                    product=target,
                    related_product=rel.related_product,
                    relationship_type=rel.relationship_type,
                    defaults={
                        "quantity": rel.quantity,
                        "is_price_included_in_parent": rel.is_price_included_in_parent,
                        "notes": rel.notes,
                    }
                )
                if created:
                    created_count += 1
                    
        return Response({
            "message": f"Successfully copied setup to {target_products.count()} product(s).",
            "cloned_records_count": created_count
        })



class ProductCategoryMasterViewSet(AdminOnlyCatalogMasterViewSet):
    queryset = ProductCategoryMaster.objects.all().order_by("name", "id")
    serializer_class = ProductCategoryMasterSerializer

    def get_queryset(self):
        queryset = super().get_queryset()
        q = (self.request.query_params.get("q") or "").strip()
        item_type = (self.request.query_params.get("item_type") or "").strip()
        if q:
            queryset = queryset.filter(Q(name__icontains=q) | Q(description__icontains=q))
        if item_type:
            queryset = queryset.filter(item_type=item_type)
        return queryset

    def perform_create(self, serializer):
        instance = serializer.save()
        self._sync_to_pim(instance)

    def perform_update(self, serializer):
        instance = serializer.save()
        self._sync_to_pim(instance)

    def perform_destroy(self, instance):
        name = instance.name
        instance.delete()
        try:
            from products_pim.models import ProductCategory as PimCategory
            PimCategory.objects.filter(name__iexact=name).delete()
        except Exception:
            pass

    def _sync_to_pim(self, instance):
        try:
            from products_pim.models import ProductCategory as PimCategory
            from django.utils.text import slugify
            slug = instance.slug or slugify(instance.name)
            pim_cat = PimCategory.objects.filter(slug=slug).first() or PimCategory.objects.filter(name__iexact=instance.name).first()
            if not pim_cat:
                PimCategory.objects.create(
                    name=instance.name,
                    slug=slug,
                    product_type=instance.item_type or "FINISHED_GOOD",
                    display_order=instance.sort_order or 0,
                    is_active=instance.is_active,
                )
            else:
                pim_cat.name = instance.name
                pim_cat.product_type = instance.item_type or pim_cat.product_type
                pim_cat.is_active = instance.is_active
                pim_cat.save(update_fields=["name", "product_type", "is_active"])
        except Exception:
            pass


class ProductSubcategoryMasterViewSet(AdminOnlyCatalogMasterViewSet):
    queryset = ProductSubcategoryMaster.objects.select_related("category").all().order_by("category__name", "name", "id")
    serializer_class = ProductSubcategoryMasterSerializer

    def get_queryset(self):
        queryset = super().get_queryset()
        q = (self.request.query_params.get("q") or "").strip()
        category_id = (self.request.query_params.get("category") or "").strip()
        if q:
            queryset = queryset.filter(
                Q(name__icontains=q)
                | Q(description__icontains=q)
                | Q(category__name__icontains=q)
            )
        if category_id.isdigit():
            queryset = queryset.filter(category_id=int(category_id))
        return queryset

    def perform_create(self, serializer):
        instance = serializer.save()
        self._sync_to_pim_sub(instance)

    def perform_update(self, serializer):
        instance = serializer.save()
        self._sync_to_pim_sub(instance)

    def perform_destroy(self, instance):
        cat_name = instance.category.name
        sub_name = instance.name
        instance.delete()
        try:
            from products_pim.models import ProductSubcategory as PimSubcategory
            PimSubcategory.objects.filter(category__name__iexact=cat_name, name__iexact=sub_name).delete()
        except Exception:
            pass

    def _sync_to_pim_sub(self, instance):
        try:
            from products_pim.models import ProductCategory as PimCategory, ProductSubcategory as PimSubcategory
            from django.utils.text import slugify
            pim_cat = PimCategory.objects.filter(name__iexact=instance.category.name).first()
            if pim_cat:
                slug = slugify(instance.name)
                pim_sub = PimSubcategory.objects.filter(category=pim_cat, name__iexact=instance.name).first()
                if not pim_sub:
                    PimSubcategory.objects.create(
                        category=pim_cat,
                        name=instance.name,
                        slug=slug,
                        display_order=0,
                    )
                else:
                    pim_sub.name = instance.name
                    pim_sub.save(update_fields=["name"])
        except Exception:
            pass


class ProductUnitOfMeasureMasterViewSet(AdminOnlyCatalogMasterViewSet):
    queryset = ProductUnitOfMeasureMaster.objects.all().order_by("code", "id")
    serializer_class = ProductUnitOfMeasureMasterSerializer

    def get_queryset(self):
        queryset = super().get_queryset()
        q = (self.request.query_params.get("q") or "").strip()
        if q:
            queryset = queryset.filter(
                Q(code__icontains=q) | Q(name__icontains=q) | Q(description__icontains=q)
            )
        return queryset


# =====================================================
# SUBSCRIPTION
# =====================================================

class SubscriptionAdminViewSet(AdminOnlyModelViewSet):
    queryset = (
        Subscription.objects.select_related(
            "branch",
            "customer",
            "product",
            "batch",
            "lucky_id",
            "partner",
            "rent_profile",
            "lease_profile",
        )
        .prefetch_related(
            "emis",
            "emis__payments",
            "emis__ledger_entries",
            "payments",
            "documents",
            "rent_lease_demands",
            "contract_items",
            "contract_items__product",
            get_subscription_delivery_prefetch(),
        )
        .all()
        .order_by("-created_at", "-id")
    )
    serializer_class = SubscriptionAdminSerializer
    pagination_class = AdminListPagination

    def get_serializer_class(self):
        if self.action == "cancel_subscription":
            return OperationalCancellationActionSerializer
        if self.action == "generate_rent_lease_ledger":
            from api.v1.serializers.subscription import RentLeaseGenerateScheduleSerializer
            return RentLeaseGenerateScheduleSerializer
        if self.action == "retrieve":
            return SubscriptionAdminDetailSerializer
        return SubscriptionAdminSerializer

    def _detail_subscription_needs_winner_repair(self, subscription) -> bool:
        evidence = get_subscription_winner_evidence(subscription)
        if not evidence["is_winner"]:
            return False

        winner_month_needs_sync = (
            evidence["winner_month"] is not None
            and subscription.winner_month != evidence["winner_month"]
        )
        waived_amount_needs_sync = (
            Decimal(str(subscription.waived_amount or MONEY_ZERO))
            != evidence["computed_waived_amount"]
        )

        return bool(
            evidence["needs_subscription_status_sync"]
            or evidence["needs_lucky_id_status_sync"]
            or winner_month_needs_sync
            or waived_amount_needs_sync
        )

    def retrieve(self, request, *args, **kwargs):
        instance = self.get_object()

        if self._detail_subscription_needs_winner_repair(instance):
            repair_result = sync_winner_state(
                subscription=instance,
                performed_by=request.user,
                source="admin_subscription_detail_repair",
                emit_audit=True,
                commit=True,
            )
            if repair_result.get("changed"):
                instance = get_object_or_404(
                    get_subscription_detail_queryset(),
                    pk=instance.pk,
                )

        serializer = self.get_serializer(instance)
        return Response(serializer.data)

    @action(detail=False, methods=["get"], url_path="rent-lease-receipts")
    def rent_lease_receipts(self, request):
        """Cross-contract rent/lease receipt register.

        Rent/lease collections and deposit receipts never become ReceiptDocument
        rows, so the billing receipt register lists them from here. Optional
        filters: ``subscription``, ``customer`` (ids). Capped at 200 rows.
        """
        from contracts.services.rent_lease_receipt_register_service import build_rent_lease_receipt_rows

        def _int_param(name: str):
            raw = (request.query_params.get(name) or "").strip()
            return int(raw) if raw.isdigit() else None

        subscription_id = _int_param("subscription")
        rows = build_rent_lease_receipt_rows(
            subscription_ids=[subscription_id] if subscription_id else None,
            customer_id=_int_param("customer"),
            limit=200,
        )
        return Response({"count": len(rows), "results": rows})

    @action(detail=True, methods=["post"], url_path="generate-rent-lease-ledger")
    def generate_rent_lease_ledger(self, request, pk=None):
        subscription = self.get_object()
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        from contracts.services.rent_lease_billing_service import rebase_rent_lease_schedule

        if subscription.plan_type not in ("RENT", "LEASE"):
            return Response({"detail": "Only Rent and Lease contracts support ledger generation."}, status=status.HTTP_400_BAD_REQUEST)

        start_date = serializer.validated_data["start_date"]
        deposit_due_date = serializer.validated_data.get("deposit_due_date")

        # Rebase rather than plain generate: regenerating alone keys new rows by
        # billing period and leaves the previous schedule in place, so changing
        # the start date used to produce two overlapping schedules.
        try:
            rebase_rent_lease_schedule(
                subscription=subscription,
                start_date=start_date,
                deposit_due_date=deposit_due_date,
                performed_by=request.user,
            )
        except DjangoValidationError as exc:
            detail = exc.message_dict if hasattr(exc, "message_dict") else {"detail": exc.messages}
            return Response(detail, status=status.HTTP_400_BAD_REQUEST)
        except Exception as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        refreshed = get_subscription_detail_queryset().get(pk=subscription.pk)
        return Response(
            {
                "updated": True,
                "subscription": SubscriptionAdminDetailSerializer(
                    refreshed,
                    context={"request": request},
                ).data,
            }
        )

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel_subscription(self, request, pk=None):
        subscription = self.get_object()
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        from contracts.services.operational_cancellation_service import cancel_subscription

        try:
            result = cancel_subscription(
                subscription_id=subscription.id,
                actor=request.user,
                reason=serializer.validated_data["reason"],
                internal_note=serializer.validated_data.get("internal_note", ""),
                force_after_activation=serializer.validated_data.get("force_after_activation", False),
            )
        except PermissionError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_403_FORBIDDEN)
        except (ValidationError, ValueError) as exc:
            return Response(
                {"detail": getattr(exc, "message_dict", None) or getattr(exc, "detail", None) or str(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )

        refreshed = get_subscription_detail_queryset().get(pk=subscription.pk)
        return Response(
            {
                "updated": True,
                "result": result,
                "subscription": SubscriptionAdminDetailSerializer(
                    refreshed,
                    context={"request": request},
                ).data,
            }
        )

    def get_queryset(self):
        if self.action == "retrieve":
            queryset = get_subscription_detail_queryset().order_by("-created_at", "-id")
        else:
            queryset = super().get_queryset()

        customer_param = (
            self.request.query_params.get("customer_id")
            or self.request.query_params.get("customer")
            or ""
        ).strip()

        product_param = (
            self.request.query_params.get("product_id")
            or self.request.query_params.get("product")
            or ""
        ).strip()

        batch_param = (
            self.request.query_params.get("batch_id")
            or self.request.query_params.get("batch")
            or ""
        ).strip()

        partner_param = (
            self.request.query_params.get("partner_id")
            or self.request.query_params.get("partner")
            or ""
        ).strip()
        from branch_control.services.branch_service import resolve_request_branch_id
        resolved_branch = resolve_request_branch_id(self.request)
        branch_param = str(resolved_branch) if resolved_branch else ""

        status_filter = (self.request.query_params.get("status") or "").strip()
        plan_type_filter = (self.request.query_params.get("plan_type") or "").strip()
        q = (self.request.query_params.get("q") or "").strip()

        if customer_param:
            if customer_param.isdigit():
                queryset = queryset.filter(customer_id=int(customer_param))
            else:
                queryset = queryset.none()

        if product_param:
            if product_param.isdigit():
                queryset = queryset.filter(product_id=int(product_param))
            else:
                queryset = queryset.none()

        if batch_param:
            if batch_param.isdigit():
                queryset = queryset.filter(batch_id=int(batch_param))
            else:
                queryset = queryset.none()

        if partner_param:
            if partner_param.isdigit():
                queryset = queryset.filter(partner_id=int(partner_param))
            else:
                queryset = queryset.none()

        if branch_param:
            if branch_param.isdigit():
                queryset = queryset.filter(branch_id=int(branch_param))
            else:
                queryset = queryset.none()

        if status_filter:
            queryset = queryset.filter(status=status_filter)

        if plan_type_filter:
            queryset = queryset.filter(plan_type=plan_type_filter)

        if q:
            search_filter = (
                Q(customer__name__icontains=q)
                | Q(customer__phone__icontains=q)
                | Q(product__name__icontains=q)
                | Q(product__product_code__icontains=q)
                | Q(batch__batch_code__icontains=q)
                | Q(contract_reference__icontains=q)
                | Q(partner__username__icontains=q)
            )

            if q.isdigit():
                numeric_value = int(q)
                search_filter = (
                    search_filter
                    | Q(id=numeric_value)
                    | Q(customer_id=numeric_value)
                    | Q(product_id=numeric_value)
                    | Q(batch_id=numeric_value)
                    | Q(lucky_id__lucky_number=numeric_value)
                )

            queryset = queryset.filter(search_filter).distinct()

        return queryset

    def create(self, request, *args, **kwargs):
        """
        Force writable admin serializer and return fresh serialized row.
        """
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        subscription = serializer.save()

        try:
            from subscriptions.services.operational_notification_service import (
                schedule_contract_signing_request_notification,
            )
            from api.v1.views.public_contract_sign import generate_contract_signing_token

            customer = getattr(subscription, "customer", None)
            product = getattr(subscription, "product", None)
            product_name = getattr(product, "name", "") or "Furniture"
            contract_ref = (
                getattr(subscription, "subscription_number", None)
                or getattr(subscription, "contract_reference", None)
                or f"SUB-{subscription.id}"
            )
            token = generate_contract_signing_token(subscription.id)

            schedule_contract_signing_request_notification(
                subscription_id=subscription.id,
                customer_user_id=getattr(customer, "user_id", None),
                contract_ref=contract_ref,
                plan_type=subscription.plan_type,
                product_name=product_name,
                signing_path=f"/sign-contract/{token}",
            )
        except Exception:
            pass

        output = self.get_serializer(subscription)
        headers = self.get_success_headers(output.data)
        return Response(output.data, status=status.HTTP_201_CREATED, headers=headers)

    def update(self, request, *args, **kwargs):
        instance = self.get_object()

        pre_activation = {
            SubscriptionStatus.DRAFT,
            SubscriptionStatus.REQUESTED,
            SubscriptionStatus.PENDING_APPROVAL,
            SubscriptionStatus.APPROVED,
        }
        if instance.status not in pre_activation or instance.terms_locked_at is not None:
            return Response(
                {
                    "detail": (
                        f"Contract is already activated (status '{instance.status}') and terms are locked. "
                        "Modifications to active contracts must be processed through Contract Amendments."
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        from contracts.services.contract_lifecycle_service import modify_pre_activation_contract
        try:
            subscription = modify_pre_activation_contract(
                subscription=instance,
                performed_by=request.user,
                data=request.data,
            )
        except DjangoValidationError as exc:
            detail = exc.message_dict if hasattr(exc, "message_dict") else {"detail": exc.messages if hasattr(exc, "messages") else str(exc)}
            return Response(detail, status=status.HTTP_400_BAD_REQUEST)

        refreshed = get_subscription_detail_queryset().get(pk=subscription.pk)
        return Response(SubscriptionAdminDetailSerializer(refreshed, context={"request": request}).data)

    def partial_update(self, request, *args, **kwargs):
        kwargs["partial"] = True
        return self.update(request, *args, **kwargs)

    @action(detail=False, methods=["get"], url_path="search")
    def search(self, request):
        queryset = self.get_queryset()[:20]
        serializer = self.get_serializer(queryset, many=True)
        return Response(
            {
                "count": len(serializer.data),
                "results": serializer.data,
            }
        )

    @action(detail=False, methods=["get"], url_path="kpis")
    def kpis(self, request):
        queryset = self.get_queryset()
        today = timezone.localdate()

        total = queryset.count()
        active = queryset.filter(status=SubscriptionStatus.ACTIVE).count()
        won = queryset.filter(winner_history_q()).distinct().count()
        completed = queryset.filter(status=SubscriptionStatus.COMPLETED).count()
        defaulted = queryset.filter(status=SubscriptionStatus.DEFAULTED).count()

        emi_count = queryset.filter(plan_type=PlanType.EMI).count()
        rent_count = queryset.filter(plan_type=PlanType.RENT).count()
        lease_count = queryset.filter(plan_type=PlanType.LEASE).count()

        aggregates = queryset.aggregate(
            total_contract_value=Sum("total_amount"),
            total_monthly_value=Sum("monthly_amount"),
            total_waived_value=Sum("waived_amount"),
        )
        total_contract_value = aggregates["total_contract_value"] or MONEY_ZERO
        # Ended contracts (closed, cancelled, returned, completed) are history:
        # the headline contract value / monthly demand show only the live book.
        from subscriptions.enums import PRE_ACTIVATION_SUBSCRIPTION_STATUSES
        ended_statuses = [
            SubscriptionStatus.CLOSED,
            SubscriptionStatus.CANCELLED,
            SubscriptionStatus.RETURNED,
            SubscriptionStatus.COMPLETED,
        ]
        non_live_statuses = ended_statuses + list(PRE_ACTIVATION_SUBSCRIPTION_STATUSES)
        live_queryset = queryset.exclude(status__in=non_live_statuses)
        live_aggregates = live_queryset.aggregate(
            value=Sum("total_amount"), monthly=Sum("monthly_amount")
        )
        live_count = live_queryset.count()
        total_waived_value = aggregates["total_waived_value"] or MONEY_ZERO

        pending_emis = Emi.objects.filter(
            subscription__in=live_queryset,
            status=EmiStatus.PENDING,
        )
        pending_emis_count = pending_emis.count()
        overdue_emis_count = pending_emis.filter(due_date__lt=today).count()

        today_collection = (
            Payment.objects.filter(
                subscription__in=queryset,
                payment_date=today,
            )
            .exclude(allocation_metadata__reversal__is_reversed=True)
            .aggregate(total=Sum("amount"))["total"]
            or MONEY_ZERO
        )

        ledger_payments = (
            FinancialLedger.objects.filter(
                emi__subscription__in=queryset,
                entry_type=LedgerEntryType.EMI_PAYMENT,
            ).aggregate(total=Sum("amount"))["total"]
            or MONEY_ZERO
        )
        ledger_reversals = (
            FinancialLedger.objects.filter(
                emi__subscription__in=queryset,
                entry_type=LedgerEntryType.PAYMENT_REVERSAL,
            ).aggregate(total=Sum("amount"))["total"]
            or MONEY_ZERO
        )

        from payments.models import RentLeaseBillingDemand
        from subscriptions.services.subscription_financial_service import CLOSED_RENT_LEASE_STATUSES

        # Rent/lease is owed per contract the same way the detail page reads it:
        # open contracts owe contract value − rent collected; returned, closed or
        # cancelled ones owe only billed rent still unpaid (unused months are
        # cancelled). Counting closed contracts at full value showed a returned
        # contract as ₹14,000 to collect.
        rent_lease_plans = [PlanType.RENT, PlanType.LEASE]
        exclude_from_outstanding = list(CLOSED_RENT_LEASE_STATUSES | PRE_ACTIVATION_SUBSCRIPTION_STATUSES)
        emi_side = queryset.exclude(plan_type__in=rent_lease_plans).exclude(
            status__in=exclude_from_outstanding
        ).aggregate(
            value=Sum("total_amount"), waived=Sum("waived_amount")
        )
        emi_outstanding = max(
            (emi_side["value"] or MONEY_ZERO)
            - ledger_payments
            + ledger_reversals
            - (emi_side["waived"] or MONEY_ZERO),
            MONEY_ZERO,
        )
        open_rent_lease = queryset.filter(plan_type__in=rent_lease_plans).exclude(
            status__in=exclude_from_outstanding
        )
        open_side = open_rent_lease.aggregate(value=Sum("total_amount"), waived=Sum("waived_amount"))
        open_collected = (
            RentLeaseBillingDemand.objects.filter(subscription__in=open_rent_lease)
            .exclude(demand_type="SECURITY_DEPOSIT")
            .exclude(status="CANCELLED")
            .aggregate(total=Sum("collected_amount"))["total"]
            or MONEY_ZERO
        )
        open_outstanding = max(
            (open_side["value"] or MONEY_ZERO) - open_collected - (open_side["waived"] or MONEY_ZERO),
            MONEY_ZERO,
        )
        closed_unpaid = (
            RentLeaseBillingDemand.objects.filter(
                subscription__in=queryset.filter(
                    plan_type__in=rent_lease_plans, status__in=CLOSED_RENT_LEASE_STATUSES
                ),
                status__in=["PENDING", "OVERDUE", "PARTIAL", "DRY_RUN"],
            )
            .exclude(demand_type="SECURITY_DEPOSIT")
            .aggregate(total=Sum(F("amount") - F("collected_amount")))["total"]
            or MONEY_ZERO
        )
        total_outstanding = emi_outstanding + open_outstanding + max(closed_unpaid, MONEY_ZERO)

        reconciliation_attention = build_reconciliation_attention_payload(queryset)

        return Response(
            {
                "total_subscriptions": total,
                "active_subscriptions": active,
                "won_subscriptions": won,
                "completed_subscriptions": completed,
                "defaulted_subscriptions": defaulted,
                "emi_count": emi_count,
                "rent_count": rent_count,
                "lease_count": lease_count,
                "total_contract_value": str(
                    aggregates["total_contract_value"] or MONEY_ZERO
                ),
                "total_monthly_value": str(
                    aggregates["total_monthly_value"] or MONEY_ZERO
                ),
                "total_waived_value": str(
                    total_waived_value
                ),
                "live_count": live_count,
                "ended_count": total - live_count,
                "live_contract_value": str(live_aggregates["value"] or MONEY_ZERO),
                "live_monthly_value": str(live_aggregates["monthly"] or MONEY_ZERO),
                "ended_contract_value": str(
                    total_contract_value - (live_aggregates["value"] or MONEY_ZERO)
                ),
                "pending_emis": pending_emis_count,
                "overdue_emis": overdue_emis_count,
                "today_collection": str(today_collection),
                "total_outstanding": str(total_outstanding),
                "reconciliation_attention_count": reconciliation_attention["flagged_count"],
            }
        )

    @action(detail=False, methods=["get"], url_path="batch-breakdown")
    def batch_breakdown(self, request):
        """Per-batch rollup for the current filtered register.

        Honors every list filter (plan_type, status, partner, product, q, ...).
        For each batch that has at least one matching subscription it returns
        the subscriber count, contract value, monthly demand, waived amount and
        the derived outstanding (contract - collected + reversals - waived).
        Rows without a batch (typical for Rent / Lease) are grouped under a
        single null batch entry so the totals still reconcile.
        """
        queryset = self.get_queryset()
        from subscriptions.enums import PRE_ACTIVATION_SUBSCRIPTION_STATUSES
        from subscriptions.services.subscription_financial_service import CLOSED_RENT_LEASE_STATUSES
        from payments.models import RentLeaseBillingDemand

        live_for_batch = queryset.exclude(status__in=PRE_ACTIVATION_SUBSCRIPTION_STATUSES)

        # Base per-batch aggregates straight off the subscription register.
        batch_rows = (
            live_for_batch.values("batch_id", "batch__batch_code")
            .annotate(
                subscriber_count=Count("id", distinct=True),
                contract_value=Coalesce(
                    Sum("total_amount"), Value(MONEY_ZERO, output_field=DecimalField())
                ),
                monthly_value=Coalesce(
                    Sum("monthly_amount"), Value(MONEY_ZERO, output_field=DecimalField())
                ),
                waived_value=Coalesce(
                    Sum("waived_amount"), Value(MONEY_ZERO, output_field=DecimalField())
                ),
            )
            .order_by("-subscriber_count", "batch__batch_code")
        )

        # Collected / reversed per batch, derived from the financial ledger so
        # the outstanding figure matches the register-wide KPI arithmetic.
        payments_by_batch = {
            row["emi__subscription__batch_id"]: row["total"]
            for row in FinancialLedger.objects.filter(
                emi__subscription__in=live_for_batch,
                entry_type=LedgerEntryType.EMI_PAYMENT,
            )
            .values("emi__subscription__batch_id")
            .annotate(total=Sum("amount"))
        }
        reversals_by_batch = {
            row["emi__subscription__batch_id"]: row["total"]
            for row in FinancialLedger.objects.filter(
                emi__subscription__in=live_for_batch,
                entry_type=LedgerEntryType.PAYMENT_REVERSAL,
            )
            .values("emi__subscription__batch_id")
            .annotate(total=Sum("amount"))
        }

        results = []
        for row in batch_rows:
            batch_id = row["batch_id"]
            contract_value = row["contract_value"] or MONEY_ZERO
            waived_value = row["waived_value"] or MONEY_ZERO
            if batch_id is None:
                rent_lease_active = live_for_batch.filter(batch_id__isnull=True).exclude(
                    status__in=CLOSED_RENT_LEASE_STATUSES
                )
                collected = (
                    RentLeaseBillingDemand.objects.filter(subscription__in=rent_lease_active)
                    .exclude(demand_type="SECURITY_DEPOSIT")
                    .exclude(status="CANCELLED")
                    .aggregate(total=Sum("collected_amount"))["total"]
                    or MONEY_ZERO
                )
                reversed_amount = MONEY_ZERO
            else:
                collected = payments_by_batch.get(batch_id) or MONEY_ZERO
                reversed_amount = reversals_by_batch.get(batch_id) or MONEY_ZERO

            outstanding = contract_value - collected + reversed_amount - waived_value
            if outstanding < MONEY_ZERO:
                outstanding = MONEY_ZERO

            results.append(
                {
                    "batch_id": batch_id,
                    "batch_code": row["batch__batch_code"],
                    "subscriber_count": row["subscriber_count"],
                    "contract_value": str(contract_value),
                    "monthly_value": str(row["monthly_value"] or MONEY_ZERO),
                    "collected_value": str(collected),
                    "waived_value": str(waived_value),
                    "outstanding_value": str(outstanding),
                }
            )

        return Response(
            {
                "count": len(results),
                "batch_count": sum(1 for r in results if r["batch_id"] is not None),
                "results": results,
            }
        )

    @action(detail=False, methods=["get"], url_path="reconciliation-attention")
    def reconciliation_attention(self, request):
        queryset = self.get_queryset()
        return Response(build_reconciliation_attention_payload(queryset))

    @action(detail=True, methods=["get"], url_path="document-readiness")
    def document_readiness(self, request, pk=None):
        """Document Vault checklist for a subscription (P3A, read-only).

        Returns the required-document checklist with per-document vault status
        (MISSING / PRESENT / VERIFIED / REJECTED / EXPIRED / NOT_REQUIRED),
        expiry, signed_status, access_level, and overall ready + blocker_codes.
        """
        from contracts.services.document_vault_service import build_required_document_checklist

        subscription = self.get_object()
        include_handover = str(
            request.query_params.get("include_handover", "")
        ).strip().lower() in {"1", "true", "yes"}
        result = build_required_document_checklist(subscription, include_handover=include_handover)
        return Response(result, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"], url_path="timeline")
    def timeline(self, request, pk=None):
        subscription = self.get_object()

        subscription_items = AuditLog.objects.select_related("performed_by").filter(
            model_name="Subscription",
            object_id=subscription.id,
        )

        emi_items = AuditLog.objects.select_related("performed_by").filter(
            model_name="Emi",
            object_id__in=subscription.emis.values_list("id", flat=True),
        )

        items = (subscription_items | emi_items).order_by("-created_at")

        return Response(
            {
                "count": items.count(),
                "results": _serialize_audit_queryset(items),
            }
        )

    @action(detail=True, methods=["get", "post"], url_path="documents", parser_classes=[MultiPartParser, FormParser, JSONParser])
    def documents(self, request, pk=None):
        subscription = self.get_object()

        def _file_url(file_field):
            if not file_field:
                return None
            try:
                url = file_field.url
            except Exception:
                return None
            return request.build_absolute_uri(url)

        if request.method == "GET":
            docs = (
                SubscriptionDocument.objects.filter(subscription=subscription)
                .select_related("uploaded_by")
                .order_by("-created_at", "-id")
            )
            return Response(
                {
                    "count": docs.count(),
                    "results": [
                        {
                            "id": doc.id,
                            "document_type": doc.document_type,
                            "verification_status": doc.verification_status,
                            "notes": doc.notes,
                            "file_url": _file_url(doc.file),
                            "uploaded_by_username": getattr(getattr(doc, "uploaded_by", None), "username", None),
                            "created_at": doc.created_at,
                            "updated_at": doc.updated_at,
                        }
                        for doc in docs
                    ],
                }
            )

        serializer = SubscriptionDocumentUploadSerializer(
            data=request.data,
            context={"subscription": subscription},
        )
        serializer.is_valid(raise_exception=True)

        uploaded_file = serializer.validated_data["file"]
        doc_type = serializer.validated_data["document_type"]
        try:
            validate_upload(
                uploaded_file,
                allowed_kinds=(
                    IMAGE_KINDS
                    if doc_type in ("CUSTOMER_PHOTO", "CUSTOMER_SIGNATURE")
                    else IMAGE_PDF_KINDS
                ),
                max_bytes=5 * 1024 * 1024,
                label=doc_type.replace("_", " ").lower(),
            )
        except UploadValidationError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        doc = SubscriptionDocument.objects.create(
            subscription=subscription,
            document_type=doc_type,
            file=uploaded_file,
            notes=(serializer.validated_data.get("notes") or ""),
            verification_status=serializer.validated_data.get("verification_status"),
            uploaded_by=request.user,
        )

        log_audit(
            action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
            instance=doc,
            performed_by=request.user,
            metadata={
                "event": "CONTRACT_DOCUMENT_UPLOADED",
                "subscription_id": subscription.id,
                "plan_type": subscription.plan_type,
                "document_type": doc.document_type,
            },
        )
        
        if doc.document_type in ("CUSTOMER_PHOTO", "CUSTOMER_SIGNATURE") and subscription.customer:
            try:
                from crm.services.party_service import sync_subscription_media_to_customer

                sync_subscription_media_to_customer(
                    subscription=subscription,
                    doc=doc,
                    performed_by=request.user,
                )
            except Exception:
                pass

        if doc.document_type == "CUSTOMER_KYC_ID" and subscription.customer:
            customer = subscription.customer
            from subscriptions.models import CustomerKycDocument, CustomerKycDocumentType

            category = request.data.get("category", "ID_PROOF")
            if category not in ["ID_PROOF", "ADDRESS_PROOF", "CUSTOMER_PHOTO"]:
                category = "ID_PROOF"
            kyc_doc_type = (request.data.get("kyc_document_type") or "").strip().upper()
            if kyc_doc_type not in set(CustomerKycDocumentType.values):
                kyc_doc_type = CustomerKycDocumentType.OTHER
            doc_ref = (request.data.get("document_no") or request.data.get("document_reference") or "").strip()
            kyc_notes = (f"ID No: {doc_ref}" if doc_ref else doc.notes or "").strip()

            CustomerKycDocument.objects.create(
                customer=customer,
                document_type=kyc_doc_type,
                category=category,
                file=doc.file,
                notes=kyc_notes,
                status="PENDING",
                uploaded_by=request.user,
            )

        return Response(
            {
                "id": doc.id,
                "document_type": doc.document_type,
                "verification_status": doc.verification_status,
                "notes": doc.notes,
                "file_url": _file_url(doc.file),
                "uploaded_by_username": request.user.username,
                "created_at": doc.created_at,
                "updated_at": doc.updated_at,
            },
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=["post"], url_path=r"documents/(?P<document_id>\d+)/verify")
    def verify_document(self, request, pk=None, document_id=None):
        subscription = self.get_object()
        from subscriptions.models import SubscriptionDocument
        from contracts.services.document_vault_service import verify_document as svc_verify

        doc = get_object_or_404(SubscriptionDocument, pk=document_id, subscription=subscription)
        notes = request.data.get("notes", "").strip()
        svc_verify(doc, verified_by=request.user, notes=notes)
        return Response({"detail": "Document verified successfully."})

    @action(detail=True, methods=["post"], url_path=r"documents/(?P<document_id>\d+)/reject")
    def reject_document(self, request, pk=None, document_id=None):
        subscription = self.get_object()
        from subscriptions.models import SubscriptionDocument
        from contracts.services.document_vault_service import reject_document as svc_reject

        doc = get_object_or_404(SubscriptionDocument, pk=document_id, subscription=subscription)
        reason = request.data.get("reason", "").strip()
        if not reason:
            return Response(
                {"reason": ["Reason is required when rejecting a document."]},
                status=status.HTTP_400_BAD_REQUEST
            )
        svc_reject(doc, rejected_by=request.user, reason=reason)
        return Response({"detail": "Document rejected successfully."})

    @action(detail=True, methods=["post"], url_path="return-assessment")
    def return_assessment(self, request, pk=None):
        subscription = self.get_object()
        serializer = ContractReturnAssessmentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        from contracts.services.rent_lease_contract_service import assess_return_and_calculate_refund

        result = assess_return_and_calculate_refund(
            subscription=subscription,
            return_condition_status=serializer.validated_data["return_condition_status"],
            deduction_amount=serializer.validated_data["deduction_amount"],
            notes=(serializer.validated_data.get("notes") or ""),
            performed_by=request.user,
        )

        refreshed = get_subscription_detail_queryset().get(pk=subscription.pk)
        payload = SubscriptionAdminDetailSerializer(
            refreshed, context={"request": request}
        ).data
        payload["return_assessment"] = result
        return Response(payload)

    @action(detail=True, methods=["get", "post"], url_path="signing-link")
    def signing_link(self, request, pk=None):
        subscription = self.get_object()
        from api.v1.views.public_contract_sign import generate_contract_signing_token
        from subscriptions.enums import SubscriptionDocumentType

        token = generate_contract_signing_token(subscription.id)
        customer = getattr(subscription, "customer", None)
        product = getattr(subscription, "product", None)

        contract_ref = (
            getattr(subscription, "subscription_number", None)
            or getattr(subscription, "contract_reference", None)
            or f"SUB-{subscription.id}"
        )

        existing_sig = (
            subscription.documents.filter(document_type=SubscriptionDocumentType.CUSTOMER_SIGNATURE)
            .order_by("-id")
            .first()
        )

        relative_url = f"/sign-contract/{token}"
        full_signing_url = request.build_absolute_uri(relative_url)

        items_summary = []
        if hasattr(subscription, "contract_items") and subscription.contract_items.exclude(status="CLOSED").exists():
            for itm in subscription.contract_items.exclude(status="CLOSED").select_related("product").all():
                pname = getattr(itm.product, "name", "Furniture Item")
                items_summary.append({
                    "id": itm.id,
                    "product_id": itm.product_id,
                    "name": pname,
                    "product_code": getattr(itm.product, "product_code", ""),
                    "quantity": itm.quantity,
                    "unit_base_price": str(itm.unit_base_price),
                    "total_base_price": str(itm.total_base_price),
                    "monthly_amount": str(itm.monthly_amount),
                    "monthly_yield_percent": str(itm.monthly_yield_percent),
                    "security_deposit_amount": str(itm.security_deposit_amount),
                    "security_deposit_percent": str(getattr(itm, "security_deposit_percent", "20.00")),
                })
        elif subscription.product_snapshot and isinstance(subscription.product_snapshot, dict):
            snap_items = subscription.product_snapshot.get("items")
            if isinstance(snap_items, list) and snap_items:
                for idx, sitm in enumerate(snap_items, 1):
                    items_summary.append({
                        "id": sitm.get("product_id") or idx,
                        "product_id": sitm.get("product_id"),
                        "name": sitm.get("product_name") or "Furniture Item",
                        "product_code": sitm.get("product_code", ""),
                        "quantity": sitm.get("quantity", 1),
                        "unit_base_price": str(sitm.get("unit_base_price", "0.00")),
                        "total_base_price": str(sitm.get("total_base_price", "0.00")),
                        "monthly_amount": str(sitm.get("monthly_amount", "0.00")),
                        "monthly_yield_percent": str(sitm.get("monthly_yield_percent", "")),
                        "security_deposit_amount": str(sitm.get("security_deposit_amount", "0.00")),
                        "security_deposit_percent": str(sitm.get("security_deposit_percent", "20.00")),
                    })

        product_name = ""
        if len(items_summary) > 1:
            product_name = f"{items_summary[0]['name']} + {len(items_summary) - 1} more ({len(items_summary)} items)"
        elif len(items_summary) == 1:
            product_name = items_summary[0]["name"]
        elif product:
            product_name = getattr(product, "name", "")
        elif subscription.product_snapshot:
            product_name = subscription.product_snapshot.get("name", "Furniture Package")

        from contracts.services.contract_activation_readiness_service import (
            get_subscription_deposit_summary,
        )
        dep_summary = get_subscription_deposit_summary(subscription)

        if not existing_sig:
            try:
                from subscriptions.services.operational_notification_service import (
                    schedule_contract_signing_request_notification,
                )
                schedule_contract_signing_request_notification(
                    subscription_id=subscription.id,
                    customer_user_id=getattr(customer, "user_id", None),
                    contract_ref=contract_ref,
                    plan_type=subscription.plan_type,
                    product_name=product_name or "Furniture",
                    signing_path=relative_url,
                )
            except Exception:
                pass

        support_phone = ""
        try:
            from api.v1.views.public_contract_sign import get_official_support_phone
            support_phone = get_official_support_phone()
        except Exception:
            pass

        return Response({
            "success": True,
            "subscription_id": subscription.id,
            "token": token,
            "signing_path": relative_url,
            "signing_url": full_signing_url,
            "support_phone": support_phone,
            "customer_name": getattr(customer, "name", "Customer"),
            "customer_phone": getattr(customer, "phone", "") or "",
            "customer_email": getattr(customer, "email", "") or "",
            "contract_ref": contract_ref,
            "plan_type": subscription.plan_type,
            "product_name": product_name or "Subidha Furniture",
            "items": items_summary,
            "total_amount": str(subscription.total_amount),
            "monthly_amount": str(subscription.monthly_amount),
            "security_deposit_amount": dep_summary["security_deposit_amount"],
            "security_deposit_paid": dep_summary["security_deposit_paid"],
            "security_deposit_pending": dep_summary["security_deposit_pending"],
            "refundable_security_deposit": dep_summary["refundable_security_deposit"],
            "deposit_status": dep_summary["deposit_status"],
            "has_signature": bool(existing_sig),
            "signed_at": existing_sig.created_at.isoformat() if existing_sig else None,
            "signature_url": request.build_absolute_uri(existing_sig.file.url) if (existing_sig and existing_sig.file) else None,
        })


# =====================================================
# P3B — RENTAL ASSET (read-only admin)
# =====================================================

class RentalAssetAdminViewSet(viewsets.ReadOnlyModelViewSet):
    """Admin view for RentalAsset lifecycle tracking.

    Reads plus the lifecycle mutations the rent/lease workspace needs:
    register an asset from a product/inventory item, reserve it for a contract,
    hand it over, and take it back. Every mutation delegates to
    rental_asset_lifecycle_service so the state-machine rules and audit trail
    stay in one place.
    """

    permission_classes = [permissions.IsAuthenticated, IsAdmin]
    http_method_names = ["get", "post", "head", "options"]

    def create(self, request, *args, **kwargs):
        """Register a rental asset, optionally straight from an inventory item."""
        from django.core.exceptions import ValidationError as _ValidationError
        from inventory.models import InventoryItem, StockLocation
        from products_core.models import Product
        from deliveries.services.rental_asset_lifecycle_service import (
            create_rental_asset_from_inventory,
            generate_next_rental_asset_code,
        )

        data = request.data
        inventory_item = None
        product = None
        if data.get("inventory_item"):
            inventory_item = get_object_or_404(
                InventoryItem.objects.select_related("product"),
                pk=data.get("inventory_item"),
            )
            product = inventory_item.product
        if data.get("product"):
            product = get_object_or_404(Product, pk=data.get("product"))
        if product is None:
            return Response(
                {"detail": "Provide either an inventory_item or a product."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        asset_code = str(data.get("asset_code") or "").strip()
        if not asset_code:
            asset_code = generate_next_rental_asset_code(product)

        location = None
        if data.get("current_location"):
            location = get_object_or_404(StockLocation, pk=data.get("current_location"))
        elif inventory_item is not None:
            location = inventory_item.default_stock_location

        try:
            asset = create_rental_asset_from_inventory(
                product=product,
                asset_code=asset_code,
                inventory_item=inventory_item,
                serial_no=str(data.get("serial_no") or "").strip(),
                purchase_cost=Decimal(str(data.get("purchase_cost") or "0")),
                current_location=location,
                performed_by=request.user,
            )
        except _ValidationError as exc:
            detail = exc.message_dict if hasattr(exc, "message_dict") else {"detail": exc.messages}
            return Response(detail, status=status.HTTP_400_BAD_REQUEST)

        return Response(self._serialize_asset(asset), status=status.HTTP_201_CREATED)

    @action(detail=False, methods=["get"], url_path="next-code")
    def next_code(self, request):
        """Generate a recommended next sequential asset code for a product."""
        from products_core.models import Product
        from deliveries.services.rental_asset_lifecycle_service import (
            generate_next_rental_asset_code,
        )

        product_id = request.query_params.get("product")
        product = None
        if product_id:
            product = Product.objects.filter(pk=product_id).first()

        code = generate_next_rental_asset_code(product=product)
        return Response({
            "suggested_asset_code": code,
            "product_id": product.pk if product else None,
            "product_name": product.name if product else None,
        })

    def _lifecycle_action(self, request, pk, handler, *, needs_subscription: bool):
        from django.core.exceptions import ValidationError as _ValidationError
        from subscriptions.models import RentalAsset

        asset = get_object_or_404(RentalAsset, pk=pk)
        kwargs = {}
        if needs_subscription:
            subscription_id = request.data.get("subscription")
            if not subscription_id:
                return Response(
                    {"subscription": "Subscription id is required."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            kwargs["subscription"] = get_object_or_404(Subscription, pk=subscription_id)
        try:
            asset = handler(asset, performed_by=request.user, **kwargs)
        except _ValidationError as exc:
            detail = exc.message_dict if hasattr(exc, "message_dict") else {"detail": exc.messages}
            return Response(detail, status=status.HTTP_400_BAD_REQUEST)
        refreshed = get_object_or_404(self.get_queryset(), pk=asset.pk)
        return Response(self._serialize_asset(refreshed))

    @action(detail=True, methods=["post"], url_path="reserve")
    def reserve(self, request, pk=None):
        """Link an AVAILABLE asset to a RENT/LEASE contract."""
        from deliveries.services.rental_asset_lifecycle_service import (
            reserve_asset_for_subscription,
        )

        return self._lifecycle_action(
            request, pk, reserve_asset_for_subscription, needs_subscription=True
        )

    @action(detail=True, methods=["post"], url_path="handover")
    def handover(self, request, pk=None):
        from deliveries.services.rental_asset_lifecycle_service import mark_asset_handed_over

        return self._lifecycle_action(
            request, pk, mark_asset_handed_over, needs_subscription=True
        )

    @action(detail=True, methods=["post"], url_path="return")
    def return_asset(self, request, pk=None):
        from deliveries.services.rental_asset_lifecycle_service import mark_asset_returned

        return self._lifecycle_action(
            request, pk, mark_asset_returned, needs_subscription=False
        )

    @action(detail=True, methods=["post"], url_path="release")
    def release(self, request, pk=None):
        """Put a RETURNED / UNDER_REPAIR unit back in the rental pool."""
        from deliveries.services.return_inspection_service import release_returned_asset

        return self._lifecycle_action(
            request, pk, release_returned_asset, needs_subscription=False
        )

    def get_queryset(self):
        from subscriptions.models import RentalAsset
        qs = (
            RentalAsset.objects.all()
            .select_related(
                "product",
                "inventory_item",
                "current_customer",
                "current_subscription",
                "current_location",
                "created_by",
            )
            .order_by("asset_code")
        )
        status_filter = self.request.query_params.get("status")
        if status_filter:
            qs = qs.filter(status=status_filter.upper())
        product_id = self.request.query_params.get("product")
        if product_id:
            qs = qs.filter(product_id=product_id)
        customer_id = self.request.query_params.get("customer")
        if customer_id:
            qs = qs.filter(current_customer_id=customer_id)
        returned_from = str(self.request.query_params.get("returned_from_subscription") or "")
        if returned_from:
            from deliveries.services.return_inspection_service import (
                returned_asset_id_for_subscription,
            )

            asset_id = (
                returned_asset_id_for_subscription(int(returned_from))
                if returned_from.isdigit()
                else None
            )
            qs = qs.filter(pk=asset_id) if asset_id else qs.none()
        return qs

    def list(self, request, *args, **kwargs):
        qs = self.filter_queryset(self.get_queryset())
        page = self.paginate_queryset(qs)
        if page is not None:
            data = [self._serialize_asset(asset) for asset in page]
            return self.get_paginated_response(data)
        data = [self._serialize_asset(asset) for asset in qs]
        return Response({"count": len(data), "results": data})

    def retrieve(self, request, pk=None):
        from subscriptions.models import RentalAsset
        asset = get_object_or_404(self.get_queryset(), pk=pk)
        return Response(self._serialize_asset(asset, include_snapshots=True))

    @action(detail=False, methods=["get"], url_path="subscription-readiness/(?P<subscription_pk>[0-9]+)")
    def subscription_readiness(self, request, subscription_pk=None):
        """Asset condition readiness for a specific subscription (P3B integration)."""
        from subscriptions.models import AssetConditionSnapshotStage, RentalAsset
        from contracts.services.contract_activation_readiness_service import (
            evaluate_contract_activation_readiness,
        )
        subscription = get_object_or_404(Subscription, pk=subscription_pk)
        has_handover_snapshot = subscription.asset_condition_snapshots.filter(
            stage=AssetConditionSnapshotStage.BEFORE_HANDOVER
        ).exists()
        rental_assets = [
            {
                "id": a["id"],
                "asset_code": a["asset_code"],
                "status": a["status"],
                "condition_grade": a["condition_grade"],
                "product_id": a["product_id"],
                "product_name": a["product__name"],
                "product_code": a["product__product_code"],
            }
            for a in RentalAsset.objects.filter(current_subscription=subscription).values(
                "id",
                "asset_code",
                "status",
                "condition_grade",
                "product_id",
                "product__name",
                "product__product_code",
            )
        ]
        readiness = evaluate_contract_activation_readiness(subscription)
        return Response({
            "subscription_id": subscription.pk,
            "plan_type": subscription.plan_type,
            "has_before_handover_snapshot": has_handover_snapshot,
            "linked_assets": list(rental_assets),
            "activation_readiness": {
                "can_reach_active_or_handover": readiness["can_reach_active_or_handover"],
                "blocker_codes": readiness["blocker_codes"],
                "missing_documents": readiness["missing_documents"],
            },
        })

    @staticmethod
    def _serialize_asset(asset, *, include_snapshots: bool = False) -> dict:
        from subscriptions.models import AssetConditionSnapshot
        row = {
            "id": asset.pk,
            "asset_code": asset.asset_code,
            "serial_no": asset.serial_no,
            "status": asset.status,
            "condition_grade": asset.condition_grade,
            "purchase_cost": str(asset.purchase_cost),
            "last_inspection_date": asset.last_inspection_date,
            "product_id": asset.product_id,
            "product_name": asset.product.name if asset.product_id else None,
            "inventory_item_id": asset.inventory_item_id,
            "current_customer_id": asset.current_customer_id,
            "current_customer_name": (
                asset.current_customer.name if asset.current_customer_id else None
            ),
            "current_subscription_id": asset.current_subscription_id,
            "current_subscription_number": (
                asset.current_subscription.subscription_number
                if asset.current_subscription_id
                else None
            ),
            "current_location_id": asset.current_location_id,
            "current_location_code": (
                asset.current_location.code if asset.current_location_id else None
            ),
            "metadata": asset.metadata,
            "created_at": asset.created_at,
        }
        if include_snapshots:
            snapshots = AssetConditionSnapshot.objects.filter(
                asset=asset
            ).order_by("-assessed_at").values(
                "id", "stage", "condition_grade", "condition_score",
                "notes", "assessed_at", "assessed_by_id",
            )
            row["condition_snapshots"] = list(snapshots)
        return row
