from __future__ import annotations

from django.db.models import Q
from django.core.exceptions import ValidationError as DjangoValidationError
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from crm.services.party_service import save_party_media_from_request, sync_party_for_vendor

from accounting.models import CustomerOpeningOutstanding, Vendor, VendorLedgerEntry, VendorProduct, VendorQuote, VendorQuoteRequest
from accounts.models import User
from billing.models import PurchaseReturn
from accounting.services.vendor_ledger_service import (
    get_vendor_ledger,
    get_vendor_outstanding,
    get_vendor_purchase_summary,
    get_vendor_return_summary,
)
from accounting.services.vendor_quote_service import (
    accept_vendor_quote,
    create_vendor_quote_request,
    mark_vendor_quote_submitted,
    reject_vendor_quote,
    vendor_quote_request_visible_to_vendor,
)
from accounting.services.vendor_catalog_intelligence_service import (
    build_vendor_catalog_hub_payload,
    enrich_manual_vendor_product,
    sync_vendor_catalog_from_purchases,
)
from accounting.services.vendor_sourcing_service import suggest_vendors_for_order
from api.v1.permissions import IsAdmin, IsVendor
from api.v1.pagination import AdminListPagination
from api.v1.serializers.vendor_ops import (
    VendorAccountLinkSerializer,
    VendorCategorySerializer,
    VendorLedgerEntrySerializer,
    VendorOpsSerializer,
    VendorProductSerializer,
    VendorQuoteRequestCreateSerializer,
    VendorQuoteRequestPortalSerializer,
    VendorQuoteRequestSerializer,
    VendorQuoteSerializer,
    VendorSourcingSuggestSerializer,
)
from subscriptions.models import AuditLog
from subscriptions.services.audit_service import log_audit


class AdminVendorViewSet(viewsets.ModelViewSet):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]
    queryset = Vendor.objects.prefetch_related("categories", "addresses", "service_areas", "products").all().order_by("name", "id")
    serializer_class = VendorOpsSerializer
    pagination_class = AdminListPagination
    filterset_fields = ["status", "is_active", "categories"]
    search_fields = [
        "vendor_code",
        "name",
        "display_name",
        "legal_name",
        "contact_person",
        "phone",
        "email",
        "gstin",
        "pan",
    ]
    ordering_fields = ["name", "vendor_code", "status", "created_at", "updated_at"]
    ordering = ["name", "id"]
    http_method_names = ["get", "post", "patch", "head", "options"]

    @action(
        detail=True,
        methods=["post"],
        url_path="media",
        parser_classes=[MultiPartParser, FormParser, JSONParser],
    )
    def media(self, request, pk=None):
        vendor = self.get_object()
        try:
            payload = save_party_media_from_request(request, vendor, performed_by=request.user)
        except DjangoValidationError as exc:
            msg = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": msg}, status=status.HTTP_400_BAD_REQUEST)
        return Response(payload, status=status.HTTP_200_OK)


class AdminVendorCategoryViewSet(viewsets.ModelViewSet):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]
    queryset = __import__("accounting.models", fromlist=["VendorCategory"]).VendorCategory.objects.all().order_by("name", "id")
    serializer_class = VendorCategorySerializer
    http_method_names = ["get", "post", "patch", "head", "options"]


class AdminVendorCategoryListCreateView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        qs = __import__("accounting.models", fromlist=["VendorCategory"]).VendorCategory.objects.all().order_by("name", "id")
        return Response(VendorCategorySerializer(qs, many=True).data)

    def post(self, request):
        serializer = VendorCategorySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        row = serializer.save()
        return Response(VendorCategorySerializer(row).data, status=status.HTTP_201_CREATED)


class AdminVendorProductsView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        rows = (
            VendorProduct.objects.select_related(
                "vendor",
                "internal_product",
                "internal_product__inventory_profile",
            )
            .filter(vendor_id=pk)
        )
        repeat_only = (request.query_params.get("repeat_only") or "").strip().lower()
        if repeat_only in {"1", "true", "yes"}:
            rows = rows.filter(Q(is_repeat_purchase=True) | Q(purchase_count__gte=2))
        category = (request.query_params.get("category") or "").strip()
        if category:
            rows = rows.filter(category_text__iexact=category)
        subcategory = (request.query_params.get("subcategory") or "").strip()
        if subcategory:
            rows = rows.filter(subcategory_text__iexact=subcategory)
        q = (request.query_params.get("q") or "").strip()
        if q:
            rows = rows.filter(
                Q(product_name__icontains=q)
                | Q(vendor_sku__icontains=q)
                | Q(category_text__icontains=q)
                | Q(subcategory_text__icontains=q)
                | Q(material__icontains=q)
            )
        rows = rows.order_by("-is_repeat_purchase", "-purchase_count", "-last_purchased_at", "product_name", "id")
        return Response({"count": rows.count(), "results": VendorProductSerializer(rows, many=True).data})

    def post(self, request, pk: int):
        payload = dict(request.data)
        payload["vendor"] = pk
        serializer = VendorProductSerializer(data=payload)
        serializer.is_valid(raise_exception=True)
        row = serializer.save()
        row = enrich_manual_vendor_product(row)
        return Response(VendorProductSerializer(row).data, status=status.HTTP_201_CREATED)


class AdminVendorProductDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def patch(self, request, pk: int, product_pk: int):
        row = get_object_or_404(VendorProduct, pk=product_pk, vendor_id=pk)
        editable = {
            "internal_product",
            "vendor_sku",
            "product_name",
            "category_text",
            "subcategory_text",
            "item_type_snapshot",
            "material",
            "size_description",
            "warranty_months",
            "base_quote_price",
            "min_order_qty",
            "lead_time_days",
            "active",
            "notes",
        }
        filtered = {k: request.data[k] for k in editable if k in request.data}
        if "base_quote_price" in filtered and row.source_origin == "AUTO_PURCHASE":
            filtered["source_origin"] = "RFQ_QUOTE"
        serializer = VendorProductSerializer(row, data=filtered, partial=True)
        serializer.is_valid(raise_exception=True)
        updated = serializer.save()
        updated = enrich_manual_vendor_product(updated)
        return Response(VendorProductSerializer(updated).data)


class AdminVendorCatalogHubView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        vendor_param = (request.query_params.get("vendor") or "").strip()
        vendor_id = int(vendor_param) if vendor_param.isdigit() else None
        repeat_raw = (request.query_params.get("repeat_only") or "").strip().lower()
        repeat_only = True if repeat_raw in {"1", "true", "yes"} else (False if repeat_raw in {"0", "false", "no"} else None)
        active_raw = (request.query_params.get("active") or "true").strip().lower()
        active_only = None if active_raw in {"all", ""} else (active_raw in {"1", "true", "yes"})
        payload = build_vendor_catalog_hub_payload(
            vendor_id=vendor_id,
            category=request.query_params.get("category") or "",
            subcategory=request.query_params.get("subcategory") or "",
            item_type=request.query_params.get("item_type") or "",
            repeat_only=repeat_only,
            source_origin=request.query_params.get("source_origin") or "",
            active_only=active_only,
            query=request.query_params.get("q") or "",
            sort=request.query_params.get("sort") or "repeat_desc",
        )
        return Response(payload)


class AdminVendorCatalogSyncView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        vendor_raw = request.data.get("vendor_id") if isinstance(request.data, dict) else None
        vendor_obj = None
        vendor_id = None
        if vendor_raw not in (None, ""):
            vendor_id = int(vendor_raw)
            vendor_obj = get_object_or_404(Vendor, pk=vendor_id)
        summary = sync_vendor_catalog_from_purchases(vendor_id=vendor_id)
        log_audit(
            action_type=AuditLog.ActionType.USER_UPDATED,
            instance=vendor_obj or request.user,
            performed_by=request.user,
            metadata={"event": "VENDOR_CATALOG_SYNCED_FROM_PURCHASES", "vendor_id": vendor_id, **summary},
        )
        return Response(summary, status=status.HTTP_200_OK)


class AdminVendorPayablesView(APIView):
    """One vendor's payable position — billed, paid, what we owe, advance, and
    last bill/payment dates — read from the vendor ledger. Lightweight
    counterpart of the party-360 payload for bill panels."""

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        from customers.services.customer_account_service import build_vendor_payable_posture

        vendor = get_object_or_404(Vendor, pk=pk)
        return Response(build_vendor_payable_posture([vendor.id]))


class AdminVendorLedgerView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        vendor = get_object_or_404(Vendor, pk=pk)
        payload = get_vendor_ledger(
            vendor,
            {
                "entry_type": request.query_params.get("entry_type"),
                "date_from": request.query_params.get("date_from"),
                "date_to": request.query_params.get("date_to"),
            },
        )
        rows = VendorLedgerEntry.objects.filter(id__in=[row["id"] for row in payload["results"]]).order_by("-posted_at", "-id")
        return Response({"count": payload["count"], "results": VendorLedgerEntrySerializer(rows, many=True).data})

    def post(self, request, pk: int):
        """Post an auditable vendor opening payable and balanced migration journal."""
        from datetime import date
        from accounting.services.opening_balance_migration_service import set_vendor_opening_balance
        vendor = get_object_or_404(Vendor, pk=pk)
        try:
            entry_date = date.fromisoformat(str(request.data.get("entry_date") or timezone.localdate()))
            result = set_vendor_opening_balance(
                vendor=vendor,
                amount=request.data.get("amount", "0"),
                entry_date=entry_date,
                notes=(request.data.get("notes") or "").strip(),
                actor=request.user,
            )
        except (TypeError, ValueError) as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        from accounting.services.vendor_ledger_service import get_vendor_outstanding
        return Response({
            **result,
            "vendor_name": vendor.name,
            "outstanding": get_vendor_outstanding(vendor),
        }, status=status.HTTP_200_OK)


