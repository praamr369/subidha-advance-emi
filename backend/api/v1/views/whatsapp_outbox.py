"""Admin/cashier API for the click-to-send WhatsApp outbox & Party Hub."""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.db.models import Count, Q, Sum
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from api.v1.permissions import IsCashierOrAdmin
from customers.models import Customer
from reminders.models import WhatsAppEventType, WhatsAppMessage, WhatsAppMessageStatus
from reminders.services.whatsapp_outbox_service import (
    build_wa_me_link,
    build_whatsapp_web_link,
    mark_sent,
    normalize_phone_e164,
    open_message,
    queue_whatsapp_message,
    skip_message,
)

User = get_user_model()


def _abs_or_rel_url(origin: str, path: str) -> str:
    clean_origin = (origin or "").strip().rstrip("/")
    if clean_origin and clean_origin.startswith(("http://", "https://")):
        return f"{clean_origin}{path}"
    return path


def _fmt_amt(val) -> str:
    try:
        return f"{Decimal(str(val or 0)):.2f}"
    except Exception:
        return "0.00"


def _phone_search_variants(raw_phone: str) -> list[str]:
    digits = "".join(ch for ch in (raw_phone or "") if ch.isdigit())
    variants = []
    if raw_phone:
        variants.append(raw_phone.strip())
    if len(digits) >= 10:
        last10 = digits[-10:]
        variants.extend([last10, f"91{last10}", f"+91{last10}", f"0{last10}"])
    elif digits:
        variants.append(digits)
    return list(dict.fromkeys(v for v in variants if v))


def _search_customers_and_snapshots(q: str, limit: int = 18) -> list[dict]:
    from accounting.models import CustomerOpeningOutstanding
    from billing.models import DirectSale

    results: list[dict] = []
    seen_keys: set[tuple[str, str]] = set()

    # 1. Registered DB Customers
    cust_qs = Customer.objects.select_related("user").order_by("-id")
    if q:
        cust_qs = cust_qs.filter(
            Q(name__icontains=q)
            | Q(phone__icontains=q)
            | Q(user__username__icontains=q)
            | Q(city__icontains=q)
        )
    for c in cust_qs[:limit]:
        phone_norm = normalize_phone_e164(c.phone)
        seen_keys.add((phone_norm, (c.name or "").strip().lower()))
        has_active_login = bool(getattr(c, "user_id", None) and getattr(getattr(c, "user", None), "is_active", False))
        username = getattr(getattr(c, "user", None), "username", "") or c.phone
        results.append(
            {
                "id": c.id,
                "customer_id": c.id,
                "party_role": "CUSTOMER",
                "is_registered": has_active_login,
                "source_kind": "REGISTERED_CUSTOMER" if has_active_login else "OFFLINE_CUSTOMER",
                "source_label": "Registered Customer" if has_active_login else "Offline / Unregistered Customer",
                "name": c.name,
                "phone": c.phone,
                "username": username if has_active_login else "",
                "code": getattr(c, "customer_code", None) or f"CUST-{c.id}",
                "subtitle": f"{c.phone or 'No phone'} · {c.city or 'On file'} · {'Portal Active' if has_active_login else 'Message Only'}",
            }
        )

    # 2. Walk-in / Snapshot Customers from DirectSale
    ds_qs = DirectSale.objects.select_related("customer", "customer__user").filter(
        ~Q(customer_name_snapshot="") | ~Q(customer_phone_snapshot="")
    ).order_by("-sale_date", "-id")
    if q:
        ds_qs = ds_qs.filter(
            Q(customer_name_snapshot__icontains=q)
            | Q(customer_phone_snapshot__icontains=q)
            | Q(sale_no__icontains=q)
        )
    for ds in ds_qs[:25]:
        snap_name = (ds.customer_name_snapshot or getattr(ds.customer, "name", "") or "").strip()
        snap_phone = (ds.customer_phone_snapshot or getattr(ds.customer, "phone", "") or "").strip()
        if not snap_name and not snap_phone:
            continue
        key = (normalize_phone_e164(snap_phone), snap_name.lower())
        if key in seen_keys:
            continue
        seen_keys.add(key)
        ds_registered = bool(
            ds.customer_id
            and getattr(ds.customer, "user_id", None)
            and getattr(ds.customer.user, "is_active", False)
        )
        results.append(
            {
                "id": None,
                "customer_id": ds.customer_id,
                "direct_sale_id": ds.id,
                "party_role": "CUSTOMER",
                "is_registered": ds_registered,
                "source_kind": "SNAPSHOT_CUSTOMER",
                "source_label": "Walk-in / Direct Sale Customer",
                "name": snap_name or "Walk-in Customer",
                "phone": snap_phone,
                "username": "",
                "code": ds.sale_no or f"DS-{ds.id}",
                "subtitle": f"{snap_phone or 'No phone'} · Bill {ds.sale_no or ds.id} · Due ₹{_fmt_amt(ds.balance_total)}",
            }
        )
        if len(results) >= limit + 10:
            break

    # 3. Legacy / Migrated Opening Outstanding Customers
    leg_qs = CustomerOpeningOutstanding.objects.select_related("customer", "customer__user").filter(customer__isnull=True).order_by("-entry_date", "-id")
    if q:
        leg_qs = CustomerOpeningOutstanding.objects.select_related("customer", "customer__user").filter(
            Q(customer_name__icontains=q) | Q(phone__icontains=q)
        ).order_by("is_settled", "-entry_date", "-id")
    for op in leg_qs[:20]:
        key = (normalize_phone_e164(op.phone), (op.customer_name or "").strip().lower())
        if key in seen_keys:
            continue
        seen_keys.add(key)
        bal = max(Decimal("0.00"), (op.outstanding_amount or Decimal("0.00")) - (op.collected_amount or Decimal("0.00")))
        leg_registered = bool(
            op.customer_id
            and getattr(op.customer, "user_id", None)
            and getattr(op.customer.user, "is_active", False)
        )
        results.append(
            {
                "id": op.customer_id,
                "customer_id": op.customer_id,
                "opening_outstanding_id": op.id,
                "party_role": "CUSTOMER",
                "is_registered": leg_registered,
                "source_kind": "LEGACY_CUSTOMER",
                "source_label": "Legacy / Migrated Customer",
                "name": op.customer_name,
                "phone": op.phone,
                "username": "",
                "code": f"LEG-{op.id}",
                "subtitle": f"{op.phone or 'No phone'} · Legacy Bal ₹{_fmt_amt(bal)}",
            }
        )
        if len(results) >= limit + 16:
            break

    return results[:limit + 16]


