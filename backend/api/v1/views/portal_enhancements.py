"""
Role-scoped Portal Enhancement APIs for Partner, Staff, and Vendor dashboards.

Strict security & guardrails:
- Every endpoint checks IsAuthenticated + role permission (IsPartner / IsStaff / IsVendor).
- Every query is strictly scoped to request.user (zero cross-tenant / cross-role leaks).
- ZERO mutations to EMI schedules, payments, GST, or accounting journal entries.
- Strictly uses canonical SFEMI terminology.
"""
from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal, InvalidOperation

from django.db.models import Q, Sum
from django.utils import timezone
from rest_framework import permissions, status
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.models import StaffIdentity
from accounting.models import StaffAdvance, Vendor
from api.v1.permissions import IsPartner, IsStaff, IsVendor
from commissions.models import Commission
from crm.models import ShopDailyChecklist
from deliveries.models import Delivery
from inventory.models import (
    FreeItemStatus,
    GoodsReceiptLine,
    PurchaseBillLine,
    PurchaseOrder,
    PurchaseNeed,
    Warehouse,
)
from products_core.models import Product
from service_desk.models import WarrantyClaim
from subscriptions.enums import SubscriptionStatus
from subscriptions.models import Subscription


def _to_dec(raw, default=Decimal("0")) -> Decimal:
    try:
        return Decimal(str(raw).strip())
    except (InvalidOperation, ValueError, TypeError):
        return default


# ==============================================================================
# PARTNER PORTAL EXTRAS
# ==============================================================================

class PartnerDashboardExtrasView(APIView):
    """GET /api/v1/partner/dashboard-extras/"""

    permission_classes = [permissions.IsAuthenticated, IsPartner]

    def get(self, request):
        user = request.user
        today = date.today()
        month_start = today.replace(day=1)

        month_sfemi_count = (
            Subscription.objects.filter(
                partner=user,
                plan_type="EMI",
                start_date__gte=month_start,
            )
            .exclude(status__in=[SubscriptionStatus.CANCELLED, SubscriptionStatus.RETURNED])
            .count()
        )
        monthly_target = 10

        comm_qs = Commission.objects.filter(partner=user)
        settled_total = (
            comm_qs.filter(status="SETTLED").aggregate(t=Sum("commission_amount"))["t"]
            or Decimal("0")
        )
        pending_total = (
            comm_qs.filter(status="PENDING").aggregate(t=Sum("commission_amount"))["t"]
            or Decimal("0")
        )

        # Next month 5th payout window guidance (standard monthly settlement cadence)
        if today.month == 12:
            next_payout = date(today.year + 1, 1, 5)
        else:
            next_payout = date(today.year, today.month + 1, 5)

        ref_code = user.username
        ref_url = f"https://subidhafurnitureasansol.com/products?ref={ref_code}"

        products = list(
            Product.objects.filter(is_active=True).order_by("name").values("id", "product_code", "name")[:100]
        )

        return Response({
            "referral_code": ref_code,
            "referral_url": ref_url,
            "month_sfemi_count": month_sfemi_count,
            "monthly_target": monthly_target,
            "target_remaining": max(monthly_target - month_sfemi_count, 0),
            "target_progress_pct": min(100, round((month_sfemi_count / monthly_target) * 100)) if monthly_target else 0,
            "pending_commission": f"{pending_total:.2f}",
            "settled_commission": f"{settled_total:.2f}",
            "next_payout_date": next_payout.isoformat(),
            "commission_rule_note": "Commission applies to verified SFEMI referrals only (no commission on Rent/Lease).",
            "products": products,
        })


