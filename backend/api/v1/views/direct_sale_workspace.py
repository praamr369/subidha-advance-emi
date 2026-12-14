from __future__ import annotations

from decimal import Decimal

from django.db.models import Count, Q, Sum
from rest_framework import permissions, serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView

from api.v1.permissions import IsAdmin, IsCashierOrAdmin
from billing.models import DirectSale
from billing.services.direct_sale_operational_state import get_direct_sale_operational_state
from billing.models import DirectSaleLine
from branch_control.services.branch_service import assigned_branch_ids_for_user
from inventory.models import (
    InventoryItem,
    PurchaseNeed,
    PurchaseNeedStatus,
    SOFT_HOLD_MOVEMENT_TYPES,
    StockLedger,
)

OPEN_NEED_ACTIVE_STATUSES = [
    PurchaseNeedStatus.OPEN,
    PurchaseNeedStatus.IN_REVIEW,
    PurchaseNeedStatus.ORDERED,
    PurchaseNeedStatus.PARTIALLY_FULFILLED,
]


def _open_need_counts_map(product_ids: list[int]) -> dict[int, int]:
    if not product_ids:
        return {}
    rows = (
        PurchaseNeed.objects.filter(
            product_id__in=product_ids,
            status__in=OPEN_NEED_ACTIVE_STATUSES,
        )
        .values("product_id")
        .annotate(total=Count("id"))
    )
    return {int(row["product_id"]): int(row["total"]) for row in rows}


def _matches_stock_filter(row: dict, stock_filter: str) -> bool:
    inv_status = row.get("inventory_status") or {}
    in_stock = bool(inv_status.get("is_in_stock"))
    is_low = bool(inv_status.get("is_low_stock"))
    if stock_filter == "in_stock":
        return in_stock
    if stock_filter == "low_stock":
        return is_low
    if stock_filter == "out_of_stock":
        return not in_stock
    if stock_filter in {"needs_refill", "refill"}:
        return bool(inv_status.get("needs_refill"))
    return True
from urllib.parse import parse_qs, unquote, urlparse
from products_pim.serializers import (
    operational_product_prefetch_paths,
    resolve_operational_product_attributes,
    resolve_operational_product_display_name,
    resolve_operational_product_image_url,
)
from subscriptions.models import Product


def _extract_code_from_query(query: str) -> str:
    cleaned = (query or "").strip()
    if cleaned.startswith(("http://", "https://", "/products/")):
        try:
            # Handle relative URL by adding dummy scheme/host if needed
            parse_target = cleaned if cleaned.startswith(("http://", "https://")) else f"https://subidhafurnitureasansol.com{cleaned}"
            parsed = urlparse(parse_target)
            qs = parse_qs(parsed.query)
            if "sku" in qs and qs["sku"]:
                return unquote(qs["sku"][0]).strip()
            path_parts = [p for p in parsed.path.split("/") if p]
            if "products" in path_parts:
                idx = path_parts.index("products")
                if idx + 1 < len(path_parts):
                    return unquote(path_parts[idx + 1]).strip()
        except Exception:
            pass
    return cleaned


def _as_decimal(value, fallback: str = "0") -> Decimal:
    try:
        return Decimal(str(value))
    except Exception:
        return Decimal(fallback)


def _as_int(value, fallback: int) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return fallback


def _product_search_queryset(query: str):
    queryset = (
        Product.objects.select_related(
            "inventory_profile",
            "pim_variant",
            "pim_variant__product",
        )
        .prefetch_related(*operational_product_prefetch_paths())
        .order_by("name", "id")
    )
    cleaned_query = _extract_code_from_query(query)
    if not cleaned_query:
        return queryset

    terms = [t for t in cleaned_query.split() if t]
    if not terms:
        return queryset

    for idx, term in enumerate(terms):
        term_query = (
            Q(name__icontains=term)
            | Q(product_code__icontains=term)
            | Q(sku__icontains=term)
            | Q(brand__icontains=term)
            | Q(category__icontains=term)
            | Q(subcategory__icontains=term)
            | Q(base_specs__icontains=term)
            | Q(inventory_profile__sku__icontains=term)
            | Q(inventory_profile__barcode__icontains=term)
            | Q(inventory_profile__qr_code__icontains=term)
            | Q(pim_variant__sku__icontains=term)
            | Q(pim_variant__barcode__icontains=term)
            | Q(pim_variant__variant_name__icontains=term)
            | Q(pim_variant__attribute_values__value_text__icontains=term)
            | Q(pim__code__icontains=term)
            | Q(pim__name__icontains=term)
            | Q(pim__attributes__value_text__icontains=term)
            | Q(pim__variants__sku__icontains=term)
            | Q(pim__variants__barcode__icontains=term)
        )
        if idx == 0 and len(terms) == 1 and term.isdigit():
            term_query = term_query | Q(id=int(term))
        queryset = queryset.filter(term_query)

    return queryset.distinct()