def _search_vendors(q: str, limit: int = 20) -> list[dict]:
    from accounting.models import Vendor

    qs = Vendor.objects.filter(is_active=True).order_by("name", "id")
    if q:
        qs = qs.filter(
            Q(name__icontains=q)
            | Q(display_name__icontains=q)
            | Q(vendor_code__icontains=q)
            | Q(phone__icontains=q)
            | Q(whatsapp__icontains=q)
            | Q(contact_person__icontains=q)
        )
    out = []
    for v in qs[:limit]:
        phone = (v.whatsapp or v.phone or "").strip()
        out.append(
            {
                "id": v.id,
                "party_role": "VENDOR",
                "source_kind": "VENDOR",
                "source_label": "Vendor / Supplier",
                "name": v.display_name or v.name,
                "phone": phone,
                "code": v.vendor_code or f"VND-{v.id}",
                "subtitle": f"{phone or 'No phone'} · {v.vendor_code or f'VND-{v.id}'}",
            }
        )
    return out


def _search_partners(q: str, limit: int = 20) -> list[dict]:
    from accounts.models import UserRole

    qs = User.objects.filter(role=UserRole.PARTNER).order_by("-is_active", "first_name", "username", "id")
    if q:
        qs = qs.filter(
            Q(username__icontains=q)
            | Q(first_name__icontains=q)
            | Q(last_name__icontains=q)
            | Q(phone__icontains=q)
            | Q(email__icontains=q)
        )
    out = []
    for u in qs[:limit]:
        full = f"{u.first_name or ''} {u.last_name or ''}".strip() or u.username
        cust_count = Customer.objects.filter(
            Q(created_by_partner_user=u) | Q(subscriptions__partner=u)
        ).distinct().count()
        out.append(
            {
                "id": u.id,
                "party_role": "PARTNER",
                "source_kind": "PARTNER",
                "source_label": "Partner / Agent",
                "name": full,
                "phone": getattr(u, "phone", "") or "",
                "username": u.username,
                "code": f"PRT-{u.id}",
                "customer_count": cust_count,
                "subtitle": f"{getattr(u, 'phone', '') or u.username} · {cust_count} customer(s)",
            }
        )
    return out


def _search_staff(q: str, limit: int = 20) -> list[dict]:
    from accounting.models import EmployeeProfile

    qs = EmployeeProfile.objects.filter(is_active=True).select_related("branch").order_by("name", "id")
    if q:
        qs = qs.filter(
            Q(name__icontains=q)
            | Q(employee_code__icontains=q)
            | Q(phone__icontains=q)
            | Q(designation__icontains=q)
            | Q(department__icontains=q)
        )
    out = []
    for emp in qs[:limit]:
        identity = getattr(emp, "staff_identity", None)
        username = getattr(getattr(identity, "user", None), "username", "") if identity else ""
        out.append(
            {
                "id": emp.id,
                "party_role": "STAFF",
                "source_kind": "STAFF",
                "source_label": "Staff / Employee",
                "name": emp.name,
                "phone": emp.phone or "",
                "username": username,
                "code": emp.employee_code,
                "subtitle": f"{emp.employee_code} · {emp.designation or 'Staff'} · {emp.phone or 'No phone'}",
            }
        )
    return out


def _summarize_sale_lines(lines) -> str:
    bits = []
    for ln in lines[:5]:
        label = (
            getattr(ln, "item_name_snapshot", None)
            or getattr(ln, "description", None)
            or getattr(getattr(ln, "product", None), "name", None)
            or ""
        ).strip()
        if not label:
            continue
        qty = getattr(ln, "quantity", None)
        qty_txt = f" x{int(qty)}" if qty is not None and qty == int(qty) else (f" x{qty}" if qty is not None else "")
        bits.append(f"{label}{qty_txt}")
    return ", ".join(bits)[:160]


