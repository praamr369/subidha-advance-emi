"""Rent/Lease return inspection service."""
from __future__ import annotations

from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from subscriptions.models import (
    AuditLog,
    DeliveryStatus,
    InspectionCondition,
    InspectionOutcome,
    InspectionStatus,
    PlanType,
    RentalAsset,
    RentalAssetStatus,
    RentLeaseReturnInspection,
    Subscription,
    SubscriptionStatus,
)
from subscriptions.services.audit_service import log_audit

MONEY_ZERO = Decimal("0.00")
ONE_UNIT = Decimal("1.000")


@transaction.atomic
def create_return_inspection(
    *, subscription: Subscription, performed_by
) -> RentLeaseReturnInspection:
    """Create PENDING inspection. Idempotent."""
    if subscription.plan_type not in (PlanType.RENT, PlanType.LEASE):
        raise ValidationError("Return inspections are only for RENT and LEASE contracts.")

    existing = RentLeaseReturnInspection.objects.filter(subscription=subscription).first()
    if existing:
        return existing

    inspection = RentLeaseReturnInspection.objects.create(
        subscription=subscription,
        status=InspectionStatus.PENDING,
        condition_recorded=InspectionCondition.NOT_ASSESSED,
        damage_deduction_amount=MONEY_ZERO,
        deposit_refund_amount=MONEY_ZERO,
        deposit_refund_approved=False,
    )

    log_audit(
        action_type=AuditLog.ActionType.CONTRACT_RETURN_INSPECTION_CREATED,
        instance=subscription,
        performed_by=performed_by,
        metadata={"inspection_id": inspection.pk},
    )
    return inspection


@transaction.atomic
def record_inspection(
    *,
    inspection: RentLeaseReturnInspection,
    inspected_by,
    condition: str,
    outcome: str,
    damage_notes: str = "",
    damage_deduction_amount: Decimal = MONEY_ZERO,
    unpaid_rent_deduction_amount: Decimal = MONEY_ZERO,
    late_fee_deduction_amount: Decimal = MONEY_ZERO,
    transport_deduction_amount: Decimal = MONEY_ZERO,
    deposit_refund_amount: Decimal = MONEY_ZERO,
    inspection_date=None,
    stock_routing_notes: str = "",
    target_stock_location_id=None,
    repair_vendor_id=None,
    item_inspections=None,
) -> RentLeaseReturnInspection:
    if inspection.status not in (InspectionStatus.PENDING, InspectionStatus.IN_PROGRESS):
        raise ValidationError(
            f"Cannot record inspection in status '{inspection.status}'."
        )
    if condition not in InspectionCondition.values:
        raise ValidationError({"condition": f"Unknown condition: {condition!r}"})
    if outcome not in InspectionOutcome.values:
        raise ValidationError({"outcome": f"Unknown outcome: {outcome!r}"})
    for fld_name, val in (
        ("damage_deduction_amount", damage_deduction_amount),
        ("unpaid_rent_deduction_amount", unpaid_rent_deduction_amount),
        ("late_fee_deduction_amount", late_fee_deduction_amount),
        ("transport_deduction_amount", transport_deduction_amount),
        ("deposit_refund_amount", deposit_refund_amount),
    ):
        if val < MONEY_ZERO:
            raise ValidationError({fld_name: f"{fld_name} cannot be negative."})

    inspection.status = InspectionStatus.COMPLETED
    inspection.inspected_by = inspected_by
    inspection.condition_recorded = condition
    inspection.outcome = outcome
    inspection.damage_notes = (damage_notes or "").strip()
    inspection.damage_deduction_amount = damage_deduction_amount
    inspection.unpaid_rent_deduction_amount = unpaid_rent_deduction_amount
    inspection.late_fee_deduction_amount = late_fee_deduction_amount
    inspection.transport_deduction_amount = transport_deduction_amount
    inspection.deposit_refund_amount = deposit_refund_amount
    inspection.inspection_date = inspection_date or timezone.localdate()
    inspection.stock_routing_notes = (stock_routing_notes or "").strip()
    if target_stock_location_id not in (None, ""):
        inspection.target_stock_location_id = int(target_stock_location_id)
    if repair_vendor_id not in (None, ""):
        inspection.repair_vendor_id = int(repair_vendor_id)
    if isinstance(item_inspections, list):
        inspection.item_inspections = item_inspections
    inspection.save()
    return inspection


