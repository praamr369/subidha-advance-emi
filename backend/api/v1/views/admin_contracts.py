from decimal import Decimal

from django.core.exceptions import ValidationError as DjangoValidationError
from django.http import HttpResponse
from rest_framework import serializers, status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from api.v1.permissions import IsAdmin
from api.v1.serializers.admin_resources import SubscriptionAdminDetailSerializer
from api.v1.serializers.contracts import (
    AdminLeaseContractCreateSerializer,
    AdminRentContractCreateSerializer,
)
from subscriptions.services.subscription_financial_service import (
    get_subscription_detail_queryset,
)
from contracts.services.rent_lease_contract_service import (
    create_lease_contract,
    create_rent_contract,
)
from subscriptions.models import (
    ContractAmendment,
    ContractAmendmentStatus,
    ProductPossession,
    RentLeaseReturnInspection,
    PlanType,
    Subscription,
)
from contracts.services.document_pdf_service import (
    render_lease_contract_pdf,
    render_rent_contract_pdf,
    render_return_inspection_pdf,
)


def _get_subscription_or_404(pk):
    try:
        return get_subscription_detail_queryset().get(pk=pk)
    except Subscription.DoesNotExist:
        return None


class AdminRentContractCreateView(APIView):
    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request):
        serializer = AdminRentContractCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        try:
            subscription = create_rent_contract(
                customer=data["customer"],
                product=data.get("product"),
                items=data.get("items"),
                services=data.get("services"),
                tenure_months=data["tenure_months"],
                start_date=data.get("start_date"),
                collection_start_date=data.get("collection_start_date"),
                handover_date=data.get("handover_date"),
                expected_return_date=data.get("expected_return_date"),
                overstay_days_basis=data.get("overstay_days_basis", 30),
                security_deposit_percent=data["security_deposit_percent"],
                monthly_yield_percent=data.get("monthly_yield_percent", "5.00"),
                performed_by=request.user,
                handover_notes=(data.get("handover_notes") or ""),
                contract_terms_snapshot=(data.get("contract_terms_snapshot") or ""),
                save_as_draft=bool(data.get("save_as_draft", False)),
                deposit_payment_option=data.get("deposit_payment_option", "FULL"),
                deposit_buffer_days=data.get("deposit_buffer_days", 30),
                deposit_due_date=data.get("deposit_due_date"),
                initial_deposit_payment=data.get("initial_deposit_payment"),
                deposit_finance_account_id=data.get("deposit_finance_account_id"),
                deposit_payment_method=data.get("deposit_payment_method", "CASH"),
                deposit_reference_no=data.get("deposit_reference_no", ""),
                van_number=data.get("van_number", ""),
                transport_boy_name=data.get("transport_boy_name", ""),
                transport_boy_phone=data.get("transport_boy_phone", ""),
                van_fare=data.get("van_fare") or Decimal("0.00"),
                transport_notes=data.get("transport_notes", ""),
            )
        except DjangoValidationError as exc:
            detail = exc.message_dict if hasattr(exc, "message_dict") else {"detail": exc.messages}
            return Response(detail, status=status.HTTP_400_BAD_REQUEST)

        from contracts.services.contract_pdf_service import generate_contract_pdf_for_subscription
        generate_contract_pdf_for_subscription(subscription=subscription, performed_by=request.user)

        refreshed = get_subscription_detail_queryset().get(pk=subscription.pk)
        return Response(
            SubscriptionAdminDetailSerializer(refreshed, context={"request": request}).data,
            status=status.HTTP_201_CREATED,
        )


class AdminLeaseContractCreateView(APIView):
    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request):
        serializer = AdminLeaseContractCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        try:
            subscription = create_lease_contract(
                customer=data["customer"],
                product=data.get("product"),
                items=data.get("items"),
                services=data.get("services"),
                tenure_months=data["tenure_months"],
                start_date=data.get("start_date"),
                collection_start_date=data.get("collection_start_date"),
                handover_date=data.get("handover_date"),
                expected_return_date=data.get("expected_return_date"),
                overstay_days_basis=data.get("overstay_days_basis", 30),
                security_deposit_percent=data["security_deposit_percent"],
                monthly_yield_percent=data.get("monthly_yield_percent", "5.00"),
                buyout_amount=data.get("buyout_amount"),
                ownership_transfer_allowed=bool(data.get("ownership_transfer_allowed", False)),
                performed_by=request.user,
                handover_notes=(data.get("handover_notes") or ""),
                contract_terms_snapshot=(data.get("contract_terms_snapshot") or ""),
                save_as_draft=bool(data.get("save_as_draft", False)),
                deposit_payment_option=data.get("deposit_payment_option", "FULL"),
                deposit_buffer_days=data.get("deposit_buffer_days", 30),
                deposit_due_date=data.get("deposit_due_date"),
                initial_deposit_payment=data.get("initial_deposit_payment"),
                deposit_finance_account_id=data.get("deposit_finance_account_id"),
                deposit_payment_method=data.get("deposit_payment_method", "CASH"),
                deposit_reference_no=data.get("deposit_reference_no", ""),
                van_number=data.get("van_number", ""),
                transport_boy_name=data.get("transport_boy_name", ""),
                transport_boy_phone=data.get("transport_boy_phone", ""),
                van_fare=data.get("van_fare") or Decimal("0.00"),
                transport_notes=data.get("transport_notes", ""),
            )
        except DjangoValidationError as exc:
            detail = exc.message_dict if hasattr(exc, "message_dict") else {"detail": exc.messages}
            return Response(detail, status=status.HTTP_400_BAD_REQUEST)

        from contracts.services.contract_pdf_service import generate_contract_pdf_for_subscription
        generate_contract_pdf_for_subscription(subscription=subscription, performed_by=request.user)

        refreshed = get_subscription_detail_queryset().get(pk=subscription.pk)
        return Response(
            SubscriptionAdminDetailSerializer(refreshed, context={"request": request}).data,
            status=status.HTTP_201_CREATED,
        )