def _customer_documents_payload(*, party_id: int | None, phone: str, name: str, origin: str) -> dict:
    from accounting.models import CustomerOpeningOutstanding
    from billing.models import BillingInvoice, DirectSale, ReceiptDocument
    from contracts.models import Subscription
    from deliveries.models import SubscriptionDelivery
    from payments.models import Emi, Payment
    from service_desk.models import ServiceWarrantyRequest

    customer = Customer.objects.select_related("user").filter(pk=party_id).first() if party_id else None
    phone_variants = _phone_search_variants(phone or (customer.phone if customer else ""))
    is_registered_portal = bool(
        customer is not None
        and getattr(customer, "user_id", None)
        and getattr(getattr(customer, "user", None), "is_active", False)
    )

    bills: list[dict] = []
    inv_qs = (
        BillingInvoice.objects.select_related("direct_sale", "subscription")
        .prefetch_related("lines")
        .order_by("-invoice_date", "-id")
    )
    ds_qs = DirectSale.objects.prefetch_related("lines").order_by("-sale_date", "-id")
    if customer is not None:
        inv_filter = Q(customer=customer) | Q(direct_sale__customer=customer) | Q(subscription__customer=customer)
        ds_filter = Q(customer=customer)
        if phone_variants:
            inv_filter |= Q(direct_sale__customer_phone_snapshot__in=phone_variants)
            ds_filter |= Q(customer_phone_snapshot__in=phone_variants)
        inv_qs = inv_qs.filter(inv_filter)
        ds_qs = ds_qs.filter(ds_filter)
    elif phone_variants or name:
        inv_filter = Q()
        ds_filter = Q()
        if phone_variants:
            inv_filter |= Q(direct_sale__customer_phone_snapshot__in=phone_variants)
            ds_filter |= Q(customer_phone_snapshot__in=phone_variants)
        if name:
            inv_filter |= Q(direct_sale__customer_name_snapshot__iexact=name.strip())
            ds_filter |= Q(customer_name_snapshot__iexact=name.strip())
        inv_qs = inv_qs.filter(inv_filter)
        ds_qs = ds_qs.filter(ds_filter)
    else:
        inv_qs = inv_qs.none()
        ds_qs = ds_qs.none()

    seen_sale_ids: set[int] = set()
    for inv in inv_qs[:20]:
        if inv.direct_sale_id:
            seen_sale_ids.add(inv.direct_sale_id)
        record_registered = bool(
            is_registered_portal
            and (
                inv.customer_id == customer.id
                or (inv.direct_sale_id and inv.direct_sale.customer_id == customer.id)
                or (inv.subscription_id and inv.subscription.customer_id == customer.id)
            )
        )
        doc_path = (
            f"/customer/direct-sales/{inv.direct_sale_id}"
            if (record_registered and inv.direct_sale_id)
            else "/customer/invoices" if record_registered
            else ""
        )
        doc_no = inv.document_no or f"INV-{inv.id}"
        bills.append(
            {
                "id": inv.id,
                "direct_sale_id": inv.direct_sale_id,
                "document_no": doc_no,
                "date": str(inv.invoice_date),
                "amount": _fmt_amt(inv.grand_total),
                "paid_amount": _fmt_amt(inv.received_total),
                "balance": _fmt_amt(inv.balance_total),
                "status": inv.status,
                "items_summary": _summarize_sale_lines(inv.lines.all()),
                "is_registered": record_registered,
                "doc_url": _abs_or_rel_url(origin, doc_path) if doc_path else "",
                "pdf_api_path": f"/admin/invoices/{inv.id}/pdf/",
                "pdf_filename": f"invoice-{doc_no.replace('/', '-')}.pdf",
            }
        )
    for ds in ds_qs[:20]:
        if ds.id in seen_sale_ids:
            continue
        record_registered = bool(is_registered_portal and ds.customer_id == customer.id)
        doc_path = f"/customer/direct-sales/{ds.id}" if record_registered else ""
        doc_no = ds.sale_no or f"DS-{ds.id}"
        bills.append(
            {
                "id": ds.id,
                "direct_sale_id": ds.id,
                "document_no": doc_no,
                "date": str(ds.sale_date),
                "amount": _fmt_amt(ds.grand_total),
                "paid_amount": _fmt_amt(ds.received_total),
                "balance": _fmt_amt(ds.balance_total),
                "status": ds.status,
                "items_summary": _summarize_sale_lines(ds.lines.all()),
                "is_registered": record_registered,
                "doc_url": _abs_or_rel_url(origin, doc_path) if doc_path else "",
                "pdf_api_path": f"/billing/direct-sales/{ds.id}/pdf/",
                "pdf_filename": f"invoice-{doc_no.replace('/', '-')}.pdf",
            }
        )

    receipts: list[dict] = []
    rct_qs = ReceiptDocument.objects.order_by("-receipt_date", "-id")
    if customer is not None:
        rct_q = Q(customer=customer)
        if phone_variants:
            rct_q |= Q(customer_phone_snapshot__in=phone_variants)
        rct_qs = rct_qs.filter(rct_q)
    elif phone_variants or name:
        rct_q = Q()
        if phone_variants:
            rct_q |= Q(customer_phone_snapshot__in=phone_variants)
        if name:
            rct_q |= Q(customer_name_snapshot__iexact=name.strip())
        rct_qs = rct_qs.filter(rct_q)
    else:
        rct_qs = rct_qs.none()

    for r in rct_qs[:20]:
        record_registered = bool(is_registered_portal and r.customer_id == customer.id)
        doc_path = (
            f"/customer/payments/{r.payment_id}"
            if (record_registered and r.payment_id)
            else "/customer/receipts" if record_registered
            else ""
        )
        rcpt_no = r.receipt_no or f"RCT-{r.id}"
        receipts.append(
            {
                "id": r.id,
                "receipt_no": rcpt_no,
                "date": str(r.receipt_date),
                "amount": _fmt_amt(r.amount),
                "payment_mode": str(r.receipt_type or "Payment"),
                "ref": r.source_reference or rcpt_no,
                "is_registered": record_registered,
                "doc_url": _abs_or_rel_url(origin, doc_path) if doc_path else "",
                "pdf_api_path": f"/admin/receipts/{r.id}/pdf/",
                "pdf_filename": f"receipt-{rcpt_no.replace('/', '-')}.pdf",
            }
        )
    if is_registered_portal and not receipts:
        for p in Payment.objects.filter(customer=customer).select_related("subscription").order_by("-payment_date", "-id")[:15]:
            receipts.append(
                {
                    "id": p.id,
                    "receipt_no": getattr(p, "reference_no", "") or f"PAY-{p.id}",
                    "date": str(p.payment_date),
                    "amount": _fmt_amt(p.amount),
                    "payment_mode": str(p.method or "CASH"),
                    "ref": getattr(p.subscription, "subscription_number", "") or f"PAY-{p.id}",
                    "is_registered": True,
                    "doc_url": _abs_or_rel_url(origin, f"/customer/payments/{p.id}"),
                    "pdf_api_path": "",
                    "pdf_filename": "",
                }
            )

    contracts: list[dict] = []
    emis_due: list[dict] = []
    deliveries: list[dict] = []
    if customer is not None:
        sub_qs = (
            Subscription.objects.filter(customer=customer)
            .select_related("product", "lucky_id", "batch")
            .order_by("-id")
        )
        next_due_by_sub: dict[int, str] = {}
        for em in (
            Emi.objects.filter(subscription__customer=customer, status__in=["PENDING", "OVERDUE"])
            .order_by("due_date", "month_no")
            .values("subscription_id", "due_date")
        ):
            sid = em["subscription_id"]
            if sid not in next_due_by_sub and em["due_date"]:
                next_due_by_sub[sid] = str(em["due_date"])
        for s in sub_qs[:20]:
            ref = getattr(s, "subscription_number", None) or getattr(s, "contract_reference", None) or f"SUB-{s.id}"
            plan_up = str(s.plan_type).upper()
            if plan_up == "RENT":
                pdf_api = f"/admin/rent-contracts/{s.id}/pdf/"
            elif plan_up == "LEASE":
                pdf_api = f"/admin/lease-contracts/{s.id}/pdf/"
            else:
                pdf_api = f"/admin/subscriptions/{s.id}/contract-pdf/"
            batch_obj = getattr(s, "batch", None)
            billing_day = (
                str(getattr(batch_obj, "draw_day", "") or "")
                if batch_obj is not None
                else (str(s.start_date.day) if getattr(s, "start_date", None) else "")
            )
            contracts.append(
                {
                    "id": s.id,
                    "ref": ref,
                    "plan_type": str(s.plan_type),
                    "product": getattr(s.product, "name", "") or "Furniture Plan",
                    "monthly_amount": _fmt_amt(s.monthly_amount),
                    "total_amount": _fmt_amt(s.total_amount),
                    "tenure": str(s.tenure_months),
                    "status": str(s.status),
                    "sfemi_id": str(getattr(getattr(s, "lucky_id", None), "lucky_number", "") or ""),
                    "batch_code": str(getattr(batch_obj, "batch_code", "") or ""),
                    "billing_day": billing_day,
                    "next_due_date": next_due_by_sub.get(s.id, ""),
                    "start_date": str(s.start_date),
                    "is_registered": is_registered_portal,
                    "doc_url": _abs_or_rel_url(origin, "/customer/contracts") if is_registered_portal else "",
                    "pdf_api_path": pdf_api,
                    "pdf_filename": f"contract-{ref.replace('/', '-')}.pdf",
                }
            )
        for e in (
            Emi.objects.filter(subscription__customer=customer, status__in=["PENDING", "OVERDUE"])
            .select_related("subscription")
            .order_by("due_date", "month_no")[:15]
        ):
            ref = getattr(e.subscription, "subscription_number", None) or f"SUB-{e.subscription_id}"
            emis_due.append(
                {
                    "id": e.id,
                    "ref": ref,
                    "month_no": e.month_no,
                    "due_date": str(e.due_date),
                    "amount": _fmt_amt(e.amount),
                    "status": str(e.status),
                    "is_registered": is_registered_portal,
                    "doc_url": _abs_or_rel_url(origin, "/customer/emis") if is_registered_portal else "",
                }
            )
        for d in (
            SubscriptionDelivery.objects.filter(subscription__customer=customer)
            .select_related("subscription", "subscription__product")
            .order_by("-id")[:15]
        ):
            deliveries.append(
                {
                    "id": d.id,
                    "delivery_reference": d.delivery_reference,
                    "status": str(d.status),
                    "product": getattr(getattr(d.subscription, "product", None), "name", "") or "Product",
                    "scheduled_date": str(d.scheduled_date or ""),
                    "is_registered": is_registered_portal,
                    "doc_url": _abs_or_rel_url(origin, f"/customer/deliveries/{d.id}") if is_registered_portal else "",
                    "pdf_api_path": f"/admin/deliveries/{d.id}/pdf/",
                    "pdf_filename": f"delivery-{(d.delivery_reference or f'DLV-{d.id}').replace('/', '-')}.pdf",
                }
            )

    service_cases: list[dict] = []
    srv_q = Q()
    if customer is not None:
        srv_q |= Q(customer=customer)
    if phone_variants:
        srv_q |= Q(customer_phone__in=phone_variants)
    if srv_q:
        for sr in ServiceWarrantyRequest.objects.filter(srv_q).order_by("-id")[:15]:
            sr_registered = bool(is_registered_portal and sr.customer_id == customer.id)
            service_cases.append(
                {
                    "id": sr.id,
                    "request_no": sr.request_no,
                    "status": str(sr.status),
                    "service_mode": str(sr.service_mode),
                    "product": sr.product_name_snapshot or getattr(getattr(sr, "product", None), "name", "") or "Product",
                    "issue_title": getattr(sr, "issue_title", "") or str(sr.service_category),
                    "total_charge": _fmt_amt(getattr(sr, "total_service_charge", 0)),
                    "is_registered": sr_registered,
                    "doc_url": _abs_or_rel_url(origin, "/customer/warranty/service-history") if sr_registered else "",
                }
            )

    outstandings: list[dict] = []
    op_q = Q()
    if customer is not None:
        op_q |= Q(customer=customer)
    if phone_variants:
        op_q |= Q(phone__in=phone_variants)
    if not customer and name:
        op_q |= Q(customer_name__iexact=name.strip())
    if op_q:
        for op in CustomerOpeningOutstanding.objects.filter(op_q, is_settled=False).order_by("-entry_date")[:10]:
            bal = max(Decimal("0.00"), (op.outstanding_amount or Decimal("0.00")) - (op.collected_amount or Decimal("0.00")))
            op_registered = bool(is_registered_portal and op.customer_id == customer.id)
            outstandings.append(
                {
                    "id": op.id,
                    "ref": f"LEG-{op.id}",
                    "customer_name": op.customer_name,
                    "balance": _fmt_amt(bal),
                    "due_date": str(op.outstanding_due_date or op.entry_date),
                    "is_registered": op_registered,
                    "doc_url": _abs_or_rel_url(origin, "/customer/account-statement") if op_registered else "",
                }
            )
    for b in bills:
        if Decimal(b["balance"]) > Decimal("0.00"):
            outstandings.append(
                {
                    "id": b["id"],
                    "ref": b["document_no"],
                    "customer_name": name or (customer.name if customer else "Customer"),
                    "balance": b["balance"],
                    "due_date": b["date"],
                    "is_registered": b.get("is_registered", False),
                    "doc_url": b["doc_url"],
                    "pdf_api_path": b.get("pdf_api_path", ""),
                    "pdf_filename": b.get("pdf_filename", ""),
                }
            )

    credentials = None
    if is_registered_portal:
        credentials = {
            "username": customer.user.username,
            "code": getattr(customer, "customer_code", None) or f"CUST-{customer.id}",
            "portal_url": _abs_or_rel_url(origin, "/login"),
        }

    return {
        "role": "CUSTOMER",
        "is_registered": is_registered_portal,
        "credentials": credentials,
        "bills_invoices": bills,
        "receipts": receipts,
        "contracts": contracts,
        "emis_due": emis_due,
        "deliveries": deliveries,
        "service_warranty": service_cases,
        "outstandings": outstandings,
    }


