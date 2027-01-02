from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db import IntegrityError, transaction
from django.db.models import Q, Sum
from django.utils import timezone

from branch_control.services.branch_service import assigned_branch_ids_for_user
from core.services.operational_visibility import (
    direct_sale_active_q,
    subscription_collectible_q,
    subscription_dashboard_visible_q,
)
from subscriptions.models import (
    ContractReference,
    ContractReferenceSequence,
    ContractReferenceType,
    EmiStatus,
    MONEY_ZERO,
    PlanType,
    RentLeaseBillingDemand,
    RentLeaseDemandStatus,
    RentLeaseDemandType,
    Subscription,
    UnifiedCollectionIdempotency,
    UnifiedCollectionIdempotencyStatus,
    q2,
)


REFERENCE_SEQUENCE_PADDING = 5
RENT_LEASE_DISABLED_REASON = (
    "Rent/lease monthly collection is not exposed through a production-safe "
    "posting service in the unified collection flow yet."
)


class CollectionPrimaryAction:
    COLLECT_EMI = "COLLECT_EMI"
    COLLECT_DIRECT_SALE = "COLLECT_DIRECT_SALE"
    OPEN_SALE = "OPEN_SALE"
    VIEW_RECEIPTS = "VIEW_RECEIPTS"
    VIEW_ONLY = "VIEW_ONLY"
    DISABLED = "DISABLED"


@dataclass(frozen=True)
class BackfillResult:
    scanned: dict[str, int]
    created: dict[str, int]
    existing: dict[str, int]
    skipped: dict[str, int]
    dry_run: bool


def _money(value) -> Decimal:
    return q2(Decimal(str(value or MONEY_ZERO)))


def _money_string(value) -> str:
    return f"{_money(value):.2f}"


def _mask_phone(value: str | None) -> str:
    digits = "".join(ch for ch in (value or "") if ch.isdigit())
    if not digits:
        return ""
    if len(digits) <= 4:
        return "*" * len(digits)
    return f"{'*' * max(len(digits) - 4, 0)}{digits[-4:]}"


def _source_year(value) -> int:
    if isinstance(value, datetime):
        return timezone.localtime(value).year if timezone.is_aware(value) else value.year
    if isinstance(value, date):
        return value.year
    return timezone.localdate().year


def _safe_token(value, *, fallback: str) -> str:
    token = re.sub(r"[^A-Za-z0-9-]+", "", str(value or "").strip().upper())
    return token or fallback


def _customer_code_snapshot(customer) -> str | None:
    customer_code = (getattr(customer, "customer_code", "") or "").strip()
    return customer_code or None


def _partner_snapshot(partner) -> str:
    if not partner:
        return ""
    label = (
        getattr(partner, "get_full_name", lambda: "")()
        or getattr(partner, "first_name", "")
        or getattr(partner, "username", "")
        or f"Partner {getattr(partner, 'id', '')}"
    )
    return str(label).strip()


def _subscription_product_summary(subscription: Subscription) -> str:
    product = getattr(subscription, "product", None)
    if not product:
        return ""
    product_code = (getattr(product, "product_code", "") or "").strip()
    product_name = (getattr(product, "name", "") or "").strip()
    return " - ".join(part for part in [product_code, product_name] if part)


def _direct_sale_product_summary(sale) -> str:
    lines = list(sale.lines.all()[:3])
    descriptions = [
        (getattr(line, "description", "") or "").strip()
        for line in lines
        if (getattr(line, "description", "") or "").strip()
    ]
    if not descriptions:
        return (getattr(sale, "sale_no", "") or f"Direct sale {sale.id}").strip()
    suffix = " ..." if sale.lines.count() > len(descriptions) else ""
    return ", ".join(descriptions)[:245] + suffix


def _sequence_scope(*, contract_type: str, year: int, batch: str = "", lucky: str = "") -> str:
    parts = ["CONTRACT_REFERENCE", contract_type, str(year)]
    if batch:
        parts.append(batch)
    if lucky:
        parts.append(lucky)
    return ":".join(parts)


def _issue_sequence_number(scope_key: str) -> int:
    with transaction.atomic():
        sequence, _ = (
            ContractReferenceSequence.objects.select_for_update(of=("self",)).get_or_create(
                scope_key=scope_key,
                defaults={"next_number": 1},
            )
        )
        next_number = sequence.next_number
        sequence.next_number = next_number + 1
        sequence.save(update_fields=["next_number", "updated_at"])
    return next_number


def _plan_to_contract_type(plan_type: str) -> str:
    if plan_type == PlanType.EMI:
        return ContractReferenceType.ADVANCE_EMI
    if plan_type == PlanType.RENT:
        return ContractReferenceType.RENT
    if plan_type == PlanType.LEASE:
        return ContractReferenceType.LEASE
    raise ValueError(f"Unsupported plan type for ContractReference: {plan_type!r}")