@transaction.atomic
def approve_inspection(
    *, inspection: RentLeaseReturnInspection, approved_by, custom_asset_code: str = ""
) -> RentLeaseReturnInspection:
    """Approve inspection. Product only becomes sellable after SELLABLE outcome here."""
    if inspection.status != InspectionStatus.COMPLETED:
        raise ValidationError(
            f"Cannot approve inspection in status '{inspection.status}'. Must be COMPLETED."
        )
    if not inspection.outcome:
        raise ValidationError("Inspection outcome must be set before approval.")

    from contracts.services.rent_lease_billing_service import (
        approvable_deposit_refund_amount,
        approve_deposit_refund,
        ensure_security_deposit_demand,
        record_damage_deduction,
        record_rent_offset_deduction,
    )

    damage_amt = Decimal(str(inspection.damage_deduction_amount or MONEY_ZERO))
    rent_offset_amt = Decimal(str(inspection.unpaid_rent_deduction_amount or MONEY_ZERO))
    late_fee_amt = Decimal(str(inspection.late_fee_deduction_amount or MONEY_ZERO))
    transport_amt = Decimal(str(inspection.transport_deduction_amount or MONEY_ZERO))
    other_recovery_amt = (damage_amt + late_fee_amt + transport_amt).quantize(Decimal("0.01"))
    total_deduction = (rent_offset_amt + other_recovery_amt).quantize(Decimal("0.01"))

    if total_deduction > MONEY_ZERO:
        dep_demand = ensure_security_deposit_demand(subscription=inspection.subscription, performed_by=approved_by)
        refundable_before = max(dep_demand.collected_amount - dep_demand.deducted_amount, MONEY_ZERO)
        if total_deduction > refundable_before:
            raise ValidationError(
                f"Total deduction (₹{total_deduction:.2f}) exceeds refundable security deposit (₹{refundable_before:.2f})."
            )

    inspection.status = InspectionStatus.APPROVED
    inspection.approved_by = approved_by
    inspection.approved_at = timezone.now()
    inspection.deposit_refund_approved = True
    inspection.save(update_fields=[
        "status", "approved_by", "approved_at", "deposit_refund_approved", "updated_at"
    ])

    # 1. Separate append-only Unpaid Rent Offset (Dr Liability / Cr Rent Income)
    if rent_offset_amt > MONEY_ZERO:
        record_rent_offset_deduction(
            subscription=inspection.subscription,
            amount=rent_offset_amt,
            reason=f"Unpaid rent offset from approved return inspection #{inspection.pk}",
            performed_by=approved_by,
            inspection=inspection,
        )

    # 2. Itemized Damage / Late Fee / Transport deduction (Dr Liability / Cr Damage Recovery Income)
    if other_recovery_amt > MONEY_ZERO:
        parts = []
        if damage_amt > MONEY_ZERO:
            parts.append(f"Damage: ₹{damage_amt:.2f}")
        if late_fee_amt > MONEY_ZERO:
            parts.append(f"Late Fee: ₹{late_fee_amt:.2f}")
        if transport_amt > MONEY_ZERO:
            parts.append(f"Transport: ₹{transport_amt:.2f}")
        base_note = (inspection.damage_notes or "Return inspection recovery").strip()
        full_reason = f"{' | '.join(parts)} — {base_note}"
        record_damage_deduction(
            subscription=inspection.subscription,
            amount=other_recovery_amt,
            reason=full_reason[:500],
            performed_by=approved_by,
            inspection=inspection,
        )

    # 3. Approve net remaining refundable deposit (never approves twice)
    refund_to_approve = min(
        inspection.deposit_refund_amount,
        approvable_deposit_refund_amount(subscription=inspection.subscription),
    )
    if refund_to_approve > MONEY_ZERO:
        approve_deposit_refund(
            subscription=inspection.subscription,
            amount=refund_to_approve,
            approved_by=approved_by,
            inspection=inspection,
        )

    outcome_result = complete_inspected_return(inspection, performed_by=approved_by, custom_asset_code=custom_asset_code)

    # 4. Auto-create MaintenanceOrder when outcome needs workshop/vendor repair
    if inspection.outcome in (InspectionOutcome.MAINTENANCE_REQUIRED, InspectionOutcome.DAMAGED) and not inspection.maintenance_order_id:
        from service_desk.models import MaintenanceLocationMode, MaintenanceOrder, MaintenanceSourceType

        sub = inspection.subscription
        item = _tracked_inventory_item(sub)
        asset_id = (outcome_result.get("asset") or {}).get("asset_id")
        vendor = inspection.repair_vendor
        loc_mode = MaintenanceLocationMode.VENDOR_WAREHOUSE if vendor else MaintenanceLocationMode.OWN_WAREHOUSE
        target_loc = inspection.target_stock_location or (item.default_stock_location if item else None)
        mo = MaintenanceOrder.objects.create(
            source_type=MaintenanceSourceType.RENTAL_ASSET,
            location_mode=loc_mode,
            inventory_item=item,
            product=sub.product,
            branch=sub.branch,
            product_name_snapshot=sub.product.name if sub.product else "",
            sku_snapshot=item.sku if item else "",
            quantity=ONE_UNIT,
            rental_asset_id=asset_id,
            subscription=sub,
            customer=sub.customer,
            customer_name=sub.customer.name if sub.customer else "",
            customer_phone=sub.customer.phone if sub.customer else "",
            source_location=target_loc,
            maintenance_location=target_loc,
            return_location=item.default_stock_location if item else target_loc,
            vendor=vendor,
            vendor_name=vendor.name if vendor else "",
            vendor_phone=vendor.phone if vendor else "",
            issue_title=f"Return repair for Sub#{sub.subscription_number or sub.pk}",
            issue_details=(inspection.damage_notes or inspection.stock_routing_notes or f"Inspection outcome: {inspection.outcome}")[:1000],
            created_by=approved_by,
        )
        inspection.maintenance_order = mo
        inspection.save(update_fields=["maintenance_order", "updated_at"])

    log_audit(
        action_type=AuditLog.ActionType.CONTRACT_RETURN_INSPECTION_APPROVED,
        instance=inspection.subscription,
        performed_by=approved_by,
        metadata={
            "outcome": inspection.outcome,
            "damage_deduction": str(damage_amt),
            "unpaid_rent_offset": str(rent_offset_amt),
            "late_fee_deduction": str(late_fee_amt),
            "transport_deduction": str(transport_amt),
            "total_deduction": str(total_deduction),
            "deposit_refund": str(inspection.deposit_refund_amount),
            "maintenance_order_id": inspection.maintenance_order_id,
            "target_stock_location_id": inspection.target_stock_location_id,
        },
    )

    # Close possession record
    from subscriptions.models import ProductPossession, PossessionStatus
    possession = ProductPossession.objects.filter(subscription=inspection.subscription).first()
    if possession and possession.status != PossessionStatus.CLOSED:
        possession.status = PossessionStatus.CLOSED
        possession.save(update_fields=["status", "updated_at"])

    return inspection


