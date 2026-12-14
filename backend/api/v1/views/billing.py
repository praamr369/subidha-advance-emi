import hashlib
import json
import logging
from decimal import Decimal

from django.core.exceptions import ObjectDoesNotExist, ValidationError as DjangoValidationError
from django.db import DataError, IntegrityError, transaction
from django.http import Http404, HttpResponse
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import APIException, NotFound, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

logger = logging.getLogger(__name__)

from branch_control.services.branch_service import resolve_request_branch_id
from billing.models import (
    B2BVendorSale,
    B2BVendorSaleStatus,
    BillingCreditNote,
    BillingDebitNote,
    BillingDocumentStatus,
    BillingInstallmentMirror,
    BillingInvoice,
    BillingProfile,
    BillingSyncEvent,
    DirectSale,
    ReceiptDocument,
)
from accounting.services.books_service import build_cash_book, build_daily_billing_book
from accounting.services.finance_account_readiness import FinanceAccountPostingReadinessError
from billing.services.direct_sale_finalize_response import build_finalize_invoice_api_response
from billing.services.billing_service import (
    approve_billing_credit_note,
    approve_billing_debit_note,
    approve_billing_invoice,
    confirm_direct_sale,
    finalize_direct_sale_invoice,
    generate_emi_payment_receipt,
    mark_direct_sale_delivered,
    post_billing_credit_note,
    post_billing_debit_note,
    post_billing_invoice,
    void_receipt_document,
)
from accounts.capabilities import require_capability
from billing.services.direct_sale_collection_service import collect_direct_sale_payment
from billing.services.post_delivery_addon_service import add_post_delivery_item_to_sale
from billing.services.invoice_delivery_service import (
    InvoiceDeliveryBlocked,
    confirm_delivery_for_invoice,
    create_delivery_from_invoice,
    get_invoice_delivery_readiness,
)
from contracts.services.operational_cancellation_service import (
    cancel_billing_invoice,
    cancel_direct_sale,
)
from billing.services.billing_sync_service import (
    sync_payment_into_billing,
    sync_subscription_billing_profile,
)
from contracts.services.document_pdf_service import (
    render_credit_note_pdf,
    render_debit_note_pdf,
    render_direct_sale_invoice_pdf,
)
from contracts.services.document_numbering_service import get_document_numbering_state
from api.v1.permissions import IsAdmin
from api.v1.serializers.accounting_phase3 import AccountingBookQuerySerializer
from api.v1.serializers.billing import (
    AssessOutstandingPenaltySerializer,
    B2BQuickStockInSerializer,
    B2BVendorSaleCancelSerializer,
    B2BVendorSalePaymentCreateSerializer,
    B2BVendorSalePaymentSerializer,
    B2BVendorSaleSerializer,
    BillingInstallmentMirrorSerializer,
    BillingCreditNoteSerializer,
    BillingDebitNoteSerializer,
    BillingInvoiceSerializer,
    BillingProfileSerializer,
    BillingProfileSyncSerializer,
    BillingSyncEventSerializer,
    DirectSaleCollectionSerializer,
    DirectSaleConfirmSerializer,
    DirectSaleDeliveredSerializer,
    DirectSaleSerializer,
    EmiPaymentReceiptGenerateSerializer,
    EmptyBillingActionSerializer,
    OutstandingSchedulePenaltySerializer,
    PostDeliveryItemAddSerializer,
    ReceiptDocumentSerializer,
    ReceiptVoidSerializer,
    TriggerOutstandingReminderSerializer,
)
from api.v1.serializers.reminders import PaymentReminderSerializer
from api.v1.serializers.operational_cancellation import OperationalCancellationActionSerializer


def _raise_direct_sale_finalize_blocked(message: str) -> None:
    m = (message or "").lower()
    hints: list[str] = []
    if any(x in m for x in ("number", "series", "document", "invoice numbering")):
        hints.append("OPEN_DOCUMENT_NUMBERING_SETTINGS")
    if "line" in m or "product" in m:
        hints.append("EDIT_DIRECT_SALE_LINES")
    if "customer" in m or "snapshot" in m or "gst" in m or "place of supply" in m:
        hints.append("EDIT_DIRECT_SALE_OR_CUSTOMER")
    if "finance_account" in m or "chart" in m or "ledger" in m or "journal" in m:
        hints.append("OPEN_ACCOUNTING_SETUP")
    if not hints:
        hints.append("REVIEW_ERROR_DETAIL")
    raise ValidationError(
        {
            "code": "DIRECT_SALE_FINALIZE_BLOCKED",
            "detail": message,
            "blocking_reasons": [message],
            "next_actions": hints,
        }
    )


class AdminBillingModelViewSet(viewsets.ModelViewSet):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]
    http_method_names = ["get", "post", "patch", "head", "options"]


class AdminBillingReadOnlyViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]


