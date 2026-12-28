"""
Admin Operational Enhancements API (P1 + P2 + Free Accessory Short-Receipt Tracker).

Strict guardrails:
- IsAdmin permission on every endpoint.
- ZERO mutations to financial journals, GST totals, payment posting, or EMI schedules.
- Free accessory tracking carries zero bill/GST cost impact.
"""
from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal, InvalidOperation

from django.db.models import F, Q, Sum
from django.utils import timezone
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from api.v1.permissions import IsAdmin
from billing.models import ExchangeBuyback, ExchangeBuybackStatus
from deliveries.models import Delivery, ProofOfDelivery
from inventory.models import FreeItemStatus, GoodsReceiptLine, PurchaseBillLine, PurchaseOrderLine
from payments.models import Payment
from products_core.models import Product
from service_desk.models import WarrantyClaim
from subscriptions.enums import SubscriptionStatus


def _to_dec(val, default=Decimal("0")) -> Decimal:
    if val is None or str(val).strip() == "":
        return default
    try:
        return Decimal(str(val).strip())
    except (InvalidOperation, ValueError):
        return default


def _auto_free_status(expected: Decimal, received: Decimal, requested_status: str = "") -> str:
    if requested_status in FreeItemStatus.values and requested_status != FreeItemStatus.NONE:
        if requested_status == FreeItemStatus.CLAIM_SETTLED:
            return FreeItemStatus.CLAIM_SETTLED
    if expected <= Decimal("0") and received <= Decimal("0"):
        return FreeItemStatus.NONE
    if received >= expected:
        return FreeItemStatus.COMPLETE
    return FreeItemStatus.SHORT_PENDING


class FreeAccessoriesTrackerView(APIView):
    """
    GET /api/v1/admin/ops/free-accessories/?status=SHORT_PENDING
    Shows complimentary/bundled accessories across Purchase Orders, Goods Receipts (GRN),
    and Purchase Bills — highlights forgotten free items from vendors with zero ₹ impact.
    """

    permission_classes = [IsAdmin]

    def get(self, request):
        status_filter = (request.query_params.get("status") or "").strip().upper()
        search = (request.query_params.get("search") or "").strip()

        grn_qs = GoodsReceiptLine.objects.select_related(
            "goods_receipt", "goods_receipt__purchase_order", "goods_receipt__purchase_order__vendor", "inventory_item"
        ).filter(
            Q(expected_free_qty__gt=0) | ~Q(free_item_status=FreeItemStatus.NONE)
        )
        pb_qs = PurchaseBillLine.objects.select_related(
            "purchase_bill", "purchase_bill__vendor", "inventory_item"
        ).filter(
            Q(expected_free_qty__gt=0) | ~Q(free_item_status=FreeItemStatus.NONE)
        )
        po_qs = PurchaseOrderLine.objects.select_related(
            "purchase_order", "purchase_order__vendor", "inventory_item"
        ).filter(expected_free_qty__gt=0)

        if status_filter in FreeItemStatus.values:
            grn_qs = grn_qs.filter(free_item_status=status_filter)
            pb_qs = pb_qs.filter(free_item_status=status_filter)

        if search:
            grn_qs = grn_qs.filter(
                Q(free_item_description__icontains=search)
                | Q(inventory_item__sku__icontains=search)
                | Q(goods_receipt__receipt_no__icontains=search)
            )
            pb_qs = pb_qs.filter(
                Q(free_item_description__icontains=search)
                | Q(inventory_item__sku__icontains=search)
                | Q(purchase_bill__bill_no__icontains=search)
            )
            po_qs = po_qs.filter(
                Q(free_item_description__icontains=search)
                | Q(inventory_item__sku__icontains=search)
                | Q(purchase_order__po_no__icontains=search)
            )

        rows = []
        short_count = 0
        total_short_qty = Decimal("0")

        for line in grn_qs.order_by("-id")[:100]:
            po = line.goods_receipt.purchase_order if line.goods_receipt else None
            vendor = po.vendor if po else None
            short_qty = line.short_free_qty
            if line.free_item_status == FreeItemStatus.SHORT_PENDING:
                short_count += 1
                total_short_qty += short_qty
            rows.append({
                "source_type": "GRN",
                "line_id": line.id,
                "doc_no": line.goods_receipt.receipt_no if line.goods_receipt else "",
                "vendor_name": vendor.name if vendor else "",
                "vendor_phone": (vendor.whatsapp or vendor.phone) if vendor else "",
                "item_label": line.inventory_item.sku if line.inventory_item else "",
                "free_item_description": line.free_item_description,
                "expected_free_qty": f"{line.expected_free_qty:.3f}",
                "received_free_qty": f"{line.received_free_qty:.3f}",
                "short_free_qty": f"{short_qty:.3f}",
                "free_item_status": line.free_item_status,
                "free_item_note": line.free_item_note,
            })

        for line in pb_qs.order_by("-id")[:100]:
            vendor = line.purchase_bill.vendor if line.purchase_bill else None
            short_qty = line.short_free_qty
            if line.free_item_status == FreeItemStatus.SHORT_PENDING:
                short_count += 1
                total_short_qty += short_qty
            rows.append({
                "source_type": "PURCHASE_BILL",
                "line_id": line.id,
                "doc_no": line.purchase_bill.bill_no if line.purchase_bill else "",
                "vendor_name": vendor.name if vendor else "",
                "vendor_phone": (vendor.whatsapp or vendor.phone) if vendor else "",
                "item_label": line.inventory_item.sku if line.inventory_item else line.description,
                "free_item_description": line.free_item_description,
                "expected_free_qty": f"{line.expected_free_qty:.3f}",
                "received_free_qty": f"{line.received_free_qty:.3f}",
                "short_free_qty": f"{short_qty:.3f}",
                "free_item_status": line.free_item_status,
                "free_item_note": line.free_item_note,
            })

        po_expected = [
            {
                "line_id": line.id,
                "po_no": line.purchase_order.po_no if line.purchase_order else "",
                "vendor_name": line.purchase_order.vendor.name if (line.purchase_order and line.purchase_order.vendor) else "",
                "item_label": line.inventory_item.sku if line.inventory_item else "",
                "expected_free_qty": f"{line.expected_free_qty:.3f}",
                "free_item_description": line.free_item_description,
            }
            for line in po_qs.order_by("-id")[:100]
        ]

        return Response({
            "summary": {
                "total_tracked": len(rows),
                "short_pending_count": short_count,
                "total_short_free_qty": f"{total_short_qty:.3f}",
                "po_expected_count": len(po_expected),
            },
            "results": rows,
            "po_expected_lines": po_expected,
        })