def _build_subscription_reference_no(
    *,
    subscription: Subscription,
    contract_type: str,
    sequence_number: int,
) -> str:
    year = _source_year(getattr(subscription, "created_at", None) or subscription.start_date)
    padded = str(sequence_number).zfill(REFERENCE_SEQUENCE_PADDING)

    if contract_type == ContractReferenceType.ADVANCE_EMI:
        batch = _safe_token(
            getattr(getattr(subscription, "batch", None), "batch_code", ""),
            fallback=f"BATCH{subscription.batch_id or subscription.id}",
        )
        lucky = getattr(getattr(subscription, "lucky_id", None), "display_number", None)
        if lucky is None:
            lucky = getattr(getattr(subscription, "lucky_id", None), "lucky_number", "")
        lucky_token = _safe_token(lucky, fallback=str(subscription.lucky_id_id or subscription.id))
        return f"SUB/ADVEMI/{batch}/L{lucky_token}/{year}/{padded}"

    if contract_type == ContractReferenceType.RENT:
        return f"SUB/RENT/{year}/{padded}"

    if contract_type == ContractReferenceType.LEASE:
        return f"SUB/LEASE/{year}/{padded}"

    raise ValueError(f"Unsupported subscription contract reference type: {contract_type!r}")


def _build_direct_sale_reference_no(*, sale, sequence_number: int) -> str:
    year = _source_year(getattr(sale, "sale_date", None) or getattr(sale, "created_at", None))
    padded = str(sequence_number).zfill(REFERENCE_SEQUENCE_PADDING)
    return f"SALE/DIRECT/{year}/{padded}"


def _subscription_sequence_scope(subscription: Subscription, contract_type: str) -> str:
    year = _source_year(getattr(subscription, "created_at", None) or subscription.start_date)
    if contract_type == ContractReferenceType.ADVANCE_EMI:
        batch = _safe_token(
            getattr(getattr(subscription, "batch", None), "batch_code", ""),
            fallback=f"BATCH{subscription.batch_id or subscription.id}",
        )
        lucky = getattr(getattr(subscription, "lucky_id", None), "display_number", None)
        if lucky is None:
            lucky = getattr(getattr(subscription, "lucky_id", None), "lucky_number", "")
        return _sequence_scope(
            contract_type=contract_type,
            year=year,
            batch=batch,
            lucky=_safe_token(lucky, fallback=str(subscription.lucky_id_id or subscription.id)),
        )
    return _sequence_scope(contract_type=contract_type, year=year)


def _direct_sale_sequence_scope(sale) -> str:
    return _sequence_scope(
        contract_type=ContractReferenceType.DIRECT_SALE,
        year=_source_year(getattr(sale, "sale_date", None) or getattr(sale, "created_at", None)),
    )


def ensure_contract_reference_for_subscription(
    subscription: Subscription,
) -> ContractReference:
    subscription = (
        Subscription.objects.select_related(
            "customer",
            "product",
            "batch",
            "lucky_id",
            "partner",
            "rent_profile",
            "lease_profile",
        )
        .filter(pk=subscription.pk)
        .first()
        or subscription
    )
    contract_type = _plan_to_contract_type(subscription.plan_type)
    existing = ContractReference.objects.filter(
        contract_type=contract_type,
        subscription=subscription,
    ).first()
    if existing:
        return existing

    customer = subscription.customer
    batch = getattr(subscription, "batch", None)
    lucky = getattr(subscription, "lucky_id", None)
    rent_profile = getattr(subscription, "rent_profile", None)
    lease_profile = getattr(subscription, "lease_profile", None)
    scope_key = _subscription_sequence_scope(subscription, contract_type)

    for _attempt in range(5):
        sequence_number = _issue_sequence_number(scope_key)
        reference_no = _build_subscription_reference_no(
            subscription=subscription,
            contract_type=contract_type,
            sequence_number=sequence_number,
        )
        try:
            return ContractReference.objects.create(
                reference_no=reference_no,
                display_reference=reference_no,
                contract_type=contract_type,
                customer=customer,
                subscription=subscription,
                rent_contract=rent_profile if contract_type == ContractReferenceType.RENT else None,
                lease_contract=lease_profile if contract_type == ContractReferenceType.LEASE else None,
                phone_snapshot=getattr(customer, "phone", "") or "",
                customer_name_snapshot=getattr(customer, "name", "") or "",
                kyc_reference_snapshot=_customer_code_snapshot(customer),
                product_summary_snapshot=_subscription_product_summary(subscription),
                batch_snapshot=getattr(batch, "batch_code", "") or "",
                lucky_id_snapshot=(
                    str(
                        getattr(lucky, "display_number", None)
                        or getattr(lucky, "lucky_number", "")
                        or ""
                    )
                ),
                partner_snapshot=_partner_snapshot(getattr(subscription, "partner", None)),
                source_created_at=getattr(subscription, "created_at", None),
                metadata={
                    "subscription_id": subscription.id,
                    "plan_type": subscription.plan_type,
                    "customer_id": customer.id,
                    "product_id": subscription.product_id,
                },
            )
        except IntegrityError:
            continue

    raise ValueError("Unable to allocate a unique subscription contract reference.")