class AdminFinanceOpeningBalanceView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, pk: int):
        from datetime import date
        from accounting.models import FinanceAccount
        from accounting.services.opening_balance_migration_service import set_finance_account_opening_balance

        account = get_object_or_404(FinanceAccount, pk=pk, is_real_settlement_account=True)
        try:
            entry_date = date.fromisoformat(str(request.data.get("entry_date") or timezone.localdate()))
            result = set_finance_account_opening_balance(
                finance_account=account,
                amount=request.data.get("amount", "0"),
                entry_date=entry_date,
                actor=request.user,
            )
        except (TypeError, ValueError) as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(result, status=status.HTTP_200_OK)


class AdminVendorOpeningBalanceView(APIView):
    """POST /admin/opening-balances/vendors/<pk>/ — Set vendor opening balance."""
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, pk: int):
        from datetime import date
        from accounting.services.opening_balance_migration_service import set_vendor_opening_balance

        vendor = get_object_or_404(Vendor, pk=pk)
        try:
            entry_date = date.fromisoformat(str(request.data.get("entry_date") or timezone.localdate()))
            result = set_vendor_opening_balance(
                vendor=vendor,
                amount=request.data.get("amount", "0"),
                entry_date=entry_date,
                notes=request.data.get("notes", ""),
                actor=request.user,
            )
        except (TypeError, ValueError) as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(result, status=status.HTTP_200_OK)


class AdminVendorOutstandingView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        vendor = get_object_or_404(Vendor, pk=pk)
        return Response(get_vendor_outstanding(vendor))


class AdminVendorPurchasesView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        vendor = get_object_or_404(Vendor, pk=pk)
        return Response(get_vendor_purchase_summary(vendor))


class AdminVendorPurchaseReturnsView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        vendor = get_object_or_404(Vendor, pk=pk)
        return Response(get_vendor_return_summary(vendor))


class AdminVendorPurchaseReturnListView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        queryset = PurchaseReturn.objects.select_related("vendor", "purchase_bill", "vendor_bill").order_by(
            "-return_date", "-created_at", "-id"
        )
        vendor_id = request.query_params.get("vendor")
        status_value = (request.query_params.get("status") or "").strip().upper()
        date_from = request.query_params.get("date_from")
        date_to = request.query_params.get("date_to")
        if vendor_id:
            queryset = queryset.filter(vendor_id=vendor_id)
        if status_value:
            queryset = queryset.filter(status=status_value)
        if date_from:
            queryset = queryset.filter(return_date__gte=date_from)
        if date_to:
            queryset = queryset.filter(return_date__lte=date_to)

        count = queryset.count()
        rows = [
            {
                "id": row.id,
                "return_no": row.return_no,
                "return_date": row.return_date,
                "status": row.status,
                "vendor": row.vendor_id,
                "vendor_name": row.vendor.name,
                "purchase_bill": row.purchase_bill_id or row.vendor_bill_id,
                "purchase_bill_no": row.purchase_bill.bill_no if row.purchase_bill else (row.vendor_bill.bill_no if row.vendor_bill else ""),
                "reason": row.reason,
                "subtotal": str(row.subtotal),
                "tax_total": str(row.tax_total),
                "grand_total": str(row.grand_total),
                "posted_journal_entry": row.posted_journal_entry_id,
                "posted_at": row.posted_at,
            }
            for row in queryset[:500]
        ]
        return Response({"count": count, "results": rows})


class AdminVendorSourcingSuggestView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        serializer = VendorSourcingSuggestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        rows = suggest_vendors_for_order(**serializer.validated_data)
        return Response({"count": len(rows), "results": rows})


