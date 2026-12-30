from django.db.models import Q, Subquery
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from accounting.models import Vendor
from accounts.capabilities import require_capability
from branch_control.services.branch_service import resolve_request_branch_id
from inventory.services.dashboard_service import (
    build_inventory_dashboard,
    build_critical_shortages,
    build_movement_velocity,
)
from inventory.services.bulk_operations_service import (
    bulk_update_items,
    export_items_csv,
    import_items_csv,
)
from inventory.models import (
    GoodsReceipt,
    InventoryItem,
    InventoryLot,
    PurchaseBill,
    PurchaseOrder,
    PurchaseRequest,
    StockAdjustment,
    StockLedger,
    StockLocation,
    StockTransfer,
    VendorBill,
    VendorContact,
    VendorAgreement,
    VendorPayment,
)
from inventory.services.stock_movement_service import transfer_stock_between_locations
from inventory.services.audit_service import log_inventory_event
from inventory.services.procurement_service import (
    approve_purchase_request,
    cancel_purchase_order,
    convert_purchase_request_to_po,
    post_goods_receipt,
    post_vendor_bill,
    post_vendor_payment,
)
from inventory.services.opening_stock_import_service import (
    post_opening_stock_import,
    preview_opening_stock_import,
)
from inventory.services.stock_location_service import build_stock_locations
from inventory.services.stock_service import (
    approve_stock_adjustment,
    build_stock_adjustments,
    build_stock_ledger,
    build_stock_summary,
    compute_adjustment_posting_readiness,
    post_stock_adjustment,
    set_stock_adjustment_line_unit_costs,
    UNIT_COST_REQUIRED_BEFORE_POSTING_MSG,
    UNIT_COST_REQUIRED_CODE,
)
from inventory.services.stock_reservation_list_service import build_stock_reservations_list
from inventory.services.purchase_needs_list_service import build_purchase_needs_list
from inventory.services.lot_tracking_list_service import (
    build_lot_tracking_list,
    export_lots_csv,
    verify_stock_qr_code,
)
from inventory.services.stock_on_hand_service import (
    build_returnable_rent_lease_stock,
    build_stock_on_hand_summary,
    export_stock_on_hand_csv,
    get_critical_shortages,
    get_stock_on_hand_items,
    get_stock_on_hand_facets,
    get_stock_item_calculation_details,
)
from inventory.services.stock_ledger_service import build_stock_ledger_list, export_ledger_csv
from billing.services.reversal_service import _location_quantity
from subscriptions.models import AuditLog
from inventory.services.valuation_service import build_inventory_valuation
from api.v1.permissions import IsAdmin
from api.v1.pagination import AdminInventoryPagination, HydratedListMixin
from products_pim.serializers import (
    operational_product_prefetch_paths,
    resolve_operational_product_attributes,
    resolve_operational_product_display_name,
    resolve_operational_product_image_url,
)
from api.v1.serializers.inventory import (
    EmptyInventoryActionSerializer,
    InventoryItemSerializer,
    InventoryLotSerializer,
    OpeningStockImportPostSerializer,
    OpeningStockImportPreviewSerializer,
    PurchaseBillSerializer,
    PurchaseOrderSerializer,
    PurchaseRequestSerializer,
    StockLocationSerializer,
    StockAdjustmentSerializer,
    StockLedgerSerializer,
    GoodsReceiptSerializer,
    VendorBillSerializer,
    VendorContactSerializer,
    VendorAgreementSerializer,
    VendorLiteSerializer,
    VendorPaymentSerializer,
    hydrate_inventory_item_caches,
    hydrate_purchase_bill_caches,
    hydrate_vendor_bill_caches,
)


class AdminInventoryModelViewSet(viewsets.ModelViewSet):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]
    pagination_class = AdminInventoryPagination
    http_method_names = ["get", "post", "patch", "head", "options"]


def _parse_bool_query(value):
    if value is None:
        return None
    normalized = str(value).strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    return None


class InventoryItemViewSet(HydratedListMixin, AdminInventoryModelViewSet):
    list_hydrator = staticmethod(hydrate_inventory_item_caches)
    queryset = (
        InventoryItem.objects.select_related(
            "product",
            "product__pim_variant",
            "product__pim_variant__product",
            "default_stock_location",
            "variant_group",
        )
        .prefetch_related(*operational_product_prefetch_paths("product"))
        .all()
    )
    serializer_class = InventoryItemSerializer
    search_fields = ["product__product_code", "product__name", "sku"]
    ordering_fields = ["product__name", "sku", "standard_unit_cost", "purchase_unit_cost", "reorder_level_qty", "created_at"]
    ordering = ["product__name", "id"]

    def get_queryset(self):
        queryset = super().get_queryset()
        is_active = _parse_bool_query(self.request.query_params.get("is_active"))
        stock_tracking_enabled = _parse_bool_query(
            self.request.query_params.get("stock_tracking_enabled")
        )
        lot_tracking_enabled = _parse_bool_query(
            self.request.query_params.get("lot_tracking_enabled")
        )
        expiry_tracking_enabled = _parse_bool_query(
            self.request.query_params.get("expiry_tracking_enabled")
        )
        manufacturing_cost_enabled = _parse_bool_query(
            self.request.query_params.get("manufacturing_cost_enabled")
        )
        stock_item_type = (self.request.query_params.get("stock_item_type") or "").strip().upper()
        barcode_or_qr = (self.request.query_params.get("code") or "").strip()
        search = (self.request.query_params.get("search") or self.request.query_params.get("q") or "").strip()
        category = (self.request.query_params.get("category") or "").strip()

        if is_active is not None:
            queryset = queryset.filter(is_active=is_active)
        if stock_tracking_enabled is not None:
            queryset = queryset.filter(stock_tracking_enabled=stock_tracking_enabled)
        if lot_tracking_enabled is not None:
            queryset = queryset.filter(lot_tracking_enabled=lot_tracking_enabled)
        if expiry_tracking_enabled is not None:
            queryset = queryset.filter(expiry_tracking_enabled=expiry_tracking_enabled)
        if manufacturing_cost_enabled is not None:
            queryset = queryset.filter(manufacturing_cost_enabled=manufacturing_cost_enabled)
        if stock_item_type:
            queryset = queryset.filter(stock_item_type=stock_item_type)
        if barcode_or_qr:
            queryset = queryset.filter(Q(barcode__iexact=barcode_or_qr) | Q(qr_code__iexact=barcode_or_qr))
        if category:
            queryset = queryset.filter(Q(product__category__icontains=category) | Q(product__subcategory__icontains=category))
        if search:
            try:
                from products_pim.models import PimProduct, ProductVariant
                from products_pim.services.sync_service import PIMSyncService
                from products_core.models import Product as CoreProduct
                from inventory.services.inventory_profile_service import prepare_inventory_profile_for_product

                # If any CoreProduct matches search and has no inventory profile, prepare it
                for cp in CoreProduct.objects.filter(
                    Q(product_code__iexact=search) | Q(sku__iexact=search) | Q(product_code__icontains=search),
                    inventory_profile__isnull=True
                )[:5]:
                    prepare_inventory_profile_for_product(product_id=cp.id, stock_tracking_enabled=True)

                # If any PimProduct matches search and has no inventory profile, sync it
                for pim in PimProduct.objects.filter(
                    Q(code__iexact=search) | Q(name__icontains=search) | Q(code__icontains=search)
                )[:5]:
                    if not pim.source_product or not hasattr(pim.source_product, "inventory_profile") or not pim.source_product.inventory_profile:
                        PIMSyncService.sync_pim_product_to_operational_product(pim)

                # If any ProductVariant matches search and has no inventory profile, sync it
                for var in ProductVariant.objects.filter(
                    Q(sku__iexact=search) | Q(sku__icontains=search)
                )[:5]:
                    if not var.operational_product or not hasattr(var.operational_product, "inventory_profile") or not var.operational_product.inventory_profile:
                        PIMSyncService.sync_variant_to_operational_product(var)
            except Exception as e:
                import logging
                logging.getLogger(__name__).warning("Auto-sync inventory profile on search failed: %s", e)

            terms = [t for t in search.split() if t]
            for term in terms:
                queryset = queryset.filter(
                    Q(product__name__icontains=term)
                    | Q(product__product_code__icontains=term)
                    | Q(sku__icontains=term)
                    | Q(barcode__icontains=term)
                    | Q(product__brand__icontains=term)
                    | Q(product__category__icontains=term)
                    | Q(product__subcategory__icontains=term)
                    | Q(product__base_specs__icontains=term)
                    | Q(product__pim_variant__variant_name__icontains=term)
                    | Q(product__pim_variant__attribute_values__value_text__icontains=term)
                    | Q(product__pim__attributes__value_text__icontains=term)
                )
            queryset = queryset.distinct()

        return queryset

    @action(detail=False, methods=["get"], url_path="metrics")
    def metrics(self, request):
        from decimal import Decimal
        from inventory.models import SOFT_HOLD_MOVEMENT_TYPES, FinishedGoodAccessoryLink
        from django.db.models import Case, When, Sum, Value, F, DecimalField
        from django.db.models.functions import Coalesce

        qs = self.get_queryset()
        total_items = qs.count()
        branch_id = resolve_request_branch_id(request)

        soft_holds = list(SOFT_HOLD_MOVEMENT_TYPES)
        ledger_filter = ~Q(stock_ledger__movement_type__in=soft_holds)
        if branch_id:
            ledger_filter &= Q(stock_ledger__stock_location__branch_id=branch_id)
            opening_expr = Case(
                When(
                    default_stock_location__branch_id=branch_id,
                    then=Coalesce(F("opening_stock_qty"), Value(Decimal("0.000")), output_field=DecimalField()),
                ),
                default=Value(Decimal("0.000")),
                output_field=DecimalField(),
            )
        else:
            opening_expr = Coalesce(F("opening_stock_qty"), Value(Decimal("0.000")), output_field=DecimalField())

        annotated = qs.annotate(
            _in=Coalesce(Sum("stock_ledger__quantity_in", filter=ledger_filter), Value(Decimal("0.000")), output_field=DecimalField()),
            _out=Coalesce(Sum("stock_ledger__quantity_out", filter=ledger_filter), Value(Decimal("0.000")), output_field=DecimalField()),
        ).annotate(
            calc_stock=opening_expr + F("_in") - F("_out")
        )

        in_stock_count = 0
        low_stock_count = 0
        out_of_stock_count = 0
        total_valuation = Decimal("0.00")
        total_in_hand_qty = Decimal("0.000")

        for item in annotated:
            stk = item.calc_stock or Decimal("0.000")
            threshold = item.reorder_level_qty or Decimal("0.000")
            unit_cost = item.purchase_unit_cost or item.standard_unit_cost or Decimal("0.00")
            if item.manufacturing_cost_enabled:
                mfg_cost = (item.manufacturing_raw_material_cost or Decimal("0.00")) + (item.manufacturing_labour_cost or Decimal("0.00")) + (item.manufacturing_overhead_cost or Decimal("0.00"))
                if mfg_cost > Decimal("0.00"):
                    unit_cost = mfg_cost

            if stk <= Decimal("0.000"):
                out_of_stock_count += 1
            elif threshold > Decimal("0.000") and stk <= threshold:
                low_stock_count += 1
                in_stock_count += 1
                total_in_hand_qty += stk
                total_valuation += stk * unit_cost
            else:
                in_stock_count += 1
                total_in_hand_qty += stk
                total_valuation += stk * unit_cost

        fg_count = qs.filter(stock_item_type="FINISHED_GOOD").count()
        rm_count = qs.filter(stock_item_type="RAW_MATERIAL").count()
        acc_count = qs.filter(stock_item_type="ACCESSORY").count()

        free_acc_links = FinishedGoodAccessoryLink.objects.filter(finished_good__in=qs, charge_mode="FREE").count()
        chargeable_acc_links = FinishedGoodAccessoryLink.objects.filter(finished_good__in=qs, charge_mode="CHARGEABLE").count()

        return Response({
            "total_items": total_items,
            "in_stock_count": in_stock_count,
            "low_stock_count": low_stock_count,
            "out_of_stock_count": out_of_stock_count,
            "total_in_hand_qty": f"{total_in_hand_qty:.3f}",
            "total_valuation": f"{total_valuation:.2f}",
            "finished_goods_count": fg_count,
            "raw_materials_count": rm_count,
            "accessories_count": acc_count,
            "free_accessory_links_count": free_acc_links,
            "chargeable_accessory_links_count": chargeable_acc_links,
        })

    def perform_create(self, serializer):
        item = serializer.save()
        log_inventory_event(
            action_type=AuditLog.ActionType.INVENTORY_ITEM_CREATED,
            instance=item,
            performed_by=self.request.user,
            event="INVENTORY_ITEM_CREATED",
            metadata={
                "inventory_item_id": item.id,
                "product_id": item.product_id,
                "stock_item_type": item.stock_item_type,
            },
        )

    def perform_update(self, serializer):
        changed_fields = sorted(serializer.validated_data.keys())
        item = serializer.save()
        log_inventory_event(
            action_type=AuditLog.ActionType.INVENTORY_ITEM_UPDATED,
            instance=item,
            performed_by=self.request.user,
            event="INVENTORY_ITEM_UPDATED",
            metadata={
                "inventory_item_id": item.id,
                "product_id": item.product_id,
                "changed_fields": changed_fields,
            },
        )