@transaction.atomic
def complete_inspected_return(
    inspection: RentLeaseReturnInspection, *, performed_by=None, custom_asset_code: str = ""
) -> dict:
    """Bring the returned unit back and route it by the approved outcome.

    1. The delivery is closed as RETURNED. The delivery bridge posts the
       plan-specific RENT_RETURN_IN / LEASE_RETURN_IN (+1) and marks the rental
       asset RETURNED — the unit is physically back in the building.
    2. The outcome then decides where it goes: SELLABLE stays in stock and the
       asset is available again; MAINTENANCE_REQUIRED goes on maintenance hold;
       DAMAGED / SCRAPPED is written off.
    3. The contract moves to RETURNED.

    Every step is idempotent, so this is safe to re-run for an inspection that
    was approved before the return was wired through.
    """
    if inspection.status != InspectionStatus.APPROVED:
        raise ValidationError("Only an approved inspection can complete the return.")

    subscription = Subscription.objects.select_for_update(of=("self",)).get(pk=inspection.subscription_id)
    # Capture the asset first: closing the delivery unlinks it from the contract.
    asset = (
        RentalAsset.objects.select_for_update(of=("self",))
        .filter(current_subscription=subscription)
        .exclude(status=RentalAssetStatus.RETIRED)
        .order_by("id")
        .first()
    ) or _asset_returned_from(subscription)

    result = {"delivery": _close_return_delivery(subscription, inspection, performed_by)}
    result["outcome_stock"] = _route_returned_stock(inspection, subscription, performed_by)
    result["asset"] = _route_returned_asset(inspection, asset, performed_by, custom_asset_code=custom_asset_code)
    result["subscription_status"] = _mark_subscription_returned(subscription)
    result["cancelled_demand_ids"] = cancel_unbilled_rent_demands(subscription, performed_by=performed_by)
    return result


