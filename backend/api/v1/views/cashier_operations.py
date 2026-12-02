from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework import permissions, serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView

from accounting.models import FinanceAccountKind
from accounting.services.finance_account_collection_guard import (
    assert_finance_account_allowed_for_payment_collection,
    filter_finance_accounts_for_payment_collection,
)
from accounting.services.finance_account_readiness import FinanceAccountPostingReadinessError
from accounting.services.finance_posting_service import FinancePostingService
from accounting.services.payment_reference_guard import (
    normalize_payment_method,
    require_online_utr_reference,
)
from accounting.services.tax_guard_service import resolve_operational_tax_mode
from accounts.capabilities import require_capability
from api.v1.permissions import IsCashierOrAdmin
from billing.models import DirectSale
from billing.services.billing_service import create_direct_sale, finalize_direct_sale_invoice
from billing.services.direct_sale_collection_service import collect_direct_sale_payment
from branch_control.models import Branch
from branch_control.services.branch_service import (
    assigned_branch_ids_for_user,
    assigned_counter_for_user,
    get_primary_branch_id,
    scope_queryset_to_user_branches,
)
from contracts.models import Subscription
from contracts.services.rent_lease_contract_service import (
    create_lease_contract,
    create_rent_contract,
)
from contracts.services.subscription_service import create_emi_subscription
from customers.models import Customer
from customers.services.customer_service import find_or_create_customer
from lucky_plan.models import Batch, LuckyId
from products_core.models import Product
from subscriptions.enums import BatchStatus, CustomerSource, LuckyIdStatus, PlanType
from subscriptions.models import settlement_channel_for_method