class FreeAccessoryLineUpdateView(APIView):
    """
    PATCH /api/v1/admin/ops/free-accessories/<str:source_type>/<int:line_id>/
    source_type: GRN | PURCHASE_BILL | PO
    Updates ONLY complimentary/free accessory tracking fields (zero ₹/GST change).
    """

    permission_classes = [IsAdmin]

    def patch(self, request, source_type: str, line_id: int):
        kind = (source_type or "").upper()
        data = request.data or {}

        if kind == "PO":
            try:
                line = PurchaseOrderLine.objects.get(pk=line_id)
            except PurchaseOrderLine.DoesNotExist:
                return Response({"detail": "PO line not found."}, status=status.HTTP_404_NOT_FOUND)
            if "expected_free_qty" in data:
                line.expected_free_qty = max(Decimal("0"), _to_dec(data["expected_free_qty"]))
            if "free_item_description" in data:
                line.free_item_description = str(data.get("free_item_description") or "").strip()[:255]
            line.save()
            return Response({
                "source_type": "PO",
                "line_id": line.id,
                "expected_free_qty": f"{line.expected_free_qty:.3f}",
                "free_item_description": line.free_item_description,
            })

        model = GoodsReceiptLine if kind == "GRN" else (PurchaseBillLine if kind == "PURCHASE_BILL" else None)
        if model is None:
            return Response({"detail": "Invalid source_type (use GRN, PURCHASE_BILL, or PO)."}, status=status.HTTP_400_BAD_REQUEST)

        try:
            line = model.objects.get(pk=line_id)
        except model.DoesNotExist:
            return Response({"detail": "Line not found."}, status=status.HTTP_404_NOT_FOUND)

        if "expected_free_qty" in data:
            line.expected_free_qty = max(Decimal("0"), _to_dec(data["expected_free_qty"]))
        if "received_free_qty" in data:
            line.received_free_qty = max(Decimal("0"), _to_dec(data["received_free_qty"]))
        if "free_item_description" in data:
            line.free_item_description = str(data.get("free_item_description") or "").strip()[:255]
        if "free_item_note" in data:
            line.free_item_note = str(data.get("free_item_note") or "").strip()[:255]

        req_status = str(data.get("free_item_status") or "").strip().upper()
        line.free_item_status = _auto_free_status(line.expected_free_qty, line.received_free_qty, req_status)
        line.save()

        return Response({
            "source_type": kind,
            "line_id": line.id,
            "expected_free_qty": f"{line.expected_free_qty:.3f}",
            "received_free_qty": f"{line.received_free_qty:.3f}",
            "short_free_qty": f"{line.short_free_qty:.3f}",
            "free_item_status": line.free_item_status,
            "free_item_note": line.free_item_note,
        })