def _inventory_payload(
    product: Product,
    *,
    branch_id: int | None = None,
    stock_location_id: int | None = None,
    open_need_counts: dict[int, int] | None = None,
) -> dict:
    item = getattr(product, "inventory_profile", None)
    if open_need_counts is None:
        open_need_counts = _open_need_counts_map([product.id])
    open_needs_count = int(open_need_counts.get(product.id, 0))
    is_service = (getattr(product, "item_type", None) or "").strip().upper() == "SERVICE"
    if item is None:
        return {
            "on_hand": "0.000",
            "branch_on_hand": "0.000" if branch_id is not None else None,
            "location_available_qty": "0.000" if stock_location_id is not None else None,
            "reserved": "0.000",
            "available": "0.000",
            "incoming": "0.000",
            "reorder_level_qty": "0.000",
            "is_in_stock": False,
            "is_low_stock": False,
            "requires_purchase": not is_service,
            "needs_refill": not is_service,
            "stock_health": "NOT_TRACKED" if is_service else "OUT_OF_STOCK",
            "recommended_refill_qty": "0.000" if is_service else "1.000",
            "open_stock_needs_count": open_needs_count,
        }
    on_hand = item.current_stock_quantity()
    reserved = item.reserved_qty()
    available = item.available_qty()
    reorder_level = Decimal(str(getattr(item, "reorder_level_qty", None) or "0.000"))
    tracking_enabled = bool(getattr(item, "stock_tracking_enabled", True)) and not is_service
    is_low_stock = bool(
        tracking_enabled
        and available > Decimal("0")
        and reorder_level > Decimal("0")
        and available <= reorder_level
    )
    if not tracking_enabled:
        stock_health = "NOT_TRACKED"
        needs_refill = False
        recommended_refill_qty = Decimal("0.000")
    elif available <= Decimal("0"):
        stock_health = "OUT_OF_STOCK"
        needs_refill = True
        recommended_refill_qty = max(reorder_level, Decimal("1.000"))
    elif is_low_stock:
        stock_health = "LOW_STOCK"
        needs_refill = True
        recommended_refill_qty = max((reorder_level * Decimal("2")) - available, Decimal("1.000"))
    else:
        stock_health = "IN_STOCK"
        needs_refill = False
        recommended_refill_qty = Decimal("0.000")
    incoming = Decimal("0.000")
    branch_on_hand_str = None
    if branch_id is not None:
        branch_agg = (
            StockLedger.objects.filter(
                inventory_item=item,
                stock_location__branch_id=branch_id,
            )
            .exclude(movement_type__in=list(SOFT_HOLD_MOVEMENT_TYPES))
            .aggregate(total_in=Sum("quantity_in"), total_out=Sum("quantity_out"))
        )
        branch_qty = Decimal(str(branch_agg["total_in"] or "0.000")) - Decimal(
            str(branch_agg["total_out"] or "0.000")
        )
        branch_on_hand_str = f"{branch_qty:.3f}"
    location_available_str = None
    if stock_location_id is not None:
        loc_agg = (
            StockLedger.objects.filter(
                inventory_item=item,
                stock_location_id=stock_location_id,
            )
            .exclude(movement_type__in=list(SOFT_HOLD_MOVEMENT_TYPES))
            .aggregate(total_in=Sum("quantity_in"), total_out=Sum("quantity_out"))
        )
        opening = (
            Decimal(str(item.opening_stock_qty or "0.000"))
            if item.default_stock_location_id == stock_location_id
            else Decimal("0.000")
        )
        loc_on_hand = max(
            Decimal("0.000"),
            Decimal(str(loc_agg["total_in"] or "0.000")) - Decimal(str(loc_agg["total_out"] or "0.000")) + opening,
        )
        location_available_str = f"{min(loc_on_hand, available):.3f}"
    return {
        "on_hand": f"{on_hand:.3f}",
        "branch_on_hand": branch_on_hand_str,
        "location_available_qty": location_available_str,
        "reserved": f"{reserved:.3f}",
        "available": f"{available:.3f}",
        "incoming": f"{incoming:.3f}",
        "reorder_level_qty": f"{reorder_level:.3f}",
        "is_in_stock": available > Decimal("0"),
        "is_low_stock": is_low_stock,
        "requires_purchase": available <= Decimal("0"),
        "needs_refill": needs_refill,
        "stock_health": stock_health,
        "recommended_refill_qty": f"{recommended_refill_qty:.3f}",
        "open_stock_needs_count": open_needs_count,
    }


