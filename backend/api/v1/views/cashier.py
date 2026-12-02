from decimal import Decimal

from django.db.models import Q, Sum
from django.utils import timezone
from rest_framework import permissions, status
from rest_framework.response import Response
from rest_framework.views import APIView

from accounting.models import FinanceAccount, FinanceAccountKind
from accounting.services.finance_account_readiness import FinanceAccountPostingReadinessError
from accounts.capabilities import require_capability
from api.v1.permissions import IsCashierOrAdmin
from api.v1.serializers.accounting import FinanceAccountSerializer
from api.v1.serializers.finance_operations import (
    CashierAdvanceCollectionSerializer,
    CashierPaymentCollectionSerializer,
)
from api.v1.serializers.billing import DirectSaleCollectionSerializer
from billing.models import DirectSale
from core.services.operational_visibility import invoice_active_q
from billing.services.direct_sale_collection_service import collect_direct_sale_payment
from branch_control.services.branch_service import (
    assigned_counter_for_user,
    scope_queryset_to_user_branches,
)
from payments.services.customer_advance_service import CustomerAdvanceService
from payments.services.payment_collection_service import PaymentCollectionService


def _value_error_payload(exc: ValueError):
    if isinstance(exc, FinanceAccountPostingReadinessError):
        return exc.as_payload()
    return {"detail": str(exc)}


def _outstanding_direct_sale_queryset(*, user):
    queryset = (
        DirectSale.objects.select_related(
            "customer",
            "branch",
            "cash_counter",
            "finance_account",
        )
        .prefetch_related("billing_invoices")
        .filter(status="INVOICED", balance_total__gt=Decimal("0.00"))
        .filter(invoice_active_q(prefix="billing_invoices__"))
        .filter(billing_invoices__status="POSTED")
        .distinct()
        .order_by("sale_date", "id")
    )
    return scope_queryset_to_user_branches(
        queryset,
        user=user,
        field_name="branch_id",
    )


def _serialize_cashier_direct_sale_result(sale: DirectSale):
    latest_invoice = sale.billing_invoices.order_by("-id").first()
    return {
        "direct_sale_id": sale.id,
        "sale_no": sale.sale_no,
        "sale_date": sale.sale_date,
        "status": sale.status,
        "customer_id": sale.customer_id,
        "customer_name": sale.customer_name_snapshot or getattr(sale.customer, "name", ""),
        "customer_phone": sale.customer_phone_snapshot or getattr(sale.customer, "phone", ""),
        "branch_id": sale.branch_id,
        "branch_code": getattr(sale.branch, "code", None),
        "branch_name": getattr(sale.branch, "name", None),
        "cash_counter_id": sale.cash_counter_id,
        "cash_counter_code": getattr(sale.cash_counter, "code", None),
        "cash_counter_name": getattr(sale.cash_counter, "name", None),
        "finance_account_id": sale.finance_account_id,
        "finance_account_name": getattr(sale.finance_account, "name", None),
        "grand_total": str(sale.grand_total),
        "received_total": str(sale.received_total),
        "balance_total": str(sale.balance_total),
        "billing_invoice_id": getattr(latest_invoice, "id", None),
        "billing_invoice_no": getattr(latest_invoice, "document_no", None),
        "billing_invoice_status": getattr(latest_invoice, "status", None),
    }