class AdminVendorSourcingRequestQuotesView(APIView):
    """Creates a VendorQuoteRequest for selected vendors — no purchase order, bill, payment, or stock posting."""

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        serializer = VendorQuoteRequestCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        base_payload, vendor_ids, send_to_vendors = serializer.to_base_payload()
        try:
            row = create_vendor_quote_request(
                base_fields=base_payload,
                vendor_ids=vendor_ids,
                send_to_vendors=send_to_vendors,
                created_by=request.user,
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        log_audit(
            action_type=AuditLog.ActionType.USER_UPDATED,
            instance=row,
            performed_by=request.user,
            metadata={
                "event": "VENDOR_SOURCING_REQUEST_QUOTES",
                "vendor_quote_request_id": row.id,
                "vendor_ids": vendor_ids,
                "send_to_vendors": send_to_vendors,
            },
        )
        return Response(VendorQuoteRequestSerializer(row).data, status=status.HTTP_201_CREATED)


class AdminVendorQuoteRequestListCreateView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        qs = (
            VendorQuoteRequest.objects.prefetch_related("quotes__vendor")
            .all()
            .order_by("-created_at", "-id")
        )
        return Response({"count": qs.count(), "results": VendorQuoteRequestSerializer(qs, many=True).data})

    def post(self, request):
        serializer = VendorQuoteRequestCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        base_payload, vendor_ids, send_to_vendors = serializer.to_base_payload()
        try:
            row = create_vendor_quote_request(
                base_fields=base_payload,
                vendor_ids=vendor_ids,
                send_to_vendors=send_to_vendors,
                created_by=request.user,
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        log_audit(
            action_type=AuditLog.ActionType.USER_UPDATED,
            instance=row,
            performed_by=request.user,
            metadata={
                "event": "VENDOR_QUOTE_REQUEST_CREATED",
                "vendor_quote_request_id": row.id,
                "vendor_ids": vendor_ids,
                "send_to_vendors": send_to_vendors,
            },
        )
        return Response(VendorQuoteRequestSerializer(row).data, status=status.HTTP_201_CREATED)


class AdminVendorQuoteRequestDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        row = get_object_or_404(VendorQuoteRequest.objects.prefetch_related("quotes__vendor"), pk=pk)
        return Response(VendorQuoteRequestSerializer(row).data)


class AdminVendorQuoteAcceptView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, pk: int):
        try:
            quote = accept_vendor_quote(quote_pk=pk, accepted_by=request.user)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        log_audit(
            action_type=AuditLog.ActionType.USER_UPDATED,
            instance=quote,
            performed_by=request.user,
            metadata={
                "event": "VENDOR_QUOTE_ACCEPTED",
                "vendor_quote_id": quote.id,
                "vendor_quote_request_id": quote.quote_request_id,
            },
        )
        body = dict(VendorQuoteSerializer(quote).data)
        body["suggested_purchase_order_url"] = f"/admin/purchases/orders?vendor_quote_id={quote.id}"
        return Response(body)


class AdminVendorQuoteRejectView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, pk: int):
        try:
            quote = reject_vendor_quote(quote_pk=pk, rejected_by=request.user)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        log_audit(
            action_type=AuditLog.ActionType.USER_UPDATED,
            instance=quote,
            performed_by=request.user,
            metadata={"event": "VENDOR_QUOTE_REJECTED", "vendor_quote_id": quote.id},
        )
        return Response(VendorQuoteSerializer(quote).data)


class AdminVendorAccountLinkView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        vendor = get_object_or_404(Vendor.objects.select_related("linked_user"), pk=pk)
        return Response({"vendor_id": vendor.id, "linked_user_id": vendor.linked_user_id})

    def post(self, request, pk: int):
        return self._mutate(request, pk=pk)

    def patch(self, request, pk: int):
        return self._mutate(request, pk=pk)

    def delete(self, request, pk: int):
        serializer = VendorAccountLinkSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        vendor = get_object_or_404(Vendor, pk=pk)
        old_user_id = vendor.linked_user_id
        vendor.linked_user = None
        vendor.save(update_fields=["linked_user", "updated_at"])
        log_audit(
            action_type=AuditLog.ActionType.USER_UPDATED,
            instance=vendor,
            performed_by=request.user,
            metadata={"event": "VENDOR_ACCOUNT_UNLINKED", "old_user_id": old_user_id, "new_user_id": None, "reason": serializer.validated_data["reason"]},
        )
        return Response({"vendor_id": vendor.id, "linked_user_id": None})

    def _mutate(self, request, *, pk: int):
        serializer = VendorAccountLinkSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        vendor = get_object_or_404(Vendor, pk=pk)
        user_id = serializer.validated_data.get("user_id")
        if not user_id:
            return Response({"user_id": ["user_id is required."]}, status=status.HTTP_400_BAD_REQUEST)
        duplicate = Vendor.objects.filter(linked_user_id=user_id).exclude(pk=vendor.pk).first()
        if duplicate:
            return Response({"user_id": ["Duplicate active vendor-user mapping is not allowed."]}, status=status.HTTP_400_BAD_REQUEST)
        old_user_id = vendor.linked_user_id
        vendor.linked_user_id = user_id
        vendor.save(update_fields=["linked_user", "updated_at"])
        disable_portal = bool(serializer.validated_data.get("disable_portal_access"))
        if disable_portal:
            linked_user = User.objects.filter(pk=user_id).first()
            if linked_user is not None:
                linked_user.is_active = False
                linked_user.save(update_fields=["is_active"])
        log_audit(
            action_type=AuditLog.ActionType.USER_UPDATED,
            instance=vendor,
            performed_by=request.user,
            metadata={
                "event": "VENDOR_ACCOUNT_LINK_UPDATED",
                "old_user_id": old_user_id,
                "new_user_id": user_id,
                "reason": serializer.validated_data["reason"],
                "disable_portal_access": disable_portal,
            },
        )
        return Response({"vendor_id": vendor.id, "linked_user_id": vendor.linked_user_id})