def _vendor_documents_payload(*, party_id: int | None, origin: str) -> dict:
    from accounting.models import Vendor
    from inventory.models import PurchaseBill, PurchaseOrder, VendorBill, VendorPayment

    vendor = Vendor.objects.filter(pk=party_id).first() if party_id else None
    if vendor is None:
        return {"role": "VENDOR", "vendor_pos": [], "vendor_bills": [], "vendor_payments": [], "outstanding": "0.00"}

    pos = []
    for po in PurchaseOrder.objects.filter(vendor=vendor).prefetch_related("lines").order_by("-po_date", "-id")[:20]:
        total = sum(
            ((ln.quantity or 0) * (ln.unit_cost or 0) + (ln.tax_amount or 0))
            for ln in po.lines.all()
        )
        pos.append(
            {
                "id": po.id,
                "po_no": po.po_no,
                "date": str(po.po_date),
                "expected_date": str(po.expected_date or po.po_date),
                "amount": _fmt_amt(total),
                "status": str(po.status),
                "doc_url": _abs_or_rel_url(origin, "/vendor/orders"),
            }
        )

    bills = []
    for b in PurchaseBill.objects.filter(vendor=vendor).order_by("-bill_date", "-id")[:20]:
        bills.append(
            {
                "id": b.id,
                "bill_no": b.bill_no,
                "date": str(b.bill_date),
                "amount": _fmt_amt(b.grand_total),
                "status": str(b.status),
                "po_ref": "",
                "doc_url": _abs_or_rel_url(origin, "/vendor/documents"),
            }
        )
    for vb in VendorBill.objects.filter(vendor=vendor).select_related("purchase_order").order_by("-bill_date", "-id")[:10]:
        bills.append(
            {
                "id": vb.id,
                "bill_no": vb.bill_no,
                "date": str(vb.bill_date),
                "amount": _fmt_amt(vb.grand_total),
                "status": str(vb.status),
                "po_ref": getattr(vb.purchase_order, "po_no", "") if vb.purchase_order_id else "",
                "doc_url": _abs_or_rel_url(origin, "/vendor/documents"),
            }
        )

    payments = []
    for vp in VendorPayment.objects.filter(vendor=vendor).select_related("finance_account").order_by("-payment_date", "-id")[:20]:
        payments.append(
            {
                "id": vp.id,
                "payment_no": vp.payment_no,
                "date": str(vp.payment_date),
                "amount": _fmt_amt(vp.amount),
                "payment_mode": getattr(vp.finance_account, "name", "Bank / Cash"),
                "receipt": vp.reference_no or vp.payment_no,
                "status": str(vp.status),
                "doc_url": _abs_or_rel_url(origin, "/vendor/outstanding"),
            }
        )

    billed_total = (
        PurchaseBill.objects.filter(vendor=vendor).exclude(status="CANCELLED").aggregate(s=Sum("grand_total"))["s"]
        or Decimal("0.00")
    ) + (
        VendorBill.objects.filter(vendor=vendor).exclude(status="CANCELLED").aggregate(s=Sum("grand_total"))["s"]
        or Decimal("0.00")
    )
    paid_total = VendorPayment.objects.filter(vendor=vendor).exclude(status="CANCELLED").aggregate(s=Sum("amount"))["s"] or Decimal("0.00")
    outstanding = max(Decimal("0.00"), billed_total - paid_total)

    return {
        "role": "VENDOR",
        "vendor_pos": pos,
        "vendor_bills": bills,
        "vendor_payments": payments,
        "outstanding": _fmt_amt(outstanding),
        "ledger_url": _abs_or_rel_url(origin, "/vendor/ledger"),
    }