class AdminRentContractPdfView(APIView):
    permission_classes = [IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        subscription = (
            Subscription.objects.select_related("customer", "product", "rent_profile")
            .filter(pk=pk, plan_type=PlanType.RENT)
            .first()
        )
        if subscription is None or not hasattr(subscription, "rent_profile"):
            return Response({"detail": "Rent contract not found."}, status=status.HTTP_404_NOT_FOUND)
        pdf_bytes = render_rent_contract_pdf(contract=subscription.rent_profile)
        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        response["Content-Disposition"] = (
            f'attachment; filename="rent-contract-{subscription.id}.pdf"'
        )
        return response


class AdminLeaseContractPdfView(APIView):
    permission_classes = [IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        subscription = (
            Subscription.objects.select_related("customer", "product", "lease_profile")
            .filter(pk=pk, plan_type=PlanType.LEASE)
            .first()
        )
        if subscription is None or not hasattr(subscription, "lease_profile"):
            return Response({"detail": "Lease contract not found."}, status=status.HTTP_404_NOT_FOUND)
        pdf_bytes = render_lease_contract_pdf(contract=subscription.lease_profile)
        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        response["Content-Disposition"] = (
            f'attachment; filename="lease-contract-{subscription.id}.pdf"'
        )
        return response


class AdminSubscriptionContractPdfView(APIView):
    """Unified admin contract PDF download/inline view for EMI, RENT, and LEASE."""

    permission_classes = [IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        subscription = (
            Subscription.objects.select_related(
                "customer", "product", "batch", "lucky_id", "rent_profile", "lease_profile"
            )
            .filter(pk=pk)
            .first()
        )
        if subscription is None:
            return Response({"detail": "Contract not found."}, status=status.HTTP_404_NOT_FOUND)

        if subscription.plan_type == PlanType.RENT and hasattr(subscription, "rent_profile"):
            pdf_bytes = render_rent_contract_pdf(contract=subscription.rent_profile)
            filename = f"rent-contract-{subscription.id}.pdf"
        elif subscription.plan_type == PlanType.LEASE and hasattr(subscription, "lease_profile"):
            pdf_bytes = render_lease_contract_pdf(contract=subscription.lease_profile)
            filename = f"lease-contract-{subscription.id}.pdf"
        elif subscription.plan_type == PlanType.EMI:
            from contracts.services.contract_pdf_service import render_advance_emi_contract_pdf

            pdf_bytes = render_advance_emi_contract_pdf(subscription=subscription)
            filename = f"sfemi-contract-{subscription.id}.pdf"
        else:
            return Response(
                {"detail": "Contract PDF not available for this subscription."},
                status=status.HTTP_404_NOT_FOUND,
            )

        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        disposition = (
            "inline"
            if str(request.query_params.get("inline") or "").strip().lower() in ("1", "true", "yes")
            else "attachment"
        )
        response["Content-Disposition"] = f'{disposition}; filename="{filename}"'
        return response


class AdminReturnInspectionPdfView(APIView):
    permission_classes = [IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        inspection = (
            RentLeaseReturnInspection.objects.select_related("subscription", "subscription__customer")
            .filter(pk=pk)
            .first()
        )
        if inspection is None:
            return Response({"detail": "Return inspection not found."}, status=status.HTTP_404_NOT_FOUND)
        pdf_bytes = render_return_inspection_pdf(return_or_inspection_record=inspection)
        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        response["Content-Disposition"] = (
            f'attachment; filename="return-inspection-{inspection.id}.pdf"'
        )
        return response


# ─── Contract Lifecycle ───────────────────────────────────────────────────────

class ContractApproveView(APIView):
    """POST /api/v1/admin/contracts/<id>/approve/"""
    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request, pk):
        sub = _get_subscription_or_404(pk)
        if sub is None:
            return Response({"detail": "Contract not found."}, status=status.HTTP_404_NOT_FOUND)

        from contracts.services.contract_lifecycle_service import approve_contract
        from django.core.exceptions import ValidationError
        try:
            sub = approve_contract(subscription=sub, performed_by=request.user)
        except ValidationError as exc:
            return Response({"detail": exc.message_dict if hasattr(exc, "message_dict") else str(exc)},
                            status=status.HTTP_400_BAD_REQUEST)

        refreshed = get_subscription_detail_queryset().get(pk=sub.pk)
        return Response(SubscriptionAdminDetailSerializer(refreshed, context={"request": request}).data)


class ContractPreActivationModifyView(APIView):
    """POST / PUT /api/v1/admin/contracts/<id>/modify/
    
    Allows admin to fully modify a contract (Advance EMI, Rent, or Lease)
    before activation.
    If the contract is active or terms locked, returns HTTP 400 directing admin
    to the Contract Amendment workflow.
    """
    permission_classes = [IsAuthenticated, IsAdmin]

    def put(self, request, pk):
        return self._modify(request, pk)

    def post(self, request, pk):
        return self._modify(request, pk)

    def _modify(self, request, pk):
        sub = _get_subscription_or_404(pk)
        if sub is None:
            return Response({"detail": "Contract not found."}, status=status.HTTP_404_NOT_FOUND)

        from contracts.services.contract_lifecycle_service import modify_pre_activation_contract
        from django.core.exceptions import ValidationError
        try:
            sub = modify_pre_activation_contract(
                subscription=sub,
                performed_by=request.user,
                data=request.data,
            )
        except ValidationError as exc:
            detail = exc.message_dict if hasattr(exc, "message_dict") else {"detail": exc.messages if hasattr(exc, "messages") else str(exc)}
            return Response(detail, status=status.HTTP_400_BAD_REQUEST)

        refreshed = get_subscription_detail_queryset().get(pk=sub.pk)
        return Response(SubscriptionAdminDetailSerializer(refreshed, context={"request": request}).data)


class ContractActivateView(APIView):
    """POST /api/v1/admin/contracts/<id>/activate/"""
    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request, pk):
        sub = _get_subscription_or_404(pk)
        if sub is None:
            return Response({"detail": "Contract not found."}, status=status.HTTP_404_NOT_FOUND)

        from contracts.services.contract_lifecycle_service import activate_contract
        from django.core.exceptions import ValidationError
        try:
            sub = activate_contract(subscription=sub, performed_by=request.user)
        except ValidationError as exc:
            return Response({"detail": exc.message_dict if hasattr(exc, "message_dict") else str(exc)},
                            status=status.HTTP_400_BAD_REQUEST)

        refreshed = get_subscription_detail_queryset().get(pk=sub.pk)
        return Response(SubscriptionAdminDetailSerializer(refreshed, context={"request": request}).data)


class ContractCancelView(APIView):
    """POST /api/v1/admin/contracts/<id>/cancel/"""
    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request, pk):
        sub = _get_subscription_or_404(pk)
        if sub is None:
            return Response({"detail": "Contract not found."}, status=status.HTTP_404_NOT_FOUND)

        reason = (request.data.get("reason") or "").strip()
        force = bool(request.data.get("force_after_activation", False))

        from contracts.services.operational_cancellation_service import cancel_subscription
        from django.core.exceptions import ValidationError
        try:
            cancel_subscription(
                subscription_id=sub.id,
                actor=request.user,
                reason=reason,
                force_after_activation=force,
            )
        except ValidationError as exc:
            return Response({"detail": exc.message_dict if hasattr(exc, "message_dict") else str(exc)},
                            status=status.HTTP_400_BAD_REQUEST)

        refreshed = get_subscription_detail_queryset().get(pk=sub.pk)
        return Response(SubscriptionAdminDetailSerializer(refreshed, context={"request": request}).data)


class ContractCloseView(APIView):
    """POST /api/v1/admin/contracts/<id>/close/"""
    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request, pk):
        sub = _get_subscription_or_404(pk)
        if sub is None:
            return Response({"detail": "Contract not found."}, status=status.HTTP_404_NOT_FOUND)

        from contracts.services.contract_lifecycle_service import close_contract
        from django.core.exceptions import ValidationError
        try:
            sub = close_contract(subscription=sub, performed_by=request.user)
        except ValidationError as exc:
            return Response({"detail": exc.message_dict if hasattr(exc, "message_dict") else str(exc)},
                            status=status.HTTP_400_BAD_REQUEST)

        refreshed = get_subscription_detail_queryset().get(pk=sub.pk)
        return Response(SubscriptionAdminDetailSerializer(refreshed, context={"request": request}).data)