def cancel_unbilled_rent_demands(subscription: Subscription, *, performed_by=None) -> list[int]:
    """Cancel monthly rent/lease demands for periods that start after the return.

    The goods are back, so future months (Month 2+) are not owed. Under the
    minimum 1-month rental policy, Month 1 is never auto-cancelled once goods
    have gone out (even for a 1-day, 2-day, or 1-week rental). Only untouched
    Month 2+ demands (nothing collected) are cancelled; part-paid demands and
    started periods stay for the desk to settle. Idempotent.
    """
    from contracts.services.rent_lease_billing_service import (
        ensure_minimum_first_month_demand,
        is_first_billing_month,
    )
    from subscriptions.models import (
        ProductPossession,
        RentLeaseBillingDemand,
        RentLeaseDemandStatus,
        RentLeaseDemandType,
        SubscriptionDelivery,
    )

    monthly_types = [RentLeaseDemandType.RENT_MONTHLY, RentLeaseDemandType.LEASE_MONTHLY]
    if not RentLeaseBillingDemand.objects.filter(
        subscription=subscription,
        demand_type__in=monthly_types,
    ).exclude(status=RentLeaseDemandStatus.CANCELLED).exists():
        ensure_minimum_first_month_demand(subscription=subscription, performed_by=performed_by)

    returned_at = (
        SubscriptionDelivery.objects.filter(subscription=subscription, returned_at__isnull=False)
        .order_by("-returned_at")
        .values_list("returned_at", flat=True)
        .first()
    )
    if returned_at is not None:
        return_date = timezone.localdate(returned_at)
    else:
        possession_return_date = (
            ProductPossession.objects.filter(subscription=subscription, actual_return_date__isnull=False)
            .values_list("actual_return_date", flat=True)
            .first()
        )
        inspection_date = (
            RentLeaseReturnInspection.objects.filter(subscription=subscription, inspection_date__isnull=False)
            .order_by("-id")
            .values_list("inspection_date", flat=True)
            .first()
        )
        return_date = possession_return_date or inspection_date or timezone.localdate()

    demands = list(
        RentLeaseBillingDemand.objects.select_for_update(of=("self",)).filter(
            subscription=subscription,
            demand_type__in=[RentLeaseDemandType.RENT_MONTHLY, RentLeaseDemandType.LEASE_MONTHLY],
            status__in=[RentLeaseDemandStatus.PENDING, RentLeaseDemandStatus.OVERDUE, RentLeaseDemandStatus.DRY_RUN],
            collected_amount=MONEY_ZERO,
            billing_period_start__gt=return_date,
        )
    )
    cancelled_ids: list[int] = []
    for demand in demands:
        if is_first_billing_month(demand, subscription):
            continue
        demand.status = RentLeaseDemandStatus.CANCELLED
        demand.metadata = {
            **(demand.metadata or {}),
            "cancelled_reason": "GOODS_RETURNED",
            "returned_on": return_date.isoformat(),
        }
        demand.save(update_fields=["status", "metadata", "updated_at"])
        cancelled_ids.append(demand.id)
    return cancelled_ids


def returned_asset_id_for_subscription(subscription_id) -> int | None:
    """Id of the rental asset most recently brought back from this contract.

    A return unlinks the asset from its contract; the RENTAL_ASSET_RETURNED
    audit row is what still ties them together.
    """
    return (
        AuditLog.objects.filter(
            action_type=AuditLog.ActionType.RENTAL_ASSET_RETURNED,
            model_name="RentalAsset",
            metadata__prev_subscription_id=subscription_id,
        )
        .order_by("-id")
        .values_list("object_id", flat=True)
        .first()
    )