class ExchangeBuybackListCreateView(APIView):
    """P1.5 — Old furniture / appliance exchange & buyback tracker."""

    permission_classes = [IsAdmin]

    def _serialize(self, row: ExchangeBuyback) -> dict:
        return {
            "id": row.id,
            "exchange_no": row.exchange_no,
            "customer_name": row.customer_name,
            "customer_phone": row.customer_phone,
            "direct_sale_id": row.direct_sale_id,
            "item_description": row.item_description,
            "category": row.category,
            "agreed_exchange_value": f"{row.agreed_exchange_value:.2f}",
            "refurbish_cost": f"{row.refurbish_cost:.2f}",
            "resale_value": f"{row.resale_value:.2f}",
            "net_profit_or_loss": f"{row.net_profit_or_loss:.2f}",
            "status": row.status,
            "received_date": row.received_date.isoformat() if row.received_date else None,
            "sold_date": row.sold_date.isoformat() if row.sold_date else None,
            "notes": row.notes,
        }

    def get(self, request):
        status_filter = (request.query_params.get("status") or "").strip().upper()
        qs = ExchangeBuyback.objects.all()
        if status_filter in ExchangeBuybackStatus.values:
            qs = qs.filter(status=status_filter)
        rows = list(qs[:200])
        total_val = sum((r.agreed_exchange_value for r in rows), Decimal("0"))
        total_ref = sum((r.refurbish_cost for r in rows), Decimal("0"))
        total_resale = sum((r.resale_value for r in rows), Decimal("0"))
        sold_rows = [r for r in rows if r.status in (ExchangeBuybackStatus.SOLD, ExchangeBuybackStatus.SCRAPPED)]
        realized_pnl = sum((r.net_profit_or_loss for r in sold_rows), Decimal("0"))
        return Response({
            "summary": {
                "total_items": len(rows),
                "total_exchange_value": f"{total_val:.2f}",
                "total_refurbish_cost": f"{total_ref:.2f}",
                "total_resale_value": f"{total_resale:.2f}",
                "realized_net_pnl": f"{realized_pnl:.2f}",
            },
            "results": [self._serialize(r) for r in rows],
        })

    def post(self, request):
        data = request.data or {}
        customer_name = str(data.get("customer_name") or "").strip()
        item_desc = str(data.get("item_description") or "").strip()
        if not customer_name or not item_desc:
            return Response({"detail": "customer_name and item_description are required."}, status=status.HTTP_400_BAD_REQUEST)
        rec_date = date.today()
        if data.get("received_date"):
            try:
                rec_date = date.fromisoformat(str(data["received_date"]))
            except ValueError:
                pass
        row = ExchangeBuyback.objects.create(
            exchange_no=f"EX-{timezone.now().strftime('%y%m%d')}-{uuid.uuid4().hex[:5].upper()}",
            customer_name=customer_name[:160],
            customer_phone=str(data.get("customer_phone") or "").strip()[:40],
            direct_sale_id=data.get("direct_sale_id") or None,
            item_description=item_desc[:255],
            category=str(data.get("category") or "").strip()[:80],
            agreed_exchange_value=max(Decimal("0"), _to_dec(data.get("agreed_exchange_value"))),
            refurbish_cost=max(Decimal("0"), _to_dec(data.get("refurbish_cost"))),
            resale_value=max(Decimal("0"), _to_dec(data.get("resale_value"))),
            status=str(data.get("status") or ExchangeBuybackStatus.RECEIVED).upper()
            if str(data.get("status") or "").upper() in ExchangeBuybackStatus.values
            else ExchangeBuybackStatus.RECEIVED,
            received_date=rec_date,
            notes=str(data.get("notes") or "").strip(),
            created_by=request.user if request.user.is_authenticated else None,
        )
        return Response(self._serialize(row), status=status.HTTP_201_CREATED)