def _last_sale_price(product_id: int) -> str | None:
    row = (
        DirectSaleLine.objects.filter(product_id=product_id)
        .exclude(unit_price__isnull=True)
        .order_by("-id")
        .values_list("unit_price", flat=True)
        .first()
    )
    return str(row) if row is not None else None


def _serialize_product_row(
    product: Product,
    *,
    include_extended: bool,
    branch_id: int | None = None,
    stock_location_id: int | None = None,
    request=None,
    open_need_counts: dict[int, int] | None = None,
) -> dict:
    from inventory.models import FinishedGoodAccessoryLink
    from products_core.models import ProductRelationship

    inventory = _inventory_payload(
        product,
        branch_id=branch_id,
        stock_location_id=stock_location_id,
        open_need_counts=open_need_counts,
    )
    inv_profile = getattr(product, "inventory_profile", None)
    display_name = resolve_operational_product_display_name(product) or product.name
    image_url = resolve_operational_product_image_url(product, request=request)
    attributes = resolve_operational_product_attributes(product)
    payload = {
        "id": product.id,
        "name": display_name,
        "full_name": display_name,
        "product_code": product.product_code,
        "sku": product.sku,
        "category": product.category,
        "subcategory": product.subcategory,
        "base_price": str(product.base_price),
        "sale_price": str(product.base_price),
        "gst_rate": str(product.gst_rate) if getattr(product, "gst_rate", None) is not None else None,
        "image": image_url,
        "image_url": image_url,
        "thumbnail_url": image_url,
        "is_active": product.is_active,
        "is_direct_sale_enabled": bool(getattr(product, "is_direct_sale_enabled", False)),
        "is_emi_enabled": bool(getattr(product, "is_emi_enabled", False)),
        "is_rent_enabled": bool(getattr(product, "is_rent_enabled", False)),
        "is_lease_enabled": bool(getattr(product, "is_lease_enabled", False)),
        "inventory_status": inventory,
        "last_sale_price": _last_sale_price(product.id),
        "brand": getattr(product, "brand", "") or "",
        "hsn_sac_code": getattr(product, "hsn_sac_code", "") or "",
        "unit_of_measure": getattr(product, "unit_of_measure", "PCS") or "PCS",
        "attributes": attributes,
        "base_specs": getattr(product, "base_specs", None) or attributes or {},
        "description": getattr(product, "description", "") or "",
        "stock_item_type": getattr(inv_profile, "stock_item_type", None) or getattr(product, "item_type", None),
    }
    if include_extended:
        from django.db.models import Q as _Q
        from billing.services.b2b_vendor_sale_service import _resolve_b2b_unit_cost

        resolved_cost, resolved_cost_source = _resolve_b2b_unit_cost(product, inv_profile)
        payload["wholesale_price"] = (
            str(product.wholesale_price)
            if getattr(product, "wholesale_price", None) is not None
            else None
        )
        payload["cost_price"] = (
            f"{resolved_cost:.2f}" if resolved_cost > Decimal("0.00") else None
        )
        payload["cost_source"] = resolved_cost_source or None
        payload["location_available_qty"] = inventory.get("location_available_qty")
        payload["lifecycle_status"] = getattr(product, "lifecycle_status", None)

        merged_accessories: list[dict] = []
        seen_acc_product_ids: set[int] = set()

        # 1. Inventory FinishedGoodAccessoryLink entries (canonical FG accessory setup)
        if inv_profile is not None:
            fg_links = (
                FinishedGoodAccessoryLink.objects.filter(finished_good=inv_profile)
                .select_related("accessory__product", "variant_group", "sourcing_vendor")
                .prefetch_related("variant_group__variants__product")
                .order_by("sort_order", "id")
            )
            for link in fg_links:
                s_type = getattr(link, "sourcing_type", "SUPPLIED_WITH_PARENT") or "SUPPLIED_WITH_PARENT"
                s_vendor_name = link.sourcing_vendor.name if getattr(link, "sourcing_vendor", None) else ""
                c_mode = getattr(link, "charge_mode", "FREE") or "FREE"
                if link.accessory_id and link.accessory.product_id:
                    acc_prod = link.accessory.product
                    if acc_prod.id in seen_acc_product_ids:
                        continue
                    seen_acc_product_ids.add(acc_prod.id)
                    merged_accessories.append({
                        "id": acc_prod.id,
                        "name": acc_prod.name,
                        "product_code": acc_prod.product_code,
                        "sku": link.accessory.sku or acc_prod.sku,
                        "quantity": str(link.quantity or "1.000"),
                        "included_in_price": c_mode == "FREE",
                        "charge_mode": c_mode,
                        "sale_price": str(link.sale_price or "0.00"),
                        "sourcing_type": s_type,
                        "sourcing_vendor_id": link.sourcing_vendor_id,
                        "sourcing_vendor_name": s_vendor_name,
                        "is_supplied_with_parent": s_type == "SUPPLIED_WITH_PARENT",
                    })
                elif link.variant_group_id:
                    first_var = (
                        link.variant_group.variants.filter(is_active=True)
                        .select_related("product")
                        .order_by("variant_label", "product__name")
                        .first()
                    )
                    if first_var and first_var.product_id and first_var.product_id not in seen_acc_product_ids:
                        seen_acc_product_ids.add(first_var.product_id)
                        merged_accessories.append({
                            "id": first_var.product_id,
                            "name": link.variant_group.name or first_var.product.name,
                            "product_code": link.variant_group.code or first_var.product.product_code,
                            "sku": first_var.sku or first_var.product.sku,
                            "quantity": str(link.quantity or "1.000"),
                            "included_in_price": c_mode == "FREE",
                            "charge_mode": c_mode,
                            "sale_price": str(link.sale_price or "0.00"),
                            "sourcing_type": s_type,
                            "sourcing_vendor_id": link.sourcing_vendor_id,
                            "sourcing_vendor_name": s_vendor_name,
                            "is_supplied_with_parent": s_type == "SUPPLIED_WITH_PARENT",
                        })

        # 2. Legacy/PIM ProductRelationship entries not already represented
        acc_q = _Q(product_id=product.id, relationship_type="ACCESSORY", parent_variant__isnull=True)
        sku = getattr(product, "sku", None) or ""
        if sku:
            acc_q = acc_q | _Q(parent_variant_sku=sku, relationship_type="ACCESSORY")

        accessories = (
            ProductRelationship.objects.filter(acc_q)
            .select_related("related_product", "sourcing_vendor")
            .order_by("id")
        )
        for rel in accessories:
            if not rel.related_product_id or rel.related_product_id in seen_acc_product_ids:
                continue
            seen_acc_product_ids.add(rel.related_product_id)
            merged_accessories.append({
                "id": rel.related_product_id,
                "name": rel.related_product.name,
                "product_code": rel.related_product.product_code,
                "sku": rel.related_product.sku,
                "quantity": str(rel.quantity),
                "included_in_price": rel.is_price_included_in_parent,
                "charge_mode": getattr(rel, "charge_mode", "FREE") or "FREE",
                "sale_price": str(getattr(rel, "sale_price", Decimal("0.00")) or "0.00"),
                "sourcing_type": getattr(rel, "sourcing_type", "SUPPLIED_WITH_PARENT") or "SUPPLIED_WITH_PARENT",
                "sourcing_vendor_id": rel.sourcing_vendor_id,
                "sourcing_vendor_name": rel.sourcing_vendor.name if getattr(rel, "sourcing_vendor", None) else "",
                "is_supplied_with_parent": (getattr(rel, "sourcing_type", "") or "SUPPLIED_WITH_PARENT") == "SUPPLIED_WITH_PARENT",
            })
        payload["accessories"] = merged_accessories
    return payload