def _money(value) -> Decimal:
    return Decimal(str(value or "0.00")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _resolve_cashier_operational_scope(user, *, requested_branch_id: int | None = None):
    """Resolve branch & assigned counter for a cashier or admin."""
    role = (getattr(user, "role", "") or "").upper()
    counter = assigned_counter_for_user(user)
    if role == "ADMIN":
        branch_id = requested_branch_id or getattr(counter, "branch_id", None) or get_primary_branch_id()
        branch = Branch.objects.filter(pk=branch_id).first() if branch_id else None
        return branch, counter

    assigned_ids = assigned_branch_ids_for_user(user)
    if not assigned_ids:
        raise ValueError("User is not assigned to any branch.")
    if requested_branch_id and int(requested_branch_id) not in assigned_ids:
        raise ValueError("Requested branch is outside your assigned branch access.")
    resolved_branch_id = int(requested_branch_id) if requested_branch_id else int(assigned_ids[0])
    branch = Branch.objects.filter(pk=resolved_branch_id).first()
    if branch is None:
        raise ValueError("Assigned branch was not found.")
    return branch, counter


def _resolve_cashier_customer(*, user, customer_id: int | None, name: str = "", phone: str = "", email: str = "", address: str = "", city: str = ""):
    if customer_id:
        customer = Customer.objects.filter(pk=customer_id).first()
        if customer is None:
            raise ValueError("Selected customer was not found.")
        return customer
    clean_name = (name or "").strip()
    clean_phone = (phone or "").strip()
    if not clean_name or not clean_phone:
        raise ValueError("Select an existing customer or provide customer name and phone.")
    source = getattr(CustomerSource, "CASHIER", CustomerSource.ADMIN)
    customer, _ = find_or_create_customer(
        name=clean_name,
        phone=clean_phone,
        email=(email or "").strip(),
        address=(address or "").strip(),
        city=(city or "").strip(),
        source=source,
        created_by=user,
    )
    return customer


def _resolve_collection_channel_and_account(
    *,
    actor,
    branch: Branch,
    counter,
    payment_method: str | None,
    finance_account_id: int | None,
):
    """Enforce counter-scoped cash vs unified Bank/UPI account resolution."""
    normalized_method = normalize_payment_method(payment_method) or "CASH"
    channel = settlement_channel_for_method(normalized_method)
    role = (getattr(actor, "role", "") or "").upper()

    if channel == "CASH":
        if role == "CASHIER" and counter is None:
            raise ValueError("Cashier is not assigned to an active cash counter.")
        target_fa_id = finance_account_id or getattr(counter, "finance_account_id", None)
        if not target_fa_id:
            raise ValueError("Cash finance account is required for counter cash collection.")
        finance_account = FinancePostingService.resolve_operational_finance_account(
            finance_account_id=target_fa_id,
        )
        assert_finance_account_allowed_for_payment_collection(finance_account)
        if finance_account.kind != FinanceAccountKind.CASH:
            raise ValueError("Cash collections must use a CASH finance account.")
        if counter and counter.finance_account_id and counter.finance_account_id != finance_account.id:
            raise ValueError("Selected cash counter is linked to a different finance account.")
        if finance_account.branch_id and branch and finance_account.branch_id != branch.id:
            raise ValueError("Selected cash account does not belong to your assigned branch.")
        return normalized_method, finance_account, counter

    if not finance_account_id:
        raise ValueError("Select a unified Bank or UPI finance account for digital collection.")
    finance_account = FinancePostingService.resolve_operational_finance_account(
        finance_account_id=finance_account_id,
    )
    assert_finance_account_allowed_for_payment_collection(finance_account)
    if finance_account.kind not in {FinanceAccountKind.BANK, FinanceAccountKind.UPI}:
        raise ValueError("Digital collections must use a unified BANK or UPI finance account.")
    return normalized_method, finance_account, None


def _serialize_cashier_customer(customer: Customer) -> dict:
    return {
        "id": customer.id,
        "customer_code": getattr(customer, "customer_code", None),
        "name": customer.name,
        "phone": customer.phone,
        "email": getattr(getattr(customer, "user", None), "email", "") or "",
        "address": getattr(customer, "address", "") or "",
        "city": getattr(customer, "city", "") or "",
        "kyc_status": getattr(customer, "kyc_status", "") or "",
    }


def _serialize_cashier_direct_sale(sale: DirectSale) -> dict:
    latest_invoice = sale.billing_invoices.order_by("-id").first()
    return {
        "id": sale.id,
        "sale_no": sale.sale_no,
        "sale_date": sale.sale_date.isoformat() if sale.sale_date else None,
        "status": sale.status,
        "tax_mode": sale.tax_mode,
        "customer_id": sale.customer_id,
        "customer_name": sale.customer_name_snapshot or getattr(sale.customer, "name", ""),
        "customer_phone": sale.customer_phone_snapshot or getattr(sale.customer, "phone", ""),
        "branch_id": sale.branch_id,
        "branch_code": getattr(sale.branch, "code", None),
        "branch_name": getattr(sale.branch, "name", None),
        "cash_counter_id": sale.cash_counter_id,
        "cash_counter_code": getattr(sale.cash_counter, "code", None),
        "finance_account_id": sale.finance_account_id,
        "finance_account_name": getattr(sale.finance_account, "name", None),
        "finance_account_kind": getattr(sale.finance_account, "kind", None),
        "subtotal": str(sale.subtotal),
        "discount_total": str(sale.discount_total),
        "tax_total": str(sale.tax_total),
        "grand_total": str(sale.grand_total),
        "received_total": str(sale.received_total),
        "balance_total": str(sale.balance_total),
        "billing_invoice_id": getattr(latest_invoice, "id", None),
        "billing_invoice_no": getattr(latest_invoice, "document_no", None),
        "billing_invoice_status": getattr(latest_invoice, "status", None),
        "lines": [
            {
                "id": line.id,
                "product_id": line.product_id,
                "product_name": getattr(line.product, "name", None) or line.description,
                "product_code": line.product_code_snapshot,
                "quantity": str(line.quantity),
                "unit_price": str(line.unit_price),
                "discount_amount": str(line.discount_amount),
                "line_total": str(line.line_total),
            }
            for line in sale.lines.all()
        ],
    }


def _serialize_cashier_contract(sub: Subscription) -> dict:
    return {
        "id": sub.id,
        "subscription_number": sub.subscription_number or f"SUB-{sub.id}",
        "contract_reference": sub.contract_reference or sub.subscription_number or f"SUB-{sub.id}",
        "plan_type": sub.plan_type,
        "status": sub.status,
        "start_date": sub.start_date.isoformat() if sub.start_date else None,
        "tenure_months": sub.tenure_months,
        "monthly_amount": str(sub.monthly_amount),
        "total_amount": str(sub.total_amount),
        "customer_id": sub.customer_id,
        "customer_name": getattr(sub.customer, "name", ""),
        "customer_phone": getattr(sub.customer, "phone", ""),
        "product_id": sub.product_id,
        "product_name": getattr(sub.product, "name", ""),
        "product_code": getattr(sub.product, "product_code", ""),
        "branch_id": sub.branch_id,
        "branch_code": getattr(sub.branch, "code", None),
        "branch_name": getattr(sub.branch, "name", None),
        "batch_id": sub.batch_id,
        "batch_code": getattr(sub.batch, "batch_code", None),
        "lucky_id": sub.lucky_id_id,
        "lucky_number": getattr(sub.lucky_id, "lucky_number", None),
        "created_at": sub.created_at.isoformat() if sub.created_at else None,
    }


class CashierCustomerCreateSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=255)
    phone = serializers.CharField(max_length=20)
    email = serializers.EmailField(required=False, allow_blank=True, default="")
    address = serializers.CharField(required=False, allow_blank=True, default="")
    city = serializers.CharField(required=False, allow_blank=True, default="")