def ensure_contract_reference_for_direct_sale(sale) -> ContractReference:
    existing = ContractReference.objects.filter(
        contract_type=ContractReferenceType.DIRECT_SALE,
        direct_sale=sale,
    ).first()
    if existing:
        return existing

    customer = getattr(sale, "customer", None)
    customer_name_snapshot = (
        getattr(sale, "customer_name_snapshot", "") or getattr(customer, "name", "") or ""
    ).strip()
    customer_phone_snapshot = (
        getattr(sale, "customer_phone_snapshot", "") or getattr(customer, "phone", "") or ""
    ).strip()
    kyc_reference_snapshot = _customer_code_snapshot(customer) if customer is not None else None
    customer_id = getattr(customer, "id", None)

    scope_key = _direct_sale_sequence_scope(sale)
    for _attempt in range(5):
        sequence_number = _issue_sequence_number(scope_key)
        reference_no = _build_direct_sale_reference_no(sale=sale, sequence_number=sequence_number)
        try:
            return ContractReference.objects.create(
                reference_no=reference_no,
                display_reference=reference_no,
                contract_type=ContractReferenceType.DIRECT_SALE,
                customer=customer,
                direct_sale=sale,
                phone_snapshot=customer_phone_snapshot,
                customer_name_snapshot=customer_name_snapshot,
                kyc_reference_snapshot=kyc_reference_snapshot,
                product_summary_snapshot=_direct_sale_product_summary(sale),
                source_created_at=getattr(sale, "created_at", None) or getattr(sale, "sale_date", None),
                metadata={
                    "direct_sale_id": sale.id,
                    "sale_no": getattr(sale, "sale_no", ""),
                    "customer_id": customer_id,
                    "branch_id": sale.branch_id,
                },
            )
        except IntegrityError:
            continue

    raise ValueError("Unable to allocate a unique direct-sale contract reference.")


def backfill_contract_references(*, dry_run: bool = True) -> BackfillResult:
    scanned = {choice.value: 0 for choice in ContractReferenceType}
    created = {choice.value: 0 for choice in ContractReferenceType}
    existing = {choice.value: 0 for choice in ContractReferenceType}
    skipped = {choice.value: 0 for choice in ContractReferenceType}

    subscriptions = Subscription.objects.select_related(
        "customer",
        "product",
        "batch",
        "lucky_id",
        "partner",
    ).order_by("id")

    for subscription in subscriptions:
        try:
            contract_type = _plan_to_contract_type(subscription.plan_type)
        except ValueError:
            continue
        scanned[contract_type] += 1
        if ContractReference.objects.filter(
            contract_type=contract_type,
            subscription=subscription,
        ).exists():
            existing[contract_type] += 1
            continue
        if dry_run:
            created[contract_type] += 1
            continue
        ensure_contract_reference_for_subscription(subscription)
        created[contract_type] += 1

    try:
        from billing.models import DirectSale
    except Exception:
        skipped[ContractReferenceType.DIRECT_SALE] += 1
    else:
        direct_sales = DirectSale.objects.select_related("customer").order_by("id")
        for sale in direct_sales:
            scanned[ContractReferenceType.DIRECT_SALE] += 1
            if ContractReference.objects.filter(
                contract_type=ContractReferenceType.DIRECT_SALE,
                direct_sale=sale,
            ).exists():
                existing[ContractReferenceType.DIRECT_SALE] += 1
                continue
            if dry_run:
                created[ContractReferenceType.DIRECT_SALE] += 1
                continue
            ensure_contract_reference_for_direct_sale(sale)
            created[ContractReferenceType.DIRECT_SALE] += 1

    return BackfillResult(
        scanned=scanned,
        created=created,
        existing=existing,
        skipped=skipped,
        dry_run=dry_run,
    )


def _apply_role_scope(queryset, *, user, audience: str):
    if audience == "admin" or getattr(user, "role", "") == "ADMIN":
        return queryset
    branch_ids = assigned_branch_ids_for_user(user)
    if not branch_ids:
        return queryset.none()
    return queryset.filter(
        Q(subscription__branch_id__in=branch_ids)
        | Q(direct_sale__branch_id__in=branch_ids)
    )


def _contract_reference_queryset(*, user, audience: str):
    queryset = ContractReference.objects.select_related(
        "customer",
        "subscription",
        "subscription__customer",
        "subscription__product",
        "subscription__batch",
        "subscription__lucky_id",
        "subscription__partner",
        "direct_sale",
        "invoice",
    )
    queryset = _apply_role_scope(queryset, user=user, audience=audience)
    return queryset.filter(
        Q(subscription__isnull=True) | subscription_dashboard_visible_q("subscription__")
    ).filter(
        Q(direct_sale__isnull=True) | direct_sale_active_q("direct_sale__")
    )