class _DirectSalePreviewLineSerializer(serializers.Serializer):
    product_id = serializers.IntegerField(required=True)
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3)
    unit_price = serializers.DecimalField(max_digits=12, decimal_places=2)
    discount_amount = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, default=Decimal("0.00"))
    tax_rate = serializers.DecimalField(max_digits=6, decimal_places=2, required=False, default=Decimal("0.00"))


class _DirectSalePreviewSerializer(serializers.Serializer):
    lines = _DirectSalePreviewLineSerializer(many=True, allow_empty=False)
    paid_amount = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, default=Decimal("0.00"))


class AdminBillingProductSearchView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        q = (request.query_params.get("q") or "").strip()
        stock_filter = (request.query_params.get("stock") or "all").strip().lower()
        include_inactive = request.query_params.get("include_inactive") in {"1", "true", "yes"}
        include_inventory = request.query_params.get("include_inventory") in {"1", "true", "yes"}
        is_direct_sale_enabled = request.query_params.get("direct_sale_enabled")
        stock_location_id = _as_int(request.query_params.get("stock_location_id"), 0) or None
        page = max(_as_int(request.query_params.get("page"), 1), 1)
        page_size = min(max(_as_int(request.query_params.get("page_size"), 25), 1), 100)
        queryset = _product_search_queryset(q)
        if not include_inactive:
            queryset = queryset.filter(is_active=True)
        if is_direct_sale_enabled in {"1", "true", "yes"}:
            queryset = queryset.filter(is_direct_sale_enabled=True)
        requested_item_type = (
            request.query_params.get("stock_item_type") or request.query_params.get("item_type") or ""
        ).strip().upper()
        if requested_item_type in {"FINISHED_GOOD", "ACCESSORY", "RAW_MATERIAL", "SERVICE"}:
            queryset = queryset.filter(
                Q(inventory_profile__stock_item_type=requested_item_type)
                | Q(inventory_profile__isnull=True, item_type=requested_item_type)
            )

        rows = []
        start = (page - 1) * page_size
        end = start + page_size
        page_products = list(queryset[start:end])
        open_need_counts = _open_need_counts_map([p.id for p in page_products])
        for product in page_products:
            row = _serialize_product_row(
                product,
                include_extended=True,
                stock_location_id=stock_location_id,
                request=request,
                open_need_counts=open_need_counts,
            )
            if not _matches_stock_filter(row, stock_filter):
                continue
            if include_inventory:
                inventory_item = getattr(product, "inventory_profile", None)
                row["inventory_item_id"] = getattr(inventory_item, "id", None)
                row["sku"] = getattr(inventory_item, "sku", None)
                row["current_stock_qty"] = row["inventory_status"]["available"]
                row["stock_tracking_enabled"] = bool(getattr(inventory_item, "stock_tracking_enabled", False))
                row["delivery_stock_bridge_enabled"] = bool(getattr(inventory_item, "delivery_stock_bridge_enabled", False))
                row["inventory_ready"] = bool(inventory_item is not None)
                row["is_emi_enabled"] = bool(getattr(product, "is_emi_enabled", False))
                row["is_rent_enabled"] = bool(getattr(product, "is_rent_enabled", False))
                row["is_lease_enabled"] = bool(getattr(product, "is_lease_enabled", False))
            rows.append(row)
        return Response({"count": queryset.count(), "page": page, "page_size": page_size, "results": rows})