class VendorSelfDashboardView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsVendor]

    def get(self, request):
        vendor = Vendor.objects.filter(linked_user=request.user).first()
        if vendor is None:
            return Response({"detail": "No vendor profile linked."}, status=status.HTTP_404_NOT_FOUND)
        pending_quote_requests = VendorQuoteRequest.objects.filter(quotes__vendor=vendor).distinct().count()
        accepted_quotes = VendorQuote.objects.filter(vendor=vendor, status="ACCEPTED").count()
        purchase_orders = vendor.purchase_orders.count()
        returns_count = __import__("billing.models", fromlist=["PurchaseReturn"]).PurchaseReturn.objects.filter(vendor=vendor).count()
        outstanding_payload = get_vendor_outstanding(vendor)
        ledger_payload = get_vendor_ledger(vendor, {})
        purchase_payload = get_vendor_purchase_summary(vendor)
        return Response(
            {
                "vendor_id": vendor.id,
                "pending_quote_requests": pending_quote_requests,
                "accepted_quotes": accepted_quotes,
                "purchase_orders": purchase_orders,
                "purchase_returns": returns_count,
                "outstanding_payable": outstanding_payload["outstanding"],
                "products_count": vendor.products.filter(active=True).count(),
                "recent_ledger_entries": ledger_payload["results"][:8],
                "pending_purchase_bills": purchase_payload["summary"]["approved_total"],
            }
        )


class VendorSelfProfileView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsVendor]

    _EDITABLE_FIELDS = (
        "name",
        "display_name",
        "legal_name",
        "contact_person",
        "phone",
        "whatsapp",
        "email",
        "address",
        "gstin",
        "pan",
        "state_code",
        "state_name",
    )

    def get(self, request):
        vendor = Vendor.objects.filter(linked_user=request.user).first()
        if vendor is None:
            return Response({"detail": "No vendor profile linked."}, status=status.HTTP_404_NOT_FOUND)
        return Response(VendorOpsSerializer(vendor, context={"request": request}).data)

    def patch(self, request):
        vendor = Vendor.objects.filter(linked_user=request.user).first()
        if vendor is None:
            return Response({"detail": "No vendor profile linked."}, status=status.HTTP_404_NOT_FOUND)

        filtered = {k: request.data[k] for k in self._EDITABLE_FIELDS if k in request.data}
        if not filtered:
            return Response(VendorOpsSerializer(vendor, context={"request": request}).data)

        serializer = VendorOpsSerializer(
            vendor,
            data=filtered,
            partial=True,
            context={"request": request},
        )
        serializer.is_valid(raise_exception=True)
        updated = serializer.save()
        sync_party_for_vendor(updated, performed_by=request.user)
        log_audit(
            action_type=AuditLog.ActionType.USER_UPDATED,
            instance=updated,
            performed_by=request.user,
            metadata={
                "origin": "VENDOR_SELF_SERVICE",
                "vendor_id": updated.id,
                "updated_fields": sorted(filtered.keys()),
            },
        )
        return Response(VendorOpsSerializer(updated, context={"request": request}).data)


class VendorSelfPhotoUploadView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsVendor]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        vendor = Vendor.objects.filter(linked_user=request.user).first()
        if vendor is None:
            return Response({"detail": "No vendor profile linked."}, status=status.HTTP_404_NOT_FOUND)
        try:
            payload = save_party_media_from_request(
                request,
                vendor,
                require_photo=True,
                performed_by=request.user,
            )
        except DjangoValidationError as exc:
            msg = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": msg}, status=status.HTTP_400_BAD_REQUEST)
        return Response({"detail": "Vendor profile photo updated.", **payload})


class VendorSelfSignatureUploadView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsVendor]
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def post(self, request):
        vendor = Vendor.objects.filter(linked_user=request.user).first()
        if vendor is None:
            return Response({"detail": "No vendor profile linked."}, status=status.HTTP_404_NOT_FOUND)
        try:
            payload = save_party_media_from_request(
                request,
                vendor,
                require_signature=True,
                performed_by=request.user,
            )
        except DjangoValidationError as exc:
            msg = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": msg}, status=status.HTTP_400_BAD_REQUEST)
        return Response({"detail": "Vendor signature saved to party profile.", **payload})