def search_contract_references(
    *,
    query: str = "",
    user=None,
    audience: str = "admin",
    limit: int = 50,
):
    queryset = _contract_reference_queryset(user=user, audience=audience)
    query = (query or "").strip()
    if query:
        if query.startswith("subscription:") and query[13:].isdigit():
            queryset = queryset.filter(subscription_id=int(query[13:]))
        elif query.startswith("direct_sale:") and query[12:].isdigit():
            queryset = queryset.filter(direct_sale_id=int(query[12:]))
        elif query.startswith("sale:") and query[5:].isdigit():
            queryset = queryset.filter(direct_sale_id=int(query[5:]))
        elif query.startswith("outstanding:") and query[12:].isdigit():
            queryset = queryset.filter(source_object_id=query[12:])
        else:
            search_filter = (
                Q(reference_no__icontains=query)
                | Q(display_reference__icontains=query)
                | Q(phone_snapshot__icontains=query)
                | Q(customer_name_snapshot__icontains=query)
                | Q(kyc_reference_snapshot__icontains=query)
                | Q(batch_snapshot__icontains=query)
                | Q(lucky_id_snapshot__icontains=query)
                | Q(product_summary_snapshot__icontains=query)
                | Q(subscription__subscription_number__icontains=query)
                | Q(subscription__contract_reference__icontains=query)
                | Q(direct_sale__sale_no__icontains=query)
                | Q(invoice__document_no__icontains=query)
            )
            if query.isdigit():
                numeric = int(query)
                search_filter |= (
                    Q(customer_id=numeric)
                    | Q(subscription_id=numeric)
                    | Q(direct_sale_id=numeric)
                    | Q(subscription__partner_id=numeric)
                    | Q(subscription__lucky_id_id=numeric)
                    | Q(subscription__lucky_id__lucky_number=numeric)
                )
            queryset = queryset.filter(search_filter)

    return list(queryset.distinct().order_by("-source_created_at", "-id")[:limit])


def _advance_emi_position(subscription: Subscription) -> dict[str, object]:
    if not Subscription.objects.filter(pk=subscription.pk).filter(subscription_collectible_q()).exists():
        return {
            "due_amount": MONEY_ZERO,
            "overdue_amount": MONEY_ZERO,
            "next_due_date": None,
            "status": subscription.status,
            "emi_id": None,
            "allowed_actions": [],
            "disabled_reason": "Subscription is cancelled/reversed for active collection.",
        }
    rows = []
    overdue_amount = MONEY_ZERO
    today = timezone.localdate()
    # prefetch ledger_entries so balance_amount() uses the in-memory fast path
    # instead of two FinancialLedger aggregates per EMI (30 queries per
    # subscription in receivables search).
    for emi in subscription.emis.order_by("due_date", "month_no", "id").prefetch_related("ledger_entries"):
        status = str(emi.status or "").upper()
        if status in {EmiStatus.PAID, EmiStatus.WAIVED}:
            continue
        balance = emi.balance_amount()
        if balance <= MONEY_ZERO:
            continue
        rows.append((emi, balance))
        if emi.due_date and emi.due_date < today:
            overdue_amount += balance

    next_emi, next_amount = rows[0] if rows else (None, MONEY_ZERO)
    return {
        "due_amount": _money(next_amount),
        "overdue_amount": _money(overdue_amount),
        "next_due_date": getattr(next_emi, "due_date", None),
        "status": getattr(next_emi, "status", None) or subscription.status,
        "emi_id": getattr(next_emi, "id", None),
        "allowed_actions": ["COLLECT_EMI"] if next_emi else [],
        "disabled_reason": None if next_emi else "No collectible EMI is currently pending.",
    }


def rent_lease_receivable_position(subscription: Subscription) -> dict[str, object]:
    demands = list(
        RentLeaseBillingDemand.objects.filter(subscription=subscription)
        .exclude(status__in=[RentLeaseDemandStatus.CANCELLED, RentLeaseDemandStatus.WAIVED])
        .order_by("due_date", "id")
    )
    today = timezone.localdate()
    outstanding_rows = []
    overdue_amount = MONEY_ZERO
    for demand in demands:
        outstanding = demand.outstanding_amount()
        if outstanding <= MONEY_ZERO:
            continue
        outstanding_rows.append((demand, outstanding))
        if demand.due_date and demand.due_date < today:
            overdue_amount += outstanding
    next_demand, next_amount = outstanding_rows[0] if outstanding_rows else (None, MONEY_ZERO)
    return {
        "due_amount": _money(next_amount),
        "overdue_amount": _money(overdue_amount),
        "next_due_date": getattr(next_demand, "due_date", None),
        "status": getattr(next_demand, "status", None) or subscription.status,
        "demand_id": getattr(next_demand, "id", None),
        "demand_type": getattr(next_demand, "demand_type", None),
        "allowed_actions": [],
        "disabled_reason": RENT_LEASE_DISABLED_REASON,
    }


def _receivable_position_bundle(reference: ContractReference) -> dict[str, object]:
    source_type = reference.contract_type
    if source_type == ContractReferenceType.ADVANCE_EMI and reference.subscription_id:
        return _advance_emi_position(reference.subscription)
    if source_type in {ContractReferenceType.RENT, ContractReferenceType.LEASE} and reference.subscription_id:
        return rent_lease_receivable_position(reference.subscription)
    if source_type == ContractReferenceType.DIRECT_SALE and reference.direct_sale_id:
        return direct_sale_receivable_position(reference.direct_sale)
    return {
        "due_amount": MONEY_ZERO,
        "overdue_amount": MONEY_ZERO,
        "next_due_date": None,
        "status": "UNSUPPORTED",
        "allowed_actions": [],
        "disabled_reason": "Source record is not linked to a supported receivable.",
    }