class CashierFinanceAccountListView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsCashierOrAdmin]

    def get(self, request, *args, **kwargs):
        from accounting.services.finance_account_collection_guard import (
            filter_finance_accounts_for_payment_collection,
        )

        queryset = FinanceAccount.objects.select_related("chart_account", "branch")
        queryset = filter_finance_accounts_for_payment_collection(queryset)

        role = (getattr(request.user, "role", "") or "").upper()
        assigned_counter = assigned_counter_for_user(request.user)

        if role != "ADMIN":
            # Cash collection is strictly branch + counter-scoped; Bank/UPI accounts are unified across branches.
            cash_qs = scope_queryset_to_user_branches(
                queryset.filter(kind=FinanceAccountKind.CASH),
                user=request.user,
                field_name="branch_id",
            )
            if assigned_counter is not None and assigned_counter.finance_account_id:
                cash_qs = cash_qs.filter(pk=assigned_counter.finance_account_id)
            digital_qs = queryset.filter(
                kind__in=[FinanceAccountKind.BANK, FinanceAccountKind.UPI]
            )
            queryset = (cash_qs | digital_qs).distinct()

        is_active = request.query_params.get("is_active")
        if is_active is not None:
            queryset = queryset.filter(
                is_active=is_active in {"1", "true", "TRUE", "yes", "YES"}
            )

        kind = (request.query_params.get("kind") or "").strip().upper()
        if kind:
            queryset = queryset.filter(kind=kind)

        try:
            page_size = int(request.query_params.get("page_size") or 100)
        except (TypeError, ValueError):
            page_size = 100
        page_size = max(1, min(page_size, 200))

        rows = list(queryset.order_by("kind", "name", "id")[:page_size])
        payload = FinanceAccountSerializer(
            rows,
            many=True,
            context={"request": request},
        ).data
        for item in payload:
            is_cash = (item.get("kind") or "").upper() == FinanceAccountKind.CASH
            item["collection_scope"] = "COUNTER_CASH" if is_cash else "UNIFIED_DIGITAL"
            if is_cash and assigned_counter is not None:
                item["counter_id"] = assigned_counter.id
                item["counter_code"] = assigned_counter.code
                item["counter_name"] = assigned_counter.name
            else:
                item["counter_id"] = None
                item["counter_code"] = None
                item["counter_name"] = None

        counter_summary = (
            {
                "id": assigned_counter.id,
                "code": assigned_counter.code,
                "name": assigned_counter.name,
                "branch_id": assigned_counter.branch_id,
                "branch_code": getattr(assigned_counter.branch, "code", None),
                "branch_name": getattr(assigned_counter.branch, "name", None),
                "finance_account_id": assigned_counter.finance_account_id,
            }
            if assigned_counter is not None
            else None
        )
        return Response(
            {
                "count": len(payload),
                "next": None,
                "previous": None,
                "assigned_counter": counter_summary,
                "results": payload,
            },
            status=status.HTTP_200_OK,
        )