class DirectSaleViewSet(AdminBillingModelViewSet):
    queryset = DirectSale.objects.select_related(
        "customer",
        "doc_series",
        "finance_account",
        "confirmed_by",
    ).prefetch_related("lines", "billing_invoices")
    serializer_class = DirectSaleSerializer
    search_fields = ["sale_no", "customer_name_snapshot", "customer_phone_snapshot", "delivery_reference"]
    ordering_fields = ["sale_date", "created_at", "sale_no"]
    ordering = ["-sale_date", "-created_at", "-id"]

    def _idempotency_key(self, request):
        key = (
            request.headers.get("Idempotency-Key")
            or request.headers.get("X-Idempotency-Key")
            or ""
        ).strip()
        return key

    def _request_payload_hash(self, request):
        payload = json.dumps(request.data, sort_keys=True, default=str, separators=(",", ":"))
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()

    def _idempotent_response(self, sale):
        payload = DirectSaleSerializer(sale, context=self.get_serializer_context())
        return Response(payload.data, status=status.HTTP_200_OK)

    def create(self, request, *args, **kwargs):
        numbering = get_document_numbering_state()
        if not numbering["checks"]["direct_sale_invoice_numbering_configured"]:
            raise ValidationError(
                {
                    "detail": "Direct sale invoice numbering is not configured. Complete Admin Settings -> Document Numbering.",
                    "numbering_key": "DIRECT_SALE_INVOICE",
                }
            )
        idempotency_key = self._idempotency_key(request)
        payload_hash = self._request_payload_hash(request) if idempotency_key else ""
        if idempotency_key:
            sale = DirectSale.objects.filter(idempotency_key=idempotency_key).first()
            if sale:
                if sale.idempotency_payload_hash != payload_hash:
                    return Response(
                        {"detail": "Idempotency-Key was already used with a different direct-sale payload."},
                        status=status.HTTP_409_CONFLICT,
                    )
                return self._idempotent_response(sale)

        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            with transaction.atomic():
                save_kwargs = (
                    {
                        "idempotency_key": idempotency_key,
                        "idempotency_payload_hash": payload_hash,
                    }
                    if idempotency_key
                    else {}
                )
                sale = serializer.save(**save_kwargs)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        except DjangoValidationError as exc:
            if getattr(exc, "message_dict", None):
                raise ValidationError(exc.message_dict) from exc
            if getattr(exc, "messages", None):
                raise ValidationError({"detail": exc.messages}) from exc
            raise ValidationError({"detail": str(exc)}) from exc
        except IntegrityError:
            if idempotency_key:
                sale = DirectSale.objects.filter(idempotency_key=idempotency_key).first()
                if sale and sale.idempotency_payload_hash == payload_hash:
                    return self._idempotent_response(sale)
            raise

        headers = self.get_success_headers(serializer.data)
        return Response(
            DirectSaleSerializer(sale, context=self.get_serializer_context()).data,
            status=status.HTTP_201_CREATED,
            headers=headers,
        )

    def get_queryset(self):
        queryset = super().get_queryset()
        customer_id = self.request.query_params.get("customer")
        branch_id = resolve_request_branch_id(self.request)
        cash_counter_id = self.request.query_params.get("cash_counter")
        status_value = self.request.query_params.get("status")
        delivery_required = self.request.query_params.get("delivery_required")
        if customer_id:
            queryset = queryset.filter(customer_id=customer_id)
        if branch_id:
            queryset = queryset.filter(branch_id=branch_id)
        if cash_counter_id:
            queryset = queryset.filter(cash_counter_id=cash_counter_id)
        if status_value:
            queryset = queryset.filter(status=status_value)
        if delivery_required in {"true", "false"}:
            queryset = queryset.filter(delivery_required=delivery_required == "true")
        if self.request.query_params.get("outstanding_only") in {"1", "true", "TRUE", "yes", "YES"}:
            # Keep outstanding-only lists aligned with collectible direct-sale logic:
            # invoiced sale + active balance + posted invoice document.
            queryset = queryset.filter(
                status="INVOICED",
                balance_total__gt=Decimal("0.00"),
                billing_invoices__status="POSTED",
            ).distinct()
        return queryset

    def get_serializer_class(self):
        if self.action == "confirm_sale":
            return DirectSaleConfirmSerializer
        if self.action == "mark_delivered":
            return DirectSaleDeliveredSerializer
        if self.action == "collect_payment":
            return DirectSaleCollectionSerializer
        if self.action in {"finalize_invoice", "signing_link", "sign_sale"}:
            return EmptyBillingActionSerializer
        if self.action == "cancel_sale":
            return OperationalCancellationActionSerializer
        if self.action == "add_post_delivery_item":
            return PostDeliveryItemAddSerializer
        if self.action == "schedule_penalty":
            return OutstandingSchedulePenaltySerializer
        if self.action == "assess_penalty":
            return AssessOutstandingPenaltySerializer
        if self.action == "remind":
            return TriggerOutstandingReminderSerializer
        return super().get_serializer_class()

    @action(detail=True, methods=["post"], url_path="confirm")
    def confirm_sale(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            sale, updated = confirm_direct_sale(
                direct_sale_id=int(pk),
                confirmed_by=request.user,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = DirectSaleSerializer(sale, context=self.get_serializer_context())
        return Response({"updated": updated, "direct_sale": payload.data})

    @action(detail=True, methods=["post"], url_path="mark-delivered")
    def mark_delivered(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            sale, updated = mark_direct_sale_delivered(
                direct_sale_id=int(pk),
                delivered_by=request.user,
                delivery_reference=serializer.validated_data.get("delivery_reference", ""),
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = DirectSaleSerializer(sale, context=self.get_serializer_context())
        return Response({"updated": updated, "direct_sale": payload.data})

    @action(detail=True, methods=["post"], url_path="collect")
    def collect_payment(self, request, pk=None):
        self.get_object()
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            result = collect_direct_sale_payment(
                direct_sale_id=int(pk),
                amount=serializer.validated_data["amount"],
                collected_by=request.user,
                receipt_date=serializer.validated_data.get("receipt_date"),
                payment_method=serializer.validated_data.get("payment_method") or None,
                finance_account_id=serializer.validated_data.get("finance_account_id"),
                branch_id=serializer.validated_data.get("branch_id"),
                cash_counter_id=serializer.validated_data.get("cash_counter_id"),
                reference_no=serializer.validated_data.get("reference_no"),
                notes=serializer.validated_data.get("notes"),
            )
        except DirectSale.DoesNotExist as exc:
            raise Http404 from exc
        except ValueError as exc:
            if isinstance(exc, FinanceAccountPostingReadinessError):
                raise ValidationError(exc.as_payload()) from exc
            raise ValidationError({"detail": str(exc)}) from exc

        return Response(
            {
                "created": result["created"],
                "direct_sale": DirectSaleSerializer(
                    result["direct_sale"],
                    context=self.get_serializer_context(),
                ).data,
                "invoice": BillingInvoiceSerializer(
                    result["invoice"],
                    context=self.get_serializer_context(),
                ).data,
                "receipt": ReceiptDocumentSerializer(
                    result["receipt"],
                    context=self.get_serializer_context(),
                ).data,
                "outstanding_before": str(result["outstanding_before"]),
                "outstanding_after": str(result["outstanding_after"]),
            },
            status=status.HTTP_201_CREATED if result["created"] else status.HTTP_200_OK,
        )

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel_sale(self, request, pk=None):
        self.get_object()
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            result = cancel_direct_sale(
                direct_sale_id=int(pk),
                actor=request.user,
                reason=serializer.validated_data["reason"],
                internal_note=serializer.validated_data.get("internal_note", ""),
                reversal_policy=serializer.validated_data.get("reversal_policy", "NONE"),
            )
        except DirectSale.DoesNotExist as exc:
            raise ValidationError({"direct_sale_id": ["Direct sale not found."]}) from exc
        except PermissionError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_403_FORBIDDEN)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        except DjangoValidationError as exc:
            raise ValidationError(getattr(exc, "message_dict", None) or {"detail": exc.messages or str(exc)}) from exc
        sale = DirectSale.objects.get(pk=int(pk))
        return Response(
            {
                "updated": True,
                "result": result,
                "direct_sale": DirectSaleSerializer(sale, context=self.get_serializer_context()).data,
            }
        )

    @action(detail=True, methods=["post"], url_path="finalize-invoice")
    def finalize_invoice(self, request, pk=None):
        self.get_object()
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            sale, updated = finalize_direct_sale_invoice(
                direct_sale_id=int(pk),
                finalized_by=request.user,
            )
        except DirectSale.DoesNotExist as exc:
            raise Http404 from exc
        except ValueError as exc:
            _raise_direct_sale_finalize_blocked(str(exc))
        return Response(
            build_finalize_invoice_api_response(
                sale=sale, updated=updated, request=request
            )
        )

    @action(detail=True, methods=["post", "patch"], url_path="schedule-penalty")
    def schedule_penalty(self, request, pk=None):
        sale = self.get_object()
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        from billing.services.outstanding_schedule_penalty_service import (
            update_outstanding_schedule_and_penalty_config,
        )

        try:
            summary = update_outstanding_schedule_and_penalty_config(
                source_type="DIRECT_SALE",
                source_id=sale.id,
                performed_by=request.user,
                **serializer.validated_data,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        sale.refresh_from_db()
        return Response(
            {
                "updated": True,
                "summary": summary,
                "direct_sale": DirectSaleSerializer(sale, context=self.get_serializer_context()).data,
            }
        )

    @action(detail=True, methods=["post"], url_path="assess-penalty")
    def assess_penalty(self, request, pk=None):
        sale = self.get_object()
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        from billing.services.outstanding_schedule_penalty_service import (
            assess_manual_outstanding_penalty,
            build_penalty_summary_for_target,
        )

        try:
            penalty = assess_manual_outstanding_penalty(
                source_type="DIRECT_SALE",
                source_id=sale.id,
                performed_by=request.user,
                **serializer.validated_data,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        sale.refresh_from_db()
        summary = build_penalty_summary_for_target(
            source_type="DIRECT_SALE",
            source_id=sale.id,
            target=sale,
        )
        return Response(
            {
                "penalty_id": penalty.id,
                "summary": summary,
                "direct_sale": DirectSaleSerializer(sale, context=self.get_serializer_context()).data,
            },
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=["post"], url_path="remind")
    def remind(self, request, pk=None):
        sale = self.get_object()
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        from reminders.services.reminder_generation_service import create_strict_outstanding_reminder

        try:
            reminder = create_strict_outstanding_reminder(
                source_type="DIRECT_SALE",
                source_id=sale.id,
                performed_by=request.user,
                **serializer.validated_data,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        return Response(
            {"created": True, "reminder": PaymentReminderSerializer(reminder).data},
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=["get"], url_path="signing-link")
    def signing_link(self, request, pk=None):
        sale = self.get_object()
        from billing.services.direct_sale_signing_service import get_direct_sale_signing_payload

        return Response(get_direct_sale_signing_payload(sale, request=request))

    @action(detail=True, methods=["post"], url_path="sign")
    def sign_sale(self, request, pk=None):
        sale = self.get_object()
        from billing.services.direct_sale_signing_service import (
            get_direct_sale_signing_payload,
            save_direct_sale_signature,
        )

        signature_data = request.data.get("signature_data")
        signature_file = request.FILES.get("signature_image")
        signer_type = (request.data.get("signer_type") or "AUTHORIZED").upper()
        signer_name = request.data.get("signer_name", "").strip()
        ip_addr = request.META.get("REMOTE_ADDR", "")

        try:
            save_direct_sale_signature(
                sale,
                signature_data=signature_data,
                signature_file=signature_file,
                signer_type=signer_type,
                signer_name=signer_name,
                ip_address=ip_addr,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc

        sale.refresh_from_db()
        return Response(
            get_direct_sale_signing_payload(sale, request=request),
            status=status.HTTP_200_OK,
        )

    @action(detail=True, methods=["post"], url_path="recall-signature")
    def recall_signature(self, request, pk=None):
        sale = self.get_object()
        from billing.services.direct_sale_signing_service import (
            get_direct_sale_signing_payload,
            recall_direct_sale_signature,
        )

        action_name = request.data.get("action", "assign_to_customer")
        history_index = request.data.get("history_index")
        target_role = request.data.get("target_role", "CUSTOMER")

        try:
            recall_direct_sale_signature(
                sale,
                action=action_name,
                history_index=history_index,
                target_role=target_role,
                performed_by=request.user,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc

        sale.refresh_from_db()
        return Response(
            get_direct_sale_signing_payload(sale, request=request),
            status=status.HTTP_200_OK,
        )

    @action(detail=True, methods=["post"], url_path="resync-stock")
    def resync_stock(self, request, pk=None):
        sale = self.get_object()
        invoice = (
            sale.billing_invoices.filter(status=BillingDocumentStatus.POSTED).order_by("-id").first()
            or sale.billing_invoices.filter(status=BillingDocumentStatus.APPROVED).order_by("-id").first()
            or sale.billing_invoices.order_by("-id").first()
        )
        if not invoice:
            raise ValidationError({"detail": "No billing invoice linked to this direct sale."})
        from inventory.services.stock_service import post_invoice_stock_movements
        result = post_invoice_stock_movements(invoice=invoice, posted_by=request.user)
        return Response({
            "updated": True,
            "direct_sale_id": sale.id,
            "sale_no": sale.sale_no,
            "document_no": invoice.document_no,
            "created_count": result.get("created_count", 0),
            "existing_count": result.get("existing_count", 0),
            "message": f"Synchronized stock movements for {sale.sale_no}: {result.get('created_count', 0)} new, {result.get('existing_count', 0)} existing.",
        })

    @action(detail=True, methods=["post"], url_path="add-post-delivery-item")
    @require_capability("billing.post_delivery_addon")
    def add_post_delivery_item(self, request, pk=None):
        return _execute_post_delivery_item_add(self, request, direct_sale_id=int(pk))

    @action(detail=True, methods=["get"], url_path="pdf")
    def pdf(self, request, pk=None):
        sale = self.get_object()
        pdf_bytes = render_direct_sale_invoice_pdf(direct_sale=sale)
        doc_no = getattr(sale, "billing_invoice_no", None) or sale.sale_no or f"direct-sale-{sale.id}"
        safe_no = str(doc_no).replace("/", "-")
        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        response["Content-Disposition"] = f'attachment; filename="invoice-{safe_no}.pdf"'
        return response


def _execute_post_delivery_item_add(view_self, request, *, direct_sale_id: int | None = None, billing_invoice_id: int | None = None):
    view_self.get_object()
    serializer = view_self.get_serializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    v = serializer.validated_data
    try:
        result = add_post_delivery_item_to_sale(
            direct_sale_id=direct_sale_id,
            billing_invoice_id=billing_invoice_id,
            product_id=v["product_id"],
            quantity=v["quantity"],
            unit_price=v.get("unit_price"),
            discount_amount=v.get("discount_amount", Decimal("0.00")),
            description=v.get("description", ""),
            is_accessory=v.get("is_accessory"),
            parent_line_id=v.get("parent_line_id"),
            deduct_stock=v.get("deduct_stock", True),
            reason=v.get("reason", ""),
            add_date=v.get("add_date"),
            added_by=request.user,
            idempotency_key=v.get("idempotency_key") or None,
        )
    except (DirectSale.DoesNotExist, BillingInvoice.DoesNotExist) as exc:
        raise Http404 from exc
    except (ValueError, DjangoValidationError) as exc:
        msg = getattr(exc, "message_dict", None) or {"detail": str(exc)}
        raise ValidationError(msg) from exc

    ctx = view_self.get_serializer_context()
    inv_line = result.get("invoice_line")
    desc_label = inv_line.description if inv_line is not None else "Item"
    qty_label = inv_line.quantity if inv_line is not None else v["quantity"]
    already = bool(result.get("already_applied"))
    return Response(
        {
            "updated": bool(result.get("updated", not already)),
            "already_applied": already,
            "direct_sale": DirectSaleSerializer(result["direct_sale"], context=ctx).data
            if result["direct_sale"]
            else None,
            "invoice": BillingInvoiceSerializer(result["invoice"], context=ctx).data,
            "debit_note": BillingDebitNoteSerializer(result["debit_note"], context=ctx).data
            if result["debit_note"]
            else None,
            "stock_created_count": result["stock_created_count"],
            "message": (
                f"{desc_label} was already applied to invoice "
                f"{result['invoice'].document_no or result['invoice'].id}."
                if already
                else f"Added {desc_label} ({qty_label}) to invoice "
                f"{result['invoice'].document_no or result['invoice'].id}."
            ),
        },
        status=status.HTTP_200_OK if already else status.HTTP_201_CREATED,
    )


class BillingInvoiceViewSet(AdminBillingModelViewSet):
    queryset = BillingInvoice.objects.select_related(
        "customer",
        "subscription",
        "direct_sale",
        "doc_series",
        "finance_account",
        "posted_journal_entry",
    ).prefetch_related("lines").all()
    serializer_class = BillingInvoiceSerializer
    search_fields = ["document_no", "customer_name_snapshot", "customer_phone_snapshot"]
    ordering_fields = ["invoice_date", "created_at", "document_no"]
    ordering = ["-invoice_date", "-created_at", "-id"]

    def get_queryset(self):
        queryset = super().get_queryset()
        subscription_id = self.request.query_params.get("subscription")
        customer_id = self.request.query_params.get("customer")
        direct_sale_id = self.request.query_params.get("direct_sale")
        branch_id = resolve_request_branch_id(self.request)
        billing_channel = self.request.query_params.get("billing_channel")
        status_value = self.request.query_params.get("status")
        source_type = self.request.query_params.get("source_type")
        document_type = self.request.query_params.get("document_type")

        if subscription_id:
            queryset = queryset.filter(subscription_id=subscription_id)
        if customer_id:
            queryset = queryset.filter(customer_id=customer_id)
        if direct_sale_id:
            queryset = queryset.filter(direct_sale_id=direct_sale_id)
        if branch_id:
            queryset = queryset.filter(branch_id=branch_id)
        if billing_channel:
            queryset = queryset.filter(billing_channel=billing_channel)
        if status_value:
            queryset = queryset.filter(status=status_value)
        if source_type:
            queryset = queryset.filter(source_type=source_type)
        if document_type:
            queryset = queryset.filter(document_type=document_type)
        return queryset

    def get_serializer_class(self):
        if self.action in {"approve", "post_invoice"}:
            return EmptyBillingActionSerializer
        if self.action == "cancel_invoice":
            return OperationalCancellationActionSerializer
        if self.action == "add_post_delivery_item":
            return PostDeliveryItemAddSerializer
        if self.action == "schedule_penalty":
            return OutstandingSchedulePenaltySerializer
        if self.action == "assess_penalty":
            return AssessOutstandingPenaltySerializer
        if self.action == "remind":
            return TriggerOutstandingReminderSerializer
        return super().get_serializer_class()

    @action(detail=True, methods=["post"], url_path="approve")
    def approve(self, request, pk=None):
        self.get_object()
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            invoice, updated = approve_billing_invoice(invoice_id=int(pk), approved_by=request.user)
        except BillingInvoice.DoesNotExist as exc:
            raise Http404 from exc
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = BillingInvoiceSerializer(invoice, context=self.get_serializer_context())
        return Response({"updated": updated, "invoice": payload.data})

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel_invoice(self, request, pk=None):
        self.get_object()
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            result = cancel_billing_invoice(
                invoice_id=int(pk),
                actor=request.user,
                reason=serializer.validated_data["reason"],
                internal_note=serializer.validated_data.get("internal_note", ""),
                reversal_policy=serializer.validated_data.get("reversal_policy", "NONE"),
            )
        except PermissionError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_403_FORBIDDEN)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        except DjangoValidationError as exc:
            raise ValidationError(getattr(exc, "message_dict", None) or {"detail": exc.messages or str(exc)}) from exc
        invoice = BillingInvoice.objects.get(pk=int(pk))
        return Response(
            {
                "updated": True,
                "result": result,
                "invoice": BillingInvoiceSerializer(invoice, context=self.get_serializer_context()).data,
            }
        )

    @action(detail=True, methods=["post"], url_path="post")
    def post_invoice(self, request, pk=None):
        self.get_object()
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            invoice, updated = post_billing_invoice(invoice_id=int(pk), posted_by=request.user)
        except BillingInvoice.DoesNotExist as exc:
            raise Http404 from exc
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = BillingInvoiceSerializer(invoice, context=self.get_serializer_context())
        return Response({"updated": updated, "invoice": payload.data})

    @action(detail=True, methods=["post"], url_path="resync-stock")
    def resync_stock(self, request, pk=None):
        invoice = self.get_object()
        from inventory.services.stock_service import post_invoice_stock_movements
        result = post_invoice_stock_movements(invoice=invoice, posted_by=request.user)
        return Response({
            "updated": True,
            "invoice_id": invoice.id,
            "document_no": invoice.document_no,
            "created_count": result.get("created_count", 0),
            "existing_count": result.get("existing_count", 0),
            "message": f"Synchronized stock movements for {invoice.document_no or invoice.id}: {result.get('created_count', 0)} new, {result.get('existing_count', 0)} existing.",
        })

    @action(detail=True, methods=["post"], url_path="add-post-delivery-item")
    @require_capability("billing.post_delivery_addon")
    def add_post_delivery_item(self, request, pk=None):
        return _execute_post_delivery_item_add(self, request, billing_invoice_id=int(pk))

    @action(detail=False, methods=["post"], url_path="resync-all-stock")
    def resync_all_stock(self, request):
        from inventory.services.stock_service import post_invoice_stock_movements
        invoices = BillingInvoice.objects.filter(
            status__in=[BillingDocumentStatus.POSTED, BillingDocumentStatus.APPROVED]
        ).order_by("id")
        total_created = 0
        total_existing = 0
        processed_invoices = 0
        for inv in invoices:
            try:
                res = post_invoice_stock_movements(invoice=inv, posted_by=request.user)
                total_created += res.get("created_count", 0)
                total_existing += res.get("existing_count", 0)
                processed_invoices += 1
            except Exception:
                continue
        return Response({
            "updated": True,
            "invoices_processed": processed_invoices,
            "total_created": total_created,
            "total_existing": total_existing,
            "message": f"Successfully checked {processed_invoices} invoices. Created {total_created} missing stock movements.",
        })

    @action(detail=True, methods=["get"], url_path="delivery-readiness")
    def delivery_readiness(self, request, pk=None):
        invoice = self.get_object()
        return Response(get_invoice_delivery_readiness(invoice))

    @action(detail=True, methods=["get"], url_path="delivery")
    def delivery(self, request, pk=None):
        invoice = self.get_object()
        readiness = get_invoice_delivery_readiness(invoice)
        return Response(
            {
                "invoice_id": invoice.id,
                "delivery_id": readiness.get("delivery_id"),
                "linked_delivery": readiness.get("linked_delivery"),
                "delivery_status": readiness.get("delivery_status"),
                "delivery_workflow": readiness.get("delivery_workflow"),
            }
        )

    @action(detail=True, methods=["post"], url_path="create-delivery")
    def create_delivery(self, request, pk=None):
        invoice = self.get_object()
        try:
            result = create_delivery_from_invoice(
                invoice=invoice,
                performed_by=request.user,
                payload=request.data if isinstance(request.data, dict) else {},
            )
        except InvoiceDeliveryBlocked as exc:
            raise ValidationError(
                {"code": exc.code, "detail": exc.message, "blockers": exc.blockers}
            ) from exc
        return Response(result, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="confirm-delivery")
    def confirm_delivery(self, request, pk=None):
        invoice = self.get_object()
        try:
            result = confirm_delivery_for_invoice(
                invoice=invoice,
                performed_by=request.user,
            )
        except InvoiceDeliveryBlocked as exc:
            raise ValidationError(
                {"code": exc.code, "detail": exc.message, "blockers": exc.blockers}
            ) from exc
        return Response(result)


class BillingCreditNoteViewSet(AdminBillingModelViewSet):
    queryset = BillingCreditNote.objects.select_related("doc_series", "original_invoice", "posted_journal_entry").prefetch_related("lines").all()
    serializer_class = BillingCreditNoteSerializer
    search_fields = ["note_no", "reason", "original_invoice__document_no"]
    ordering_fields = ["note_date", "created_at", "note_no"]
    ordering = ["-note_date", "-created_at", "-id"]

    def get_queryset(self):
        queryset = super().get_queryset()
        original_invoice_id = self.request.query_params.get("original_invoice")
        direct_sale_id = self.request.query_params.get("direct_sale")
        if original_invoice_id:
            queryset = queryset.filter(original_invoice_id=original_invoice_id)
        if direct_sale_id:
            queryset = queryset.filter(original_invoice__direct_sale_id=direct_sale_id)
        return queryset

    def get_serializer_class(self):
        if self.action in {"approve", "post_note"}:
            return EmptyBillingActionSerializer
        return super().get_serializer_class()

    @action(detail=True, methods=["post"], url_path="approve")
    def approve(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            note, updated = approve_billing_credit_note(
                credit_note_id=int(pk),
                approved_by=request.user,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = BillingCreditNoteSerializer(note, context=self.get_serializer_context())
        return Response({"updated": updated, "credit_note": payload.data})

    @action(detail=True, methods=["post"], url_path="post")
    def post_note(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            note, updated = post_billing_credit_note(
                credit_note_id=int(pk),
                posted_by=request.user,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = BillingCreditNoteSerializer(note, context=self.get_serializer_context())
        return Response({"updated": updated, "credit_note": payload.data})

    @action(detail=True, methods=["get"], url_path="pdf")
    def pdf(self, request, pk=None):
        note = self.get_object()
        if note.status not in ["APPROVED", "POSTED"]:
            raise ValidationError({"detail": "Only approved or posted credit notes can be generated as PDF."})
        
        pdf_bytes = render_credit_note_pdf(note=note)
        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        filename = f"credit-note-{note.note_no or note.id}.pdf"
        response["Content-Disposition"] = f'attachment; filename="{filename}"'
        return response


class BillingDebitNoteViewSet(AdminBillingModelViewSet):
    queryset = BillingDebitNote.objects.select_related("doc_series", "original_invoice", "posted_journal_entry").prefetch_related("lines").all()
    serializer_class = BillingDebitNoteSerializer
    search_fields = ["note_no", "reason", "original_invoice__document_no"]
    ordering_fields = ["note_date", "created_at", "note_no"]
    ordering = ["-note_date", "-created_at", "-id"]

    def get_queryset(self):
        queryset = super().get_queryset()
        original_invoice_id = self.request.query_params.get("original_invoice")
        direct_sale_id = self.request.query_params.get("direct_sale")
        if original_invoice_id:
            queryset = queryset.filter(original_invoice_id=original_invoice_id)
        if direct_sale_id:
            queryset = queryset.filter(original_invoice__direct_sale_id=direct_sale_id)
        return queryset

    def get_serializer_class(self):
        if self.action in {"approve", "post_note"}:
            return EmptyBillingActionSerializer
        return super().get_serializer_class()

    @action(detail=True, methods=["post"], url_path="approve")
    def approve(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            note, updated = approve_billing_debit_note(
                debit_note_id=int(pk),
                approved_by=request.user,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = BillingDebitNoteSerializer(note, context=self.get_serializer_context())
        return Response({"updated": updated, "debit_note": payload.data})

    @action(detail=True, methods=["post"], url_path="post")
    def post_note(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            note, updated = post_billing_debit_note(
                debit_note_id=int(pk),
                posted_by=request.user,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = BillingDebitNoteSerializer(note, context=self.get_serializer_context())
        return Response({"updated": updated, "debit_note": payload.data})

    @action(detail=True, methods=["get"], url_path="pdf")
    def pdf(self, request, pk=None):
        note = self.get_object()
        if note.status not in ["APPROVED", "POSTED"]:
            raise ValidationError({"detail": "Only approved or posted debit notes can be generated as PDF."})
        
        pdf_bytes = render_debit_note_pdf(note=note)
        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        filename = f"debit-note-{note.note_no or note.id}.pdf"
        response["Content-Disposition"] = f'attachment; filename="{filename}"'
        return response


class ReceiptDocumentViewSet(AdminBillingModelViewSet):
    queryset = ReceiptDocument.objects.select_related(
        "finance_account",
        "billing_invoice",
        "direct_sale",
        "customer",
        "subscription",
        "payment",
        "posted_journal_entry",
    ).all()
    serializer_class = ReceiptDocumentSerializer
    search_fields = ["receipt_no", "customer_name_snapshot", "customer_phone_snapshot"]
    ordering_fields = ["receipt_date", "created_at", "receipt_no"]
    ordering = ["-receipt_date", "-created_at", "-id"]

    def get_queryset(self):
        queryset = super().get_queryset()
        payment_id = self.request.query_params.get("payment")
        billing_invoice_id = self.request.query_params.get("billing_invoice")
        direct_sale_id = self.request.query_params.get("direct_sale")
        subscription_id = self.request.query_params.get("subscription")
        branch_id = resolve_request_branch_id(self.request)
        cash_counter_id = self.request.query_params.get("cash_counter")
        receipt_type = self.request.query_params.get("receipt_type")
        source_type = self.request.query_params.get("source_type")

        if payment_id:
            queryset = queryset.filter(payment_id=payment_id)
        if billing_invoice_id:
            queryset = queryset.filter(billing_invoice_id=billing_invoice_id)
        if direct_sale_id:
            queryset = queryset.filter(direct_sale_id=direct_sale_id)
        if subscription_id:
            queryset = queryset.filter(subscription_id=subscription_id)
        if branch_id:
            queryset = queryset.filter(branch_id=branch_id)
        if cash_counter_id:
            queryset = queryset.filter(cash_counter_id=cash_counter_id)
        if receipt_type:
            queryset = queryset.filter(receipt_type=receipt_type)
        if source_type:
            queryset = queryset.filter(source_type=source_type)
        return queryset

    def get_serializer_class(self):
        if self.action in {"void_document", "reverse_document"}:
            return ReceiptVoidSerializer
        return super().get_serializer_class()

    @action(detail=True, methods=["post"], url_path="void")
    def void_document(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            receipt, updated = void_receipt_document(
                receipt_id=int(pk),
                performed_by=request.user,
                reason=serializer.validated_data["reason"],
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ReceiptDocumentSerializer(receipt, context=self.get_serializer_context())
        return Response({"updated": updated, "receipt": payload.data})

    @action(detail=True, methods=["post"], url_path="reverse")
    def reverse_document(self, request, pk=None):
        """Alias to preserve admin-facing reverse wording for receipt cancellation."""
        return self.void_document(request, pk=pk)


class BillingProfileViewSet(AdminBillingReadOnlyViewSet):
    queryset = (
        BillingProfile.objects.select_related("subscription", "customer", "product")
        .prefetch_related("installments", "sync_events")
        .all()
    )
    serializer_class = BillingProfileSerializer
    search_fields = [
        "subscription__contract_reference",
        "customer__name",
        "product__name",
        "product__product_code",
    ]
    ordering_fields = ["contract_start_date", "last_synced_at", "created_at"]
    ordering = ["-contract_start_date", "-last_synced_at", "-id"]

    def get_queryset(self):
        queryset = super().get_queryset()
        subscription_id = self.request.query_params.get("subscription")
        customer_id = self.request.query_params.get("customer")
        product_id = self.request.query_params.get("product")
        branch_id = resolve_request_branch_id(self.request)
        activation_state = self.request.query_params.get("activation_state")
        invoice_eligible = self.request.query_params.get("invoice_eligible")

        if subscription_id:
            queryset = queryset.filter(subscription_id=subscription_id)
        if customer_id:
            queryset = queryset.filter(customer_id=customer_id)
        if product_id:
            queryset = queryset.filter(product_id=product_id)
        if branch_id:
            queryset = queryset.filter(subscription__branch_id=branch_id)
        if activation_state:
            queryset = queryset.filter(activation_state=activation_state)
        if invoice_eligible in {"true", "false"}:
            queryset = queryset.filter(invoice_eligible=invoice_eligible == "true")
        return queryset

    def get_serializer_class(self):
        if self.action == "sync_profile":
            return BillingProfileSyncSerializer
        return super().get_serializer_class()

    @action(detail=True, methods=["post"], url_path="sync")
    def sync_profile(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        profile = self.get_object()
        synced_profile, event, created = sync_subscription_billing_profile(
            subscription_id=profile.subscription_id,
            source_model="BillingProfile",
            source_id=str(profile.id),
            event_type="PROFILE_REFRESH",
            performed_by=request.user,
        )
        payload = BillingProfileSerializer(synced_profile, context=self.get_serializer_context())
        return Response(
            {
                "updated": True,
                "event_created": created,
                "billing_profile": payload.data,
                "billing_sync_event_id": event.id,
            }
        )


class BillingInstallmentMirrorViewSet(AdminBillingReadOnlyViewSet):
    queryset = BillingInstallmentMirror.objects.select_related(
        "billing_profile",
        "billing_profile__subscription",
        "billing_profile__customer",
        "billing_profile__product",
        "emi",
    ).all()
    serializer_class = BillingInstallmentMirrorSerializer
    search_fields = [
        "billing_profile__customer__name",
        "billing_profile__product__name",
        "billing_profile__product__product_code",
    ]
    ordering_fields = ["due_date", "month_no", "created_at"]
    ordering = ["due_date", "month_no", "id"]

    def get_queryset(self):
        queryset = super().get_queryset()
        profile_id = self.request.query_params.get("billing_profile")
        subscription_id = self.request.query_params.get("subscription")
        status_snapshot = self.request.query_params.get("status_snapshot")
        if profile_id:
            queryset = queryset.filter(billing_profile_id=profile_id)
        if subscription_id:
            queryset = queryset.filter(billing_profile__subscription_id=subscription_id)
        if status_snapshot:
            queryset = queryset.filter(status_snapshot=status_snapshot)
        return queryset


class BillingSyncEventViewSet(AdminBillingReadOnlyViewSet):
    queryset = BillingSyncEvent.objects.select_related(
        "billing_profile",
        "billing_profile__subscription",
        "performed_by",
    ).all()
    serializer_class = BillingSyncEventSerializer
    search_fields = ["source_model", "source_id", "event_type", "idempotency_key"]
    ordering_fields = ["synced_at", "created_at", "event_type"]
    ordering = ["-synced_at", "-id"]

    def get_queryset(self):
        queryset = super().get_queryset()
        billing_profile_id = self.request.query_params.get("billing_profile")
        subscription_id = self.request.query_params.get("subscription")
        event_type = self.request.query_params.get("event_type")
        if billing_profile_id:
            queryset = queryset.filter(billing_profile_id=billing_profile_id)
        if subscription_id:
            queryset = queryset.filter(billing_profile__subscription_id=subscription_id)
        if event_type:
            queryset = queryset.filter(event_type=event_type)
        return queryset


class EmiPaymentReceiptGenerateView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, payment_id: int):
        serializer = EmiPaymentReceiptGenerateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            receipt, created = generate_emi_payment_receipt(
                payment_id=payment_id,
                finance_account_id=serializer.validated_data["finance_account_id"],
                performed_by=request.user,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ReceiptDocumentSerializer(receipt)
        return Response({"created": created, "receipt": payload.data}, status=status.HTTP_200_OK)


class BillingPaymentSyncView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, payment_id: int):
        try:
            profile, event, created = sync_payment_into_billing(
                payment_id=payment_id,
                performed_by=request.user,
                event_type="PAYMENT_SYNC",
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = BillingProfileSerializer(profile)
        return Response(
            {
                "created": created,
                "billing_profile": payload.data,
                "billing_sync_event_id": event.id,
            },
            status=status.HTTP_200_OK,
        )


class BillingDailyBookView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        serializer = AccountingBookQuerySerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        return Response(build_daily_billing_book(**serializer.validated_data))


class BillingCashBookView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        serializer = AccountingBookQuerySerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        payload = build_cash_book(
            finance_account_id=request.query_params.get("finance_account_id"),
            **serializer.validated_data,
        )
        return Response(payload)


class AdminDirectSaleFinalizeInvoiceView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, pk: int):
        serializer = EmptyBillingActionSerializer(data=request.data or {})
        serializer.is_valid(raise_exception=True)
        try:
            sale, updated = finalize_direct_sale_invoice(
                direct_sale_id=int(pk),
                finalized_by=request.user,
            )
        except DirectSale.DoesNotExist as exc:
            raise Http404 from exc
        except ValueError as exc:
            _raise_direct_sale_finalize_blocked(str(exc))
        return Response(build_finalize_invoice_api_response(sale=sale, updated=updated, request=request))


class CreditNoteApplyView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        credit_note_id = request.data.get("credit_note_id")
        invoice_id = request.data.get("invoice_id")
        amount = request.data.get("amount")
        notes = request.data.get("notes", "")

        if not credit_note_id or not invoice_id or not amount:
            return Response(
                {"detail": "credit_note_id, invoice_id, and amount are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            amount = Decimal(str(amount))
        except Exception:
            return Response(
                {"detail": "Invalid amount."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        from billing.services.credit_note_application_service import apply_credit_note_to_invoice

        try:
            result = apply_credit_note_to_invoice(
                credit_note_id=int(credit_note_id),
                invoice_id=int(invoice_id),
                amount=amount,
                applied_by=request.user,
                notes=notes,
            )
        except (BillingCreditNote.DoesNotExist, BillingInvoice.DoesNotExist):
            return Response(
                {"detail": "Credit note or invoice not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        except ValueError as exc:
            return Response(
                {"detail": str(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )

        app = result["application"]
        return Response(
            {
                "message": "Credit note applied to invoice successfully.",
                "application": {
                    "id": app.id,
                    "credit_note_id": app.credit_note_id,
                    "credit_note_no": result["credit_note"].note_no,
                    "invoice_id": app.invoice_id,
                    "invoice_no": result["invoice"].document_no,
                    "amount": str(app.amount),
                    "applied_date": app.applied_date.isoformat(),
                    "journal_entry_id": app.posted_journal_entry_id,
                },
            },
            status=status.HTTP_201_CREATED,
        )


class CreditNoteAvailableBalanceView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        from billing.services.credit_note_application_service import (
            get_credit_note_available_balance,
            list_credit_note_applications,
        )

        try:
            balance = get_credit_note_available_balance(pk)
        except BillingCreditNote.DoesNotExist:
            return Response(
                {"detail": "Credit note not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        applications = list_credit_note_applications(credit_note_id=pk)
        return Response(
            {
                "credit_note_id": pk,
                "available_balance": str(balance),
                "applications": [
                    {
                        "id": a.id,
                        "invoice_id": a.invoice_id,
                        "invoice_no": getattr(a.invoice, "document_no", None),
                        "amount": str(a.amount),
                        "applied_date": a.applied_date.isoformat(),
                        "applied_by": getattr(a.applied_by, "username", None),
                    }
                    for a in applications
                ],
            }
        )


class InvoiceApplicableCreditNotesView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        from billing.services.credit_note_application_service import (
            get_credit_note_available_balance,
            get_invoice_outstanding,
        )

        try:
            invoice = BillingInvoice.objects.get(pk=pk)
        except BillingInvoice.DoesNotExist:
            return Response(
                {"detail": "Invoice not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        outstanding = get_invoice_outstanding(pk)
        if not invoice.customer_id:
            return Response(
                {
                    "invoice_id": pk,
                    "outstanding": str(outstanding),
                    "credit_notes": [],
                }
            )

        posted_notes = BillingCreditNote.objects.filter(
            status="POSTED",
            original_invoice__customer_id=invoice.customer_id,
        ).select_related("original_invoice")

        results = []
        for cn in posted_notes:
            avail = get_credit_note_available_balance(cn.id)
            if avail > Decimal("0.00"):
                results.append(
                    {
                        "id": cn.id,
                        "note_no": cn.note_no,
                        "note_date": cn.note_date.isoformat(),
                        "total_adjustment": str(cn.total_adjustment),
                        "available_balance": str(avail),
                        "original_invoice_no": getattr(cn.original_invoice, "document_no", None),
                    }
                )

        return Response(
            {
                "invoice_id": pk,
                "outstanding": str(outstanding),
                "credit_notes": results,
            }
        )


class B2BVendorSaleViewSet(AdminBillingModelViewSet):
    queryset = (
        B2BVendorSale.objects.select_related(
            "vendor",
            "branch",
            "stock_location",
            "posted_journal_entry",
            "cogs_journal_entry",
            "doc_series",
        )
        .prefetch_related(
            "lines",
            "lines__product",
            "lines__inventory_item",
            "payments",
            "payments__finance_account",
            "payments__posted_journal_entry",
            "posted_journal_entry__lines__chart_account",
        )
        .all()
    )
    serializer_class = B2BVendorSaleSerializer
    search_fields = [
        "bill_no",
        "vendor_name_snapshot",
        "vendor_code_snapshot",
        "vendor_gstin_snapshot",
        "reference_no",
    ]
    ordering_fields = ["sale_date", "created_at", "bill_no", "grand_total"]
    ordering = ["-sale_date", "-created_at", "-id"]

    def get_queryset(self):
        qs = super().get_queryset()
        branch_id = resolve_request_branch_id(self.request)
        if branch_id:
            qs = qs.filter(branch_id=branch_id)
        vendor_id = self.request.query_params.get("vendor")
        if vendor_id:
            qs = qs.filter(vendor_id=vendor_id)
        status_param = (self.request.query_params.get("status") or "").strip().upper()
        if status_param:
            qs = qs.filter(status=status_param)
        tax_mode = (self.request.query_params.get("tax_mode") or "").strip().upper()
        if tax_mode:
            qs = qs.filter(tax_mode=tax_mode)
        tx_kind = (self.request.query_params.get("transaction_kind") or "").strip().upper()
        if tx_kind:
            qs = qs.filter(transaction_kind=tx_kind)
        buyer_type = (self.request.query_params.get("buyer_type") or "").strip().upper()
        if buyer_type:
            qs = qs.filter(buyer_type=buyer_type)
        date_from = self.request.query_params.get("date_from")
        if date_from:
            qs = qs.filter(sale_date__gte=date_from)
        date_to = self.request.query_params.get("date_to")
        if date_to:
            qs = qs.filter(sale_date__lte=date_to)
        return qs

    def get_serializer_class(self):
        if self.action == "record_payment":
            return B2BVendorSalePaymentCreateSerializer
        if self.action == "cancel_sale":
            return B2BVendorSaleCancelSerializer
        if self.action == "post_sale":
            return EmptyBillingActionSerializer
        if self.action == "quick_stock_in":
            return B2BQuickStockInSerializer
        return super().get_serializer_class()

    def _execute_b2b_action(self, action_label: str, fn):
        try:
            return fn()
        except APIException:
            raise
        except ObjectDoesNotExist as exc:
            raise NotFound({"detail": str(exc) or f"Requested record was not found while {action_label}."}) from exc
        except (ValueError, DjangoValidationError, FinanceAccountPostingReadinessError) as exc:
            msg = getattr(exc, "message", None) or str(exc)
            if hasattr(exc, "message_dict"):
                msg = "; ".join(f"{k}: {', '.join(v)}" for k, v in exc.message_dict.items())
            raise ValidationError({"detail": msg}) from exc
        except (IntegrityError, DataError) as exc:
            logger.exception("Database constraint or data error while %s", action_label)
            raise ValidationError(
                {"detail": f"Could not complete B2B operation while {action_label} due to a data constraint: {exc}"}
            ) from exc
        except Exception as exc:
            logger.exception("Unexpected error while %s", action_label)
            raise APIException(
                f"Internal server error while {action_label}: {type(exc).__name__}. Please check backend logs."
            ) from exc

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        sale = self._execute_b2b_action("creating B2B bill", serializer.save)
        refreshed = self.get_queryset().get(pk=sale.pk)
        return Response(B2BVendorSaleSerializer(refreshed, context=self.get_serializer_context()).data, status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        partial = kwargs.pop("partial", False)
        instance = self.get_object()
        serializer = self.get_serializer(instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)
        sale = self._execute_b2b_action("updating B2B bill", serializer.save)
        refreshed = self.get_queryset().get(pk=sale.pk)
        return Response(B2BVendorSaleSerializer(refreshed, context=self.get_serializer_context()).data)

    @action(detail=True, methods=["post"], url_path="post")
    def post_sale(self, request, pk=None):
        from billing.services.b2b_vendor_sale_service import post_b2b_vendor_sale

        allow_neg = bool(request.data.get("allow_negative_stock", False)) if isinstance(request.data, dict) else False
        sale, updated = self._execute_b2b_action(
            "posting B2B bill",
            lambda: post_b2b_vendor_sale(
                b2b_sale_id=int(pk),
                posted_by=request.user,
                allow_negative_stock=allow_neg,
            ),
        )
        refreshed = self.get_queryset().get(pk=sale.pk)
        return Response(
            {"updated": updated, "b2b_sale": B2BVendorSaleSerializer(refreshed, context=self.get_serializer_context()).data},
            status=status.HTTP_200_OK,
        )

    @action(detail=True, methods=["post"], url_path="record-payment")
    def record_payment(self, request, pk=None):
        from billing.services.b2b_vendor_sale_service import record_b2b_vendor_payment

        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        payment = self._execute_b2b_action(
            "recording B2B payment",
            lambda: record_b2b_vendor_payment(
                b2b_sale_id=int(pk),
                created_by=request.user,
                **serializer.validated_data,
            ),
        )
        refreshed = self.get_queryset().get(pk=int(pk))
        return Response(
            {
                "payment": B2BVendorSalePaymentSerializer(payment, context=self.get_serializer_context()).data,
                "b2b_sale": B2BVendorSaleSerializer(refreshed, context=self.get_serializer_context()).data,
            },
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel_sale(self, request, pk=None):
        from billing.services.b2b_vendor_sale_service import cancel_b2b_vendor_sale

        serializer = self.get_serializer(data=request.data or {})
        serializer.is_valid(raise_exception=True)
        sale, updated = self._execute_b2b_action(
            "cancelling B2B bill",
            lambda: cancel_b2b_vendor_sale(
                b2b_sale_id=int(pk),
                performed_by=request.user,
                reason=serializer.validated_data.get("reason") or "",
            ),
        )
        refreshed = self.get_queryset().get(pk=sale.pk)
        return Response(
            {"updated": updated, "b2b_sale": B2BVendorSaleSerializer(refreshed, context=self.get_serializer_context()).data},
            status=status.HTTP_200_OK,
        )

    @action(detail=False, methods=["post"], url_path="quick-stock-in")
    def quick_stock_in(self, request):
        from billing.services.b2b_vendor_sale_service import quick_stock_in_for_b2b

        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        result = self._execute_b2b_action(
            "recording B2B quick stock-in",
            lambda: quick_stock_in_for_b2b(
                performed_by=request.user,
                **serializer.validated_data,
            ),
        )
        return Response(result, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=["get"], url_path="summary")
    def summary(self, request):
        from django.db.models import Count, Sum
        from billing.services.b2b_vendor_sale_service import build_b2b_channel_ledger_overview

        qs = self.get_queryset()
        posted = qs.filter(status=B2BVendorSaleStatus.POSTED)
        agg = posted.aggregate(
            total_billed=Sum("grand_total"),
            total_taxable=Sum("taxable_total"),
            total_tax=Sum("tax_total"),
            total_cogs=Sum("cogs_total"),
            total_profit=Sum("gross_profit"),
            total_received=Sum("received_total"),
            total_balance=Sum("balance_total"),
            posted_count=Count("id"),
        )
        return Response(
            {
                "total_count": qs.count(),
                "draft_count": qs.filter(status=B2BVendorSaleStatus.DRAFT).count(),
                "posted_count": agg.get("posted_count") or 0,
                "gst_count": posted.filter(tax_mode="GST").count(),
                "non_gst_count": posted.filter(tax_mode="NON_GST").count(),
                "wholesale_sale_count": posted.filter(transaction_kind="WHOLESALE_SALE").count(),
                "vendor_transfer_count": posted.filter(transaction_kind="VENDOR_TRANSFER").count(),
                "registered_count": posted.filter(buyer_type="REGISTERED_VENDOR").count(),
                "walkin_count": posted.filter(buyer_type="WALKIN_UNREGISTERED").count(),
                "total_billed": f"{Decimal(str(agg.get('total_billed') or '0.00')):.2f}",
                "total_taxable": f"{Decimal(str(agg.get('total_taxable') or '0.00')):.2f}",
                "total_tax": f"{Decimal(str(agg.get('total_tax') or '0.00')):.2f}",
                "total_cogs": f"{Decimal(str(agg.get('total_cogs') or '0.00')):.2f}",
                "total_profit": f"{Decimal(str(agg.get('total_profit') or '0.00')):.2f}",
                "total_received": f"{Decimal(str(agg.get('total_received') or '0.00')):.2f}",
                "total_balance": f"{Decimal(str(agg.get('total_balance') or '0.00')):.2f}",
                "channel_ledger_accounts": build_b2b_channel_ledger_overview(),
            }
        )