def _derive_collection_action_state(
    contract_type: str,
    position: dict[str, object],
) -> dict[str, object]:
    allowed = list(position.get("allowed_actions") or [])
    dr = position.get("disabled_reason")
    if contract_type == ContractReferenceType.ADVANCE_EMI:
        if "COLLECT_EMI" in allowed:
            return {
                "primary_action": CollectionPrimaryAction.COLLECT_EMI,
                "allowed_actions": allowed,
                "disabled_reason": None,
            }
        return {
            "primary_action": CollectionPrimaryAction.DISABLED,
            "allowed_actions": [],
            "disabled_reason": dr,
        }
    if contract_type in {ContractReferenceType.RENT, ContractReferenceType.LEASE}:
        return {
            "primary_action": CollectionPrimaryAction.VIEW_ONLY,
            "allowed_actions": [],
            "disabled_reason": dr,
        }
    if contract_type == ContractReferenceType.DIRECT_SALE:
        explicit_action = str(position.get("action_type") or "").strip().upper()
        if explicit_action == CollectionPrimaryAction.OPEN_SALE:
            return {
                "primary_action": CollectionPrimaryAction.OPEN_SALE,
                "allowed_actions": [],
                "disabled_reason": dr,
            }
        if explicit_action == CollectionPrimaryAction.VIEW_RECEIPTS:
            return {
                "primary_action": CollectionPrimaryAction.VIEW_RECEIPTS,
                "allowed_actions": [],
                "disabled_reason": dr,
            }
        if "COLLECT_DIRECT_SALE" in allowed:
            return {
                "primary_action": CollectionPrimaryAction.COLLECT_DIRECT_SALE,
                "allowed_actions": allowed,
                "disabled_reason": None,
            }
        if dr:
            return {
                "primary_action": CollectionPrimaryAction.VIEW_ONLY,
                "allowed_actions": [],
                "disabled_reason": dr,
            }
        return {
            "primary_action": CollectionPrimaryAction.DISABLED,
            "allowed_actions": [],
            "disabled_reason": dr or "Direct sale has no collectible balance in this flow.",
        }
    return {
        "primary_action": CollectionPrimaryAction.DISABLED,
        "allowed_actions": [],
        "disabled_reason": str(dr or "Unsupported contract type."),
    }


def get_collection_action_state(reference: ContractReference) -> dict[str, object]:
    position = _receivable_position_bundle(reference)
    return _derive_collection_action_state(reference.contract_type, position)


def build_canonical_collection_route(
    reference: ContractReference,
    primary_action: str,
    *,
    audience: str = "admin",
) -> str:
    aud = (audience or "admin").strip().lower()
    is_cashier = aud == "cashier"
    sub_id = reference.subscription_id
    ds_id = reference.direct_sale_id
    if primary_action == CollectionPrimaryAction.COLLECT_EMI and sub_id:
        return (
            f"/cashier/collect?workflow=advance-emi&subscription={sub_id}"
            if is_cashier
            else f"/admin/finance/collect?workflow=advance-emi&subscription={sub_id}"
        )
    if primary_action == CollectionPrimaryAction.COLLECT_DIRECT_SALE and ds_id:
        return (
            f"/cashier/collect?workflow=direct-sale&sale_id={ds_id}"
            if is_cashier
            else f"/admin/finance/collect?workflow=direct-sale&sale_id={ds_id}"
        )
    if primary_action == CollectionPrimaryAction.OPEN_SALE and ds_id:
        return (
            f"/admin/billing/direct-sale?focus_sale={ds_id}"
            if not is_cashier
            else f"/cashier/collect?workflow=direct-sale&sale_id={ds_id}"
        )
    if primary_action == CollectionPrimaryAction.VIEW_RECEIPTS and ds_id:
        return (
            f"/admin/billing/receipts?direct_sale={ds_id}"
            if not is_cashier
            else f"/cashier/collect?workflow=direct-sale&sale_id={ds_id}"
        )
    if sub_id:
        return (
            f"/admin/subscriptions/{sub_id}"
            if not is_cashier
            else "/cashier/collect"
        )
    if ds_id:
        return (
            f"/admin/billing/direct-sale/{ds_id}"
            if not is_cashier
            else "/cashier/collect?workflow=direct-sale"
        )
    return "/cashier/collect" if is_cashier else "/admin/finance/collect"


def resolve_contract_reference_row(
    reference: ContractReference,
    *,
    audience: str = "admin",
) -> dict[str, object]:
    state = get_collection_action_state(reference)
    source_id = (
        reference.direct_sale_id
        or reference.subscription_id
        or reference.invoice_id
    )
    route = build_canonical_collection_route(
        reference, str(state["primary_action"]), audience=audience
    )
    return {
        "contract_reference_id": reference.id,
        "source_type": reference.contract_type,
        "source_id": source_id,
        "route": route,
        "primary_action": state["primary_action"],
        "allowed_actions": state["allowed_actions"],
        "disabled_reason": state["disabled_reason"],
    }


def _unified_collection_fingerprint(
    *,
    source_type: str,
    source_id: int,
    amount,
    payment_method: str,
    finance_account_id: int,
) -> str:
    amt = q2(Decimal(str(amount)))
    raw = f"{(source_type or '').strip().upper()}|{source_id}|{amt}|{(payment_method or '').strip().upper()}|{finance_account_id}"
    return hashlib.sha256(raw.encode()).hexdigest()