class ContractSettleView(APIView):
    """GET/POST /api/v1/admin/contracts/<id>/settle/

    Rent/lease only. GET previews the settlement; POST refunds the deposit,
    cancels unused months (optionally waives earned unpaid rent) and closes or
    cancels the contract in one transaction.
    """
    permission_classes = [IsAuthenticated, IsAdmin]

    def get(self, request, pk):
        sub = Subscription.objects.filter(pk=pk).first()
        if sub is None:
            return Response({"detail": "Contract not found."}, status=status.HTTP_404_NOT_FOUND)
        from contracts.services.rent_lease_settlement_service import build_settlement_preview

        return Response(build_settlement_preview(sub))

    def post(self, request, pk):
        if not Subscription.objects.filter(pk=pk).exists():
            return Response({"detail": "Contract not found."}, status=status.HTTP_404_NOT_FOUND)
        from django.core.exceptions import ValidationError
        from contracts.services.rent_lease_settlement_service import settle_rent_lease_contract

        data = request.data
        finance_account_id = data.get("finance_account_id")
        try:
            result = settle_rent_lease_contract(
                subscription_id=pk,
                action=data.get("action") or "",
                performed_by=request.user,
                reason=data.get("reason") or "",
                waive_unpaid_rent=str(data.get("waive_unpaid_rent", "")).lower() in {"true", "1", "yes"},
                deduction_amount=data.get("deduction_amount") or None,
                deduction_reason=data.get("deduction_reason") or "",
                finance_account_id=int(finance_account_id) if str(finance_account_id or "").isdigit() else None,
                payment_method=(data.get("payment_method") or "CASH").strip().upper(),
                payment_date=data.get("payment_date") or None,
                reference_no=(data.get("reference_no") or "").strip(),
            )
        except PermissionError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_403_FORBIDDEN)
        except ValidationError as exc:
            return Response(
                exc.message_dict if hasattr(exc, "message_dict") else {"detail": " ".join(exc.messages)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response(result)


# ─── Contract Amendments ──────────────────────────────────────────────────────

class _AmendmentSerializer(serializers.ModelSerializer):
    class Meta:
        model = ContractAmendment
        fields = [
            "id", "subscription", "amendment_type", "status",
            "previous_values", "new_values", "reason",
            "requested_by", "approved_by", "approved_at",
            "rejection_reason", "applied_at", "notes", "created_at",
        ]
        read_only_fields = [
            "id", "status", "requested_by", "approved_by", "approved_at",
            "rejection_reason", "applied_at", "created_at",
        ]


class ContractAmendmentListCreateView(APIView):
    """GET /api/v1/admin/contracts/<id>/amendments/
       POST /api/v1/admin/contracts/<id>/amendments/"""
    permission_classes = [IsAuthenticated, IsAdmin]

    def get(self, request, pk):
        amendments = ContractAmendment.objects.filter(subscription_id=pk).order_by("-created_at")
        data = _AmendmentSerializer(amendments, many=True).data
        return Response(data)

    def post(self, request, pk):
        sub = _get_subscription_or_404(pk)
        if sub is None:
            return Response({"detail": "Contract not found."}, status=status.HTTP_404_NOT_FOUND)

        from contracts.services.contract_amendment_service import create_amendment
        from django.core.exceptions import ValidationError
        try:
            amendment = create_amendment(
                subscription=sub,
                amendment_type=request.data.get("amendment_type", ""),
                previous_values=request.data.get("previous_values", {}),
                new_values=request.data.get("new_values", {}),
                reason=request.data.get("reason", ""),
                requested_by=request.user,
                notes=request.data.get("notes", ""),
            )
        except ValidationError as exc:
            return Response({"detail": exc.message_dict if hasattr(exc, "message_dict") else str(exc)},
                            status=status.HTTP_400_BAD_REQUEST)

        return Response(_AmendmentSerializer(amendment).data, status=status.HTTP_201_CREATED)


class ContractAmendmentApproveView(APIView):
    """POST /api/v1/admin/contracts/amendments/<amendment_id>/approve/"""
    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request, amendment_id):
        try:
            amendment = ContractAmendment.objects.get(pk=amendment_id)
        except ContractAmendment.DoesNotExist:
            return Response({"detail": "Amendment not found."}, status=status.HTTP_404_NOT_FOUND)

        from contracts.services.contract_amendment_service import approve_amendment
        from django.core.exceptions import ValidationError
        try:
            amendment = approve_amendment(amendment=amendment, approved_by=request.user)
        except ValidationError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return Response(_AmendmentSerializer(amendment).data)


class ContractAmendmentRejectView(APIView):
    """POST /api/v1/admin/contracts/amendments/<amendment_id>/reject/"""
    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request, amendment_id):
        try:
            amendment = ContractAmendment.objects.get(pk=amendment_id)
        except ContractAmendment.DoesNotExist:
            return Response({"detail": "Amendment not found."}, status=status.HTTP_404_NOT_FOUND)

        from contracts.services.contract_amendment_service import reject_amendment
        from django.core.exceptions import ValidationError
        try:
            amendment = reject_amendment(
                amendment=amendment,
                rejected_by=request.user,
                rejection_reason=request.data.get("rejection_reason", ""),
            )
        except ValidationError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return Response(_AmendmentSerializer(amendment).data)