def _asset_returned_from(subscription: Subscription):
    """The asset already brought back from this contract, still awaiting routing.

    When the delivery desk marks the return first, the asset is unlinked from
    the contract (RETURNED, no current_subscription) before the inspection is
    approved. Its RENTAL_ASSET_RETURNED audit row still names the contract.
    """
    returned = returned_asset_id_for_subscription(subscription.pk)
    if returned is None:
        return None
    return (
        RentalAsset.objects.select_for_update(of=("self",))
        .filter(pk=returned, status=RentalAssetStatus.RETURNED, current_subscription__isnull=True)
        .first()
    )


def _tracked_inventory_item(subscription: Subscription):
    """The product's stock record, or None when stock isn't tracked."""
    try:
        item = subscription.product.inventory_profile
    except Exception:
        return None
    if item is None or not item.stock_tracking_enabled:
        return None
    return item


def _close_return_delivery(subscription, inspection, performed_by) -> dict:
    return return_unit_to_stock(
        subscription,
        reference_model="RentLeaseReturnInspection",
        reference_id=inspection.pk,
        movement_date=inspection.inspection_date,
        notes="Return inspection approved.",
        performed_by=performed_by,
    )


def return_unit_to_stock(
    subscription: Subscription,
    *,
    reference_model: str,
    reference_id,
    movement_date=None,
    notes: str = "",
    performed_by=None,
) -> dict:
    """Bring a unit back from the customer.

    Closes the contract's delivery as RETURNED — the delivery bridge posts the
    plan-specific *_RETURN_IN (+1) and marks the rental asset RETURNED. A unit
    handed over without a delivery record gets the return-in posted directly
    against ``reference_model``/``reference_id`` instead.

    Shared by return-inspection approval and repossession completion so both
    bring stock back the same way. Idempotent: the delivery only moves forward
    and the stock entry is unique per reference.
    """
    from deliveries.services.delivery_service import (
        get_current_subscription_delivery,
        mark_subscription_delivery_returned,
        request_subscription_delivery_return,
    )

    delivery = get_current_subscription_delivery(subscription)
    if delivery is not None and delivery.status in (
        DeliveryStatus.DELIVERED,
        DeliveryStatus.RETURN_REQUESTED,
        DeliveryStatus.RETURNED,
    ):
        try:
            if delivery.status == DeliveryStatus.DELIVERED:
                delivery = request_subscription_delivery_return(
                    delivery=delivery,
                    performed_by=performed_by,
                    notes=notes,
                )
            if delivery.status == DeliveryStatus.RETURN_REQUESTED:
                delivery = mark_subscription_delivery_returned(
                    delivery=delivery,
                    performed_by=performed_by,
                    notes=notes,
                )
        except ValueError as exc:
            raise ValidationError(str(exc)) from exc
        return {"delivery_id": delivery.pk, "status": delivery.status}

    # Handed over without a delivery record: bring the unit back directly.
    item = _tracked_inventory_item(subscription)
    if item is None:
        return {"delivery_id": None, "skipped": True, "reason": "inventory_not_tracked"}
    from inventory.models import RETURN_IN_MOVEMENT_TYPE_BY_PLAN
    from inventory.services.stock_service import create_stock_ledger_entry

    movement_type = RETURN_IN_MOVEMENT_TYPE_BY_PLAN[str(subscription.plan_type)]
    entry, created = create_stock_ledger_entry(
        inventory_item=item,
        movement_type=movement_type,
        movement_date=movement_date or timezone.localdate(),
        quantity_in=ONE_UNIT,
        reference_model=reference_model,
        reference_id=str(reference_id),
        notes=f"Returned from Sub#{subscription.pk}",
        posted_by=performed_by,
    )
    return {"delivery_id": None, "movement_type": movement_type, "stock_ledger_id": entry.pk, "created": created}