class ExchangeBuybackDetailView(APIView):
    permission_classes = [IsAdmin]

    def patch(self, request, pk: int):
        try:
            row = ExchangeBuyback.objects.get(pk=pk)
        except ExchangeBuyback.DoesNotExist:
            return Response({"detail": "Exchange record not found."}, status=status.HTTP_404_NOT_FOUND)
        data = request.data or {}
        for fld in ("agreed_exchange_value", "refurbish_cost", "resale_value"):
            if fld in data:
                setattr(row, fld, max(Decimal("0"), _to_dec(data[fld])))
        if "status" in data and str(data["status"]).upper() in ExchangeBuybackStatus.values:
            row.status = str(data["status"]).upper()
            if row.status == ExchangeBuybackStatus.SOLD and not row.sold_date:
                row.sold_date = date.today()
        if "notes" in data:
            row.notes = str(data.get("notes") or "").strip()
        row.save()
        return Response({
            "id": row.id,
            "exchange_no": row.exchange_no,
            "agreed_exchange_value": f"{row.agreed_exchange_value:.2f}",
            "refurbish_cost": f"{row.refurbish_cost:.2f}",
            "resale_value": f"{row.resale_value:.2f}",
            "net_profit_or_loss": f"{row.net_profit_or_loss:.2f}",
            "status": row.status,
            "sold_date": row.sold_date.isoformat() if row.sold_date else None,
        })


class DeliveryTripsSummaryView(APIView):
    """P1.4 Van Fare by Zone + P2.7 Post-Delivery Google Review Loop."""

    permission_classes = [IsAdmin]

    def get(self, request):
        deliveries = list(
            Delivery.objects.select_related("subscription", "subscription__customer", "subscription__product")
            .order_by("-created_at")[:150]
        )
        pod_ids = set(
            ProofOfDelivery.objects.filter(delivery_id__in=[d.id for d in deliveries]).values_list("delivery_id", flat=True)
        )
        zone_map: dict[str, dict] = {}
        rows = []
        for d in deliveries:
            zone = d.delivery_zone or "Unassigned Zone"
            fare = Decimal(str(d.van_fare or 0))
            zm = zone_map.setdefault(zone, {"zone": zone, "count": 0, "total_van_fare": Decimal("0")})
            zm["count"] += 1
            zm["total_van_fare"] += fare
            sub = d.subscription
            cust = sub.customer if sub else None
            prod = sub.product if sub else None
            rows.append({
                "id": d.id,
                "subscription_id": d.subscription_id,
                "customer_name": cust.name if cust else "",
                "customer_phone": cust.phone if cust else "",
                "product_name": prod.name if prod else "",
                "status": d.status,
                "delivery_zone": d.delivery_zone,
                "van_fare": f"{fare:.2f}" if d.van_fare is not None else None,
                "has_pod": d.id in pod_ids,
                "delivered_date": d.delivered_date.isoformat() if d.delivered_date else None,
                "review_requested_at": d.review_requested_at.isoformat() if d.review_requested_at else None,
            })

        zones = [
            {"zone": v["zone"], "count": v["count"], "total_van_fare": f"{v['total_van_fare']:.2f}"}
            for v in sorted(zone_map.values(), key=lambda x: -x["count"])
        ]
        return Response({"zones": zones, "results": rows})