class ContractAmendmentApplyView(APIView):
    """POST /api/v1/admin/contracts/amendments/<amendment_id>/apply/"""
    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request, amendment_id):
        try:
            amendment = ContractAmendment.objects.get(pk=amendment_id)
        except ContractAmendment.DoesNotExist:
            return Response({"detail": "Amendment not found."}, status=status.HTTP_404_NOT_FOUND)

        from contracts.services.contract_amendment_service import apply_amendment
        from django.core.exceptions import ValidationError
        try:
            # Legacy lifecycle endpoint kept for backward-compatible clients only.
            # It delegates to the guarded amendment service and must not grow
            # direct PRODUCT_UPGRADE, repricing, EMI, payment, accounting,
            # reconciliation, inventory, delivery, lucky ID, or batch behavior.
            amendment = apply_amendment(amendment=amendment, applied_by=request.user)
        except ValidationError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return Response(_AmendmentSerializer(amendment).data)


# ─── Product Possession ───────────────────────────────────────────────────────

class _PossessionSerializer(serializers.ModelSerializer):
    return_date_history = serializers.SerializerMethodField()

    class Meta:
        model = ProductPossession
        fields = [
            "id", "subscription", "product", "customer", "status",
            "handover_date", "expected_return_date", "actual_return_date",
            "handover_condition_notes", "return_condition_notes",
            "serial_number", "handed_over_by", "returned_to", "created_at", "updated_at",
            "return_date_history",
        ]
        read_only_fields = ["id", "subscription", "product", "customer", "created_at", "updated_at", "return_date_history"]

    def get_return_date_history(self, obj):
        from deliveries.services.product_possession_service import get_return_date_history
        return get_return_date_history(obj.subscription_id)