def _route_returned_stock(inspection, subscription, performed_by) -> dict:
    outcome = inspection.outcome
    if outcome == InspectionOutcome.SELLABLE:
        # The return-in already put the unit back in sellable stock.
        return {"movement_type": None, "reason": "sellable_stays_in_stock"}

    item = _tracked_inventory_item(subscription)
    if item is None:
        return {"movement_type": None, "skipped": True, "reason": "inventory_not_tracked"}

    from inventory.models import StockMovementType
    from inventory.services.stock_service import create_stock_ledger_entry

    movement_type = (
        StockMovementType.MAINTENANCE_HOLD
        if outcome == InspectionOutcome.MAINTENANCE_REQUIRED
        else StockMovementType.DAMAGE
    )
    target_loc = inspection.target_stock_location or item.default_stock_location
    entry, created = create_stock_ledger_entry(
        inventory_item=item,
        movement_type=movement_type,
        movement_date=inspection.inspection_date or timezone.localdate(),
        quantity_out=ONE_UNIT,
        stock_location=target_loc,
        reference_model="RentLeaseReturnInspection",
        reference_id=str(inspection.pk),
        notes=f"Returned from Sub#{subscription.pk} — {outcome}",
        posted_by=performed_by,
    )
    return {"movement_type": movement_type, "stock_ledger_id": entry.pk, "created": created}


def _route_returned_asset(inspection, asset, performed_by, custom_asset_code: str = "") -> dict:
    from deliveries.services.rental_asset_lifecycle_service import (
        generate_next_rental_asset_code,
        mark_asset_available,
        mark_asset_returned,
        mark_asset_under_repair,
        retire_asset,
    )
    from subscriptions.models import AssetConditionGrade

    if asset is None:
        subscription = inspection.subscription
        products_to_tag = []
        if hasattr(subscription, "contract_items") and subscription.contract_items.exclude(status="CLOSED").exists():
            for c_item in subscription.contract_items.exclude(status="CLOSED").select_related("product"):
                for _ in range(c_item.quantity):
                    products_to_tag.append(c_item.product)
        elif subscription.product:
            products_to_tag.append(subscription.product)

        if not products_to_tag:
            return {"changed": False, "reason": "no_linked_asset"}

        outcome = inspection.outcome
        if outcome == InspectionOutcome.SELLABLE:
            initial_grade = AssetConditionGrade.GOOD
        elif outcome == InspectionOutcome.MAINTENANCE_REQUIRED:
            initial_grade = AssetConditionGrade.FAIR
        elif outcome == InspectionOutcome.SCRAPPED:
            initial_grade = AssetConditionGrade.SCRAP
        elif outcome == InspectionOutcome.DAMAGED:
            initial_grade = AssetConditionGrade.DAMAGED
        else:
            initial_grade = AssetConditionGrade.UNKNOWN

        created_assets = []
        for idx, prod in enumerate(products_to_tag):
            code_to_use = (
                custom_asset_code.strip()
                if (idx == 0 and custom_asset_code.strip())
                else generate_next_rental_asset_code(prod)
            )

            item = getattr(prod, "inventory_profile", None)
            loc = item.default_stock_location if item else None

            new_asset = RentalAsset.objects.create(
                product=prod,
                inventory_item=item,
                asset_code=code_to_use.upper(),
                purchase_cost=getattr(prod, "base_price", Decimal("0.00")),
                current_location=loc,
                status=RentalAssetStatus.RETURNED,
                condition_grade=initial_grade,
                metadata={
                    "origin_subscription_id": subscription.pk,
                    "auto_generated_on_return": True,
                    "inspection_id": inspection.pk,
                    "inspection_outcome": outcome,
                },
                created_by=performed_by,
                updated_by=performed_by,
            )

            log_audit(
                action_type=AuditLog.ActionType.RENTAL_ASSET_RETURNED,
                instance=new_asset,
                performed_by=performed_by,
                metadata={
                    "asset_code": new_asset.asset_code,
                    "prev_subscription_id": subscription.pk,
                    "prev_customer_id": subscription.customer_id,
                    "auto_created_on_return": True,
                },
            )

            if outcome == InspectionOutcome.SELLABLE:
                new_asset = mark_asset_available(new_asset, performed_by=performed_by)
            elif outcome == InspectionOutcome.SCRAPPED:
                new_asset = retire_asset(new_asset, performed_by=performed_by, reason="Scrapped at return inspection.")
            else:
                new_asset = mark_asset_under_repair(
                    new_asset,
                    performed_by=performed_by,
                    reason=inspection.stock_routing_notes or f"Return inspection outcome: {outcome}.",
                )

            created_assets.append(new_asset)

        first_asset = created_assets[0]
        return {
            "changed": True,
            "asset_id": first_asset.pk,
            "status": first_asset.status,
            "auto_created": True,
            "asset_code": first_asset.asset_code,
            "total_assets_created": len(created_assets),
        }

    # Existing asset path
    asset.refresh_from_db()
    if asset.status == RentalAssetStatus.HANDED_OVER:
        asset = mark_asset_returned(asset, performed_by=performed_by)
    if asset.status != RentalAssetStatus.RETURNED:
        # Already routed (or moved on since) — leave it alone.
        return {"changed": False, "asset_id": asset.pk, "status": asset.status}

    outcome = inspection.outcome
    if outcome == InspectionOutcome.SELLABLE:
        asset = mark_asset_available(asset, performed_by=performed_by)
    elif outcome == InspectionOutcome.SCRAPPED:
        asset = retire_asset(asset, performed_by=performed_by, reason="Scrapped at return inspection.")
    else:
        asset = mark_asset_under_repair(
            asset,
            performed_by=performed_by,
            reason=inspection.stock_routing_notes or f"Return inspection outcome: {outcome}.",
        )
    return {"changed": True, "asset_id": asset.pk, "status": asset.status}