class CashierCollectPayment(APIView):
    """
    Controlled cashier payment collection endpoint.

    Enterprise rules:
    - Cashier does not create Payment rows directly.
    - All payment writes go through subscriptions.services.payment_service.record_emi_payment.
    - Service owns validation, allocation metadata, ledger posting, audit, and status synchronization.
    """

    permission_classes = [permissions.IsAuthenticated, IsCashierOrAdmin]

    @require_capability("billing.collect")
    def post(self, request, *args, **kwargs):
        serializer = CashierPaymentCollectionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        validated = serializer.validated_data

        try:
            result = PaymentCollectionService.collect_emi_payment(
                emi_id=validated["emi_id"],
                amount=validated["amount"],
                collected_by=request.user,
                method=validated["method"],
                finance_account_id=validated["finance_account_id"],
                reference_no=validated.get("reference_no") or None,
                note=validated.get("note") or None,
                branch_id=validated.get("branch_id"),
                cash_counter_id=validated.get("cash_counter_id"),
                idempotency_key=validated.get("idempotency_key") or None,
            )
        except ValueError as exc:
            return Response(
                _value_error_payload(exc),
                status=status.HTTP_400_BAD_REQUEST,
            )
        except Exception as exc:
            return Response(
                {"detail": f"Payment collection failed: {str(exc)}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        payment = result["payment"]
        emi = result["emi"]
        subscription = result["subscription"]
        finance_account = result.get("finance_account")
        reconciliation = result.get("reconciliation")

        response_status = (
            status.HTTP_201_CREATED
            if result.get("created", True)
            else status.HTTP_200_OK
        )

        return Response(
            {
                "message": (
                    "Payment collected successfully."
                    if result.get("created", True)
                    else "Duplicate reference detected; existing payment returned."
                ),
                "created": result.get("created", True),
                "payment": {
                    "id": payment.id,
                    "amount": str(payment.amount),
                    "method": getattr(payment, "method", None),
                    "reference_no": getattr(payment, "reference_no", None),
                    "payment_date": getattr(payment, "payment_date", None),
                    "created_at": getattr(payment, "created_at", None),
                    "customer_id": getattr(payment, "customer_id", None),
                    "branch_id": getattr(payment, "branch_id", None),
                    "cash_counter_id": getattr(payment, "cash_counter_id", None),
                    "finance_account_id": getattr(payment, "finance_account_id", None),
                    "subscription_id": getattr(payment, "subscription_id", None),
                    "emi_id": getattr(payment, "emi_id", None),
                    "collected_by_id": getattr(payment, "collected_by_id", None),
                    "verified_by_id": getattr(payment, "verified_by_id", None),
                    "allocation_metadata": getattr(payment, "allocation_metadata", {}) or {},
                },
                "emi": {
                    "id": emi.id,
                    "month_no": getattr(emi, "month_no", None),
                    "status": getattr(emi, "status", None),
                    "amount": str(getattr(emi, "amount", "")),
                    "due_date": getattr(emi, "due_date", None),
                },
                "subscription": {
                    "id": subscription.id,
                    "status": getattr(subscription, "status", None),
                    "plan_type": getattr(subscription, "plan_type", None),
                    "total_amount": str(getattr(subscription, "total_amount", "")),
                    "monthly_amount": str(getattr(subscription, "monthly_amount", "")),
                    "customer_id": getattr(subscription, "customer_id", None),
                    "product_id": getattr(subscription, "product_id", None),
                    "batch_id": getattr(subscription, "batch_id", None),
                    "lucky_id": getattr(subscription, "lucky_id_id", None),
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
            status=response_status,
        )


class CashierCollectAdvance(APIView):
    permission_classes = [permissions.IsAuthenticated, IsCashierOrAdmin]

    @require_capability("billing.collect")
    def post(self, request, *args, **kwargs):
        serializer = CashierAdvanceCollectionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        validated = serializer.validated_data

        try:
            advance = CustomerAdvanceService.collect_unapplied_advance(
                customer_id=validated["customer_id"],
                amount=validated["amount"],
                collected_by=request.user,
                finance_account_id=validated["finance_account_id"],
                method=validated["method"],
                reference_no=validated.get("reference_no") or None,
                note=validated.get("note") or None,
                payment_date=validated.get("payment_date") or timezone.localdate(),
                branch_id=validated.get("branch_id"),
                cash_counter_id=validated.get("cash_counter_id"),
                idempotency_key=validated.get("idempotency_key") or None,
            )
        except ValueError as exc:
            return Response(_value_error_payload(exc), status=status.HTTP_400_BAD_REQUEST)

        return Response(
            {
                "success": True,
                "message": "Customer advance collected successfully.",
                "data": {
                    "customer_advance_id": advance.id,
                    "customer_id": advance.customer_id,
                    "finance_account_id": advance.finance_account_id,
                    "amount": str(advance.amount),
                    "unapplied_amount": str(advance.unapplied_amount),
                    "status": advance.status,
                    "reference_no": advance.reference_no,
                    "source_metadata": advance.allocation_metadata or {},
                },
            },
            status=status.HTTP_201_CREATED,
        )


class CashierCollectDirectSalePayment(APIView):
    permission_classes = [permissions.IsAuthenticated, IsCashierOrAdmin]

    @require_capability("billing.collect")
    def post(self, request, *args, **kwargs):
        direct_sale_id = request.data.get("direct_sale_id") or request.data.get("sale_id")
        if direct_sale_id in (None, ""):
            return Response({"detail": "direct_sale_id is required."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            direct_sale_id = int(direct_sale_id)
        except (TypeError, ValueError):
            return Response({"detail": "direct_sale_id must be a valid integer."}, status=status.HTTP_400_BAD_REQUEST)

        serializer = DirectSaleCollectionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        validated = serializer.validated_data
        try:
            result = collect_direct_sale_payment(
                direct_sale_id=direct_sale_id,
                amount=validated["amount"],
                collected_by=request.user,
                receipt_date=validated.get("receipt_date"),
                payment_method=validated.get("payment_method") or None,
                finance_account_id=validated.get("finance_account_id"),
                branch_id=validated.get("branch_id"),
                cash_counter_id=validated.get("cash_counter_id"),
                reference_no=validated.get("reference_no") or None,
                notes=validated.get("notes") or None,
            )
        except ValueError as exc:
            return Response(_value_error_payload(exc), status=status.HTTP_400_BAD_REQUEST)

        sale = result["direct_sale"]
        receipt = result["receipt"]
        invoice = result["invoice"]
        response_status = status.HTTP_201_CREATED if result.get("created", True) else status.HTTP_200_OK
        return Response(
            {
                "success": True,
                "created": result.get("created", True),
                "message": "Direct sale payment collected successfully." if result.get("created", True) else "Duplicate collection reference detected; existing receipt returned.",
                "direct_sale": _serialize_cashier_direct_sale_result(sale),
                "receipt": {
                    "id": receipt.id,
                    "receipt_no": getattr(receipt, "receipt_no", None),
                    "amount": str(getattr(receipt, "amount", "")),
                    "status": getattr(receipt, "status", None),
                    "receipt_date": getattr(receipt, "receipt_date", None),
                    "finance_account_id": getattr(receipt, "finance_account_id", None),
                    "branch_id": getattr(receipt, "branch_id", None),
                    "cash_counter_id": getattr(receipt, "cash_counter_id", None),
                },
                "invoice": {
                    "id": getattr(invoice, "id", None),
                    "document_no": getattr(invoice, "document_no", None),
                    "status": getattr(invoice, "status", None),
                    "received_total": str(getattr(invoice, "received_total", "")),
                    "balance_total": str(getattr(invoice, "balance_total", "")),
                },
                "outstanding_before": str(result.get("outstanding_before")),
                "outstanding_after": str(result.get("outstanding_after")),
            },
            status=response_status,
        )


class CashierPendingDirectSales(APIView):
    permission_classes = [permissions.IsAuthenticated, IsCashierOrAdmin]

    def get(self, request, *args, **kwargs):
        phone = (request.query_params.get("phone") or "").strip()
        if not phone:
            return Response(
                {"detail": "phone query parameter is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        queryset = _outstanding_direct_sale_queryset(user=request.user).filter(
            Q(customer_phone_snapshot__icontains=phone)
            | Q(customer__phone__icontains=phone)
        )
        rows = list(queryset[:50])
        if not rows:
            return Response(
                {"detail": "Outstanding direct sales not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        first = rows[0]
        total_outstanding = queryset.aggregate(total=Sum("balance_total"))["total"] or Decimal("0.00")
        return Response(
            {
                "customer_id": first.customer_id,
                "customer_name": first.customer_name_snapshot or getattr(first.customer, "name", ""),
                "phone": first.customer_phone_snapshot or getattr(first.customer, "phone", ""),
                "total_outstanding_sales": len(rows),
                "total_outstanding_amount": str(total_outstanding),
                "direct_sales": [_serialize_cashier_direct_sale_result(row) for row in rows],
            },
            status=status.HTTP_200_OK,
        )


class CashierSearchDirectSaleView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsCashierOrAdmin]

    def get(self, request, *args, **kwargs):
        query = (request.query_params.get("q") or "").strip()
        mode = (request.query_params.get("mode") or "any").strip().lower()

        allowed_modes = {"any", "phone", "sale", "customer"}
        if mode not in allowed_modes:
            return Response(
                {"detail": "Unsupported cashier direct-sale search mode."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if not query:
            return Response({"count": 0, "results": []}, status=status.HTTP_200_OK)

        queryset = DirectSale.objects.select_related("customer", "branch", "cash_counter", "finance_account").filter(invoice_active_q()).order_by("-sale_date", "-id")
        queryset = scope_queryset_to_user_branches(queryset, user=request.user, field_name="branch_id")
        if mode == "phone":
            queryset = queryset.filter(Q(customer_phone_snapshot__icontains=query) | Q(customer__phone__icontains=query))
        elif mode == "sale":
            queryset = queryset.filter(sale_no__icontains=query)
        elif mode == "customer":
            queryset = queryset.filter(Q(customer_name_snapshot__icontains=query) | Q(customer__name__icontains=query))
        else:
            queryset = queryset.filter(Q(sale_no__icontains=query) | Q(customer_name_snapshot__icontains=query) | Q(customer_phone_snapshot__icontains=query) | Q(customer__name__icontains=query) | Q(customer__phone__icontains=query))

        rows = [_serialize_cashier_direct_sale_result(row) for row in queryset[:50]]
        return Response({"count": len(rows), "results": rows}, status=status.HTTP_200_OK)