class ContractPossessionView(APIView):
    """GET/POST /api/v1/admin/contracts/<id>/possession/"""
    permission_classes = [IsAuthenticated, IsAdmin]

    def get(self, request, pk):
        possession = ProductPossession.objects.filter(subscription_id=pk).first()
        if not possession:
            return Response({"detail": "No possession record found."}, status=status.HTTP_404_NOT_FOUND)
        return Response(_PossessionSerializer(possession).data)

    def post(self, request, pk):
        sub = _get_subscription_or_404(pk)
        if sub is None:
            return Response({"detail": "Contract not found."}, status=status.HTTP_404_NOT_FOUND)

        from deliveries.services.product_possession_service import create_possession_record
        from django.core.exceptions import ValidationError
        try:
            possession = create_possession_record(
                subscription=sub,
                expected_return_date=request.data.get("expected_return_date"),
                serial_number=request.data.get("serial_number", ""),
                handover_condition_notes=request.data.get("handover_condition_notes", ""),
                performed_by=request.user,
            )
        except ValidationError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return Response(_PossessionSerializer(possession).data, status=status.HTTP_201_CREATED)


class ContractHandoverView(APIView):
    """POST /api/v1/admin/contracts/<id>/possession/handover/"""
    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request, pk):
        possession = ProductPossession.objects.filter(subscription_id=pk).first()
        if not possession:
            return Response({"detail": "No possession record found."}, status=status.HTTP_404_NOT_FOUND)

        from deliveries.services.product_possession_service import record_handover
        from django.core.exceptions import ValidationError
        try:
            possession = record_handover(
                possession=possession,
                handed_over_by=request.user,
                handover_date=request.data.get("handover_date"),
                handover_condition_notes=request.data.get("handover_condition_notes", ""),
            )
        except ValidationError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return Response(_PossessionSerializer(possession).data)


class ContractInitiateReturnView(APIView):
    """POST /api/v1/admin/contracts/<id>/possession/return/"""
    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request, pk):
        possession = ProductPossession.objects.filter(subscription_id=pk).first()
        if not possession:
            return Response({"detail": "No possession record found."}, status=status.HTTP_404_NOT_FOUND)

        from deliveries.services.product_possession_service import initiate_return
        from django.core.exceptions import ValidationError
        try:
            possession = initiate_return(
                possession=possession,
                performed_by=request.user,
                actual_return_date=request.data.get("actual_return_date"),
                return_condition_notes=request.data.get("return_condition_notes", ""),
            )
        except ValidationError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return Response(_PossessionSerializer(possession).data)