class CashierDirectSaleLineInputSerializer(serializers.Serializer):
    product_id = serializers.IntegerField(min_value=1)
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal("0.001"))
    discount_amount = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, default=Decimal("0.00"), min_value=Decimal("0.00")
    )
    description = serializers.CharField(required=False, allow_blank=True, default="")


class CashierDirectSaleCreateSerializer(serializers.Serializer):
    customer_id = serializers.IntegerField(required=False, allow_null=True)
    new_customer_name = serializers.CharField(required=False, allow_blank=True, default="")
    new_customer_phone = serializers.CharField(required=False, allow_blank=True, default="")
    new_customer_email = serializers.EmailField(required=False, allow_blank=True, default="")
    new_customer_address = serializers.CharField(required=False, allow_blank=True, default="")
    new_customer_city = serializers.CharField(required=False, allow_blank=True, default="")
    sale_date = serializers.DateField(required=False, allow_null=True)
    tax_mode = serializers.ChoiceField(choices=["NON_GST", "GST"], required=False, allow_null=True)
    delivery_required = serializers.BooleanField(required=False, default=False)
    paid_amount = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, default=Decimal("0.00"), min_value=Decimal("0.00")
    )
    payment_method = serializers.CharField(required=False, allow_blank=True, default="CASH")
    finance_account_id = serializers.IntegerField(required=False, allow_null=True)
    payment_reference = serializers.CharField(required=False, allow_blank=True, default="")
    notes = serializers.CharField(required=False, allow_blank=True, default="")
    auto_finalize = serializers.BooleanField(required=False, default=True)
    lines = CashierDirectSaleLineInputSerializer(many=True, allow_empty=False)


class CashierContractCreateSerializer(serializers.Serializer):
    plan_type = serializers.ChoiceField(choices=[PlanType.EMI, PlanType.RENT, PlanType.LEASE])
    customer_id = serializers.IntegerField(required=False, allow_null=True)
    new_customer_name = serializers.CharField(required=False, allow_blank=True, default="")
    new_customer_phone = serializers.CharField(required=False, allow_blank=True, default="")
    new_customer_address = serializers.CharField(required=False, allow_blank=True, default="")
    new_customer_city = serializers.CharField(required=False, allow_blank=True, default="")
    product_id = serializers.IntegerField(min_value=1)
    batch_id = serializers.IntegerField(required=False, allow_null=True)
    lucky_number = serializers.IntegerField(required=False, allow_null=True, min_value=1)
    tenure_months = serializers.IntegerField(required=False, allow_null=True, min_value=1)
    start_date = serializers.DateField(required=False, allow_null=True)
    security_deposit_percent = serializers.DecimalField(
        max_digits=5, decimal_places=2, required=False, default=Decimal("20.00"), min_value=Decimal("0.00")
    )
    monthly_yield_percent = serializers.DecimalField(
        max_digits=5, decimal_places=2, required=False, default=Decimal("5.00"), min_value=Decimal("0.01")
    )
    deposit_payment_option = serializers.ChoiceField(
        choices=["FULL", "PARTIAL"], required=False, default="FULL"
    )
    initial_deposit_payment = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, allow_null=True, min_value=Decimal("0.00")
    )
    deposit_finance_account_id = serializers.IntegerField(required=False, allow_null=True)
    deposit_payment_method = serializers.CharField(required=False, allow_blank=True, default="CASH")
    deposit_reference_no = serializers.CharField(required=False, allow_blank=True, default="")
    handover_notes = serializers.CharField(required=False, allow_blank=True, default="")