class PartnerMissingItemRequestView(APIView):
    """
    POST /api/v1/partner/missing-item-request/
    Creates a real PurchaseNeed (OPEN / GENERAL) straight into Admin /admin/inventory/purchase-needs.
    """

    permission_classes = [permissions.IsAuthenticated, IsPartner]

    def post(self, request):
        data = request.data or {}
        item_name = str(data.get("item_name") or "").strip()
        qty = max(Decimal("1"), _to_dec(data.get("quantity"), Decimal("1")))
        customer_note = str(data.get("customer_note") or "").strip()
        product_id = data.get("product_id")

        if not item_name and not product_id:
            return Response({"detail": "Provide an item name or select a product."}, status=status.HTTP_400_BAD_REQUEST)

        product = None
        if product_id:
            product = Product.objects.filter(pk=product_id).first()
        if product is None:
            product = Product.objects.filter(is_active=True).order_by("id").first()
        if product is None:
            return Response({"detail": "No catalog product available to link this request."}, status=status.HTTP_400_BAD_REQUEST)

        wh = Warehouse.objects.order_by("id").first()
        if wh is None:
            return Response({"detail": "No warehouse configured yet."}, status=status.HTTP_400_BAD_REQUEST)

        snapshot_name = item_name[:255] if item_name else product.name
        note_parts = [f"Partner @{request.user.username} customer demand"]
        if customer_note:
            note_parts.append(customer_note)

        need = PurchaseNeed.objects.create(
            need_no=f"PN-P-{timezone.now().strftime('%y%m%d')}-{uuid.uuid4().hex[:5].upper()}",
            product=product,
            product_name_snapshot=snapshot_name,
            warehouse=wh,
            required_quantity=qty,
            available_quantity=Decimal("0"),
            shortage_quantity=qty,
            status="OPEN",
            source_module="GENERAL",
            priority="MEDIUM",
            created_by=request.user,
            note=" | ".join(note_parts)[:500],
        )
        return Response(
            {
                "id": need.id,
                "need_no": need.need_no,
                "product_name": snapshot_name,
                "quantity": f"{qty:.3f}",
                "status": need.status,
            },
            status=status.HTTP_201_CREATED,
        )


# ==============================================================================
# STAFF PORTAL EXTRAS
# ==============================================================================

def _serialize_checklist(chk: ShopDailyChecklist) -> dict:
    return {
        "checklist_date": chk.checklist_date.isoformat(),
        "cash_tallied": chk.cash_tallied,
        "pod_uploaded": chk.pod_uploaded,
        "free_accessories_checked": chk.free_accessories_checked,
        "follow_ups_done": chk.follow_ups_done,
        "shutter_locked": chk.shutter_locked,
        "completed_count": chk.completed_count,
        "total_items": 5,
        "notes": chk.notes,
    }


class StaffDashboardExtrasView(APIView):
    """GET /api/v1/staff/dashboard-extras/"""

    permission_classes = [permissions.IsAuthenticated, IsStaff]

    def get(self, request):
        user = request.user
        today = date.today()
        identity = StaffIdentity.objects.select_related("employee").filter(user=user).first()
        emp = identity.employee if identity else None

        base_salary = Decimal(str(emp.base_salary or 0)) if emp else Decimal("0")
        advance_outstanding = Decimal("0")
        if emp:
            adv_qs = StaffAdvance.objects.filter(
                employee=emp,
                status__in=["DISBURSED", "PARTIALLY_RECOVERED"],
            )
            for adv in adv_qs:
                outstanding = getattr(adv, "outstanding_amount", None)
                if outstanding is None:
                    amt = Decimal(str(getattr(adv, "amount", 0) or 0))
                    rec = Decimal(str(getattr(adv, "recovered_amount", 0) or 0))
                    outstanding = max(amt - rec, Decimal("0"))
                advance_outstanding += Decimal(str(outstanding or 0))

        est_in_hand = max(base_salary - advance_outstanding, Decimal("0"))

        chk, _ = ShopDailyChecklist.objects.get_or_create(user=user, checklist_date=today)

        # Delivery trips assigned to this staff (by phone or name) or pending today
        dlv_qs = Delivery.objects.select_related("subscription", "subscription__customer", "subscription__product")
        staff_phone = (emp.phone if emp else "") or (getattr(user, "phone", "") or "")
        staff_name = (emp.name if emp else "") or user.username
        if staff_phone:
            trips_qs = dlv_qs.filter(Q(driver_phone__icontains=staff_phone[-10:]) | Q(driver_name__icontains=staff_name))
        else:
            trips_qs = dlv_qs.filter(driver_name__icontains=staff_name)
        trips_qs = trips_qs.exclude(status="CANCELLED").order_by("scheduled_date", "-id")[:10]

        trips = [
            {
                "id": d.id,
                "customer_name": d.subscription.customer.name if (d.subscription and d.subscription.customer) else "",
                "customer_phone": d.subscription.customer.phone if (d.subscription and d.subscription.customer) else "",
                "product_name": d.subscription.product.name if (d.subscription and d.subscription.product) else "",
                "delivery_zone": d.delivery_zone or "",
                "delivery_address": d.delivery_address or "",
                "van_fare": f"{d.van_fare:.2f}" if d.van_fare is not None else None,
                "status": d.status,
                "scheduled_date": d.scheduled_date.isoformat() if d.scheduled_date else None,
            }
            for d in trips_qs
        ]

        return Response({
            "salary_preview": {
                "base_salary": f"{base_salary:.2f}",
                "advance_outstanding": f"{advance_outstanding:.2f}",
                "estimated_net_in_hand": f"{est_in_hand:.2f}",
            },
            "checklist": _serialize_checklist(chk),
            "delivery_trips": trips,
        })