class DeliveryTripUpdateView(APIView):
    permission_classes = [IsAdmin]

    def patch(self, request, pk: int):
        try:
            d = Delivery.objects.get(pk=pk)
        except Delivery.DoesNotExist:
            return Response({"detail": "Delivery not found."}, status=status.HTTP_404_NOT_FOUND)
        data = request.data or {}
        if "delivery_zone" in data:
            d.delivery_zone = str(data.get("delivery_zone") or "").strip()[:100]
        if "van_fare" in data:
            raw = data.get("van_fare")
            d.van_fare = None if raw in (None, "") else max(Decimal("0"), _to_dec(raw))
        if data.get("review_requested_now"):
            d.review_requested_at = timezone.now()
        d.save(update_fields=["delivery_zone", "van_fare", "review_requested_at", "updated_at"])
        return Response({
            "id": d.id,
            "delivery_zone": d.delivery_zone,
            "van_fare": f"{d.van_fare:.2f}" if d.van_fare is not None else None,
            "review_requested_at": d.review_requested_at.isoformat() if d.review_requested_at else None,
        })


class WarrantyVendorRecoveryView(APIView):
    """P1.6 — Warranty Claim -> Vendor Recovery / Credit Note tracker."""

    permission_classes = [IsAdmin]

    def get(self, request, pk: int | None = None):
        if pk is not None:
            try:
                c = WarrantyClaim.objects.select_related("product", "vendor", "service_case").get(pk=pk)
            except WarrantyClaim.DoesNotExist:
                return Response({"detail": "Warranty claim not found."}, status=status.HTTP_404_NOT_FOUND)
            exp = Decimal(str(c.vendor_recovery_expected or 0))
            rec = Decimal(str(c.vendor_recovery_received or 0))
            bal = max(exp - rec, Decimal("0"))
            return Response({
                "id": c.id,
                "product_name": c.product.name if c.product else "",
                "claim_status": c.claim_status,
                "vendor_id": c.vendor_id,
                "vendor_name": c.vendor.name if c.vendor else "",
                "vendor_recovery_expected": f"{exp:.2f}",
                "vendor_recovery_received": f"{rec:.2f}",
                "pending_recovery": f"{bal:.2f}",
                "vendor_credit_note_ref": c.vendor_credit_note_ref,
                "vendor_recovery_status": c.vendor_recovery_status,
            })

        status_filter = (request.query_params.get("vendor_recovery_status") or "").strip().upper()
        qs = WarrantyClaim.objects.select_related("product", "vendor", "service_case").order_by("-id")
        if status_filter:
            qs = qs.filter(vendor_recovery_status=status_filter)
        rows = []
        pending_total = Decimal("0")
        for c in qs[:150]:
            exp = Decimal(str(c.vendor_recovery_expected or 0))
            rec = Decimal(str(c.vendor_recovery_received or 0))
            bal = max(exp - rec, Decimal("0"))
            if c.vendor_recovery_status in ("PENDING", "PARTIAL"):
                pending_total += bal
            rows.append({
                "id": c.id,
                "product_name": c.product.name if c.product else "",
                "claim_status": c.claim_status,
                "vendor_id": c.vendor_id,
                "vendor_name": c.vendor.name if c.vendor else "",
                "vendor_recovery_expected": f"{exp:.2f}",
                "vendor_recovery_received": f"{rec:.2f}",
                "pending_recovery": f"{bal:.2f}",
                "vendor_credit_note_ref": c.vendor_credit_note_ref,
                "vendor_recovery_status": c.vendor_recovery_status,
            })
        return Response({
            "summary": {"total_claims": len(rows), "pending_recovery_total": f"{pending_total:.2f}"},
            "results": rows,
        })

    def patch(self, request, pk: int):
        try:
            claim = WarrantyClaim.objects.get(pk=pk)
        except WarrantyClaim.DoesNotExist:
            return Response({"detail": "Warranty claim not found."}, status=status.HTTP_404_NOT_FOUND)
        data = request.data or {}
        if "vendor_id" in data:
            claim.vendor_id = data.get("vendor_id") or None
        if "vendor_recovery_expected" in data:
            claim.vendor_recovery_expected = max(Decimal("0"), _to_dec(data["vendor_recovery_expected"]))
        if "vendor_recovery_received" in data:
            claim.vendor_recovery_received = max(Decimal("0"), _to_dec(data["vendor_recovery_received"]))
        if "vendor_credit_note_ref" in data:
            claim.vendor_credit_note_ref = str(data.get("vendor_credit_note_ref") or "").strip()[:100]
        exp = Decimal(str(claim.vendor_recovery_expected or 0))
        rec = Decimal(str(claim.vendor_recovery_received or 0))
        if "vendor_recovery_status" in data and data["vendor_recovery_status"] in ("NOT_APPLICABLE", "PENDING", "PARTIAL", "RECOVERED"):
            claim.vendor_recovery_status = data["vendor_recovery_status"]
        elif exp > 0:
            claim.vendor_recovery_status = "RECOVERED" if rec >= exp else ("PARTIAL" if rec > 0 else "PENDING")
        claim.save(
            update_fields=[
                "vendor",
                "vendor_recovery_expected",
                "vendor_recovery_received",
                "vendor_credit_note_ref",
                "vendor_recovery_status",
            ]
        )
        return Response({
            "id": claim.id,
            "vendor_recovery_expected": f"{exp:.2f}",
            "vendor_recovery_received": f"{rec:.2f}",
            "pending_recovery": f"{max(exp - rec, Decimal('0')):.2f}",
            "vendor_credit_note_ref": claim.vendor_credit_note_ref,
            "vendor_recovery_status": claim.vendor_recovery_status,
        })