@transaction.atomic
def release_returned_asset(asset: RentalAsset, *, performed_by=None) -> RentalAsset:
    """Put a returned or repaired unit back in the rental pool.

    A MAINTENANCE_REQUIRED inspection left a MAINTENANCE_HOLD on the stock
    record; releasing the unit lifts it with a matching MAINTENANCE_RELEASE
    (both are soft holds — physical stock is unchanged, availability returns).
    Holds are matched per inventory item, oldest unreleased first.
    """
    from deliveries.services.rental_asset_lifecycle_service import mark_asset_available
    from inventory.models import StockLedger, StockMovementType
    from inventory.services.stock_service import create_stock_ledger_entry

    asset = RentalAsset.objects.select_for_update(of=("self",)).get(pk=asset.pk)
    if asset.status not in (RentalAssetStatus.RETURNED, RentalAssetStatus.UNDER_REPAIR):
        raise ValidationError(
            f"Only a returned or under-repair asset can be released; "
            f"'{asset.asset_code}' is {asset.status}."
        )

    item = asset.inventory_item
    if item is None:
        try:
            item = asset.product.inventory_profile
        except Exception:
            item = None

    if asset.status == RentalAssetStatus.UNDER_REPAIR and item is not None:
        released_refs = StockLedger.objects.filter(
            inventory_item=item,
            movement_type=StockMovementType.MAINTENANCE_RELEASE,
            reference_model="RentLeaseReturnInspection",
        ).values_list("reference_id", flat=True)
        hold = (
            StockLedger.objects.filter(
                inventory_item=item,
                movement_type=StockMovementType.MAINTENANCE_HOLD,
                reference_model="RentLeaseReturnInspection",
            )
            .exclude(reference_id__in=list(released_refs))
            .order_by("pk")
            .first()
        )
        if hold is not None:
            create_stock_ledger_entry(
                inventory_item=item,
                movement_type=StockMovementType.MAINTENANCE_RELEASE,
                movement_date=timezone.localdate(),
                quantity_in=ONE_UNIT,
                stock_location=hold.stock_location,
                reference_model="RentLeaseReturnInspection",
                reference_id=hold.reference_id,
                notes=f"Released {asset.asset_code} after maintenance",
                posted_by=performed_by,
            )

    return mark_asset_available(asset, performed_by=performed_by)


def _mark_subscription_returned(subscription: Subscription) -> str:
    from subscriptions.services.state_machine import change_subscription_status

    subscription.refresh_from_db(fields=["status"])
    if subscription.status == SubscriptionStatus.DELIVERY_PENDING:
        change_subscription_status(subscription, SubscriptionStatus.HANDED_OVER)
    if subscription.status in (SubscriptionStatus.ACTIVE, SubscriptionStatus.HANDED_OVER):
        change_subscription_status(subscription, SubscriptionStatus.RETURN_PENDING)
    if subscription.status == SubscriptionStatus.RETURN_PENDING:
        change_subscription_status(subscription, SubscriptionStatus.RETURNED)
    return subscription.status