class ContractAmendReturnDateView(APIView):
    """POST/PATCH /api/v1/admin/contracts/<id>/possession/return-date/"""
    permission_classes = [IsAuthenticated, IsAdmin]

    def _handle(self, request, pk):
        possession = ProductPossession.objects.filter(subscription_id=pk).first()
        if not possession:
            return Response({"detail": "No possession record found."}, status=status.HTTP_404_NOT_FOUND)

        from deliveries.services.product_possession_service import amend_return_date
        from django.core.exceptions import ValidationError
        try:
            possession = amend_return_date(
                possession=possession,
                performed_by=request.user,
                expected_return_date=request.data.get("expected_return_date"),
                actual_return_date=request.data.get("actual_return_date"),
                reason=request.data.get("reason", ""),
                return_condition_notes=request.data.get("return_condition_notes", ""),
            )
        except ValidationError as exc:
            msg = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": msg}, status=status.HTTP_400_BAD_REQUEST)

        return Response(_PossessionSerializer(possession).data)

    def post(self, request, pk):
        return self._handle(request, pk)

    def patch(self, request, pk):
        return self._handle(request, pk)


# ─── Return Inspections ───────────────────────────────────────────────────────

class _InspectionSerializer(serializers.ModelSerializer):
    total_deduction_amount = serializers.SerializerMethodField()
    target_stock_location_name = serializers.CharField(source="target_stock_location.name", read_only=True, default=None)
    repair_vendor_name = serializers.CharField(source="repair_vendor.name", read_only=True, default=None)
    maintenance_order_no = serializers.CharField(source="maintenance_order.order_no", read_only=True, default=None)

    class Meta:
        model = RentLeaseReturnInspection
        fields = [
            "id", "subscription", "status", "outcome", "inspection_date",
            "condition_recorded", "damage_notes",
            "damage_deduction_amount", "unpaid_rent_deduction_amount",
            "late_fee_deduction_amount", "transport_deduction_amount",
            "total_deduction_amount",
            "deposit_refund_amount", "deposit_refund_approved",
            "approved_at", "stock_routing_notes",
            "target_stock_location", "target_stock_location_name",
            "repair_vendor", "repair_vendor_name",
            "maintenance_order", "maintenance_order_no",
            "item_inspections",
            "inspected_by", "approved_by", "created_at", "updated_at",
        ]
        read_only_fields = [
            "id", "subscription", "total_deduction_amount",
            "target_stock_location_name", "repair_vendor_name",
            "maintenance_order", "maintenance_order_no",
            "created_at", "updated_at",
        ]

    def get_total_deduction_amount(self, obj):
        return f"{obj.total_deduction_amount:.2f}"


class ContractReturnInspectionView(APIView):
    """GET/POST /api/v1/admin/contracts/<id>/return-inspection/"""
    permission_classes = [IsAuthenticated, IsAdmin]

    def get(self, request, pk):
        inspection = (
            RentLeaseReturnInspection.objects.select_related(
                "target_stock_location", "repair_vendor", "maintenance_order", "subscription"
            )
            .filter(subscription_id=pk)
            .first()
        )
        if not inspection:
            return Response({"detail": "No inspection found."}, status=status.HTTP_404_NOT_FOUND)

        from accounting.models import Vendor
        from contracts.models import ContractItem
        from inventory.models import StockLocation
        from subscriptions.models import (
            RentLeaseBillingDemand,
            RentLeaseDemandStatus,
            RentLeaseDemandType,
            RentLeaseDepositTransaction,
            RentLeaseDepositTransactionStatus,
            RentLeaseDepositTransactionType,
        )
        from decimal import Decimal
        from django.db.models import Sum

        data = _InspectionSerializer(inspection).data
        sub = inspection.subscription
        dep_demand = RentLeaseBillingDemand.objects.filter(
            subscription=sub, demand_type=RentLeaseDemandType.SECURITY_DEPOSIT
        ).first()
        unpaid_rent_total = sum(
            max(Decimal(str(d.amount or 0)) - Decimal(str(d.collected_amount or 0)), Decimal("0.00"))
            for d in RentLeaseBillingDemand.objects.filter(
                subscription=sub,
                demand_type__in=[RentLeaseDemandType.RENT_MONTHLY, RentLeaseDemandType.LEASE_MONTHLY],
            ).exclude(status__in=[RentLeaseDemandStatus.PAID, RentLeaseDemandStatus.CANCELLED, RentLeaseDemandStatus.WAIVED])
        )
        refund_paid = (
            RentLeaseDepositTransaction.objects.filter(
                subscription=sub,
                transaction_type__in=[RentLeaseDepositTransactionType.REFUNDED, RentLeaseDepositTransactionType.DEPOSIT_REFUND],
            )
            .exclude(status__in=[RentLeaseDepositTransactionStatus.VOIDED, RentLeaseDepositTransactionStatus.REVERSED])
            .aggregate(t=Sum("amount"))["t"]
            or Decimal("0.00")
        )
        refund_required = Decimal(str(inspection.deposit_refund_amount or 0))
        data["settlement_checklist"] = {
            "inspection_approved": inspection.status == "APPROVED",
            "deposit_collected": f"{(dep_demand.collected_amount if dep_demand else Decimal('0.00')):.2f}",
            "deposit_refundable_remaining": f"{(dep_demand.refundable_amount if dep_demand else Decimal('0.00')):.2f}",
            "unpaid_rent_balance": f"{unpaid_rent_total:.2f}",
            "rent_cleared": unpaid_rent_total <= Decimal("0.00"),
            "refund_paid_total": f"{refund_paid:.2f}",
            "refund_settled": (not inspection.deposit_refund_approved) or (refund_paid >= refund_required),
            "stock_routed": inspection.status == "APPROVED",
            "repair_order_no": inspection.maintenance_order.order_no if inspection.maintenance_order_id else None,
            "ready_to_close": (
                inspection.status == "APPROVED"
                and unpaid_rent_total <= Decimal("0.00")
                and refund_paid >= refund_required
            ),
        }
        data["contract_items"] = [
            {
                "id": ci.id,
                "product_id": ci.product_id,
                "product_name": ci.product.name if ci.product else f"Item #{ci.id}",
                "quantity": ci.quantity,
            }
            for ci in ContractItem.objects.filter(subscription=sub).select_related("product").order_by("id")
        ]
        data["stock_locations"] = list(
            StockLocation.objects.order_by("name").values("id", "code", "name")[:50]
        )
        data["vendors"] = list(
            Vendor.objects.filter(is_active=True).order_by("name").values("id", "vendor_code", "name", "phone")[:100]
        )
        return Response(data)

    def post(self, request, pk):
        sub = _get_subscription_or_404(pk)
        if sub is None:
            return Response({"detail": "Contract not found."}, status=status.HTTP_404_NOT_FOUND)

        from deliveries.services.return_inspection_service import create_return_inspection
        from django.core.exceptions import ValidationError
        try:
            inspection = create_return_inspection(subscription=sub, performed_by=request.user)
        except ValidationError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return Response(_InspectionSerializer(inspection).data, status=status.HTTP_201_CREATED)