class StaffDailyChecklistSaveView(APIView):
    """POST /api/v1/staff/daily-checklist/"""

    permission_classes = [permissions.IsAuthenticated, IsStaff]

    def post(self, request):
        today = date.today()
        chk, _ = ShopDailyChecklist.objects.get_or_create(user=request.user, checklist_date=today)
        data = request.data or {}
        for fld in ("cash_tallied", "pod_uploaded", "free_accessories_checked", "follow_ups_done", "shutter_locked"):
            if fld in data:
                setattr(chk, fld, bool(data[fld]))
        if "notes" in data:
            chk.notes = str(data.get("notes") or "").strip()[:255]
        chk.save()
        return Response(_serialize_checklist(chk))


# ==============================================================================
# VENDOR PORTAL EXTRAS
# ==============================================================================

class VendorDashboardExtrasView(APIView):
    """GET /api/v1/vendor/dashboard-extras/"""

    permission_classes = [permissions.IsAuthenticated, IsVendor]

    def get(self, request):
        vendor = Vendor.objects.filter(linked_user=request.user).first()
        if not vendor:
            return Response({"detail": "No vendor profile linked to this account."}, status=status.HTTP_404_NOT_FOUND)

        short_free = []
        grn_lines = GoodsReceiptLine.objects.select_related(
            "goods_receipt", "goods_receipt__purchase_order", "inventory_item"
        ).filter(
            goods_receipt__purchase_order__vendor=vendor,
            free_item_status=FreeItemStatus.SHORT_PENDING,
        )[:50]
        for line in grn_lines:
            short_free.append({
                "source_type": "GRN",
                "doc_no": line.goods_receipt.receipt_no if line.goods_receipt else "",
                "item_label": line.inventory_item.sku if line.inventory_item else "",
                "free_item_description": line.free_item_description,
                "expected_free_qty": f"{line.expected_free_qty:.3f}",
                "received_free_qty": f"{line.received_free_qty:.3f}",
                "short_free_qty": f"{line.short_free_qty:.3f}",
            })

        pb_lines = PurchaseBillLine.objects.select_related("purchase_bill", "inventory_item").filter(
            purchase_bill__vendor=vendor,
            free_item_status=FreeItemStatus.SHORT_PENDING,
        )[:50]
        for line in pb_lines:
            short_free.append({
                "source_type": "PURCHASE_BILL",
                "doc_no": line.purchase_bill.bill_no if line.purchase_bill else "",
                "item_label": line.inventory_item.sku if line.inventory_item else line.description,
                "free_item_description": line.free_item_description,
                "expected_free_qty": f"{line.expected_free_qty:.3f}",
                "received_free_qty": f"{line.received_free_qty:.3f}",
                "short_free_qty": f"{line.short_free_qty:.3f}",
            })

        claims = WarrantyClaim.objects.select_related("product").filter(
            vendor=vendor,
            vendor_recovery_status__in=["PENDING", "PARTIAL"],
        )[:50]
        warranty_recoveries = []
        pending_recovery_total = Decimal("0")
        for c in claims:
            exp = Decimal(str(c.vendor_recovery_expected or 0))
            rec = Decimal(str(c.vendor_recovery_received or 0))
            bal = max(exp - rec, Decimal("0"))
            pending_recovery_total += bal
            warranty_recoveries.append({
                "id": c.id,
                "product_name": c.product.name if c.product else "",
                "vendor_recovery_expected": f"{exp:.2f}",
                "vendor_recovery_received": f"{rec:.2f}",
                "pending_recovery": f"{bal:.2f}",
                "vendor_credit_note_ref": c.vendor_credit_note_ref,
                "vendor_recovery_status": c.vendor_recovery_status,
            })

        total_pos = PurchaseOrder.objects.filter(vendor=vendor).exclude(status="CANCELLED").count()
        received_pos = PurchaseOrder.objects.filter(vendor=vendor, status__in=["RECEIVED", "BILLED"]).count()
        completion_pct = round((received_pos / total_pos) * 100, 1) if total_pos else 0.0

        return Response({
            "short_free_accessories": short_free,
            "warranty_recoveries": warranty_recoveries,
            "pending_recovery_total": f"{pending_recovery_total:.2f}",
            "performance": {
                "rating": str(vendor.rating) if vendor.rating is not None else None,
                "quality_score": str(vendor.quality_score) if vendor.quality_score is not None else None,
                "delivery_score": str(vendor.delivery_score) if vendor.delivery_score is not None else None,
                "warranty_score": str(vendor.warranty_score) if vendor.warranty_score is not None else None,
                "price_score": str(vendor.price_score) if vendor.price_score is not None else None,
                "total_pos": total_pos,
                "received_pos": received_pos,
                "completion_rate_pct": completion_pct,
            },
        })