def _split_collection_fingerprint(base_fingerprint: str, splits: list[dict]) -> str:
    parts = [base_fingerprint]
    for split in splits:
        parts.append(
            f"{q2(Decimal(str(split['amount'])))}|"
            f"{(split.get('payment_method') or '').strip().upper()}|"
            f"{split.get('finance_account_id')}"
        )
    return hashlib.sha256("||".join(parts).encode()).hexdigest()


def direct_sale_receivable_position(sale) -> dict[str, object]:
    from billing.services.direct_sale_collection_service import (
        get_direct_sale_receivable_position,
    )
    from billing.services.direct_sale_operational_state import (
        get_direct_sale_operational_state,
    )

    position = get_direct_sale_receivable_position(direct_sale_id=sale.id)
    outstanding = _money(position["outstanding"])
    invoice = position.get("invoice")
    service_ready = bool(position.get("collection_supported"))
    disabled_reason = position.get("disabled_reason")
    collected_total = _money(position.get("collected_total"))
    outstanding = _money(position["outstanding"])
    total_amount = collected_total + outstanding
    if outstanding <= MONEY_ZERO:
        payment_state = "FULLY_PAID"
    elif collected_total > MONEY_ZERO:
        payment_state = "PARTIALLY_PAID"
    else:
        payment_state = "UNPAID"
    is_draft = getattr(sale, "status", "") == "DRAFT"
    is_collectible = bool(service_ready and outstanding > MONEY_ZERO)
    if is_draft:
        collection_type = "DIRECT_SALE_DRAFT"
        allowed_actions: list[str] = []
        action_type = CollectionPrimaryAction.OPEN_SALE
        resolved_reason = "Invoice/post this direct sale before collecting receivable."
    elif is_collectible:
        collection_type = "DIRECT_SALE_RECEIVABLE"
        allowed_actions = ["COLLECT_DIRECT_SALE"]
        action_type = CollectionPrimaryAction.COLLECT_DIRECT_SALE
        resolved_reason = None
    else:
        collection_type = "DIRECT_SALE_PAID"
        allowed_actions = []
        action_type = CollectionPrimaryAction.VIEW_RECEIPTS
        resolved_reason = disabled_reason or "Direct sale has no outstanding balance."
    operational = get_direct_sale_operational_state(sale)

    return {
        "due_amount": outstanding,
        "overdue_amount": MONEY_ZERO,
        "is_overdue": False,
        "next_due_date": None,
        "status": getattr(sale, "status", "") or getattr(invoice, "status", "") or "",
        "invoice_id": getattr(invoice, "id", None),
        "paid_amount": collected_total,
        "total_amount": total_amount,
        "payment_state": payment_state,
        "allowed_actions": allowed_actions,
        "action_type": action_type,
        "collection_type": collection_type,
        "is_collectible": is_collectible,
        "disabled_reason": resolved_reason,
        "operational_state": operational.get("operational_state"),
        "next_actions": operational.get("next_actions") or [],
        "blocking_reasons": operational.get("blocking_reasons") or [],
        "inventory_state": operational.get("inventory_state"),
        "delivery_state": operational.get("delivery_state"),
        "collection_state": operational.get("collection_state"),
    }


def _receivable_result_type(contract_type: str, *, position: dict[str, object] | None = None) -> str:
    """Stable badge/category for cashier/admin unified search (additive API field)."""
    mapping = {
        ContractReferenceType.ADVANCE_EMI: "EMI",
        ContractReferenceType.DIRECT_SALE: "DIRECT_SALE",
        ContractReferenceType.RENT: "RENT",
        ContractReferenceType.LEASE: "LEASE",
    }
    if contract_type == ContractReferenceType.DIRECT_SALE:
        collection_type = str((position or {}).get("collection_type") or "").strip().upper()
        if collection_type in {"DIRECT_SALE_DRAFT", "DIRECT_SALE_RECEIVABLE", "DIRECT_SALE_PAID"}:
            return collection_type
    return mapping.get(contract_type, str(contract_type or "").strip().upper() or "UNKNOWN")