class InventoryLotViewSet(AdminInventoryModelViewSet):
    queryset = (
        InventoryLot.objects.select_related(
            "inventory_item",
            "inventory_item__product",
            "stock_location",
            "vendor",
            "created_by",
        )
        .all()
    )
    serializer_class = InventoryLotSerializer
    search_fields = ["lot_code", "barcode", "qr_code", "inventory_item__sku", "inventory_item__product__name", "vendor__name"]
    ordering_fields = ["expiry_date", "received_date", "created_at", "lot_code", "quantity_on_hand"]
    ordering = ["received_date", "lot_code", "id"]

    def get_queryset(self):
        queryset = super().get_queryset()
        item_id = self.request.query_params.get("inventory_item")
        product_id = self.request.query_params.get("product")
        vendor_id = self.request.query_params.get("vendor")
        source_type = (self.request.query_params.get("source_type") or "").strip().upper()
        item_type = (self.request.query_params.get("item_type") or "").strip().upper()
        status_value = (self.request.query_params.get("status") or "").strip().upper()
        available_only = _parse_bool_query(self.request.query_params.get("available_only"))
        expiring = _parse_bool_query(self.request.query_params.get("expiring"))
        if item_id:
            queryset = queryset.filter(inventory_item_id=item_id)
        if product_id:
            queryset = queryset.filter(inventory_item__product_id=product_id)
        if vendor_id:
            queryset = queryset.filter(vendor_id=vendor_id)
        if source_type:
            queryset = queryset.filter(source_type=source_type)
        if item_type:
            queryset = queryset.filter(inventory_item__stock_item_type=item_type)
        if status_value:
            queryset = queryset.filter(status=status_value)
        if available_only is True:
            queryset = queryset.filter(status="ACTIVE", quantity_on_hand__gt=0)
        if expiring is True:
            from datetime import timedelta
            from django.utils import timezone

            today = timezone.localdate()
            queryset = queryset.filter(expiry_date__isnull=False, expiry_date__lte=today + timedelta(days=30))
        return queryset

    def list(self, request, *args, **kwargs):
        response = super().list(request, *args, **kwargs)
        
        # Calculate summary KPIs over the entire base queryset
        from django.utils import timezone
        from datetime import timedelta
        today = timezone.localdate()
        
        base_qs = InventoryLot.objects.all()
        active_lots = base_qs.filter(status="ACTIVE").count()
        quarantined = base_qs.filter(status="QUARANTINED").count()
        expiring = base_qs.filter(
            status="ACTIVE", 
            expiry_date__isnull=False, 
            expiry_date__lte=today + timedelta(days=30)
        ).count()
        
        if isinstance(response.data, dict):
            response.data['summary'] = {
                "active_lots": active_lots,
                "quarantined_lots": quarantined,
                "expiring_lots": expiring,
            }
        return response

    def perform_create(self, serializer):
        lot = serializer.save(created_by=self.request.user)
        log_inventory_event(
            action_type=AuditLog.ActionType.INVENTORY_ITEM_UPDATED,
            instance=lot.inventory_item,
            performed_by=self.request.user,
            event="INVENTORY_LOT_CREATED",
            metadata={
                "inventory_lot_id": lot.id,
                "inventory_item_id": lot.inventory_item_id,
                "lot_code": lot.lot_code,
                "expiry_date": lot.expiry_date.isoformat() if lot.expiry_date else None,
            },
        )

    def perform_update(self, serializer):
        changed_fields = sorted(serializer.validated_data.keys())
        lot = serializer.save()
        log_inventory_event(
            action_type=AuditLog.ActionType.INVENTORY_ITEM_UPDATED,
            instance=lot.inventory_item,
            performed_by=self.request.user,
            event="INVENTORY_LOT_UPDATED",
            metadata={
                "inventory_lot_id": lot.id,
                "inventory_item_id": lot.inventory_item_id,
                "changed_fields": changed_fields,
            },
        )

    @action(detail=False, methods=["get"], url_path="verify-qr")
    def verify_qr(self, request):
        """Scan/verify any Lot QR, lot code, barcode, SKU, or product code across Finished Goods, Raw Materials, and Accessories."""
        code = (request.query_params.get("code") or request.query_params.get("q") or "").strip()
        if not code:
            return Response({"detail": "Provide a QR code, lot code, barcode, or SKU in ?code=..."}, status=status.HTTP_400_BAD_REQUEST)
        result = verify_stock_qr_code(code)
        if result is None:
            return Response({"detail": f"No stock lot or item matched '{code}'."}, status=status.HTTP_404_NOT_FOUND)
        return Response(result, status=status.HTTP_200_OK)