class VendorPurchaseOrderDispatchView(APIView):
    """
    POST /api/v1/vendor/purchase-orders/<int:pk>/dispatch-update/
    Vendor updates vehicle/driver/ETA/challan note on THEIR OWN PO cleanly (zero migration needed).
    """

    permission_classes = [permissions.IsAuthenticated, IsVendor]

    def post(self, request, pk: int):
        vendor = Vendor.objects.filter(linked_user=request.user).first()
        if not vendor:
            return Response({"detail": "No vendor profile linked."}, status=status.HTTP_404_NOT_FOUND)
        po = PurchaseOrder.objects.filter(pk=pk, vendor=vendor).first()
        if not po:
            return Response({"detail": "Purchase order not found."}, status=status.HTTP_404_NOT_FOUND)

        data = request.data or {}
        vehicle_no = str(data.get("vehicle_no") or "").strip()
        driver_phone = str(data.get("driver_phone") or "").strip()
        eta_date = str(data.get("eta_date") or "").strip()
        challan_ref = str(data.get("challan_ref") or "").strip()
        extra_note = str(data.get("notes") or "").strip()

        parts = [f"[DISPATCH {timezone.now().strftime('%Y-%m-%d %H:%M')}]"]
        if vehicle_no:
            parts.append(f"Vehicle: {vehicle_no}")
        if driver_phone:
            parts.append(f"Driver: {driver_phone}")
        if eta_date:
            parts.append(f"ETA: {eta_date}")
        if challan_ref:
            parts.append(f"Challan: {challan_ref}")
        if extra_note:
            parts.append(extra_note)

        stamp = " | ".join(parts)
        po.notes = f"{po.notes}\n{stamp}".strip() if po.notes else stamp
        po.save(update_fields=["notes", "updated_at"])
        return Response({"id": po.id, "po_no": po.po_no, "dispatch_note": stamp})