def build_receivable_result(
    reference: ContractReference,
    *,
    audience: str = "admin",
) -> dict[str, object]:
    source_type = reference.contract_type
    source_id = (
        reference.direct_sale_id
        or reference.subscription_id
        or reference.invoice_id
    )
    position = _receivable_position_bundle(reference)
    state = _derive_collection_action_state(source_type, position)
    collection_route = build_canonical_collection_route(
        reference, str(state["primary_action"]), audience=audience
    )

    return {
        "contract_reference_id": reference.id,
        "result_type": _receivable_result_type(source_type, position=position),
        "action_type": str(state["primary_action"]),
        "collectible": bool(position.get("is_collectible", False)),
        "collection_workflow": (
            "SUBSCRIPTION_EMI"
            if source_type == ContractReferenceType.ADVANCE_EMI
            else str(position.get("collection_type") or "DIRECT_SALE_RECEIVABLE")
            if source_type == ContractReferenceType.DIRECT_SALE
            else source_type
        ),
        "reason_if_not_collectible": state["disabled_reason"],
        "source_type": source_type,
        "source_id": source_id,
        "reference_no": reference.reference_no,
        "display_reference": reference.display_reference,
        "customer_id": reference.customer_id,
        "customer_name": reference.customer_name_snapshot,
        "phone_masked": _mask_phone(reference.phone_snapshot),
        "product_summary": reference.product_summary_snapshot,
        "due_amount": _money_string(position.get("due_amount")),
        "paid_amount": _money_string(position.get("paid_amount")),
        "total_amount": _money_string(position.get("total_amount")),
        "overdue_amount": _money_string(position.get("overdue_amount")),
        "is_overdue": bool(position.get("is_overdue", False)),
        "next_due_date": position.get("next_due_date"),
        "due_date": position.get("next_due_date"),
        "status": position.get("status") or "",
        "payment_state": position.get("payment_state") or "",
        "primary_action": state["primary_action"],
        "allowed_actions": state["allowed_actions"],
        "disabled_reason": state["disabled_reason"],
        "collection_route": collection_route,
        "action_url": collection_route,
        "operational_state": position.get("operational_state") or "",
        "next_actions": position.get("next_actions") or [],
        "blocking_reasons": position.get("blocking_reasons") or [],
        "inventory_state": position.get("inventory_state") or "",
        "delivery_state": position.get("delivery_state") or "",
        "collection_state": position.get("collection_state") or "",
    }


def search_receivables(
    *,
    query: str = "",
    user=None,
    audience: str = "admin",
    limit: int = 50,
) -> list[dict[str, object]]:
    references = search_contract_references(
        query=query,
        user=user,
        audience=audience,
        limit=limit,
    )
    return [
        build_receivable_result(reference, audience=audience)
        for reference in references
    ]


def collect_unified_receivable(
    *,
    source_type: str,
    source_id: int,
    amount,
    payment_method: str,
    finance_account_id: int,
    collected_by,
    reference_no: str | None = None,
    payment_date=None,
    branch_id: int | None = None,
    cash_counter_id: int | None = None,
    note: str | None = None,
    idempotency_key: str | None = None,
    contract_reference_id: int | None = None,
    splits: list[dict] | None = None,
) -> tuple[dict[str, object], int]:
    from services.collection_router import route_collection

    source_type = (source_type or "").strip().upper()
    payment_method = (payment_method or "CASH").strip().upper()
    idem = (idempotency_key or "").strip()
    splits = list(splits or [])

    fingerprint = _unified_collection_fingerprint(
        source_type=source_type,
        source_id=source_id,
        amount=amount,
        payment_method=payment_method,
        finance_account_id=finance_account_id,
    )
    if splits:
        fingerprint = _split_collection_fingerprint(fingerprint, splits)

    def _dispatch_single(
        *,
        tender_amount,
        tender_method: str,
        tender_finance_account_id: int,
        tender_reference_no: str | None,
        tender_idempotency_key: str | None,
    ) -> dict[str, object]:
        return route_collection(
            source_type=source_type,
            source_id=source_id,
            collected_by=collected_by,
            amount=tender_amount,
            payment_method=tender_method,
            finance_account_id=tender_finance_account_id,
            reference_no=tender_reference_no,
            payment_date=payment_date,
            branch_id=branch_id,
            cash_counter_id=cash_counter_id,
            note=note,
            contract_reference_id=contract_reference_id,
            idempotency_key=tender_idempotency_key,
        )

    def _dispatch() -> tuple[dict[str, object], int]:
        if not splits:
            result = _dispatch_single(
                tender_amount=amount,
                tender_method=payment_method,
                tender_finance_account_id=finance_account_id,
                tender_reference_no=reference_no,
                tender_idempotency_key=idem or None,
            )
            status_code = 201 if result.get("created", True) else 200
            return result, status_code

        # Split tender: post one collection per tender line atomically so a
        # customer can pay one month (e.g. ₹100) as ₹60 CASH + ₹40 UPI.
        with transaction.atomic():
            tender_results: list[dict[str, object]] = []
            for index, split in enumerate(splits, start=1):
                split_reference = (split.get("reference_no") or "").strip() or None
                tender_results.append(
                    _dispatch_single(
                        tender_amount=split["amount"],
                        tender_method=(split.get("payment_method") or "CASH").strip().upper(),
                        tender_finance_account_id=split["finance_account_id"],
                        tender_reference_no=split_reference,
                        tender_idempotency_key=f"{idem}:SPLIT{index}" if idem else None,
                    )
                )
        created = any(row.get("created", True) for row in tender_results)
        primary = dict(tender_results[0])
        split_methods = [
            (split.get("payment_method") or "CASH").strip().upper()
            for split in splits
        ]
        primary.update(
            {
                "created": created,
                "split_payment": True,
                "split_count": len(tender_results),
                "amount_collected": str(q2(Decimal(str(amount)))),
                "payment_method": f"SPLIT ({' + '.join(split_methods)})",
                "splits": [
                    {
                        "amount": str(q2(Decimal(str(split["amount"])))),
                        "payment_method": (split.get("payment_method") or "CASH").strip().upper(),
                        "finance_account_id": split["finance_account_id"],
                        "receipt_id": row.get("receipt_id"),
                        "receipt_no": row.get("receipt_no"),
                        "receipt_number": row.get("receipt_number") or row.get("receipt_no"),
                        "receipt_pdf_path": row.get("receipt_pdf_path") or "",
                        "receipt_pdf_filename": row.get("receipt_pdf_filename") or "",
                        "payment_id": row.get("payment_id"),
                        "rent_lease_collection_id": row.get("rent_lease_collection_id"),
                        "created": row.get("created", True),
                    }
                    for split, row in zip(splits, tender_results)
                ],
                "message": (
                    f"Split collection posted successfully across {len(tender_results)} tenders."
                ),
            }
        )
        return primary, (201 if created else 200)

    if idem:
        with transaction.atomic():
            row = (
                UnifiedCollectionIdempotency.objects.select_for_update(of=("self",))
                .filter(user_id=collected_by.id, key=idem)
                .first()
            )
            if row:
                if row.fingerprint != fingerprint:
                    raise ValidationError(
                        {
                            "idempotency_key": (
                                "Idempotency key was reused with different collection parameters."
                            )
                        }
                    )
                if row.status == UnifiedCollectionIdempotencyStatus.COMPLETED:
                    return dict(row.response_body), 200
                raise ValidationError(
                    {
                        "idempotency_key": (
                            "A collection request with this idempotency key is already in progress."
                        )
                    }
                )
            UnifiedCollectionIdempotency.objects.create(
                user=collected_by,
                key=idem,
                fingerprint=fingerprint,
                status=UnifiedCollectionIdempotencyStatus.PENDING,
            )
            try:
                result, status_code = _dispatch()
            except Exception:
                UnifiedCollectionIdempotency.objects.filter(user=collected_by, key=idem).delete()
                raise
            body = {k: v for k, v in result.items()}
            UnifiedCollectionIdempotency.objects.filter(user=collected_by, key=idem).update(
                status=UnifiedCollectionIdempotencyStatus.COMPLETED,
                response_body=body,
                response_status=status_code,
            )
            return result, status_code

    result, status_code = _dispatch()
    return result, status_code