class CashierCustomerListCreateView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsCashierOrAdmin]

    def get(self, request):
        q = (request.query_params.get("q") or "").strip()
        qs = Customer.objects.select_related("user").order_by("name", "id")
        if q:
            qs = qs.filter(
                Q(name__icontains=q)
                | Q(phone__icontains=q)
                | Q(customer_code__icontains=q)
                | Q(city__icontains=q)
            )
        rows = [_serialize_cashier_customer(c) for c in qs[:40]]
        return Response({"count": len(rows), "results": rows}, status=status.HTTP_200_OK)

    @require_capability("billing.collect")
    def post(self, request):
        serializer = CashierCustomerCreateSerializer(data=request.data or {})
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            source = getattr(CustomerSource, "CASHIER", CustomerSource.ADMIN)
            customer, created = find_or_create_customer(
                name=data["name"],
                phone=data["phone"],
                email=data.get("email", ""),
                address=data.get("address", ""),
                city=data.get("city", ""),
                source=source,
                created_by=request.user,
            )
        except (ValueError, DjangoValidationError) as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return Response(
            {
                "created": created,
                "customer": _serialize_cashier_customer(customer),
            },
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )


class CashierDirectSaleListCreateView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsCashierOrAdmin]

    def get(self, request):
        qs = (
            DirectSale.objects.select_related(
                "customer", "branch", "cash_counter", "finance_account"
            )
            .prefetch_related("lines__product", "billing_invoices")
            .order_by("-sale_date", "-id")
        )
        qs = scope_queryset_to_user_branches(qs, user=request.user, field_name="branch_id")
        q = (request.query_params.get("q") or "").strip()
        if q:
            qs = qs.filter(
                Q(sale_no__icontains=q)
                | Q(customer_name_snapshot__icontains=q)
                | Q(customer_phone_snapshot__icontains=q)
            )
        rows = [_serialize_cashier_direct_sale(sale) for sale in qs[:50]]
        return Response({"count": len(rows), "results": rows}, status=status.HTTP_200_OK)

    @require_capability("billing.collect")
    def post(self, request):
        serializer = CashierDirectSaleCreateSerializer(data=request.data or {})
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        try:
            with transaction.atomic():
                branch, counter = _resolve_cashier_operational_scope(request.user)
                customer = _resolve_cashier_customer(
                    user=request.user,
                    customer_id=data.get("customer_id"),
                    name=data.get("new_customer_name", ""),
                    phone=data.get("new_customer_phone", ""),
                    email=data.get("new_customer_email", ""),
                    address=data.get("new_customer_address", ""),
                    city=data.get("new_customer_city", ""),
                )

                resolved_tax_mode = resolve_operational_tax_mode(
                    requested_tax_mode=data.get("tax_mode")
                )
                product_ids = [line["product_id"] for line in data["lines"]]
                products_by_id = {
                    p.id: p
                    for p in Product.objects.select_related("inventory_profile").filter(
                        id__in=product_ids, is_active=True
                    )
                }
                sale_lines = []
                for idx, raw_line in enumerate(data["lines"]):
                    product = products_by_id.get(raw_line["product_id"])
                    if product is None:
                        raise ValueError(
                            f"Active product #{raw_line['product_id']} was not found."
                        )
                    qty = Decimal(str(raw_line["quantity"]))
                    # Always enforce official product base selling price (never trust cost/override prices).
                    unit_price = _money(product.base_price)
                    gross = (qty * unit_price).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                    discount = _money(raw_line.get("discount_amount"))
                    if discount > gross:
                        raise ValueError(
                            f"Line {idx + 1} discount cannot exceed line amount."
                        )
                    taxable_value = gross - discount
                    gst_rate = getattr(product, "gst_rate", None)
                    cgst = Decimal("0.00")
                    sgst = Decimal("0.00")
                    igst = Decimal("0.00")
                    if resolved_tax_mode == "GST" and gst_rate and Decimal(str(gst_rate)) > Decimal("0.00"):
                        tax_amt = (taxable_value * Decimal(str(gst_rate)) / Decimal("100.00")).quantize(
                            Decimal("0.01"), rounding=ROUND_HALF_UP
                        )
                        cgst = (tax_amt / Decimal("2.00")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                        sgst = tax_amt - cgst
                    line_total = taxable_value + cgst + sgst + igst
                    sale_lines.append(
                        {
                            "product": product,
                            "inventory_item": getattr(product, "inventory_profile", None),
                            "description": (raw_line.get("description") or "").strip() or product.name,
                            "quantity": qty,
                            "unit_price": unit_price,
                            "discount_amount": discount,
                            "taxable_value": taxable_value,
                            "gst_rate": gst_rate,
                            "cgst_amount": cgst,
                            "sgst_amount": sgst,
                            "igst_amount": igst,
                            "line_total": line_total,
                            "hsn_sac_code": getattr(product, "hsn_sac_code", "") or "",
                        }
                    )

                paid_amount = _money(data.get("paid_amount"))
                collection_method = data.get("payment_method") or "CASH"
                collection_account = None
                collection_counter = None
                collection_reference = (data.get("payment_reference") or "").strip()
                if paid_amount > Decimal("0.00"):
                    collection_method, collection_account, collection_counter = (
                        _resolve_collection_channel_and_account(
                            actor=request.user,
                            branch=branch,
                            counter=counter,
                            payment_method=collection_method,
                            finance_account_id=data.get("finance_account_id"),
                        )
                    )
                    collection_reference = require_online_utr_reference(
                        method=collection_method,
                        finance_account=collection_account,
                        reference_no=collection_reference,
                    )
                else:
                    # Still validate optional finance_account for sale attribution
                    if data.get("finance_account_id"):
                        _, collection_account, _ = _resolve_collection_channel_and_account(
                            actor=request.user,
                            branch=branch,
                            counter=counter,
                            payment_method=collection_method,
                            finance_account_id=data.get("finance_account_id"),
                        )

                sale_date = data.get("sale_date") or timezone.localdate()
                sale_payload = {
                    "sale_date": sale_date,
                    "customer": customer,
                    "branch": branch,
                    "cash_counter": collection_counter if paid_amount > Decimal("0.00") else counter,
                    "finance_account": collection_account,
                    "tax_mode": resolved_tax_mode,
                    "delivery_required": bool(data.get("delivery_required", False)),
                    "received_total": Decimal("0.00"),
                    "notes": (data.get("notes") or "").strip(),
                    "lines": sale_lines,
                }
                sale = create_direct_sale(payload=sale_payload, created_by=request.user)

                receipt_payload = None
                if data.get("auto_finalize", True):
                    sale, _ = finalize_direct_sale_invoice(
                        direct_sale_id=sale.id,
                        finalized_by=request.user,
                    )
                    if paid_amount > Decimal("0.00"):
                        if paid_amount > _money(sale.grand_total):
                            raise ValueError("Paid amount cannot exceed sale grand total.")
                        coll = collect_direct_sale_payment(
                            direct_sale_id=sale.id,
                            amount=paid_amount,
                            collected_by=request.user,
                            receipt_date=sale.sale_date,
                            payment_method=collection_method,
                            finance_account_id=collection_account.id,
                            branch_id=branch.id if branch else None,
                            cash_counter_id=collection_counter.id if collection_counter else None,
                            reference_no=collection_reference or None,
                            notes="Cashier POS direct sale collection",
                        )
                        sale = coll["direct_sale"]
                        receipt = coll["receipt"]
                        receipt_payload = {
                            "id": receipt.id,
                            "receipt_no": getattr(receipt, "receipt_no", None),
                            "amount": str(getattr(receipt, "amount", "")),
                            "finance_account_id": getattr(receipt, "finance_account_id", None),
                            "branch_id": getattr(receipt, "branch_id", None),
                            "cash_counter_id": getattr(receipt, "cash_counter_id", None),
                        }

                sale = (
                    DirectSale.objects.select_related(
                        "customer", "branch", "cash_counter", "finance_account"
                    )
                    .prefetch_related("lines__product", "billing_invoices")
                    .get(pk=sale.id)
                )
        except FinanceAccountPostingReadinessError as exc:
            return Response(exc.as_payload(), status=status.HTTP_400_BAD_REQUEST)
        except (ValueError, DjangoValidationError) as exc:
            detail = getattr(exc, "message_dict", None) or getattr(exc, "messages", None) or str(exc)
            return Response({"detail": detail}, status=status.HTTP_400_BAD_REQUEST)

        return Response(
            {
                "message": "Direct sale created successfully.",
                "direct_sale": _serialize_cashier_direct_sale(sale),
                "receipt": receipt_payload,
            },
            status=status.HTTP_201_CREATED,
        )


class CashierContractOptionsView(APIView):
    """Operational reference options for Cashier contract creation (no product costs)."""

    permission_classes = [permissions.IsAuthenticated, IsCashierOrAdmin]

    def get(self, request):
        try:
            branch, counter = _resolve_cashier_operational_scope(request.user)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        open_batches = []
        for batch in Batch.objects.filter(status=BatchStatus.OPEN).order_by("-id")[:25]:
            avail_numbers = list(
                LuckyId.objects.filter(batch=batch, status=LuckyIdStatus.AVAILABLE)
                .order_by("lucky_number")
                .values_list("lucky_number", flat=True)[:50]
            )
            open_batches.append(
                {
                    "id": batch.id,
                    "batch_code": batch.batch_code,
                    "duration_months": batch.duration_months,
                    "total_slots": batch.total_slots,
                    "available_slots": batch.available_slots(),
                    "available_sfemi_numbers": avail_numbers,
                }
            )

        return Response(
            {
                "branch": (
                    {"id": branch.id, "code": branch.code, "name": branch.name}
                    if branch
                    else None
                ),
                "assigned_counter": (
                    {
                        "id": counter.id,
                        "code": counter.code,
                        "name": counter.name,
                        "finance_account_id": counter.finance_account_id,
                    }
                    if counter
                    else None
                ),
                "batches": open_batches,
            },
            status=status.HTTP_200_OK,
        )


class CashierContractListCreateView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsCashierOrAdmin]

    def get(self, request):
        qs = (
            Subscription.objects.select_related(
                "customer", "product", "branch", "batch", "lucky_id"
            )
            .order_by("-created_at", "-id")
        )
        qs = scope_queryset_to_user_branches(qs, user=request.user, field_name="branch_id")
        plan_type = (request.query_params.get("plan_type") or "").strip().upper()
        if plan_type in {PlanType.EMI, PlanType.RENT, PlanType.LEASE}:
            qs = qs.filter(plan_type=plan_type)
        q = (request.query_params.get("q") or "").strip()
        if q:
            qs = qs.filter(
                Q(subscription_number__icontains=q)
                | Q(contract_reference__icontains=q)
                | Q(customer__name__icontains=q)
                | Q(customer__phone__icontains=q)
                | Q(product__name__icontains=q)
            )
        rows = [_serialize_cashier_contract(sub) for sub in qs[:50]]
        return Response({"count": len(rows), "results": rows}, status=status.HTTP_200_OK)

    @require_capability("billing.collect")
    def post(self, request):
        serializer = CashierContractCreateSerializer(data=request.data or {})
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        try:
            with transaction.atomic():
                branch, counter = _resolve_cashier_operational_scope(request.user)
                customer = _resolve_cashier_customer(
                    user=request.user,
                    customer_id=data.get("customer_id"),
                    name=data.get("new_customer_name", ""),
                    phone=data.get("new_customer_phone", ""),
                    address=data.get("new_customer_address", ""),
                    city=data.get("new_customer_city", ""),
                )
                product = Product.objects.filter(pk=data["product_id"], is_active=True).first()
                if product is None:
                    raise ValueError("Selected product is not active or does not exist.")

                plan_type = data["plan_type"]
                start_date = data.get("start_date") or timezone.localdate()

                if plan_type == PlanType.EMI:
                    if not getattr(product, "is_emi_enabled", False):
                        raise ValueError("Selected product is not enabled for SFEMI Advance EMI contracts.")
                    batch_id = data.get("batch_id")
                    if not batch_id:
                        raise ValueError("Batch selection is required for SFEMI contracts.")
                    batch = Batch.objects.filter(pk=batch_id).first()
                    if batch is None or batch.status != BatchStatus.OPEN:
                        raise ValueError("Selected batch is not open for new contracts.")
                    lucky_number = data.get("lucky_number")
                    if lucky_number is None:
                        next_lucky = (
                            LuckyId.objects.filter(batch=batch, status=LuckyIdStatus.AVAILABLE)
                            .order_by("lucky_number")
                            .first()
                        )
                        if next_lucky is None:
                            raise ValueError("No available SFEMI ID slots left in this batch.")
                        lucky_number = next_lucky.lucky_number
                    sub = create_emi_subscription(
                        customer=customer,
                        product=product,
                        batch=batch,
                        lucky_number=int(lucky_number),
                        tenure_months=int(data.get("tenure_months") or batch.duration_months),
                        branch=branch,
                        start_date=start_date,
                        performed_by=request.user,
                    )
                else:
                    if plan_type == PlanType.RENT and not getattr(product, "is_rent_enabled", False):
                        raise ValueError("Selected product is not enabled for Rent contracts.")
                    if plan_type == PlanType.LEASE and not getattr(product, "is_lease_enabled", False):
                        raise ValueError("Selected product is not enabled for Lease contracts.")

                    deposit_method = data.get("deposit_payment_method") or "CASH"
                    deposit_fa_id = data.get("deposit_finance_account_id")
                    init_deposit = data.get("initial_deposit_payment")
                    deposit_ref = (data.get("deposit_reference_no") or "").strip()

                    if init_deposit is not None and _money(init_deposit) > Decimal("0.00"):
                        deposit_method, resolved_fa, _ = _resolve_collection_channel_and_account(
                            actor=request.user,
                            branch=branch,
                            counter=counter,
                            payment_method=deposit_method,
                            finance_account_id=deposit_fa_id,
                        )
                        deposit_fa_id = resolved_fa.id
                        deposit_ref = require_online_utr_reference(
                            method=deposit_method,
                            finance_account=resolved_fa,
                            reference_no=deposit_ref,
                        )

                    tenure = int(data.get("tenure_months") or (12 if plan_type == PlanType.RENT else 24))
                    common_kwargs = {
                        "customer": customer,
                        "product": product,
                        "tenure_months": tenure,
                        "start_date": start_date,
                        "security_deposit_percent": data.get("security_deposit_percent", Decimal("20.00")),
                        "monthly_yield_percent": data.get("monthly_yield_percent", Decimal("5.00")),
                        "performed_by": request.user,
                        "branch": branch,
                        "handover_notes": data.get("handover_notes", ""),
                        "deposit_payment_option": data.get("deposit_payment_option", "FULL"),
                        "initial_deposit_payment": init_deposit,
                        "deposit_finance_account_id": deposit_fa_id,
                        "deposit_payment_method": deposit_method,
                        "deposit_reference_no": deposit_ref,
                    }
                    if plan_type == PlanType.RENT:
                        sub = create_rent_contract(**common_kwargs)
                    else:
                        sub = create_lease_contract(**common_kwargs)

                sub = Subscription.objects.select_related(
                    "customer", "product", "branch", "batch", "lucky_id"
                ).get(pk=sub.pk)
        except FinanceAccountPostingReadinessError as exc:
            return Response(exc.as_payload(), status=status.HTTP_400_BAD_REQUEST)
        except (ValueError, DjangoValidationError) as exc:
            detail = getattr(exc, "message_dict", None) or getattr(exc, "messages", None) or str(exc)
            return Response({"detail": detail}, status=status.HTTP_400_BAD_REQUEST)

        return Response(
            {
                "message": f"{sub.plan_type} contract created successfully.",
                "contract": _serialize_cashier_contract(sub),
            },
            status=status.HTTP_201_CREATED,
        )