class CashierBillingProductSearchView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsCashierOrAdmin]

    def get(self, request):
        q = (request.query_params.get("q") or "").strip()
        stock_filter = (request.query_params.get("stock") or "all").strip().lower()
        include_all = (request.query_params.get("include_all") or "").strip().lower() in {"1", "true", "yes"}
        queryset = _product_search_queryset(q).filter(is_active=True)
        if not include_all:
            queryset = queryset.filter(is_direct_sale_enabled=True)

        branch_ids = assigned_branch_ids_for_user(request.user)
        scoped_branch_id = branch_ids[0] if branch_ids else None

        page_products = list(queryset[:100])
        open_need_counts = _open_need_counts_map([p.id for p in page_products])
        rows = []
        for product in page_products:
            row = _serialize_product_row(
                product,
                include_extended=False,
                branch_id=scoped_branch_id,
                request=request,
                open_need_counts=open_need_counts,
            )
            if not _matches_stock_filter(row, stock_filter):
                continue
            rows.append(row)
        return Response({"count": len(rows), "results": rows})


class CashierProductCatalogView(APIView):
    """
    Zero-cost cashier catalog across ALL active products (EMI, Rent, Lease, Direct Sale).
    Excludes cost_price, standard_unit_cost, purchase_unit_cost, wholesale_price, and margin fields.
    """

    permission_classes = [permissions.IsAuthenticated, IsCashierOrAdmin]

    def get(self, request):
        q = (request.query_params.get("q") or "").strip()
        stock_filter = (request.query_params.get("stock") or "all").strip().lower()
        plan_type = (request.query_params.get("plan_type") or "ALL").strip().upper()
        page = max(_as_int(request.query_params.get("page"), 1), 1)
        page_size = min(max(_as_int(request.query_params.get("page_size"), 50), 1), 150)

        queryset = _product_search_queryset(q).filter(is_active=True)
        if plan_type == "EMI":
            queryset = queryset.filter(is_emi_enabled=True)
        elif plan_type == "RENT":
            queryset = queryset.filter(is_rent_enabled=True)
        elif plan_type == "LEASE":
            queryset = queryset.filter(is_lease_enabled=True)
        elif plan_type == "DIRECT_SALE":
            queryset = queryset.filter(is_direct_sale_enabled=True)

        branch_ids = assigned_branch_ids_for_user(request.user)
        scoped_branch_id = branch_ids[0] if branch_ids else None

        catalog_products = list(queryset)
        open_need_counts = _open_need_counts_map([p.id for p in catalog_products])
        filtered_rows = []
        for product in catalog_products:
            row = _serialize_product_row(
                product,
                include_extended=False,
                branch_id=scoped_branch_id,
                request=request,
                open_need_counts=open_need_counts,
            )
            if not _matches_stock_filter(row, stock_filter):
                continue
            filtered_rows.append(row)

        total_count = len(filtered_rows)
        start = (page - 1) * page_size
        end = start + page_size
        return Response(
            {
                "count": total_count,
                "page": page,
                "page_size": page_size,
                "branch_id": scoped_branch_id,
                "results": filtered_rows[start:end],
            }
        )