def _partner_documents_payload(*, party_id: int | None, origin: str) -> dict:
    from accounts.models import UserRole
    from commissions.models import Commission
    from contracts.models import Subscription
    from payments.models import Payment

    partner = User.objects.filter(pk=party_id, role=UserRole.PARTNER).first() if party_id else None
    if partner is None:
        return {
            "role": "PARTNER",
            "partner_customers": [],
            "partner_customer_payments": [],
            "partner_commissions": [],
            "customer_summary": "",
        }

    cust_qs = (
        Customer.objects.filter(Q(created_by_partner_user=partner) | Q(subscriptions__partner=partner))
        .distinct()
        .order_by("name")
    )
    customers_list = []
    for c in cust_qs[:30]:
        active_subs = Subscription.objects.filter(customer=c, status__in=["ACTIVE", "PENDING_APPROVAL"]).count()
        customers_list.append(
            {
                "id": c.id,
                "name": c.name,
                "phone": c.phone,
                "kyc_status": str(c.kyc_status),
                "active_contracts": active_subs,
            }
        )

    active_contracts_total = Subscription.objects.filter(partner=partner, status="ACTIVE").count()
    summary_lines = [f"• {c['name']} ({c['phone']}) - KYC {c['kyc_status']}" for c in customers_list[:6]]
    if len(customers_list) > 6:
        summary_lines.append(f"...and {len(customers_list) - 6} more customer(s).")

    customer_payments = []
    pay_qs = (
        Payment.objects.filter(Q(subscription__partner=partner) | Q(customer__created_by_partner_user=partner))
        .select_related("customer", "subscription")
        .order_by("-payment_date", "-id")[:20]
    )
    for p in pay_qs:
        sub_ref = getattr(p.subscription, "subscription_number", None) or (f"SUB-{p.subscription_id}" if p.subscription_id else "—")
        comm_obj = getattr(p, "commission", None)
        customer_payments.append(
            {
                "id": p.id,
                "customer_name": getattr(p.customer, "name", "Customer"),
                "ref": sub_ref,
                "date": str(p.payment_date),
                "paid_amount": _fmt_amt(p.amount),
                "commission_amount": _fmt_amt(getattr(comm_obj, "commission_amount", 0)),
                "receipt": p.reference_no or f"PAY-{p.id}",
                "doc_url": _abs_or_rel_url(origin, "/partner/payments"),
            }
        )

    commissions = []
    for cm in (
        Commission.objects.filter(partner=partner)
        .select_related("subscription", "subscription__customer")
        .order_by("-created_at")[:20]
    ):
        commissions.append(
            {
                "id": cm.id,
                "amount": _fmt_amt(cm.commission_amount),
                "status": str(cm.status),
                "date": cm.created_at.strftime("%Y-%m-%d") if cm.created_at else str(timezone.localdate()),
                "customer_name": getattr(getattr(cm.subscription, "customer", None), "name", "") if cm.subscription_id else "",
                "ref": getattr(cm.subscription, "subscription_number", "") if cm.subscription_id else f"COM-{cm.id}",
                "doc_url": _abs_or_rel_url(origin, "/partner/commissions"),
            }
        )

    pending_comm = Commission.objects.filter(partner=partner, status="PENDING").aggregate(s=Sum("commission_amount"))["s"] or Decimal("0.00")

    return {
        "role": "PARTNER",
        "partner_customers": customers_list,
        "customer_count": len(customers_list),
        "active_contracts": active_contracts_total,
        "customer_summary": "\n".join(summary_lines) or "No attached customers yet.",
        "partner_customer_payments": customer_payments,
        "partner_commissions": commissions,
        "pending_commission": _fmt_amt(pending_comm),
        "customers_url": _abs_or_rel_url(origin, "/partner/customers"),
        "ledger_url": _abs_or_rel_url(origin, "/partner/finance"),
    }