class SfemiEarlyWarningView(APIView):
    """
    P2.8 — Pure READ-ONLY Early-Warning Late-Payer Signal for SFEMI.
    Flags active members who paid 2+ EMIs 2–15 days late (before becoming overdue!).
    """

    permission_classes = [IsAdmin]

    def get(self, request):
        payments = (
            Payment.objects.select_related("subscription", "subscription__customer", "subscription__batch", "emi")
            .filter(
                emi__isnull=False,
                emi__due_date__isnull=False,
                payment_date__isnull=False,
                subscription__status=SubscriptionStatus.ACTIVE,
            )
            .order_by("subscription_id", "-emi__due_date")
        )
        sub_stats: dict[int, dict] = {}
        seen_emis: set[int] = set()
        for pmt in payments:
            if pmt.emi_id in seen_emis:
                continue
            seen_emis.add(pmt.emi_id)
            p_date = pmt.payment_date.date() if hasattr(pmt.payment_date, "date") else pmt.payment_date
            d_date = pmt.emi.due_date
            days_late = (p_date - d_date).days
            if 2 <= days_late <= 30:
                sub = pmt.subscription
                rec = sub_stats.setdefault(
                    sub.id,
                    {
                        "subscription_id": sub.id,
                        "customer_name": sub.customer.name if sub.customer else "",
                        "customer_phone": sub.customer.phone if sub.customer else "",
                        "batch_code": sub.batch.batch_code if sub.batch else "",
                        "late_payment_count": 0,
                        "max_days_late": 0,
                        "total_days_late": 0,
                    },
                )
                rec["late_payment_count"] += 1
                rec["total_days_late"] += days_late
                rec["max_days_late"] = max(rec["max_days_late"], days_late)

        flagged = []
        for rec in sub_stats.values():
            if rec["late_payment_count"] >= 2:
                rec["avg_days_late"] = round(rec["total_days_late"] / rec["late_payment_count"], 1)
                rec["risk_band"] = "HIGH_WATCH" if rec["late_payment_count"] >= 3 or rec["max_days_late"] >= 10 else "EARLY_WATCH"
                flagged.append(rec)

        flagged.sort(key=lambda x: (-x["late_payment_count"], -x["max_days_late"]))
        return Response({
            "summary": {"flagged_count": len(flagged)},
            "results": flagged,
        })