class StockAdjustmentViewSet(AdminInventoryModelViewSet):
    queryset = (
        StockAdjustment.objects.select_related("stock_location", "created_by", "approved_by", "posted_by")
        .prefetch_related("lines", "lines__inventory_item", "lines__inventory_item__product")
        .all()
    )
    serializer_class = StockAdjustmentSerializer
    search_fields = ["adjustment_no", "reason"]
    ordering_fields = ["adjustment_date", "created_at", "adjustment_no"]
    ordering = ["-adjustment_date", "-created_at", "-id"]

    def list(self, request, *args, **kwargs):
        # Parse pagination params
        try:
            page = int(request.query_params.get("page", 1))
            page_size = int(request.query_params.get("page_size", 50))
            page = max(1, page)
            page_size = min(page_size, 500)  # Cap at 500
        except (ValueError, TypeError):
            page = 1
            page_size = 50

        payload = build_stock_adjustments(
            status=request.query_params.get("status"),
            search=request.query_params.get("search") or request.query_params.get("q"),
            page=page,
            page_size=page_size,
        )
        return Response(payload)

    def get_queryset(self):
        queryset = super().get_queryset()
        status_filter = (self.request.query_params.get("status") or "").strip().upper()
        branch_id = resolve_request_branch_id(self.request)
        if status_filter:
            queryset = queryset.filter(status=status_filter)
        if branch_id:
            queryset = queryset.filter(stock_location__branch_id=branch_id)
        return queryset

    def get_serializer_class(self):
        if self.action in {"approve", "post_adjustment"}:
            return EmptyInventoryActionSerializer
        return super().get_serializer_class()

    def perform_create(self, serializer):
        adjustment = serializer.save(created_by=self.request.user)
        log_inventory_event(
            action_type=AuditLog.ActionType.STOCK_ADJUSTMENT_CREATED,
            instance=adjustment,
            performed_by=self.request.user,
            event="STOCK_ADJUSTMENT_CREATED",
            metadata={
                "stock_adjustment_id": adjustment.id,
                "adjustment_no": adjustment.adjustment_no,
                "line_count": adjustment.lines.count(),
                "reason": adjustment.reason,
                "stock_location_id": adjustment.stock_location_id,
            },
        )

    def perform_update(self, serializer):
        changed_fields = sorted(serializer.validated_data.keys())
        adjustment = serializer.save()
        log_inventory_event(
            action_type=AuditLog.ActionType.STOCK_ADJUSTMENT_UPDATED,
            instance=adjustment,
            performed_by=self.request.user,
            event="STOCK_ADJUSTMENT_UPDATED",
            metadata={
                "stock_adjustment_id": adjustment.id,
                "adjustment_no": adjustment.adjustment_no,
                "changed_fields": changed_fields,
                "line_count": adjustment.lines.count(),
            },
        )

    @action(detail=True, methods=["post"], url_path="approve")
    @require_capability("inventory.adjust")
    def approve(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            adjustment, updated = approve_stock_adjustment(
                stock_adjustment_id=int(pk),
                approved_by=request.user,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = StockAdjustmentSerializer(adjustment, context=self.get_serializer_context())
        return Response({"updated": updated, "stock_adjustment": payload.data})

    @action(detail=True, methods=["post"], url_path="post")
    @require_capability("inventory.adjust")
    def post_adjustment(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            adjustment, updated = post_stock_adjustment(
                stock_adjustment_id=int(pk),
                posted_by=request.user,
            )
        except ValueError as exc:
            # Missing-cost posting blocks are a controlled, structured 400 with a
            # stable code + per-line errors — never a 500, never a list failure.
            if str(exc) == UNIT_COST_REQUIRED_BEFORE_POSTING_MSG:
                blocked = StockAdjustment.objects.filter(pk=int(pk)).first()
                line_errors = (
                    compute_adjustment_posting_readiness(blocked)["line_errors"]
                    if blocked is not None
                    else []
                )
                return Response(
                    {
                        "detail": UNIT_COST_REQUIRED_BEFORE_POSTING_MSG,
                        "code": UNIT_COST_REQUIRED_CODE,
                        "line_errors": line_errors,
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
            raise ValidationError({"detail": str(exc)}) from exc
        payload = StockAdjustmentSerializer(adjustment, context=self.get_serializer_context())
        return Response({"updated": updated, "stock_adjustment": payload.data})

    @action(detail=True, methods=["post"], url_path="set-line-costs")
    @require_capability("inventory.adjust")
    def set_line_costs(self, request, pk=None):
        """Set/clear line unit costs before posting (DRAFT/APPROVED only).

        Body: {"unit_costs": {"<line_id>": "<unit_cost>" | null, ...}}.
        Only ``unit_cost_snapshot`` is touched; quantities, journals, and posted
        ledger rows are never altered.
        """
        unit_costs = request.data.get("unit_costs") or {}
        if not isinstance(unit_costs, dict):
            raise ValidationError({"detail": "unit_costs must be an object mapping line id to unit cost."})
        try:
            adjustment, updated = set_stock_adjustment_line_unit_costs(
                stock_adjustment_id=int(pk),
                unit_costs=unit_costs,
                performed_by=request.user,
            )
        except StockAdjustment.DoesNotExist:
            return Response({"detail": "Stock adjustment not found."}, status=status.HTTP_404_NOT_FOUND)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = StockAdjustmentSerializer(adjustment, context=self.get_serializer_context())
        return Response({"updated": updated, "stock_adjustment": payload.data})


class PurchaseBillViewSet(HydratedListMixin, AdminInventoryModelViewSet):
    list_hydrator = staticmethod(hydrate_purchase_bill_caches)
    queryset = PurchaseBill.objects.select_related(
        "vendor",
        "branch",
        "finance_account",
        "posted_journal_entry",
        "stock_location",
    ).prefetch_related(
        "lines",
        "lines__inventory_item",
        "lines__inventory_item__product",
        "lines__inventory_item__product__pim_variant",
        "lines__inventory_item__product__pim_variant__product",
        *operational_product_prefetch_paths("lines__inventory_item__product"),
    ).all()
    serializer_class = PurchaseBillSerializer
    search_fields = ["bill_no", "vendor__name"]
    ordering_fields = ["bill_date", "created_at", "bill_no"]
    ordering = ["-bill_date", "-created_at", "-id"]

    def get_queryset(self):
        queryset = super().get_queryset()
        status_value = (self.request.query_params.get("status") or "").strip().upper()
        vendor_id = self.request.query_params.get("vendor")
        branch_id = resolve_request_branch_id(self.request)
        if status_value:
            queryset = queryset.filter(status=status_value)
        if vendor_id:
            queryset = queryset.filter(vendor_id=vendor_id)
        if branch_id:
            queryset = queryset.filter(branch_id=branch_id)
        return queryset


class VendorContactViewSet(AdminInventoryModelViewSet):
    queryset = VendorContact.objects.select_related("vendor").all()
    serializer_class = VendorContactSerializer
    search_fields = ["name", "vendor__name", "phone", "email"]
    ordering_fields = ["vendor__name", "name", "created_at"]
    ordering = ["vendor__name", "-is_primary", "name", "id"]

    def perform_create(self, serializer):
        contact = serializer.save()
        log_inventory_event(
            action_type=AuditLog.ActionType.VENDOR_CONTACT_CREATED,
            instance=contact,
            performed_by=self.request.user,
            event="VENDOR_CONTACT_CREATED",
            metadata={"vendor_contact_id": contact.id, "vendor_id": contact.vendor_id},
        )


class VendorAgreementViewSet(AdminInventoryModelViewSet):
    queryset = VendorAgreement.objects.select_related("vendor").all()
    serializer_class = VendorAgreementSerializer
    search_fields = ["agreement_no", "vendor__name", "payment_terms"]
    ordering_fields = ["effective_from", "created_at", "agreement_no"]
    ordering = ["-effective_from", "-created_at", "-id"]


class VendorViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]
    queryset = Vendor.objects.all()
    serializer_class = VendorLiteSerializer

    def list(self, request, *args, **kwargs):
        queryset = Vendor.objects.order_by("name", "id").values(
            "id",
            "name",
            "phone",
            "email",
            "gstin",
            "state_code",
            "state_name",
            "is_active",
        )
        page = self.paginate_queryset(queryset)
        if page is not None:
            return self.get_paginated_response(list(page))
        return Response({"count": queryset.count(), "results": list(queryset)})


class PurchaseOrderViewSet(AdminInventoryModelViewSet):
    queryset = PurchaseOrder.objects.select_related("vendor", "stock_location", "branch").prefetch_related(
        "lines", "lines__inventory_item", "lines__inventory_item__product"
    )
    serializer_class = PurchaseOrderSerializer
    search_fields = ["po_no", "vendor__name"]
    ordering_fields = ["po_date", "created_at", "po_no"]
    ordering = ["-po_date", "-created_at", "-id"]

    def get_queryset(self):
        queryset = super().get_queryset()
        branch_id = resolve_request_branch_id(self.request)
        if branch_id:
            queryset = queryset.filter(Q(branch_id=branch_id) | Q(stock_location__branch_id=branch_id))
        return queryset

    def perform_create(self, serializer):
        po = serializer.save()
        log_inventory_event(
            action_type=AuditLog.ActionType.PURCHASE_ORDER_CREATED,
            instance=po,
            performed_by=self.request.user,
            event="PURCHASE_ORDER_CREATED",
            metadata={"purchase_order_id": po.id, "po_no": po.po_no},
        )

    def perform_update(self, serializer):
        po = serializer.save()
        log_inventory_event(
            action_type=AuditLog.ActionType.PURCHASE_ORDER_UPDATED,
            instance=po,
            performed_by=self.request.user,
            event="PURCHASE_ORDER_UPDATED",
            metadata={"purchase_order_id": po.id, "po_no": po.po_no},
        )

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel(self, request, pk=None):
        try:
            purchase_order, updated = cancel_purchase_order(
                purchase_order_id=int(pk),
                performed_by=request.user,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = PurchaseOrderSerializer(purchase_order, context=self.get_serializer_context())
        return Response({"updated": updated, "purchase_order": payload.data})


class PurchaseRequestViewSet(AdminInventoryModelViewSet):
    queryset = PurchaseRequest.objects.select_related("vendor", "stock_location", "branch", "requested_by").prefetch_related(
        "lines", "lines__inventory_item", "lines__inventory_item__product"
    )
    serializer_class = PurchaseRequestSerializer
    search_fields = ["request_no", "vendor__name"]
    ordering_fields = ["request_date", "created_at", "request_no"]
    ordering = ["-request_date", "-created_at", "-id"]

    def get_queryset(self):
        queryset = super().get_queryset()
        branch_id = resolve_request_branch_id(self.request)
        if branch_id:
            queryset = queryset.filter(Q(branch_id=branch_id) | Q(stock_location__branch_id=branch_id))
        return queryset

    @action(detail=True, methods=["post"], url_path="approve")
    def approve(self, request, pk=None):
        try:
            pr, updated = approve_purchase_request(purchase_request_id=int(pk), performed_by=request.user)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = PurchaseRequestSerializer(pr, context=self.get_serializer_context())
        return Response({"updated": updated, "purchase_request": payload.data})

    @action(detail=True, methods=["post"], url_path="convert-to-po")
    def convert_to_po(self, request, pk=None):
        po_date = request.data.get("po_date") or None
        expected_date = request.data.get("expected_date") or None
        try:
            po, pr = convert_purchase_request_to_po(
                purchase_request_id=int(pk),
                performed_by=request.user,
                po_date=po_date,
                expected_date=expected_date,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        from api.v1.serializers.inventory import PurchaseOrderSerializer as POSerializer
        po_payload = POSerializer(po, context=self.get_serializer_context())
        pr_payload = PurchaseRequestSerializer(pr, context=self.get_serializer_context())
        return Response({"purchase_order": po_payload.data, "purchase_request": pr_payload.data})


class GoodsReceiptViewSet(AdminInventoryModelViewSet):
    queryset = GoodsReceipt.objects.select_related("purchase_order", "purchase_order__vendor", "stock_location", "branch").prefetch_related(
        "lines", "lines__inventory_item", "lines__inventory_item__product"
    )
    serializer_class = GoodsReceiptSerializer
    search_fields = ["receipt_no", "purchase_order__po_no", "purchase_order__vendor__name"]
    ordering_fields = ["receipt_date", "created_at", "receipt_no"]
    ordering = ["-receipt_date", "-created_at", "-id"]

    def get_queryset(self):
        queryset = super().get_queryset()
        branch_id = resolve_request_branch_id(self.request)
        if branch_id:
            queryset = queryset.filter(Q(branch_id=branch_id) | Q(stock_location__branch_id=branch_id))
        return queryset

    def perform_create(self, serializer):
        receipt = serializer.save()
        log_inventory_event(
            action_type=AuditLog.ActionType.GOODS_RECEIPT_CREATED,
            instance=receipt,
            performed_by=self.request.user,
            event="GOODS_RECEIPT_CREATED",
            metadata={"goods_receipt_id": receipt.id, "receipt_no": receipt.receipt_no},
        )

    @action(detail=True, methods=["post"], url_path="post")
    def post_receipt(self, request, pk=None):
        try:
            receipt, updated = post_goods_receipt(goods_receipt_id=int(pk), posted_by=request.user)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = GoodsReceiptSerializer(receipt, context=self.get_serializer_context())
        return Response({"updated": updated, "goods_receipt": payload.data})


class VendorBillViewSet(HydratedListMixin, AdminInventoryModelViewSet):
    list_hydrator = staticmethod(hydrate_vendor_bill_caches)
    queryset = VendorBill.objects.select_related(
        "vendor", "purchase_order", "goods_receipt", "finance_account", "posted_journal_entry"
    ).prefetch_related("lines", "lines__inventory_item", "lines__inventory_item__product")
    serializer_class = VendorBillSerializer
    search_fields = ["bill_no", "vendor__name"]
    ordering_fields = ["bill_date", "created_at", "bill_no"]
    ordering = ["-bill_date", "-created_at", "-id"]

    def perform_create(self, serializer):
        bill = serializer.save()
        log_inventory_event(
            action_type=AuditLog.ActionType.VENDOR_BILL_CREATED,
            instance=bill,
            performed_by=self.request.user,
            event="VENDOR_BILL_CREATED",
            metadata={"vendor_bill_id": bill.id, "bill_no": bill.bill_no},
        )

    @action(detail=True, methods=["post"], url_path="post")
    def post_bill(self, request, pk=None):
        try:
            bill, updated = post_vendor_bill(vendor_bill_id=int(pk), posted_by=request.user)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = VendorBillSerializer(bill, context=self.get_serializer_context())
        return Response({"updated": updated, "vendor_bill": payload.data})


class VendorPaymentViewSet(AdminInventoryModelViewSet):
    queryset = VendorPayment.objects.select_related(
        "vendor", "vendor_bill", "finance_account", "posted_journal_entry"
    ).all()
    serializer_class = VendorPaymentSerializer
    search_fields = ["payment_no", "vendor__name", "reference_no"]
    ordering_fields = ["payment_date", "created_at", "payment_no"]
    ordering = ["-payment_date", "-created_at", "-id"]

    def perform_create(self, serializer):
        payment = serializer.save()
        log_inventory_event(
            action_type=AuditLog.ActionType.VENDOR_PAYMENT_CREATED,
            instance=payment,
            performed_by=self.request.user,
            event="VENDOR_PAYMENT_CREATED",
            metadata={"vendor_payment_id": payment.id, "payment_no": payment.payment_no},
        )

    @action(detail=True, methods=["post"], url_path="post")
    def post_payment(self, request, pk=None):
        try:
            payment, updated = post_vendor_payment(vendor_payment_id=int(pk), posted_by=request.user)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = VendorPaymentSerializer(payment, context=self.get_serializer_context())
        return Response({"updated": updated, "vendor_payment": payload.data})


class StockLocationViewSet(AdminInventoryModelViewSet):
    queryset = StockLocation.objects.all()
    serializer_class = StockLocationSerializer
    search_fields = ["code", "name"]
    ordering_fields = ["name", "code", "created_at"]
    ordering = ["name", "id"]

    def get_queryset(self):
        queryset = super().get_queryset()
        is_active = _parse_bool_query(self.request.query_params.get("is_active"))
        location_type = (self.request.query_params.get("location_type") or "").strip().upper()
        branch_id = resolve_request_branch_id(self.request)
        if is_active is not None:
            queryset = queryset.filter(is_active=is_active)
        if location_type:
            queryset = queryset.filter(location_type=location_type)
        if branch_id:
            queryset = queryset.filter(branch_id=branch_id)
        return queryset

    def list(self, request, *args, **kwargs):
        # Parse pagination params
        try:
            page = int(request.query_params.get("page", 1))
            page_size = int(request.query_params.get("page_size", 50))
            page = max(1, page)
            page_size = min(page_size, 500)  # Cap at 500
        except (ValueError, TypeError):
            page = 1
            page_size = 50

        # Parse filters
        is_active = _parse_bool_query(request.query_params.get("is_active"))
        location_type = request.query_params.get("location_type")
        branch_id = resolve_request_branch_id(request)
        search = request.query_params.get("search") or request.query_params.get("q")

        payload = build_stock_locations(
            is_active=is_active,
            location_type=location_type,
            branch_id=branch_id,
            search=search,
            page=page,
            page_size=page_size,
        )
        return Response(payload)

    def perform_create(self, serializer):
        location = serializer.save()
        log_inventory_event(
            action_type=AuditLog.ActionType.STOCK_LOCATION_CREATED,
            instance=location,
            performed_by=self.request.user,
            event="STOCK_LOCATION_CREATED",
            metadata={
                "stock_location_id": location.id,
                "code": location.code,
                "location_type": location.location_type,
            },
        )

    def perform_update(self, serializer):
        changed_fields = sorted(serializer.validated_data.keys())
        location = serializer.save()
        log_inventory_event(
            action_type=AuditLog.ActionType.STOCK_LOCATION_UPDATED,
            instance=location,
            performed_by=self.request.user,
            event="STOCK_LOCATION_UPDATED",
            metadata={
                "stock_location_id": location.id,
                "code": location.code,
                "changed_fields": changed_fields,
            },
        )


class StockLedgerViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]
    serializer_class = StockLedgerSerializer
    queryset = StockLedger.objects.select_related("inventory_item", "inventory_item__product", "posted_by").all()

    def list(self, request, *args, **kwargs):
        # Parse pagination params
        try:
            page = int(request.query_params.get("page", 1))
            page_size = int(request.query_params.get("page_size", 50))
            page = max(1, page)
            page_size = min(page_size, 500)  # Cap at 500
        except (ValueError, TypeError):
            page = 1
            page_size = 50

        payload = build_stock_ledger(
            item_id=request.query_params.get("item_id"),
            location_id=request.query_params.get("location_id"),
            start_date=request.query_params.get("start_date"),
            end_date=request.query_params.get("end_date"),
            movement_type=request.query_params.get("movement_type"),
            reference_model=request.query_params.get("reference_model"),
            branch_id=resolve_request_branch_id(request),
            direct_sale_id=request.query_params.get("direct_sale"),
            direct_sale_return_id=request.query_params.get("direct_sale_return"),
            exchange_return_id=request.query_params.get("exchange"),
            purchase_return_id=request.query_params.get("purchase_return"),
            credit_note_id=request.query_params.get("credit_note"),
            search=request.query_params.get("search") or request.query_params.get("q"),
            reference_search=request.query_params.get("reference_search"),
            page=page,
            page_size=page_size,
        )
        return Response(payload)


class StockSummaryView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        payload = build_stock_summary(
            item_id=request.query_params.get("item_id"),
            stock_item_type=request.query_params.get("stock_item_type"),
            branch_id=resolve_request_branch_id(request),
        )
        return Response(payload)


class InventoryValuationView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        export_format = request.query_params.get("export")

        # Parse pagination params
        try:
            page = int(request.query_params.get("page", 1))
            page_size = int(request.query_params.get("page_size", 25))
            page = max(1, page)
            page_size = min(page_size, 500)  # Cap at 500
        except (ValueError, TypeError):
            page = 1
            page_size = 25

        # Parse location filter
        try:
            stock_location_id = int(request.query_params.get("stock_location_id")) if request.query_params.get("stock_location_id") else None
        except (ValueError, TypeError):
            stock_location_id = None
        branch_id = resolve_request_branch_id(request)

        if export_format == "csv":
            from inventory.services.valuation_service import build_inventory_valuation_csv
            csv_data = build_inventory_valuation_csv(
                as_of_date=request.query_params.get("as_of_date"),
                search=request.query_params.get("search") or request.query_params.get("q"),
                category=request.query_params.get("category"),
                exclude_zero=request.query_params.get("exclude_zero") == "true" or request.query_params.get("exclude_zero") == "1",
                stock_location_id=stock_location_id,
                branch_id=branch_id,
            )
            response = Response(csv_data, content_type="text/csv")
            response["Content-Disposition"] = "attachment; filename=inventory_valuation.csv"
            return response

        payload = build_inventory_valuation(
            as_of_date=request.query_params.get("as_of_date"),
            search=request.query_params.get("search") or request.query_params.get("q"),
            category=request.query_params.get("category"),
            exclude_zero=request.query_params.get("exclude_zero") == "true" or request.query_params.get("exclude_zero") == "1",
            stock_location_id=stock_location_id,
            branch_id=branch_id,
            page=page,
            page_size=page_size,
        )
        return Response(payload)


class InventoryDashboardView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        try:
            location_id = int(request.query_params.get("location_id")) if request.query_params.get("location_id") else None
        except (ValueError, TypeError):
            location_id = None
        branch_id = resolve_request_branch_id(request)

        # Get main dashboard KPIs
        kpis = build_inventory_dashboard(location_id=location_id, branch_id=branch_id)

        # Get critical shortages (top 5 out-of-stock items with pending orders)
        shortages = build_critical_shortages(location_id=location_id, branch_id=branch_id, limit=5)

        # Get movement velocity (fast movers and dead stock)
        velocity = build_movement_velocity(location_id=location_id, branch_id=branch_id)

        return Response({
            "kpis": kpis,
            "critical_shortages": shortages,
            "movement_velocity": velocity,
        })


class PurchasePipelineSummaryView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        from inventory.services.procurement_service import build_purchase_pipeline_summary

        branch_id = resolve_request_branch_id(request)
        payload = build_purchase_pipeline_summary(
            branch_id=branch_id,
        )
        return Response(payload)


class AdminInventoryItemSearchView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        term = (request.query_params.get("q") or "").strip()
        category = (request.query_params.get("category") or "").strip()
        subcategory = (request.query_params.get("subcategory") or "").strip()
        stock_item_type = (request.query_params.get("stock_item_type") or "").strip()
        include_locations = request.query_params.get("include_locations") == "1"
        include_draft = request.query_params.get("include_draft") in {"1", "true", "yes"}

        # Ensure active physical products have inventory profiles prepared
        try:
            from products_core.models import Product
            from inventory.services.inventory_profile_service import prepare_inventory_profile_for_product
            missing_qs = Product.objects.filter(
                is_active=True,
                inventory_profile__isnull=True,
            ).exclude(item_type="SERVICE")
            if term:
                for token in [t for t in term.split() if t]:
                    missing_qs = missing_qs.filter(
                        Q(name__icontains=token) | Q(product_code__icontains=token) | Q(brand__icontains=token)
                    )
            for p in missing_qs[:100]:
                prepare_inventory_profile_for_product(product_id=p.id, stock_tracking_enabled=True)
        except Exception:
            pass

        queryset = InventoryItem.objects.select_related(
            "product",
            "product__pim_variant",
            "product__pim_variant__product",
            "default_stock_location",
        ).prefetch_related(
            "product__related_products__related_product",
            *operational_product_prefetch_paths("product"),
        ).filter(is_active=True)

        if not include_draft:
            # Operational product must be active and not discontinued
            queryset = queryset.filter(product__is_active=True).exclude(
                product__lifecycle_status="DISCONTINUED"
            )

            # Exclude if directly linked PIM product is unpublished (draft) or inactive (disabled)
            queryset = queryset.exclude(
                Q(product__pim__is_published=False) | Q(product__pim__is_active=False)
            )

            # Exclude if linked PIM variant is inactive or its parent blueprint is unpublished/inactive
            queryset = queryset.exclude(
                Q(product__pim_variant__is_active=False)
                | Q(product__pim_variant__product__is_published=False)
                | Q(product__pim_variant__product__is_active=False)
            )

            # Also exclude by code: any PimProduct that is draft or inactive
            # or whose parent blueprint is draft or inactive
            from products_pim.models import PimProduct
            draft_or_inactive_pim_codes = PimProduct.objects.filter(
                Q(is_published=False)
                | Q(is_active=False)
                | Q(parent__is_published=False)
                | Q(parent__is_active=False)
            ).values("code")

            queryset = queryset.exclude(
                Q(product__product_code__in=Subquery(draft_or_inactive_pim_codes))
                | Q(sku__in=Subquery(draft_or_inactive_pim_codes))
            )

        if term:
            for token in [t for t in term.split() if t]:
                queryset = queryset.filter(
                    Q(product__name__icontains=token)
                    | Q(sku__icontains=token)
                    | Q(product__product_code__icontains=token)
                    | Q(barcode__icontains=token)
                    | Q(product__brand__icontains=token)
                    | Q(product__category__icontains=token)
                    | Q(product__subcategory__icontains=token)
                    | Q(product__base_specs__icontains=token)
                    | Q(product__pim_variant__variant_name__icontains=token)
                    | Q(product__pim_variant__attribute_values__value_text__icontains=token)
                    | Q(product__pim__attributes__value_text__icontains=token)
                )
        if category:
            queryset = queryset.filter(product__category__iexact=category)
        if subcategory:
            queryset = queryset.filter(product__subcategory__iexact=subcategory)
        if stock_item_type:
            queryset = queryset.filter(stock_item_type=stock_item_type)

        queryset = queryset.distinct().order_by("product__name", "id")[:40]

        locations = (
            list(StockLocation.objects.filter(is_active=True).order_by("name", "id"))
            if include_locations
            else []
        )

        rows = []
        for item in queryset:
            accessories = []
            for rel in item.product.related_products.all():
                if rel.related_product:
                    accessories.append({
                        "name": rel.related_product.name,
                        "qty": float(rel.quantity) if rel.quantity else 1,
                        "type": rel.relationship_type,
                    })

            attributes = resolve_operational_product_attributes(item.product)
            vg = getattr(item, "variant_group", None) or getattr(item, "accessory_variant_group", None)
            if vg and "Variant Group" not in attributes:
                attributes["Variant Group"] = getattr(vg, "name", str(vg))
            vlabel = (getattr(item, "variant_label", "") or "").strip()
            if vlabel and "Variant" not in attributes:
                attributes["Variant"] = vlabel

            display_name = resolve_operational_product_display_name(item.product) or item.product.name
            thumb_url = resolve_operational_product_image_url(item.product, request=request)

            is_pub = True
            if hasattr(item.product, "pim") and item.product.pim.all():
                is_pub = all(p.is_published for p in item.product.pim.all())
            elif hasattr(item.product, "pim_variant") and item.product.pim_variant:
                pv = item.product.pim_variant
                is_pub = bool(getattr(pv.product, "is_published", True))

            row = {
                "id": item.id,
                "inventory_item_id": item.id,
                "product_id": item.product_id,
                "product_name": display_name,
                "product_code": item.product.product_code or "",
                "sku": item.sku or "",
                "thumbnail_url": thumb_url,
                "image_url": thumb_url,
                "category": item.product.category or "",
                "subcategory": item.product.subcategory or "",
                "stock_item_type": item.stock_item_type,
                "unit_of_measure": item.unit_of_measure,
                "standard_unit_cost": str(item.standard_unit_cost) if item.standard_unit_cost else None,
                "barcode": item.barcode or "",
                "default_stock_location_id": item.default_stock_location_id,
                "default_stock_location_code": item.default_stock_location.code if item.default_stock_location else None,
                "attributes": attributes,
                "accessories": accessories,
                "is_published": is_pub,
                "is_active": bool(item.is_active and item.product.is_active),
            }
            if include_locations:
                by_location = []
                for location in locations:
                    qty = _location_quantity(inventory_item=item, stock_location=location)
                    if qty <= 0:
                        continue
                    by_location.append({
                        "stock_location_id": location.id,
                        "stock_location_name": location.name,
                        "stock_location_code": location.code,
                        "available_quantity": str(qty),
                    })
                row["available_by_location"] = by_location
            rows.append(row)

        return Response({"count": len(rows), "results": rows})


class AdminInventoryCategoriesView(APIView):
    """Returns distinct category and subcategory values for picker filter chips."""
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        from subscriptions.models import ProductCategoryMaster, ProductSubcategoryMaster
        from products_core.models import Product

        # Category masters from catalog masters
        cat_masters = list(
            ProductCategoryMaster.objects.filter(is_active=True)
            .values_list("name", flat=True)
        )
        subcat_masters = list(
            ProductSubcategoryMaster.objects.filter(is_active=True)
            .select_related("category")
            .order_by("category__name", "name")
            .values("id", "name", "category__name")
        )

        # Categories from PIM category master
        try:
            from products_pim.models import ProductCategory as PimProductCategory
            pim_cats = list(PimProductCategory.objects.values_list("name", flat=True))
        except Exception:
            pim_cats = []

        # Categories from operational products
        product_cats = list(
            Product.objects.filter(is_active=True)
            .exclude(category="")
            .values_list("category", flat=True)
            .distinct()
        )

        # Categories from PIM products
        try:
            from products_pim.models import PimProduct
            pim_product_cats = list(
                PimProduct.objects.filter(is_active=True)
                .exclude(category__isnull=True)
                .values_list("category__name", flat=True)
                .distinct()
            )
        except Exception:
            pim_product_cats = []

        # Categories on inventory items
        raw_cats = list(
            InventoryItem.objects.filter(is_active=True)
            .exclude(product__category="")
            .values_list("product__category", flat=True)
            .distinct()
        )
        raw_subcats = list(
            InventoryItem.objects.filter(is_active=True)
            .exclude(product__subcategory="")
            .values("product__category", "product__subcategory")
            .distinct()
        )

        # Combine all unique non-empty category names across all sources
        categories_set = set()
        for cats in (cat_masters, pim_cats, product_cats, pim_product_cats, raw_cats):
            for c in cats:
                val = (c or "").strip()
                if val:
                    categories_set.add(val)
        all_categories = sorted(categories_set, key=lambda s: s.lower())

        # Combine all subcategories
        subcategories_map = {}
        for r in subcat_masters:
            c = (r.get("category__name") or "").strip()
            s = (r.get("name") or "").strip()
            if c and s:
                subcategories_map[(c, s)] = {"category": c, "subcategory": s}
        for r in raw_subcats:
            c = (r.get("product__category") or "").strip()
            s = (r.get("product__subcategory") or "").strip()
            if c and s:
                subcategories_map[(c, s)] = {"category": c, "subcategory": s}
        try:
            from products_pim.models import PimProduct
            for r in PimProduct.objects.filter(is_active=True, subcategory__isnull=False).select_related("category", "subcategory").values("category__name", "subcategory__name"):
                c = (r.get("category__name") or "").strip()
                s = (r.get("subcategory__name") or "").strip()
                if c and s:
                    subcategories_map[(c, s)] = {"category": c, "subcategory": s}
        except Exception:
            pass
        all_subcategories = list(subcategories_map.values())

        stock_item_types = [
            {"value": "FINISHED_GOOD", "label": "Finished Good"},
            {"value": "ACCESSORY", "label": "Accessory"},
            {"value": "RAW_MATERIAL", "label": "Raw Material"},
        ]
        return Response({
            "categories": all_categories,
            "subcategories": all_subcategories,
            "stock_item_types": stock_item_types,
        })


class AdminInventoryItemsBulkView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def patch(self, request):
        """Bulk update inventory items."""
        try:
            item_ids = request.data.get("item_ids", [])
            updates = request.data.get("updates", {})

            if not isinstance(item_ids, list) or not item_ids:
                return Response(
                    {"detail": "item_ids must be a non-empty list"},
                    status=status.HTTP_400_BAD_REQUEST
                )

            if not isinstance(updates, dict) or not updates:
                return Response(
                    {"detail": "updates must be a non-empty object"},
                    status=status.HTTP_400_BAD_REQUEST
                )

            result = bulk_update_items(item_ids=item_ids, updates=updates)
            return Response(result)

        except Exception as e:
            return Response(
                {"detail": str(e)},
                status=status.HTTP_400_BAD_REQUEST
            )


class AdminInventoryItemsExportView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        """Export inventory items to CSV."""
        try:
            item_ids = request.query_params.getlist("item_ids")
            item_ids = [int(id) for id in item_ids if id.isdigit()] if item_ids else None
            stock_item_type = request.query_params.get("stock_item_type")
            bridge_enabled_str = request.query_params.get("bridge_enabled")
            bridge_enabled = None
            if bridge_enabled_str:
                bridge_enabled = bridge_enabled_str.lower() in ("true", "1", "yes")

            try:
                location_id = int(request.query_params.get("location_id")) if request.query_params.get("location_id") else None
            except (ValueError, TypeError):
                location_id = None

            csv_data = export_items_csv(
                item_ids=item_ids,
                stock_item_type=stock_item_type,
                bridge_enabled=bridge_enabled,
                location_id=location_id,
            )

            response = Response(csv_data, content_type="text/csv")
            response["Content-Disposition"] = "attachment; filename=inventory_items.csv"
            return response

        except Exception as e:
            return Response(
                {"detail": str(e)},
                status=status.HTTP_400_BAD_REQUEST
            )


class AdminInventoryItemsImportView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        """Import inventory items from CSV."""
        try:
            csv_file = request.FILES.get("file")
            if not csv_file:
                return Response(
                    {"detail": "No file provided"},
                    status=status.HTTP_400_BAD_REQUEST
                )

            csv_content = csv_file.read().decode("utf-8")
            result = import_items_csv(csv_content)
            return Response(result)

        except Exception as e:
            return Response(
                {"detail": str(e)},
                status=status.HTTP_400_BAD_REQUEST
            )


class AdminReturnLocationsSetupView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        required = [
            ("RET-INSP", "Return Inspection", "WAREHOUSE"),
            ("RET-DMG", "Return Damaged", "WAREHOUSE"),
            ("RET-SVC", "Return Service", "WAREHOUSE"),
        ]
        created = []
        existing = []
        for code, name, location_type in required:
            location, was_created = StockLocation.objects.get_or_create(
                code=code,
                defaults={"name": name, "location_type": location_type, "is_active": True, "notes": "Auto-created for reversal return workflow"},
            )
            if was_created:
                created.append({"id": location.id, "code": location.code, "name": location.name})
            else:
                existing.append({"id": location.id, "code": location.code, "name": location.name})
        return Response(
            {
                "created_count": len(created),
                "existing_count": len(existing),
                "created": created,
                "existing": existing,
            }
        )


class OpeningStockImportPreviewView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        serializer = OpeningStockImportPreviewSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        uploaded = request.FILES.get("file")
        if not uploaded:
            raise ValidationError({"file": "CSV file is required."})
        payload = preview_opening_stock_import(uploaded)
        return Response(payload)


class OpeningStockImportPostView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        serializer = OpeningStockImportPostSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        uploaded = request.FILES.get("file")
        if not uploaded:
            raise ValidationError({"file": "CSV file is required."})
        try:
            payload = post_opening_stock_import(
                file_or_text=uploaded,
                movement_date=serializer.validated_data["as_of_date"],
                posted_by=request.user,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        return Response(payload, status=status.HTTP_200_OK)


class AdminStockReservationListView(APIView):
    """
    GET /admin/inventory/reservations/?page=1&page_size=50&search=item_name&status=ACTIVE&reserved_for=SUBSCRIPTION

    Returns paginated stock reservations with server-side filtering and KPI summary.
    """
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        # Parse pagination params
        try:
            page = int(request.query_params.get("page", 1))
            page_size = int(request.query_params.get("page_size", 50))
            page = max(1, page)
            page_size = min(page_size, 500)  # Cap at 500
        except (ValueError, TypeError):
            page = 1
            page_size = 50

        # Get filter params
        search = (request.query_params.get("search") or "").strip()
        status_filter = (request.query_params.get("status") or "").strip().upper()
        source_module = (request.query_params.get("source_module") or "").strip()

        # Build the reservations list with all filters
        payload = build_stock_reservations_list(
            search=search if search else None,
            status=status_filter if status_filter else None,
            source_module=source_module if source_module else None,
            page=page,
            page_size=page_size,
        )

        return Response(payload)


class AdminPurchaseNeedsListView(APIView):
    """
    GET /admin/inventory/requirements/?page=1&page_size=50&search=product&status=OPEN&source_module=SUBSCRIPTION_DEMAND

    Returns paginated purchase needs with server-side filtering and KPI summary.
    """
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        # Parse pagination params
        try:
            page = int(request.query_params.get("page", 1))
            page_size = int(request.query_params.get("page_size", 50))
            page = max(1, page)
            page_size = min(page_size, 500)  # Cap at 500
        except (ValueError, TypeError):
            page = 1
            page_size = 50

        # Get filter params
        search = (request.query_params.get("search") or "").strip()
        status_filter = (request.query_params.get("status") or "").strip()
        source_module = (request.query_params.get("source_module") or "").strip()
        priority = (request.query_params.get("priority") or "").strip()

        # Build the purchase needs list with all filters
        payload = build_purchase_needs_list(
            search=search if search else "",
            status=status_filter if status_filter else "",
            source_module=source_module if source_module else "",
            priority=priority if priority else "",
            page=page,
            page_size=page_size,
        )

        return Response(payload)


class AdminLotTrackingListView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        """List lots with pagination, filtering, KPI aggregation, or CSV export"""
        export_format = request.query_params.get("format", "").lower()

        # Get filter params
        search = (request.query_params.get("q") or request.query_params.get("search") or "").strip()
        status_filter = (request.query_params.get("status") or "").strip()
        source_model_filter = (request.query_params.get("source_model") or "").strip()
        source_type_filter = (request.query_params.get("source_type") or "").strip()
        item_type_filter = (request.query_params.get("item_type") or "").strip()
        vendor_raw = (request.query_params.get("vendor_id") or request.query_params.get("vendor") or "").strip()
        vendor_id = int(vendor_raw) if vendor_raw.isdigit() else None

        if export_format == "csv":
            import csv
            import io
            from django.http import HttpResponse

            rows = export_lots_csv(
                search_query=search,
                status_filter=status_filter,
                source_model_filter=source_model_filter,
                source_type_filter=source_type_filter,
                item_type_filter=item_type_filter,
                vendor_id=vendor_id,
            )
            output = io.StringIO()
            if rows:
                writer = csv.DictWriter(output, fieldnames=list(rows[0].keys()))
                writer.writeheader()
                writer.writerows(rows)
            response = HttpResponse(output.getvalue(), content_type="text/csv")
            response["Content-Disposition"] = 'attachment; filename="lots_export.csv"'
            return response

        # Default: return JSON list
        try:
            page = int(request.query_params.get("page", 1))
            page_size = int(request.query_params.get("page_size", 50))
        except (ValueError, TypeError):
            page = 1
            page_size = 50

        if page_size not in {20, 50, 100}:
            page_size = 50

        payload = build_lot_tracking_list(
            search_query=search,
            status_filter=status_filter,
            source_model_filter=source_model_filter,
            source_type_filter=source_type_filter,
            item_type_filter=item_type_filter,
            vendor_id=vendor_id,
            page=page,
            page_size=page_size,
        )

        return Response(payload)


class AdminStockOnHandView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        """Get stock on hand summary with KPI aggregation, filtering, CSV export, and critical shortages"""
        filter_type = request.query_params.get("filter", "").lower()
        export_format = (request.query_params.get("export") or request.query_params.get("format") or "").lower()

        loc_raw = (request.query_params.get("location_id") or "").strip()
        location_id = int(loc_raw) if loc_raw.isdigit() else None
        branch_id = resolve_request_branch_id(request)
        attr_filters = (request.query_params.get("attribute_filters") or "").strip()
        sort_by = (request.query_params.get("sort_by") or "code").strip()

        if export_format == "csv":
            import csv
            import io
            from django.http import HttpResponse

            rows = export_stock_on_hand_csv(
                search=(request.query_params.get("search") or request.query_params.get("q") or "").strip(),
                item_type=(request.query_params.get("item_type") or "").strip(),
                category=(request.query_params.get("category") or "").strip(),
                subcategory=(request.query_params.get("subcategory") or "").strip(),
                attribute_key=(request.query_params.get("attribute_key") or "").strip(),
                attribute_value=(request.query_params.get("attribute_value") or "").strip(),
                stock_status=(request.query_params.get("stock_status") or "all").strip(),
                location_id=location_id,
                branch_id=branch_id,
                attribute_filters=attr_filters or None,
                sort_by=sort_by or "category",
            )
            output = io.StringIO()
            if rows:
                writer = csv.DictWriter(output, fieldnames=list(rows[0].keys()))
                writer.writeheader()
                writer.writerows(rows)
            response = HttpResponse(output.getvalue(), content_type="text/csv")
            response["Content-Disposition"] = 'attachment; filename="stock_on_hand_export.csv"'
            return response

        try:
            page = int(request.query_params.get("page", 1))
            page_size = int(request.query_params.get("page_size", 50))
        except (ValueError, TypeError):
            page = 1
            page_size = 50

        if page_size not in {20, 50, 100}:
            page_size = 50

        has_filter_param = any(
            request.query_params.get(k)
            for k in (
                "item_type",
                "category",
                "subcategory",
                "attribute_key",
                "attribute_value",
                "attribute_filters",
                "stock_status",
                "location_id",
                "sort_by",
                "search",
                "q",
            )
        )

        if filter_type == "critical":
            # Return only critical shortages (paginated)
            payload = get_critical_shortages(page=page, page_size=page_size, branch_id=branch_id)
        elif filter_type == "all" or has_filter_param or branch_id is not None:
            payload = get_stock_on_hand_items(
                page=page,
                page_size=page_size,
                search=(request.query_params.get("search") or request.query_params.get("q") or "").strip(),
                item_type=(request.query_params.get("item_type") or "").strip(),
                category=(request.query_params.get("category") or "").strip(),
                subcategory=(request.query_params.get("subcategory") or "").strip(),
                attribute_key=(request.query_params.get("attribute_key") or "").strip(),
                attribute_value=(request.query_params.get("attribute_value") or "").strip(),
                stock_status=(request.query_params.get("stock_status") or "all").strip(),
                location_id=location_id,
                branch_id=branch_id,
                attribute_filters=attr_filters or None,
                sort_by=sort_by,
            )
        else:
            # Return full summary with critical shortages list
            payload = build_stock_on_hand_summary(branch_id=branch_id)

        return Response(payload)


class AdminStockOnHandFacetsView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        """Get categories, subcategories, item types, location list, and scoped variant attribute facets"""
        loc_raw = (request.query_params.get("location_id") or "").strip()
        location_id = int(loc_raw) if loc_raw.isdigit() else None
        branch_id = resolve_request_branch_id(request)
        return Response(
            get_stock_on_hand_facets(
                item_type=(request.query_params.get("item_type") or "").strip(),
                category=(request.query_params.get("category") or "").strip(),
                subcategory=(request.query_params.get("subcategory") or "").strip(),
                location_id=location_id,
                branch_id=branch_id,
            )
        )


class AdminStockReturnablesView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        """Returnable Rent & Lease stock (Finished Goods + Accessories) with expected return dates & future forecast."""
        branch_id = resolve_request_branch_id(request)
        return Response(build_returnable_rent_lease_stock(branch_id=branch_id))


class AdminStockOnHandCalculationView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, pk):
        """Get detailed stock calculation formula and recent ledger movements for an inventory item"""
        try:
            data = get_stock_item_calculation_details(int(pk))
            return Response(data, status=status.HTTP_200_OK)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_404_NOT_FOUND)


class AdminStockLedgerListView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        """List stock ledger with pagination, filtering, KPI aggregation, or CSV export"""
        export_format = request.query_params.get("format", "").lower()

        # Get filter params
        search = (request.query_params.get("q") or request.query_params.get("search") or "").strip()
        movement_type = (request.query_params.get("movement_type") or "").strip()
        reference_model = (request.query_params.get("reference_model") or "").strip()
        reference_search = (request.query_params.get("reference_search") or "").strip()
        date_from = (request.query_params.get("start_date") or request.query_params.get("date_from") or "").strip()
        date_to = (request.query_params.get("end_date") or request.query_params.get("date_to") or "").strip()
        inventory_item_id = (
            request.query_params.get("inventory_item_id")
            or request.query_params.get("item_id")
            or ""
        ).strip()
        location_id = (request.query_params.get("location_id") or "").strip()
        branch_id = resolve_request_branch_id(request)

        if export_format == "csv":
            import csv
            import io
            from django.http import HttpResponse

            rows = export_ledger_csv(
                search_query=search,
                movement_type_filter=movement_type,
                reference_model_filter=reference_model,
                reference_search=reference_search,
                date_from=date_from,
                date_to=date_to,
                inventory_item_id=inventory_item_id,
                location_id=location_id,
                branch_id=branch_id,
            )
            output = io.StringIO()
            if rows:
                writer = csv.DictWriter(output, fieldnames=list(rows[0].keys()))
                writer.writeheader()
                writer.writerows(rows)
            response = HttpResponse(output.getvalue(), content_type="text/csv")
            response["Content-Disposition"] = 'attachment; filename="stock_ledger_export.csv"'
            return response

        # Default: return JSON list
        try:
            page = int(request.query_params.get("page", 1))
            page_size = int(request.query_params.get("page_size", 50))
        except (ValueError, TypeError):
            page = 1
            page_size = 50

        if page_size not in {20, 50, 100}:
            page_size = 50

        payload = build_stock_ledger_list(
            search_query=search,
            movement_type_filter=movement_type,
            reference_model_filter=reference_model,
            reference_search=reference_search,
            date_from=date_from,
            date_to=date_to,
            inventory_item_id=inventory_item_id,
            location_id=location_id,
            branch_id=branch_id,
            page=page,
            page_size=page_size,
        )

        return Response(payload)


def _serialize_stock_transfer(row: StockTransfer) -> dict:
    item = row.inventory_item
    prod = getattr(item, "product", None) if item else None
    return {
        "id": row.id,
        "transfer_no": row.transfer_no,
        "inventory_item_id": row.inventory_item_id,
        "sku": item.sku if item else "",
        "product_code": prod.product_code if prod else "",
        "product_name": prod.name if prod else (item.inventory_code if item else ""),
        "from_location_id": row.from_location_id,
        "from_location_name": row.from_location.name if row.from_location else "",
        "from_branch_id": row.from_branch_id,
        "from_branch_name": row.from_branch.name if row.from_branch else "",
        "to_location_id": row.to_location_id,
        "to_location_name": row.to_location.name if row.to_location else "",
        "to_branch_id": row.to_branch_id,
        "to_branch_name": row.to_branch.name if row.to_branch else "",
        "quantity": str(row.quantity),
        "transfer_date": row.transfer_date.isoformat() if row.transfer_date else None,
        "status": row.status,
        "notes": row.notes,
        "transferred_by_id": row.transferred_by_id,
        "transferred_by_username": row.transferred_by.username if row.transferred_by else None,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


class StockTransferListCreateView(APIView):
    """List inter-branch/inter-location StockTransfers or execute an atomic transfer."""

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        branch_id = resolve_request_branch_id(request)
        inventory_item_id = (request.query_params.get("inventory_item_id") or "").strip()
        search = (request.query_params.get("q") or request.query_params.get("search") or "").strip()

        qs = StockTransfer.objects.select_related(
            "inventory_item",
            "inventory_item__product",
            "from_location",
            "to_location",
            "from_branch",
            "to_branch",
            "transferred_by",
        ).order_by("-transfer_date", "-id")

        if branch_id:
            qs = qs.filter(Q(from_branch_id=branch_id) | Q(to_branch_id=branch_id))
        if inventory_item_id.isdigit():
            qs = qs.filter(inventory_item_id=int(inventory_item_id))
        if search:
            qs = qs.filter(
                Q(transfer_no__icontains=search)
                | Q(inventory_item__product__name__icontains=search)
                | Q(inventory_item__sku__icontains=search)
                | Q(from_location__name__icontains=search)
                | Q(to_location__name__icontains=search)
                | Q(from_branch__name__icontains=search)
                | Q(to_branch__name__icontains=search)
            )

        rows = [_serialize_stock_transfer(row) for row in qs[:200]]
        return Response({"count": qs.count(), "results": rows})

    def post(self, request):
        data = request.data or {}
        try:
            inventory_item_id = int(data.get("inventory_item_id") or data.get("inventory_item"))
            from_location_id = int(data.get("from_location_id") or data.get("from_location"))
            to_location_id = int(data.get("to_location_id") or data.get("to_location"))
        except (TypeError, ValueError):
            raise ValidationError({"detail": "inventory_item_id, from_location_id, and to_location_id are required."})

        qty_raw = data.get("quantity")
        if qty_raw in (None, ""):
            raise ValidationError({"quantity": "Transfer quantity is required."})

        transfer_date_raw = data.get("transfer_date") or None
        notes = str(data.get("notes") or "")

        try:
            transfer = transfer_stock_between_locations(
                inventory_item_id=inventory_item_id,
                from_location_id=from_location_id,
                to_location_id=to_location_id,
                quantity=qty_raw,
                transfer_date=transfer_date_raw,
                notes=notes,
                transferred_by=request.user,
            )
        except (InventoryItem.DoesNotExist, StockLocation.DoesNotExist) as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc

        log_inventory_event(
            action_type=AuditLog.ActionType.STOCK_LOCATION_UPDATED,
            instance=transfer,
            performed_by=request.user,
            event="STOCK_TRANSFER_POSTED",
            metadata={
                "stock_transfer_id": transfer.id,
                "transfer_no": transfer.transfer_no,
                "inventory_item_id": transfer.inventory_item_id,
                "from_location_id": transfer.from_location_id,
                "to_location_id": transfer.to_location_id,
                "from_branch_id": transfer.from_branch_id,
                "to_branch_id": transfer.to_branch_id,
                "quantity": str(transfer.quantity),
            },
        )
        return Response(_serialize_stock_transfer(transfer), status=status.HTTP_201_CREATED)