class VendorSelfLedgerView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsVendor]

    def get(self, request):
        vendor = Vendor.objects.filter(linked_user=request.user).first()
        if vendor is None:
            return Response({"count": 0, "results": []})
        payload = get_vendor_ledger(
            vendor,
            {
                "entry_type": request.query_params.get("entry_type"),
                "date_from": request.query_params.get("date_from"),
                "date_to": request.query_params.get("date_to"),
            },
        )
        rows = VendorLedgerEntry.objects.filter(id__in=[row["id"] for row in payload["results"]]).order_by("-posted_at", "-id")
        return Response({"count": payload["count"], "results": VendorLedgerEntrySerializer(rows, many=True).data})


class VendorSelfOutstandingView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsVendor]

    def get(self, request):
        vendor = Vendor.objects.filter(linked_user=request.user).first()
        if vendor is None:
            return Response({"outstanding": "0.00"})
        return Response(get_vendor_outstanding(vendor))


class VendorSelfQuoteRequestsView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsVendor]

    def get(self, request):
        vendor = Vendor.objects.filter(linked_user=request.user).first()
        if vendor is None:
            return Response({"count": 0, "results": []})
        rows = vendor_quote_request_visible_to_vendor(
            VendorQuoteRequest.objects.prefetch_related("quotes__vendor").order_by("-created_at", "-id"),
            vendor,
        )
        return Response(
            {
                "count": rows.count(),
                "results": VendorQuoteRequestPortalSerializer(rows, many=True, context={"vendor": vendor}).data,
            }
        )


class VendorSelfQuoteRequestDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsVendor]

    def get(self, request, pk: int):
        vendor = Vendor.objects.filter(linked_user=request.user).first()
        if vendor is None:
            return Response({"detail": "No vendor profile linked."}, status=status.HTTP_404_NOT_FOUND)
        rows = vendor_quote_request_visible_to_vendor(
            VendorQuoteRequest.objects.prefetch_related("quotes__vendor"),
            vendor,
        )
        row = get_object_or_404(rows, pk=pk)
        return Response(VendorQuoteRequestPortalSerializer(row, context={"vendor": vendor}).data)


class VendorSelfQuoteSubmitView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsVendor]

    def post(self, request, pk: int):
        vendor = Vendor.objects.filter(linked_user=request.user).first()
        if vendor is None:
            return Response({"detail": "No vendor profile linked."}, status=status.HTTP_404_NOT_FOUND)
        rows = vendor_quote_request_visible_to_vendor(VendorQuoteRequest.objects.all(), vendor)
        req_row = get_object_or_404(rows, pk=pk)
        if req_row.status not in ("SENT", "QUOTING", "PARTIALLY_QUOTED"):
            return Response(
                {"detail": "Quotes cannot be edited for this request in its current state."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        quote = VendorQuote.objects.filter(quote_request_id=req_row.id, vendor=vendor).first()
        if quote is None:
            return Response({"detail": "No quote assignment exists for your vendor."}, status=status.HTTP_404_NOT_FOUND)

        try:
            mark_vendor_quote_submitted(vendor_quote=quote, payload=dict(request.data), submitted_by=request.user)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        quote.refresh_from_db()
        return Response(VendorQuoteSerializer(quote).data, status=status.HTTP_200_OK)


class VendorSelfProductsView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsVendor]

    def get(self, request):
        vendor = Vendor.objects.filter(linked_user=request.user).first()
        if vendor is None:
            return Response({"count": 0, "results": []})
        rows = vendor.products.order_by("product_name", "id")
        return Response({"count": rows.count(), "results": VendorProductSerializer(rows, many=True).data})

    def post(self, request):
        vendor = Vendor.objects.filter(linked_user=request.user).first()
        if vendor is None:
            return Response({"detail": "No vendor profile linked."}, status=status.HTTP_404_NOT_FOUND)
        payload = dict(request.data)
        payload["vendor"] = vendor.id
        serializer = VendorProductSerializer(data=payload)
        serializer.is_valid(raise_exception=True)
        row = serializer.save()
        return Response(VendorProductSerializer(row).data, status=status.HTTP_201_CREATED)


class VendorSelfPurchaseOrdersView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsVendor]

    def get(self, request):
        vendor = Vendor.objects.filter(linked_user=request.user).first()
        if vendor is None:
            return Response({"count": 0, "results": []})
        payload = get_vendor_purchase_summary(vendor)
        return Response(
            {
                "count": payload["purchase_orders_count"],
                "results": payload["purchase_orders"],
                "purchase_bills": payload["purchase_bills"],
                "vendor_payments": payload["vendor_payments"],
                "summary": payload["summary"],
            }
        )


class VendorSelfPurchaseReturnsView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsVendor]

    def get(self, request):
        vendor = Vendor.objects.filter(linked_user=request.user).first()
        if vendor is None:
            return Response({"count": 0, "results": []})
        return Response(get_vendor_return_summary(vendor))