class MarketReferenceRateView(APIView):
    """P2.9 — Quick search & update of local competitor/market reference price on Products."""

    permission_classes = [IsAdmin]

    def get(self, request, pk: int | None = None):
        if pk is not None:
            try:
                p = Product.objects.get(pk=pk)
            except Product.DoesNotExist:
                return Response({"detail": "Product not found."}, status=status.HTTP_404_NOT_FOUND)
            return Response({
                "id": p.id,
                "product_code": p.product_code,
                "name": p.name,
                "base_price": f"{Decimal(str(p.base_price or 0)):.2f}",
                "wholesale_price": f"{p.wholesale_price:.2f}" if p.wholesale_price is not None else None,
                "market_reference_price": f"{p.market_reference_price:.2f}" if p.market_reference_price is not None else None,
                "market_reference_note": p.market_reference_note,
            })

        search = (request.query_params.get("search") or "").strip()
        qs = Product.objects.filter(is_active=True).order_by("name")
        if search:
            qs = qs.filter(Q(name__icontains=search) | Q(product_code__icontains=search))
        rows = [
            {
                "id": p.id,
                "product_code": p.product_code,
                "name": p.name,
                "base_price": f"{p.base_price:.2f}",
                "wholesale_price": f"{p.wholesale_price:.2f}" if p.wholesale_price is not None else None,
                "market_reference_price": f"{p.market_reference_price:.2f}" if p.market_reference_price is not None else None,
                "market_reference_note": p.market_reference_note,
            }
            for p in qs[:100]
        ]
        return Response({"results": rows})

    def patch(self, request, pk: int):
        try:
            p = Product.objects.get(pk=pk)
        except Product.DoesNotExist:
            return Response({"detail": "Product not found."}, status=status.HTTP_404_NOT_FOUND)
        data = request.data or {}
        if "market_reference_price" in data:
            raw = data.get("market_reference_price")
            p.market_reference_price = None if raw in (None, "") else max(Decimal("0"), _to_dec(raw))
        if "market_reference_note" in data:
            p.market_reference_note = str(data.get("market_reference_note") or "").strip()[:255]
        p.save(update_fields=["market_reference_price", "market_reference_note"])
        return Response({
            "id": p.id,
            "market_reference_price": f"{p.market_reference_price:.2f}" if p.market_reference_price is not None else None,
            "market_reference_note": p.market_reference_note,
        })


class BatchCashStressView(APIView):
    """
    Pure READ-ONLY Batch Cash Stress Test for SFEMI batches.
    Compares real collected cash against remaining undelivered product obligations
    so the solopreneur can plan waiver reserves and Month 10-12 phased releases safely.
    """

    permission_classes = [IsAdmin]

    def get(self, request):
        from lucky_plan.models import Batch
        from subscriptions.models import Subscription

        batches = list(Batch.objects.all().order_by("-start_date", "-id")[:50])
        results = []
        stress_count = 0
        total_collected_all = Decimal("0")
        total_obligation_all = Decimal("0")

        for batch in batches:
            subs = list(
                Subscription.objects.filter(batch=batch)
                .exclude(status__in=[SubscriptionStatus.CANCELLED, SubscriptionStatus.RETURNED])
                .select_related("delivery")
            )
            if not subs:
                continue
            sub_ids = [s.id for s in subs]
            collected = (
                Payment.objects.filter(subscription_id__in=sub_ids).aggregate(total=Sum("amount"))["total"]
                or Decimal("0")
            )
            waived = sum((Decimal(str(s.waived_amount or 0)) for s in subs), Decimal("0"))
            delivered_count = 0
            undelivered_count = 0
            undelivered_obligation = Decimal("0")

            for s in subs:
                dlv = getattr(s, "delivery", None)
                is_delivered = dlv is not None and dlv.status == "DELIVERED"
                if is_delivered:
                    delivered_count += 1
                else:
                    undelivered_count += 1
                    undelivered_obligation += Decimal(str(s.total_amount or 0))

            if undelivered_obligation <= Decimal("0"):
                coverage_pct = 100.0
                stress_band = "CLEAR"
            else:
                coverage_pct = round(float((collected / undelivered_obligation) * Decimal("100")), 1)
                if coverage_pct >= 60:
                    stress_band = "HEALTHY"
                elif coverage_pct >= 30:
                    stress_band = "WATCH"
                else:
                    stress_band = "STRESS"
                    stress_count += 1

            total_collected_all += collected
            total_obligation_all += undelivered_obligation
            results.append({
                "batch_id": batch.id,
                "batch_code": batch.batch_code,
                "status": batch.status,
                "total_slots": batch.total_slots,
                "member_count": len(subs),
                "delivered_count": delivered_count,
                "undelivered_count": undelivered_count,
                "collected_cash": f"{collected:.2f}",
                "waived_amount": f"{waived:.2f}",
                "undelivered_obligation": f"{undelivered_obligation:.2f}",
                "coverage_ratio_pct": coverage_pct,
                "stress_band": stress_band,
            })

        return Response({
            "summary": {
                "batch_count": len(results),
                "stress_batch_count": stress_count,
                "total_collected_cash": f"{total_collected_all:.2f}",
                "total_undelivered_obligation": f"{total_obligation_all:.2f}",
            },
            "results": results,
        })