class ContractReturnInspectionRecordView(APIView):
    """POST /api/v1/admin/contracts/<id>/return-inspection/record/"""
    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request, pk):
        inspection = RentLeaseReturnInspection.objects.filter(subscription_id=pk).first()
        if not inspection:
            return Response({"detail": "No inspection found."}, status=status.HTTP_404_NOT_FOUND)

        from deliveries.services.return_inspection_service import record_inspection
        from django.core.exceptions import ValidationError
        from decimal import Decimal, InvalidOperation
        try:
            cond = request.data.get("condition_recorded") or request.data.get("condition") or "NOT_ASSESSED"
            damage = Decimal(str(request.data.get("damage_deduction_amount", "0") or "0"))
            rent_offset = Decimal(str(request.data.get("unpaid_rent_deduction_amount", "0") or "0"))
            late_fee = Decimal(str(request.data.get("late_fee_deduction_amount", "0") or "0"))
            transport = Decimal(str(request.data.get("transport_deduction_amount", "0") or "0"))
            refund = Decimal(str(request.data.get("deposit_refund_amount", "0") or "0"))
            inspection = record_inspection(
                inspection=inspection,
                inspected_by=request.user,
                condition=cond,
                outcome=request.data.get("outcome", ""),
                damage_notes=request.data.get("damage_notes", ""),
                damage_deduction_amount=damage,
                unpaid_rent_deduction_amount=rent_offset,
                late_fee_deduction_amount=late_fee,
                transport_deduction_amount=transport,
                deposit_refund_amount=refund,
                inspection_date=request.data.get("inspection_date"),
                stock_routing_notes=request.data.get("stock_routing_notes", ""),
                target_stock_location_id=request.data.get("target_stock_location"),
                repair_vendor_id=request.data.get("repair_vendor"),
                item_inspections=request.data.get("item_inspections"),
            )
        except (ValidationError, InvalidOperation, ValueError) as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return Response(_InspectionSerializer(inspection).data)


class ContractReturnInspectionApproveView(APIView):
    """POST /api/v1/admin/contracts/<id>/return-inspection/approve/"""
    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request, pk):
        inspection = RentLeaseReturnInspection.objects.filter(subscription_id=pk).first()
        if not inspection:
            return Response({"detail": "No inspection found."}, status=status.HTTP_404_NOT_FOUND)

        from deliveries.services.return_inspection_service import approve_inspection
        from django.core.exceptions import ValidationError
        custom_asset_code = str(request.data.get("asset_code") or "").strip()
        try:
            inspection = approve_inspection(
                inspection=inspection,
                approved_by=request.user,
                custom_asset_code=custom_asset_code,
            )
        except ValidationError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return Response(_InspectionSerializer(inspection).data)


# ─── Unified Contract Dates Setup, Amendment & Overstay Daily Charge ──────────