class _BaseDirectSalePreviewView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        serializer = _DirectSalePreviewSerializer(data=request.data or {})
        serializer.is_valid(raise_exception=True)
        lines = serializer.validated_data["lines"]
        paid_amount = serializer.validated_data.get("paid_amount") or Decimal("0.00")

        product_map = {
            p.id: p
            for p in Product.objects.select_related("inventory_profile").filter(
                id__in=[line["product_id"] for line in lines]
            )
        }
        preview_lines = []
        subtotal = Decimal("0.00")
        discount_total = Decimal("0.00")
        tax_total = Decimal("0.00")
        grand_total = Decimal("0.00")
        stock_warnings = []
        requirements_preview = []
        for line in lines:
            product = product_map.get(line["product_id"])
            if product is None:
                raise serializers.ValidationError({"lines": [f"Unknown product_id: {line['product_id']}"]})
            quantity = line["quantity"]
            unit_price = line["unit_price"]
            discount_amount = line.get("discount_amount") or Decimal("0.00")
            tax_rate = line.get("tax_rate") or Decimal("0.00")

            line_subtotal = (quantity * unit_price).quantize(Decimal("0.01"))
            taxable = max(Decimal("0.00"), (line_subtotal - discount_amount).quantize(Decimal("0.01")))
            line_tax = (taxable * tax_rate / Decimal("100")).quantize(Decimal("0.01"))
            line_total = (taxable + line_tax).quantize(Decimal("0.01"))

            subtotal += line_subtotal
            discount_total += discount_amount
            tax_total += line_tax
            grand_total += line_total

            inventory_item = getattr(product, "inventory_profile", None)
            available = inventory_item.available_qty() if inventory_item is not None else Decimal("0")
            shortage = max(Decimal("0"), quantity - available)
            if shortage > Decimal("0"):
                stock_warnings.append(
                    {
                        "product_id": product.id,
                        "product_name": product.name,
                        "requested_quantity": f"{quantity:.3f}",
                        "available_quantity": f"{available:.3f}",
                        "shortage_quantity": f"{shortage:.3f}",
                        "message": "Product not available in inventory. Requirement will be sent to admin inventory dashboard.",
                    }
                )
                requirements_preview.append(
                    {
                        "product_id": product.id,
                        "required_quantity": f"{quantity:.3f}",
                        "available_quantity": f"{available:.3f}",
                        "shortage_quantity": f"{shortage:.3f}",
                        "source_module": "DIRECT_SALE",
                        "status": PurchaseNeedStatus.OPEN,
                    }
                )

            preview_lines.append(
                {
                    "product_id": product.id,
                    "product_name": product.name,
                    "sku": product.sku or product.product_code,
                    "quantity": f"{quantity:.3f}",
                    "unit_price": str(unit_price),
                    "discount_amount": str(discount_amount),
                    "tax_rate": str(tax_rate),
                    "line_total": str(line_total),
                    "requires_purchase": shortage > Decimal("0"),
                }
            )

        grand_total = grand_total.quantize(Decimal("0.01"))
        paid_amount = paid_amount.quantize(Decimal("0.01"))
        return Response(
            {
                "line_totals": preview_lines,
                "subtotal": str(subtotal.quantize(Decimal("0.01"))),
                "discount_total": str(discount_total.quantize(Decimal("0.01"))),
                "tax_total": str(tax_total.quantize(Decimal("0.01"))),
                "grand_total": str(grand_total),
                "stock_warnings": stock_warnings,
                "inventory_requirements_preview": requirements_preview,
                "payment_balance_preview": {
                    "paid_amount": str(paid_amount),
                    "balance_due": str((grand_total - paid_amount).quantize(Decimal("0.01"))),
                },
            }
        )