def _staff_documents_payload(*, party_id: int | None, origin: str) -> dict:
    from accounting.models import EmployeeAttendance, EmployeeProfile, SalaryPayment, SalarySheet, StaffAdvance

    emp = EmployeeProfile.objects.filter(pk=party_id).first() if party_id else None
    if emp is None:
        return {
            "role": "STAFF",
            "staff_payslips": [],
            "staff_salary_payments": [],
            "staff_advances": [],
            "attendance_summary": None,
            "credentials": None,
        }

    payslips = []
    for sh in SalarySheet.objects.filter(employee=emp).order_by("-year", "-month", "-id")[:20]:
        paid = sum((p.amount or Decimal("0.00")) for p in sh.salary_payments.all())
        bal = max(Decimal("0.00"), (sh.net_amount or Decimal("0.00")) - paid)
        payslips.append(
            {
                "id": sh.id,
                "period": f"{sh.year}-{int(sh.month):02d}",
                "net_amount": _fmt_amt(sh.net_amount),
                "paid_amount": _fmt_amt(paid),
                "balance": _fmt_amt(bal),
                "status": str(sh.status),
                "doc_url": _abs_or_rel_url(origin, f"/staff/payslips/{sh.id}"),
                "pdf_api_path": f"/admin/hr/payroll/{sh.id}/payslip-pdf/",
                "pdf_filename": f"salary-slip-{sh.year}-{int(sh.month):02d}.pdf",
            }
        )

    salary_payments = []
    for sp in SalaryPayment.objects.filter(salary_sheet__employee=emp).select_related("salary_sheet", "finance_account").order_by("-payment_date", "-id")[:20]:
        sh = sp.salary_sheet
        paid_tot = sum((p.amount or Decimal("0.00")) for p in sh.salary_payments.all())
        bal = max(Decimal("0.00"), (sh.net_amount or Decimal("0.00")) - paid_tot)
        salary_payments.append(
            {
                "id": sp.id,
                "sheet_id": sh.id,
                "period": f"{sh.year}-{int(sh.month):02d}",
                "date": str(sp.payment_date),
                "amount": _fmt_amt(sp.amount),
                "balance": _fmt_amt(bal),
                "payment_mode": getattr(sp.finance_account, "name", "Cash / Bank"),
                "receipt": sp.reference_no or f"SPR-{sp.id}",
                "doc_url": _abs_or_rel_url(origin, f"/staff/payslips/{sh.id}"),
                "pdf_api_path": f"/admin/hr/salary-payments/{sp.id}/receipt-pdf/",
                "pdf_filename": f"salary-receipt-{sp.id}.pdf",
            }
        )

    today = timezone.localdate()
    att_qs = EmployeeAttendance.objects.filter(employee=emp, attendance_date__year=today.year, attendance_date__month=today.month)
    present_days = att_qs.filter(status__in=["PRESENT", "HALF_DAY", "LATE"]).count()
    absent_days = att_qs.filter(status="ABSENT").count()
    overtime_hrs = att_qs.aggregate(s=Sum("overtime_hours"))["s"] or Decimal("0.00")

    advances = []
    for adv in StaffAdvance.objects.filter(employee=emp).order_by("-request_date", "-id")[:10]:
        advances.append(
            {
                "id": adv.id,
                "date": str(adv.request_date),
                "amount": _fmt_amt(adv.amount),
                "recovered_amount": _fmt_amt(adv.recovered_amount),
                "balance": _fmt_amt(adv.outstanding_amount),
                "status": str(adv.status),
            }
        )

    identity = getattr(emp, "staff_identity", None)
    username = getattr(getattr(identity, "user", None), "username", "") if identity else ""
    return {
        "role": "STAFF",
        "staff_payslips": payslips,
        "staff_salary_payments": salary_payments,
        "staff_advances": advances,
        "attendance_summary": {
            "period": today.strftime("%b %Y"),
            "present_days": str(present_days),
            "absent_days": str(absent_days),
            "overtime_hours": _fmt_amt(overtime_hrs),
        },
        "credentials": {
            "username": username or emp.phone or emp.employee_code,
            "code": emp.employee_code,
            "base_rate": _fmt_amt(emp.base_salary or emp.daily_wage_rate or emp.hourly_wage_rate or 0),
            "portal_url": _abs_or_rel_url(origin, "/login"),
            "doc_url": _abs_or_rel_url(origin, "/staff/profile"),
        },
    }