class ContractDatesView(APIView):
    """GET/POST/PATCH /api/v1/admin/contracts/<id>/dates/

    Canonical rent/lease actual dates setup & audited amendment endpoint:
    - rent_start_date (Subscription.start_date)
    - collection_start_date
    - security_deposit_date
    - handover_date
    - expected_return_date (contract end date)
    - actual_return_date
    - overstay_days_basis (1..31, default 30)
    - item_overstay_rates ([{contract_item_id, overstay_daily_yield_percent}])
    """
    permission_classes = [IsAuthenticated, IsAdmin]

    def get(self, request, pk):
        sub = Subscription.objects.filter(pk=pk).first()
        if sub is None:
            return Response({"detail": "Contract not found."}, status=status.HTTP_404_NOT_FOUND)
        if sub.plan_type not in (PlanType.RENT, PlanType.LEASE):
            return Response(
                {"detail": "Contract dates setup applies only to RENT and LEASE contracts."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        from contracts.services.rent_lease_billing_service import get_contract_dates_snapshot

        return Response(get_contract_dates_snapshot(sub))

    def _amend(self, request, pk):
        sub = Subscription.objects.filter(pk=pk).first()
        if sub is None:
            return Response({"detail": "Contract not found."}, status=status.HTTP_404_NOT_FOUND)
        if sub.plan_type not in (PlanType.RENT, PlanType.LEASE):
            return Response(
                {"detail": "Contract date amendments apply only to RENT and LEASE contracts."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        from django.core.exceptions import ValidationError
        from contracts.services.rent_lease_billing_service import amend_rent_lease_contract_dates

        data = request.data
        try:
            snapshot = amend_rent_lease_contract_dates(
                subscription=sub,
                performed_by=request.user,
                reason=data.get("reason") or "",
                rent_start_date=data.get("rent_start_date"),
                collection_start_date=data.get("collection_start_date"),
                security_deposit_date=data.get("security_deposit_date"),
                handover_date=data.get("handover_date"),
                expected_return_date=data.get("expected_return_date"),
                actual_return_date=data.get("actual_return_date"),
                overstay_days_basis=data.get("overstay_days_basis"),
                item_overstay_rates=data.get("item_overstay_rates"),
                notes=data.get("notes") or "",
            )
        except ValidationError as exc:
            detail = (
                exc.message_dict
                if hasattr(exc, "message_dict")
                else {"detail": " ".join(exc.messages)}
            )
            return Response(detail, status=status.HTTP_400_BAD_REQUEST)
        return Response(snapshot)

    def post(self, request, pk):
        return self._amend(request, pk)

    def patch(self, request, pk):
        return self._amend(request, pk)


class ContractOverstayChargeView(APIView):
    """GET/POST /api/v1/admin/contracts/<id>/overstay/

    GET previews per-item daily-yield overstay charges past the contract end date.
    POST deducts the calculated (or capped explicit) overstay charge from the
    security deposit as an append-only OVERSTAY_CHARGE transaction.
    """
    permission_classes = [IsAuthenticated, IsAdmin]

    def get(self, request, pk):
        sub = Subscription.objects.filter(pk=pk).first()
        if sub is None:
            return Response({"detail": "Contract not found."}, status=status.HTTP_404_NOT_FOUND)
        if sub.plan_type not in (PlanType.RENT, PlanType.LEASE):
            return Response(
                {"detail": "Overstay charges apply only to RENT and LEASE contracts."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        from django.core.exceptions import ValidationError
        from contracts.services.rent_lease_billing_service import calculate_rent_lease_overstay_preview

        try:
            preview = calculate_rent_lease_overstay_preview(
                subscription=sub,
                as_of_date=request.query_params.get("as_of_date"),
                days_basis=request.query_params.get("days_basis"),
            )
        except ValidationError as exc:
            detail = (
                exc.message_dict
                if hasattr(exc, "message_dict")
                else {"detail": " ".join(exc.messages)}
            )
            return Response(detail, status=status.HTTP_400_BAD_REQUEST)
        return Response(preview)

    def post(self, request, pk):
        sub = Subscription.objects.filter(pk=pk).first()
        if sub is None:
            return Response({"detail": "Contract not found."}, status=status.HTTP_404_NOT_FOUND)
        if sub.plan_type not in (PlanType.RENT, PlanType.LEASE):
            return Response(
                {"detail": "Overstay charges apply only to RENT and LEASE contracts."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        from decimal import InvalidOperation
        from django.core.exceptions import ValidationError
        from contracts.services.rent_lease_billing_service import charge_overstay_from_security_deposit

        data = request.data
        try:
            result = charge_overstay_from_security_deposit(
                subscription=sub,
                performed_by=request.user,
                as_of_date=data.get("as_of_date"),
                days_basis=data.get("days_basis"),
                item_rate_overrides=data.get("item_rate_overrides"),
                charge_amount=data.get("charge_amount"),
                reason=data.get("reason") or "",
                idempotency_key=data.get("idempotency_key") or "",
            )
        except (ValidationError, InvalidOperation, ValueError) as exc:
            detail = (
                exc.message_dict
                if hasattr(exc, "message_dict")
                else {"detail": " ".join(exc.messages) if hasattr(exc, "messages") else str(exc)}
            )
            return Response(detail, status=status.HTTP_400_BAD_REQUEST)
        return Response(result)