class AdminDirectSalePreviewView(_BaseDirectSalePreviewView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]


class CashierDirectSalePreviewView(_BaseDirectSalePreviewView):
    permission_classes = [permissions.IsAuthenticated, IsCashierOrAdmin]


class AdminInventoryRequirementListView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        queryset = PurchaseNeed.objects.select_related("product", "warehouse", "customer").order_by("-created_at", "-id")
        status_filter = (request.query_params.get("status") or "").strip().upper()
        source_module = (request.query_params.get("source_module") or "").strip().upper()
        product_id = request.query_params.get("product")
        priority = (request.query_params.get("priority") or "").strip().upper()
        date_from = (request.query_params.get("date_from") or "").strip()
        date_to = (request.query_params.get("date_to") or "").strip()
        if status_filter:
            queryset = queryset.filter(status=status_filter)
        if source_module:
            queryset = queryset.filter(source_module=source_module)
        if product_id:
            queryset = queryset.filter(product_id=product_id)
        if priority:
            queryset = queryset.filter(priority=priority)
        if date_from:
            queryset = queryset.filter(created_at__date__gte=date_from)
        if date_to:
            queryset = queryset.filter(created_at__date__lte=date_to)
        rows = []
        for need in queryset[:200]:
            sale = None
            if need.source_module == PurchaseNeed.SourceModule.DIRECT_SALE and str(need.source_object_id or "").isdigit():
                sale = (
                    DirectSale.objects.select_related("customer")
                    .prefetch_related("billing_invoices")
                    .filter(pk=int(need.source_object_id))
                    .first()
                )
            sale_state = get_direct_sale_operational_state(sale) if sale else None
            rows.append(
                {
                    "id": need.id,
                    "product_id": need.product_id,
                    "product_name": need.product.name,
                    "required_quantity": str(need.required_quantity),
                    "available_quantity": str(need.available_quantity),
                    "shortage_quantity": str(need.shortage_quantity),
                    "source_module": need.source_module,
                    "source_object_id": need.source_object_id,
                    "customer_id": need.customer_id,
                    "customer_name": getattr(getattr(need, "customer", None), "name", None),
                    "status": need.status,
                    "priority": need.priority,
                    "note": need.note,
                    "sale_id": sale.id if sale else None,
                    "sale_no": sale.sale_no if sale else None,
                    "invoice_id": sale_state["invoice_id"] if sale_state else None,
                    "invoice_number": sale_state["invoice_number"] if sale_state else None,
                    "operational_state": sale_state["operational_state"] if sale_state else None,
                    "next_actions": sale_state["next_actions"] if sale_state else [],
                    "created_at": need.created_at,
                }
            )
        return Response({"count": len(rows), "results": rows}, status=status.HTTP_200_OK)