class AdminCustomerOpeningOutstandingView(APIView):
    """List and create customer opening outstanding balances (BillBook migration)."""
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        from decimal import Decimal
        from django.utils import timezone as tz
        from billing.services.outstanding_schedule_penalty_service import build_penalty_summary_for_target

        today = tz.localdate()
        qs = CustomerOpeningOutstanding.objects.select_related("migration_row", "migration_row__batch").all().order_by("-entry_date", "customer_name")
        settled = request.query_params.get("settled")
        if settled == "true":
            qs = qs.filter(is_settled=True)
        elif settled == "false":
            qs = qs.filter(is_settled=False)
        rows = []
        total = Decimal("0.00")
        for obj in qs:
            remaining = obj.balance_remaining
            if not obj.is_settled:
                total += remaining
            pen_summary = build_penalty_summary_for_target(
                source_type="LEGACY_RECEIVABLE",
                source_id=obj.id,
                target=obj,
                as_of_date=today,
            )
            eff_due = obj.outstanding_due_date or obj.entry_date
            overdue_days = max((today - eff_due).days, 0) if (not obj.is_settled and eff_due) else 0
            rows.append({
                "id": obj.id,
                "customer_id": obj.customer_id,
                "customer_url": f"/admin/customers/{obj.customer_id}" if obj.customer_id else None,
                "customer_name": obj.customer_name,
                "phone": obj.phone,
                "outstanding_amount": str(obj.outstanding_amount),
                "collected_amount": str(obj.collected_amount or Decimal("0.00")),
                "balance_remaining": str(remaining),
                "entry_date": obj.entry_date,
                "outstanding_due_date": obj.outstanding_due_date.isoformat() if obj.outstanding_due_date else None,
                "effective_due_date": eff_due.isoformat() if eff_due else None,
                "overdue_days": overdue_days,
                "collection_schedule_notes": obj.collection_schedule_notes or "",
                "penalty_enabled": bool(obj.penalty_enabled),
                "penalty_mode": obj.penalty_mode,
                "penalty_rate_or_amount": str(obj.penalty_rate_or_amount),
                "penalty_grace_days": int(obj.penalty_grace_days or 0),
                "penalty_notes": obj.penalty_notes or "",
                "penalty_summary": pen_summary,
                "notes": obj.notes,
                "is_settled": obj.is_settled,
                "settled_at": obj.settled_at,
                "admin_verified": obj.admin_verified,
                "admin_verified_at": obj.admin_verified_at,
                "admin_verification_notes": obj.admin_verification_notes,
                "created_at": obj.created_at,
                "migration_row_id": obj.migration_row_id,
                "migration_batch_id": obj.migration_row.batch_id if obj.migration_row else None,
                "migration_batch_number": obj.migration_row.batch.batch_number if obj.migration_row else None,
            })
        return Response({"count": len(rows), "total_outstanding": str(total), "results": rows})

    def post(self, request):
        from decimal import Decimal, InvalidOperation
        from django.utils import timezone as tz
        data = request.data
        customer_name = (data.get("customer_name") or "").strip()
        if not customer_name:
            return Response({"error": "customer_name is required."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            amount = Decimal(str(data.get("outstanding_amount") or "0"))
        except InvalidOperation:
            return Response({"error": "Invalid outstanding_amount."}, status=status.HTTP_400_BAD_REQUEST)
        if amount <= Decimal("0"):
            return Response({"error": "outstanding_amount must be positive."}, status=status.HTTP_400_BAD_REQUEST)
        entry_date_raw = data.get("entry_date")
        try:
            from datetime import date
            entry_date = date.fromisoformat(str(entry_date_raw)) if entry_date_raw else tz.now().date()
        except (ValueError, TypeError):
            entry_date = tz.now().date()
        from accounting.services.opening_balance_migration_service import create_customer_opening_outstanding
        try:
            obj = create_customer_opening_outstanding(
                customer_name=customer_name,
                phone=(data.get("phone") or "").strip(),
                amount=amount,
                entry_date=entry_date,
                notes=(data.get("notes") or "").strip(),
                actor=request.user,
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response({
            "id": obj.id,
            "customer_name": obj.customer_name,
            "phone": obj.phone,
            "outstanding_amount": str(obj.outstanding_amount),
            "entry_date": str(obj.entry_date),
            "notes": obj.notes,
            "journal_entry_id": obj._journal_entry.id,
            "journal_entry_no": obj._journal_entry.entry_no,
        }, status=status.HTTP_201_CREATED)


class AdminCustomerOpeningOutstandingDetailView(APIView):
    """Mark a customer opening outstanding as settled or delete it."""
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def patch(self, request, pk: int):
        obj = get_object_or_404(CustomerOpeningOutstanding, pk=pk)
        if "is_settled" in request.data:
            return Response(
                {"detail": "Opening receivables must be settled through a real customer collection and allocation workflow; this migration page cannot mark money as received."},
                status=status.HTTP_409_CONFLICT,
            )
        if "notes" in request.data:
            obj.notes = (request.data["notes"] or "").strip()
        if "admin_verified" in request.data:
            from django.utils import timezone as tz
            is_verified = bool(request.data["admin_verified"])
            if obj.admin_verified != is_verified:
                obj.admin_verified = is_verified
                obj.admin_verified_at = tz.now() if is_verified else None
                obj.admin_verified_by = request.user if is_verified else None
        if "admin_verification_notes" in request.data:
            obj.admin_verification_notes = (request.data["admin_verification_notes"] or "").strip()
        obj.save()

        schedule_keys = {
            "outstanding_due_date",
            "collection_schedule_notes",
            "penalty_enabled",
            "penalty_mode",
            "penalty_rate_or_amount",
            "penalty_grace_days",
            "penalty_notes",
        }
        if any(k in request.data for k in schedule_keys):
            from api.v1.serializers.billing import OutstandingSchedulePenaltySerializer
            from billing.services.outstanding_schedule_penalty_service import (
                update_outstanding_schedule_and_penalty_config,
            )

            sched_data = {k: request.data[k] for k in schedule_keys if k in request.data}
            sched_ser = OutstandingSchedulePenaltySerializer(data=sched_data)
            sched_ser.is_valid(raise_exception=True)
            update_outstanding_schedule_and_penalty_config(
                source_type="LEGACY_RECEIVABLE",
                source_id=obj.id,
                performed_by=request.user,
                **sched_ser.validated_data,
            )
            obj.refresh_from_db()

        from billing.services.outstanding_schedule_penalty_service import build_penalty_summary_for_target

        pen_summary = build_penalty_summary_for_target(
            source_type="LEGACY_RECEIVABLE",
            source_id=obj.id,
            target=obj,
        )
        return Response({
            "id": obj.id,
            "customer_id": obj.customer_id,
            "customer_url": f"/admin/customers/{obj.customer_id}" if obj.customer_id else None,
            "customer_name": obj.customer_name,
            "is_settled": obj.is_settled,
            "settled_at": obj.settled_at and obj.settled_at.isoformat(),
            "admin_verified": obj.admin_verified,
            "admin_verified_at": obj.admin_verified_at,
            "admin_verification_notes": obj.admin_verification_notes,
            "outstanding_due_date": obj.outstanding_due_date.isoformat() if obj.outstanding_due_date else None,
            "effective_due_date": (obj.outstanding_due_date or obj.entry_date).isoformat(),
            "collection_schedule_notes": obj.collection_schedule_notes or "",
            "penalty_enabled": bool(obj.penalty_enabled),
            "penalty_mode": obj.penalty_mode,
            "penalty_rate_or_amount": str(obj.penalty_rate_or_amount),
            "penalty_grace_days": int(obj.penalty_grace_days or 0),
            "penalty_notes": obj.penalty_notes or "",
            "penalty_summary": pen_summary,
        })

    def delete(self, request, pk: int):
        get_object_or_404(CustomerOpeningOutstanding, pk=pk)
        return Response(
            {"detail": "Posted opening balances cannot be deleted. Create an audited correction/reversal instead."},
            status=status.HTTP_409_CONFLICT,
        )


class AdminCustomerOutstandingSyncView(APIView):
    """POST /admin/opening-balances/customers/sync/ — re-link orphaned outstanding records to CRM customers."""
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        from accounting.services.opening_balance_migration_service import sync_outstanding_customer_links
        result = sync_outstanding_customer_links()
        return Response(result)


class AdminVendorOpeningBalanceListView(APIView):
    """GET /admin/opening-balances/vendors/ — all vendors with their current opening balance in one query."""
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        from decimal import Decimal
        from django.db.models import Sum, Q
        vendors = Vendor.objects.filter(is_active=True).order_by("name", "id")
        # Aggregate opening-balance ledger entries per vendor in one DB query
        ob_agg = (
            VendorLedgerEntry.objects
            .filter(entry_type="OPENING_BALANCE")
            .values("vendor_id")
            .annotate(net=Sum("debit") - Sum("credit"))
        )
        ob_map: dict[int, Decimal] = {row["vendor_id"]: row["net"] or Decimal("0.00") for row in ob_agg}
        results = [
            {
                "id": v.id,
                "name": v.name,
                "phone": v.phone or "",
                "opening_balance": str(ob_map.get(v.id, Decimal("0.00"))),
            }
            for v in vendors
        ]
        return Response({"count": len(results), "results": results})