def preview_unified_receivable_allocation(
    *,
    source_type: str,
    source_id: int,
    amount,
) -> dict[str, object]:
    source_type = (source_type or "").strip().upper()
    requested_amount = _money(amount)

    if requested_amount <= MONEY_ZERO:
        raise ValidationError({"amount": "Amount must be greater than zero."})

    if source_type == ContractReferenceType.ADVANCE_EMI:
        subscription = (
            Subscription.objects.select_related("customer")
            .prefetch_related("emis")
            .filter(pk=source_id, plan_type=PlanType.EMI)
            .first()
        )
        if not subscription:
            raise ValidationError({"source_id": "Advance EMI subscription was not found."})

        pending_emis = []
        for emi in subscription.emis.order_by("due_date", "month_no", "id"):
            status = str(emi.status or "").upper()
            if status in {EmiStatus.PAID, EmiStatus.WAIVED}:
                continue
            outstanding = _money(emi.balance_amount())
            if outstanding <= MONEY_ZERO:
                continue
            pending_emis.append(
                {
                    "emi_id": emi.id,
                    "month_no": emi.month_no,
                    "due_date": emi.due_date,
                    "status": emi.status,
                    "outstanding_amount": _money_string(outstanding),
                }
            )

        remaining = requested_amount
        allocations = []
        for row in pending_emis:
            outstanding = _money(row["outstanding_amount"])
            if remaining <= MONEY_ZERO:
                break
            allocated = min(outstanding, remaining)
            allocations.append(
                {
                    **row,
                    "allocated_amount": _money_string(allocated),
                }
            )
            remaining -= allocated

        return {
            "source_type": source_type,
            "source_id": source_id,
            "requested_amount": _money_string(requested_amount),
            "allocations": allocations,
            "unallocated_amount": _money_string(max(remaining, MONEY_ZERO)),
            "overpayment_warning": remaining > MONEY_ZERO,
        }

    if source_type == ContractReferenceType.DIRECT_SALE:
        try:
            from billing.models import DirectSale
        except Exception:
            raise ValidationError({"source_type": "Direct-sale collection is unavailable."})
        sale = DirectSale.objects.filter(pk=source_id).first()
        if not sale:
            raise ValidationError({"source_id": "Direct sale was not found."})
        position = direct_sale_receivable_position(sale)
        outstanding = _money(position.get("due_amount"))
        allocated = min(requested_amount, outstanding)
        return {
            "source_type": source_type,
            "source_id": source_id,
            "requested_amount": _money_string(requested_amount),
            "allocations": [
                {
                    "direct_sale_id": sale.id,
                    "outstanding_amount": _money_string(outstanding),
                    "allocated_amount": _money_string(allocated),
                }
            ],
            "unallocated_amount": _money_string(max(requested_amount - allocated, MONEY_ZERO)),
            "overpayment_warning": requested_amount > outstanding,
        }

    raise ValidationError({"source_type": f"Unsupported source type: {source_type}."})