class WhatsAppMessageSerializer(serializers.ModelSerializer):
    customer_name = serializers.CharField(source="customer.name", read_only=True, default="")
    event_label = serializers.CharField(source="get_event_type_display", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    subscription_number = serializers.CharField(
        source="subscription.subscription_number", read_only=True, default=""
    )
    sent_by_username = serializers.CharField(source="sent_by.username", read_only=True, default="")
    wa_link = serializers.SerializerMethodField()
    web_link = serializers.SerializerMethodField()

    def get_wa_link(self, obj):
        return build_wa_me_link(obj.phone_e164, obj.body)

    def get_web_link(self, obj):
        return build_whatsapp_web_link(obj.phone_e164, obj.body)

    class Meta:
        model = WhatsAppMessage
        fields = [
            "id",
            "event_type",
            "event_label",
            "status",
            "status_label",
            "customer",
            "customer_name",
            "subscription",
            "subscription_number",
            "phone",
            "phone_e164",
            "body",
            "wa_link",
            "web_link",
            "opted_in_snapshot",
            "source_model",
            "source_id",
            "opened_at",
            "sent_at",
            "sent_by_username",
            "skip_reason",
            "created_at",
        ]
        read_only_fields = fields


class WhatsAppMessageViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [IsCashierOrAdmin]
    serializer_class = WhatsAppMessageSerializer

    def get_queryset(self):
        qs = WhatsAppMessage.objects.select_related("customer", "subscription", "sent_by")
        params = self.request.query_params
        status_filter = (params.get("status") or "").strip().upper()
        if status_filter == "PENDING":
            qs = qs.filter(status__in=[WhatsAppMessageStatus.QUEUED, WhatsAppMessageStatus.OPENED])
        elif status_filter:
            qs = qs.filter(status=status_filter)
        event_type = (params.get("event_type") or "").strip().upper()
        if event_type:
            qs = qs.filter(event_type=event_type)
        search = (params.get("search") or "").strip()
        if search:
            qs = qs.filter(
                Q(customer__name__icontains=search)
                | Q(phone_e164__icontains=search)
                | Q(body__icontains=search)
                | Q(subscription__subscription_number__icontains=search)
            )
        return qs.order_by("-id")

    @action(detail=False, methods=["get"], url_path="summary")
    def summary(self, request):
        counts = WhatsAppMessage.objects.aggregate(
            queued=Count("id", filter=Q(status=WhatsAppMessageStatus.QUEUED)),
            opened=Count("id", filter=Q(status=WhatsAppMessageStatus.OPENED)),
            sent=Count("id", filter=Q(status=WhatsAppMessageStatus.SENT)),
            skipped=Count("id", filter=Q(status=WhatsAppMessageStatus.SKIPPED)),
        )
        counts["pending"] = counts["queued"] + counts["opened"]
        counts["event_types"] = [
            {"value": value, "label": label} for value, label in WhatsAppEventType.choices
        ]
        return Response(counts)

    @action(detail=False, methods=["get"], url_path="party-search")
    def party_search(self, request):
        """Search recipients across Customers (DB + Walk-in Snapshots + Legacy), Vendors, Partners & Staff."""
        role = (request.query_params.get("role") or "CUSTOMER").strip().upper()
        q = (request.query_params.get("q") or "").strip()

        if role == "VENDOR":
            rows = _search_vendors(q)
        elif role == "PARTNER":
            rows = _search_partners(q)
        elif role == "STAFF":
            rows = _search_staff(q)
        elif role == "ALL":
            rows = (
                _search_customers_and_snapshots(q, limit=8)
                + _search_vendors(q, limit=6)
                + _search_partners(q, limit=6)
                + _search_staff(q, limit=6)
            )
        else:
            rows = _search_customers_and_snapshots(q)

        return Response({"role": role, "count": len(rows), "results": rows})

    @action(detail=False, methods=["get"], url_path="party-documents")
    def party_documents(self, request):
        """Return prefill documents, links, and financial context for any Customer/Vendor/Partner/Staff."""
        role = (request.query_params.get("role") or "CUSTOMER").strip().upper()
        party_id_raw = request.query_params.get("party_id")
        party_id = int(party_id_raw) if (party_id_raw and str(party_id_raw).isdigit()) else None
        phone = (request.query_params.get("phone") or "").strip()
        name = (request.query_params.get("name") or "").strip()
        origin = (request.query_params.get("origin") or "").strip()

        if role == "VENDOR":
            payload = _vendor_documents_payload(party_id=party_id, origin=origin)
        elif role == "PARTNER":
            payload = _partner_documents_payload(party_id=party_id, origin=origin)
        elif role == "STAFF":
            payload = _staff_documents_payload(party_id=party_id, origin=origin)
        else:
            payload = _customer_documents_payload(party_id=party_id, phone=phone, name=name, origin=origin)
        return Response(payload)

    @action(detail=True, methods=["post"], url_path="open")
    def open(self, request, pk=None):
        message = get_object_or_404(WhatsAppMessage, pk=pk)
        try:
            return Response(open_message(message=message, performed_by=request.user))
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=True, methods=["post"], url_path="mark-sent")
    def mark_sent(self, request, pk=None):
        message = get_object_or_404(WhatsAppMessage, pk=pk)
        try:
            message = mark_sent(message=message, performed_by=request.user)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(self.get_serializer(message).data)

    @action(detail=True, methods=["post"], url_path="skip")
    def skip(self, request, pk=None):
        message = get_object_or_404(WhatsAppMessage, pk=pk)
        try:
            message = skip_message(
                message=message,
                performed_by=request.user,
                reason=str(request.data.get("reason") or ""),
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(self.get_serializer(message).data)

    @action(detail=False, methods=["post"], url_path="compose")
    def compose(self, request):
        """Queue a direct message to a customer or any party / direct phone number."""
        from contracts.models import Subscription

        text = str(request.data.get("text") or "").strip()
        customer_id = request.data.get("customer")
        subscription_id = request.data.get("subscription")
        phone = str(request.data.get("phone") or "").strip()
        recipient_name = str(request.data.get("name") or request.data.get("recipient_name") or "").strip()
        event_type = str(request.data.get("event_type") or WhatsAppEventType.CUSTOM).strip()

        customer = Customer.objects.filter(pk=customer_id).first() if customer_id else None
        subscription = Subscription.objects.filter(pk=subscription_id).first() if subscription_id else None

        if not customer and not phone:
            return Response(
                {"detail": "Either an existing customer or a mobile phone number is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        target_phone = phone or (customer.phone if customer else "")
        if not target_phone:
            return Response(
                {"detail": "A valid phone number is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        context_data = dict(request.data.get("context") or {})
        if text:
            context_data["text"] = text
        if recipient_name:
            context_data["name"] = recipient_name
        elif customer:
            context_data.setdefault("name", customer.name)

        for field in (
            "amount",
            "ref",
            "receipt",
            "date",
            "due_date",
            "batch_code",
            "billing_day",
            "language",
            "penalty_amount",
            "deduction_amount",
            "net_amount",
            "gps_link",
            "driver_info",
            "material_summary",
            "piece_count",
            "rate_per_unit",
            "partner_code",
            "commission_rate",
            "product",
            "doc_url",
            "offer_text",
            "delivery_date",
            "payment_mode",
            "balance",
            "recovered_amount",
            "present_days",
            "absent_days",
            "overtime_hours",
            "customer_name",
            "period",
            "username",
            "password_hint",
            "portal_url",
            "tenure",
            "sfemi_id",
            "status",
            "reason",
            "po_ref",
            "customer_count",
            "active_contracts",
            "customer_summary",
            "paid_amount",
            "month",
            "plan_label",
            "items_summary",
        ):
            if field in request.data and request.data[field] is not None:
                context_data[field] = str(request.data[field])

        language = str(request.data.get("language") or context_data.get("language") or "en").strip().lower()
        raw_send_push = request.data.get("send_push", True)
        if isinstance(raw_send_push, bool):
            send_push = raw_send_push
        else:
            send_push = str(raw_send_push).strip().lower() not in {"false", "0", "no", "off"}
        message = queue_whatsapp_message(
            event_type=event_type,
            customer=customer,
            subscription=subscription,
            phone=target_phone,
            context=context_data,
            source_model=str(request.data.get("source_model") or "WhatsAppDirect"),
            source_id=str(request.data.get("source_id") or ""),
            language=language,
            send_push=send_push,
        )

        if message is None:
            return Response(
                {"detail": "Could not queue WhatsApp message. Check phone number format."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        data = self.get_serializer(message).data
        data["link"] = build_wa_me_link(message.phone_e164, message.body)
        data["web_link"] = build_whatsapp_web_link(message.phone_e164, message.body)
        return Response(data, status=status.HTTP_201_CREATED)
