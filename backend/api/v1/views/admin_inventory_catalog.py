"""
Admin inventory catalog views:
  - Finished Goods profile list + detail
  - Raw Materials list
  - Accessories list
  - Service Catalog CRUD
  - Finished-Good ↔ Accessory link CRUD
  - Finished-Good ↔ Service link CRUD
"""
from __future__ import annotations

from decimal import Decimal

from django.db import transaction
from django.db.models import DecimalField, ExpressionWrapper, F, Q, Sum, Value
from django.db.models.functions import Coalesce
from inventory.models import SOFT_HOLD_MOVEMENT_TYPES
from django.shortcuts import get_object_or_404
from rest_framework import permissions, serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView

from api.v1.permissions import IsAdmin
from products_pim.serializers import (
    operational_product_prefetch_paths,
    resolve_operational_product_display_name,
    resolve_operational_product_image_url,
)
from inventory.models import (
    FGAccessoryChargeMode,
    FGServiceChargeMode,
    FinishedGoodAccessoryLink,
    FinishedGoodServiceLink,
    InventoryItem,
    InventoryItemType,
    ServiceCatalogItem,
    ServiceCatalogItemStatus,
    ServiceCatalogMaterial,
    ServiceCatalogStaffAssignment,
    ServiceFulfillmentMode,
    ServiceType,
)
from inventory.services.service_catalog_list_service import (
    build_service_catalog_list,
    serialize_service_catalog_item,
)

MONEY_ZERO = Decimal("0.00")
QUANTITY_ZERO = Decimal("0.000")
_SOFT_HOLDS = list(SOFT_HOLD_MOVEMENT_TYPES)


def _annotate_stock_qty(qs):
    """Annotate queryset with physical_qty = opening + sum(in) - sum(out), excluding soft-holds."""
    return qs.annotate(
        _ledger_in=Coalesce(
            Sum("stock_ledger__quantity_in", filter=~Q(stock_ledger__movement_type__in=_SOFT_HOLDS)),
            Value(QUANTITY_ZERO),
            output_field=DecimalField(),
        ),
        _ledger_out=Coalesce(
            Sum("stock_ledger__quantity_out", filter=~Q(stock_ledger__movement_type__in=_SOFT_HOLDS)),
            Value(QUANTITY_ZERO),
            output_field=DecimalField(),
        ),
    ).annotate(
        physical_qty=ExpressionWrapper(
            Coalesce(F("opening_stock_qty"), Value(QUANTITY_ZERO), output_field=DecimalField()) + F("_ledger_in") - F("_ledger_out"),
            output_field=DecimalField(),
        )
    )


# ---------------------------------------------------------------------------
# Serializers
# ---------------------------------------------------------------------------

class ServiceCatalogItemSerializer(serializers.ModelSerializer):
    class Meta:
        model = ServiceCatalogItem
        fields = [
            "id", "code", "name", "description", "category", "service_type",
            "standard_price", "tax_rate_percent", "status",
            "hsn_sac_code", "notes",
            "fulfillment_mode", "third_party_vendor", "third_party_provider_name",
            "third_party_provider_phone", "third_party_provider_details",
            "estimated_labour_cost", "estimated_material_cost",
            "estimated_other_cost", "estimated_duration_hours",
            "created_at", "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]


class ServiceCatalogItemWriteSerializer(serializers.ModelSerializer):
    class Meta:
        model = ServiceCatalogItem
        fields = [
            "code", "name", "description", "category", "service_type",
            "standard_price", "tax_rate_percent", "status",
            "hsn_sac_code", "notes",
            "fulfillment_mode", "third_party_vendor", "third_party_provider_name",
            "third_party_provider_phone", "third_party_provider_details",
            "estimated_labour_cost", "estimated_material_cost",
            "estimated_other_cost", "estimated_duration_hours",
        ]


class FGAccessoryLinkSerializer(serializers.ModelSerializer):
    accessory_id = serializers.IntegerField(source="accessory.id", read_only=True)
    accessory_name = serializers.CharField(source="accessory.product.name", read_only=True)
    accessory_sku = serializers.CharField(source="accessory.sku", read_only=True, allow_null=True)
    accessory_code = serializers.CharField(source="accessory.product.product_code", read_only=True)
    accessory_inv_id = serializers.IntegerField(source="accessory.id", read_only=True)

    class Meta:
        model = FinishedGoodAccessoryLink
        fields = [
            "id", "finished_good", "accessory", "accessory_id",
            "accessory_name", "accessory_sku", "accessory_code", "accessory_inv_id",
            "charge_mode", "sale_price", "is_default_included", "quantity",
            "sort_order", "notes", "created_at", "updated_at",
        ]
        read_only_fields = [
            "id", "accessory_id", "accessory_name", "accessory_sku",
            "accessory_code", "accessory_inv_id", "created_at", "updated_at",
        ]


class FGAccessoryLinkWriteSerializer(serializers.Serializer):
    accessory = serializers.PrimaryKeyRelatedField(
        queryset=InventoryItem.objects.filter(stock_item_type=InventoryItemType.ACCESSORY),
    )
    charge_mode = serializers.ChoiceField(choices=FGAccessoryChargeMode.choices, default=FGAccessoryChargeMode.FREE)
    sale_price = serializers.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO, min_value=MONEY_ZERO)
    is_default_included = serializers.BooleanField(default=True)
    quantity = serializers.DecimalField(max_digits=8, decimal_places=3, default=Decimal("1.000"), min_value=Decimal("0.001"), required=False)
    sort_order = serializers.IntegerField(default=1, min_value=1)
    notes = serializers.CharField(max_length=255, allow_blank=True, default="")

    def validate(self, attrs):
        mode = attrs.get("charge_mode", FGAccessoryChargeMode.FREE)
        price = attrs.get("sale_price", MONEY_ZERO)
        if mode == FGAccessoryChargeMode.CHARGEABLE and (price is None or price <= MONEY_ZERO):
            raise serializers.ValidationError({"sale_price": "Sale price is required when charge mode is Chargeable."})
        if mode == FGAccessoryChargeMode.FREE:
            attrs["sale_price"] = MONEY_ZERO
        return attrs


class FGServiceLinkSerializer(serializers.ModelSerializer):
    service_code = serializers.CharField(source="service.code", read_only=True)
    service_name = serializers.CharField(source="service.name", read_only=True)
    service_category = serializers.CharField(source="service.category", read_only=True)
    service_type = serializers.CharField(source="service.service_type", read_only=True)
    service_standard_price = serializers.DecimalField(
        source="service.standard_price", max_digits=12, decimal_places=2, read_only=True,
    )
    service_hsn_sac_code = serializers.CharField(source="service.hsn_sac_code", read_only=True)
    service_tax_rate_percent = serializers.DecimalField(
        source="service.tax_rate_percent", max_digits=5, decimal_places=2, read_only=True,
    )

    class Meta:
        model = FinishedGoodServiceLink
        fields = [
            "id", "finished_good", "service",
            "service_code", "service_name", "service_category", "service_type",
            "service_standard_price", "service_hsn_sac_code", "service_tax_rate_percent",
            "charge_mode", "sale_price", "is_default_included",
            "sort_order", "notes", "created_at", "updated_at",
        ]
        read_only_fields = [
            "id", "service_code", "service_name", "service_category", "service_type",
            "service_standard_price", "service_hsn_sac_code", "service_tax_rate_percent",
            "created_at", "updated_at",
        ]


class FGServiceLinkWriteSerializer(serializers.Serializer):
    service = serializers.PrimaryKeyRelatedField(
        queryset=ServiceCatalogItem.objects.filter(status=ServiceCatalogItemStatus.ACTIVE),
    )
    charge_mode = serializers.ChoiceField(choices=FGServiceChargeMode.choices, default=FGServiceChargeMode.FREE)
    sale_price = serializers.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO, min_value=MONEY_ZERO)
    is_default_included = serializers.BooleanField(default=True)
    sort_order = serializers.IntegerField(default=1, min_value=1)
    notes = serializers.CharField(max_length=255, allow_blank=True, default="")

    def validate(self, attrs):
        mode = attrs.get("charge_mode", FGServiceChargeMode.FREE)
        if mode == FGServiceChargeMode.FREE:
            attrs["sale_price"] = MONEY_ZERO
        return attrs


def _inventory_item_summary(
    item: InventoryItem,
    *,
    reserved_qty: Decimal | None = None,
    location_breakdown: list[dict] | None = None,
) -> dict:
    from inventory.services.stock_on_hand_service import (
        _resolve_category_and_subcategory,
        _resolve_item_pricing,
        _resolve_pim_product,
        extract_inventory_item_attributes,
    )

    prod = item.product
    physical_qty = getattr(item, "physical_qty", None)
    if physical_qty is None:
        physical_qty = item.current_stock_quantity()
    physical_dec = Decimal(str(physical_qty or "0"))
    reserved_dec = reserved_qty if reserved_qty is not None else item.reserved_qty()
    available_dec = max(QUANTITY_ZERO, physical_dec - reserved_dec)
    cost, price = _resolve_item_pricing(item)
    valuation_total = (physical_dec * cost).quantize(Decimal("0.01")) if physical_dec > QUANTITY_ZERO else MONEY_ZERO
    cat_name, subcat_name = _resolve_category_and_subcategory(item)
    attrs_map = extract_inventory_item_attributes(item)
    attrs_list = [{"name": k, "value": v} for k, v in attrs_map.items()]
    pim_var = getattr(prod, "pim_variant", None)
    pim_prod = _resolve_pim_product(prod)
    brand = (getattr(pim_var, "brand", "") or "").strip() or (getattr(prod, "brand", "") or "").strip() or (getattr(pim_prod, "brand", "") or "").strip()
    display_name = resolve_operational_product_display_name(prod) or prod.name
    thumb_url = resolve_operational_product_image_url(prod)

    return {
        "id": item.id,
        "product_id": prod.id,
        "pim_product_id": pim_prod.id if pim_prod else None,
        "product_code": prod.product_code,
        "product_name": display_name,
        "thumbnail_url": thumb_url,
        "image_url": thumb_url,
        "brand": brand,
        "sku": item.sku,
        "stock_item_type": item.stock_item_type,
        "unit_of_measure": item.unit_of_measure,
        "stock_tracking_enabled": item.stock_tracking_enabled,
        "stock_tracking_status": InventoryItem.live_stock_tracking_status(item.stock_tracking_status, physical_qty),
        "standard_unit_cost": str(item.standard_unit_cost or cost or "0.00"),
        "reorder_level_qty": str(item.reorder_level_qty),
        "valuation_method": item.valuation_method,
        "barcode": item.barcode,
        "is_active": getattr(prod, "is_active", True),
        "category": cat_name if cat_name != "Uncategorized" else "",
        "subcategory": subcat_name,
        "base_price": str(price),
        "physical_qty": str(physical_dec),
        "reserved_qty": str(reserved_dec),
        "available_qty": str(available_dec),
        "valuation_total": str(valuation_total),
        "attributes": attrs_list,
        "attributes_map": attrs_map,
        "default_location_name": item.default_stock_location.name if item.default_stock_location_id else None,
        "location_breakdown": location_breakdown if location_breakdown is not None else [],
        "variant_group": item.variant_group_id,
        "variant_group_name": item.variant_group.name if item.variant_group_id else None,
        "variant_group_code": item.variant_group.code if item.variant_group_id else None,
        "variant_label": item.variant_label or "",
    }


def _filtered_catalog_list(request, *, item_type: str, extra_row_fn):
    from inventory.services.stock_on_hand_service import (
        _apply_sort,
        _build_location_breakdown_map,
        _build_reserved_map,
        _item_matches_attributes,
        _parse_attribute_filters,
        _resolve_item_pricing,
    )
    from inventory.services.stock_service import attach_bulk_stock_quantities

    loc_raw = (request.query_params.get("location_id") or "").strip()
    location_id = int(loc_raw) if loc_raw.isdigit() else None

    qs = (
        InventoryItem.objects
        .filter(stock_item_type=item_type)
        .select_related(
            "product",
            "product__category_master",
            "product__subcategory_master",
            "product__pim_variant",
            "product__pim_variant__product",
            "product__pim_variant__product__category",
            "product__pim_variant__product__subcategory",
            "default_stock_location",
            "variant_group",
        )
        .prefetch_related(
            "accessory_links",
            "service_links",
            *operational_product_prefetch_paths("product"),
            "product__pim__category",
            "product__pim__subcategory",
        )
        .order_by("product__name", "id")
    )
    qs = _annotate_stock_qty(qs)

    q = (request.query_params.get("q") or request.query_params.get("search") or "").strip()
    if q:
        qs = qs.filter(
            Q(product__name__icontains=q)
            | Q(product__product_code__icontains=q)
            | Q(sku__icontains=q)
            | Q(barcode__icontains=q)
            | Q(variant_label__icontains=q)
            | Q(variant_group__name__icontains=q)
            | Q(product__category__icontains=q)
            | Q(product__subcategory__icontains=q)
            | Q(product__base_specs__icontains=q)
            | Q(product__pim_variant__attribute_values__value_text__icontains=q)
            | Q(product__pim__attributes__value_text__icontains=q)
        ).distinct()

    tracking_status = (request.query_params.get("tracking_status") or "").strip().upper()
    if tracking_status:
        qs = qs.filter(stock_tracking_status=tracking_status)

    category = (request.query_params.get("category") or "").strip()
    if category and category != "ALL":
        qs = qs.filter(
            Q(product__category__iexact=category)
            | Q(product__category_master__name__iexact=category)
            | Q(product__pim_variant__product__category__name__iexact=category)
            | Q(product__pim__category__name__iexact=category)
        ).distinct()

    subcategory = (request.query_params.get("subcategory") or "").strip()
    if subcategory and subcategory != "ALL":
        qs = qs.filter(
            Q(product__subcategory__iexact=subcategory)
            | Q(product__subcategory_master__name__iexact=subcategory)
            | Q(product__pim_variant__product__subcategory__name__iexact=subcategory)
            | Q(product__pim__subcategory__name__iexact=subcategory)
        ).distinct()

    stock_status = (request.query_params.get("stock_status") or "").strip().lower()
    if stock_status == "in_stock":
        qs = qs.filter(physical_qty__gt=QUANTITY_ZERO)
    elif stock_status == "low_stock":
        qs = qs.filter(physical_qty__gt=QUANTITY_ZERO, physical_qty__lte=F("reorder_level_qty"), reorder_level_qty__gt=QUANTITY_ZERO)
    elif stock_status == "out_of_stock":
        qs = qs.filter(physical_qty__lte=QUANTITY_ZERO)

    attr_pairs = _parse_attribute_filters(
        attribute_key=(request.query_params.get("attribute_key") or "").strip(),
        attribute_value=(request.query_params.get("attribute_value") or "").strip(),
        attribute_filters=(request.query_params.get("attribute_filters") or "").strip() or None,
    )
    items_all = list(qs)
    if attr_pairs:
        items_all = [it for it in items_all if _item_matches_attributes(it, attr_pairs)]

    reserved_map = _build_reserved_map(item_ids=[it.id for it in items_all], location_id=location_id)
    sort_by = (request.query_params.get("sort_by") or "").strip()
    if sort_by:
        items_all = _apply_sort(items_all, sort_by, reserved_map)

    # Summary KPIs over all filtered items
    tot_phys = QUANTITY_ZERO
    tot_res = QUANTITY_ZERO
    tot_avail = QUANTITY_ZERO
    tot_val = MONEY_ZERO
    in_stock_cnt = 0
    low_stock_cnt = 0
    out_of_stock_cnt = 0

    for it in items_all:
        p = Decimal(str(getattr(it, "physical_qty", 0) or 0))
        r = reserved_map.get(it.id, QUANTITY_ZERO)
        a = max(QUANTITY_ZERO, p - r)
        reord = Decimal(str(it.reorder_level_qty or 0))
        cost, _ = _resolve_item_pricing(it)
        tot_phys += p
        tot_res += r
        tot_avail += a
        if p > QUANTITY_ZERO:
            tot_val += (p * cost).quantize(Decimal("0.01"))
        if p <= QUANTITY_ZERO:
            out_of_stock_cnt += 1
        elif reord > QUANTITY_ZERO and p <= reord:
            low_stock_cnt += 1
        else:
            in_stock_cnt += 1

    page = max(1, int(request.query_params.get("page", 1)))
    page_size = min(100, max(10, int(request.query_params.get("page_size", 20))))
    offset = (page - 1) * page_size
    total = len(items_all)
    page_items = items_all[offset: offset + page_size]

    attach_bulk_stock_quantities(page_items)
    loc_map = _build_location_breakdown_map([it.id for it in page_items])

    results = []
    for it in page_items:
        d = _inventory_item_summary(
            it,
            reserved_qty=reserved_map.get(it.id, QUANTITY_ZERO),
            location_breakdown=loc_map.get(it.id, []),
        )
        extra_row_fn(it, d)
        results.append(d)

    return {
        "count": total,
        "page": page,
        "page_size": page_size,
        "num_pages": max(1, (total + page_size - 1) // page_size),
        "summary": {
            "total_skus": total,
            "in_stock_count": in_stock_cnt,
            "low_stock_count": low_stock_cnt,
            "out_of_stock_count": out_of_stock_cnt,
            "total_physical_qty": str(tot_phys),
            "total_reserved_qty": str(tot_res),
            "total_available_qty": str(tot_avail),
            "total_value": str(tot_val),
        },
        "results": results,
    }


def _paginate(queryset, request, serializer_fn):
    page = max(1, int(request.query_params.get("page", 1)))
    page_size = min(100, max(10, int(request.query_params.get("page_size", 20))))
    offset = (page - 1) * page_size
    total = queryset.count()
    items = queryset[offset: offset + page_size]
    return {
        "count": total,
        "page": page,
        "page_size": page_size,
        "num_pages": max(1, (total + page_size - 1) // page_size),
        "results": [serializer_fn(i) for i in items],
    }


# ---------------------------------------------------------------------------
# Service Catalog CRUD
# ---------------------------------------------------------------------------

def _apply_service_catalog_nested_relations(item: ServiceCatalogItem, data: dict) -> None:
    """Persist attached default raw materials and workforce staff/labour assignments."""
    materials_updated = False
    if "default_materials" in data and isinstance(data.get("default_materials"), list):
        materials_updated = True
        item.default_materials.all().delete()
        for idx, row in enumerate(data["default_materials"], start=1):
            if not isinstance(row, dict):
                continue
            inv_id = row.get("inventory_item_id") or row.get("inventory_item")
            inv_item = None
            if inv_id not in (None, ""):
                inv_item = InventoryItem.objects.select_related("product").filter(pk=inv_id).first()
            name = (
                row.get("material_name")
                or (inv_item.product.name if inv_item and inv_item.product_id else (inv_item.sku if inv_item else ""))
                or ""
            ).strip()
            if not name:
                continue
            uom = (row.get("unit_of_measure") or (inv_item.unit_of_measure if inv_item else "PCS") or "PCS").strip()
            qty = Decimal(str(row.get("default_quantity") or row.get("quantity") or "1.000")).quantize(Decimal("0.001"))
            if qty <= QUANTITY_ZERO:
                qty = Decimal("1.000")
            raw_cost = row.get("estimated_unit_cost", row.get("unit_cost"))
            if raw_cost in (None, "") and inv_item is not None:
                unit_cost = Decimal(str(inv_item.standard_unit_cost or inv_item.purchase_unit_cost or MONEY_ZERO)).quantize(Decimal("0.01"))
            else:
                unit_cost = Decimal(str(raw_cost if raw_cost not in (None, "") else MONEY_ZERO)).quantize(Decimal("0.01"))
            is_billable = bool(row.get("is_billable_to_customer", False))
            cust_charge = (
                Decimal(str(row.get("customer_charge_amount") or MONEY_ZERO)).quantize(Decimal("0.01"))
                if is_billable
                else MONEY_ZERO
            )
            ServiceCatalogMaterial.objects.create(
                service=item,
                inventory_item=inv_item,
                material_name=name,
                unit_of_measure=uom,
                default_quantity=qty,
                estimated_unit_cost=max(MONEY_ZERO, unit_cost),
                is_billable_to_customer=is_billable,
                customer_charge_amount=max(MONEY_ZERO, cust_charge),
                sort_order=int(row.get("sort_order") or idx),
                notes=(row.get("notes") or "")[:255],
            )
        if not item.default_materials.exists() and "estimated_material_cost" not in data:
            item.estimated_material_cost = MONEY_ZERO

    if item.fulfillment_mode == ServiceFulfillmentMode.THIRD_PARTY:
        # 3rd-party service does not require internal staff; clear staff rows if mode switched.
        if "staff_assignments" in data or item.staff_assignments.exists():
            item.staff_assignments.all().delete()
    elif "staff_assignments" in data and isinstance(data.get("staff_assignments"), list):
        from accounting.models import EmployeeProfile
        from service_desk.models import ServiceTechnician

        item.staff_assignments.all().delete()
        for idx, row in enumerate(data["staff_assignments"], start=1):
            if not isinstance(row, dict):
                continue
            emp = None
            tech = None
            emp_id = row.get("employee_id") or row.get("employee")
            tech_id = row.get("technician_id") or row.get("technician")
            if emp_id not in (None, ""):
                emp = EmployeeProfile.objects.filter(pk=emp_id).first()
            if tech_id not in (None, ""):
                tech = ServiceTechnician.objects.select_related("employee").filter(pk=tech_id).first()
            if emp is not None and tech is None:
                tech = ServiceTechnician.objects.filter(employee=emp).first()
            if tech is not None and emp is None and tech.employee_id:
                emp = tech.employee
            staff_name = (
                row.get("staff_name")
                or (emp.name if emp else "")
                or (tech.name if tech else "")
                or ""
            ).strip()
            if not staff_name:
                continue
            staff_phone = (
                row.get("staff_phone")
                or (emp.phone if emp else "")
                or (tech.phone if tech else "")
                or ""
            ).strip()
            role_label = (
                row.get("role_label")
                or (emp.designation if emp and emp.designation else "")
                or (tech.role if tech else "")
                or "TECHNICIAN"
            ).strip()
            raw_charge = row.get("labour_charge")
            if raw_charge in (None, "") and tech is not None:
                labour_charge = Decimal(str(tech.default_labour_rate or MONEY_ZERO)).quantize(Decimal("0.01"))
            else:
                labour_charge = Decimal(str(raw_charge if raw_charge not in (None, "") else MONEY_ZERO)).quantize(Decimal("0.01"))
            ServiceCatalogStaffAssignment.objects.create(
                service=item,
                employee=emp,
                technician=tech,
                staff_name=staff_name,
                staff_phone=staff_phone,
                role_label=role_label,
                labour_charge=max(MONEY_ZERO, labour_charge),
                is_primary=bool(row.get("is_primary", idx == 1)),
                sort_order=int(row.get("sort_order") or idx),
                notes=(row.get("notes") or "")[:255],
            )
        if not item.staff_assignments.exists() and "estimated_labour_cost" not in data:
            item.estimated_labour_cost = MONEY_ZERO

    if materials_updated or ("staff_assignments" in data and item.staff_assignments.exists()):
        item.recalculate_estimated_costs(save=True)
    else:
        item.save(update_fields=["estimated_material_cost", "estimated_labour_cost", "updated_at"])


class AdminServiceCatalogListCreateView(APIView):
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
        search = (request.query_params.get("q") or "").strip()
        status_filter = (request.query_params.get("status") or "").strip().upper()
        category = (request.query_params.get("category") or "").strip()
        service_type = (request.query_params.get("service_type") or "").strip().upper()
        fulfillment_mode = (request.query_params.get("fulfillment_mode") or "").strip().upper()

        # Build the service catalog list with KPI aggregation
        payload = build_service_catalog_list(
            search=search if search else None,
            status=status_filter if status_filter else None,
            category=category if category else None,
            service_type=service_type if service_type else None,
            fulfillment_mode=fulfillment_mode if fulfillment_mode else None,
            page=page,
            page_size=page_size,
        )

        return Response(payload)

    @transaction.atomic
    def post(self, request):
        data = dict(request.data)
        if data.get("third_party_vendor") in ("", None) and data.get("third_party_vendor_id") not in ("", None):
            data["third_party_vendor"] = data["third_party_vendor_id"]
        ser = ServiceCatalogItemWriteSerializer(data=data)
        ser.is_valid(raise_exception=True)
        validated = dict(ser.validated_data)
        if validated.get("fulfillment_mode") == ServiceFulfillmentMode.THIRD_PARTY:
            vendor = validated.get("third_party_vendor")
            p_name = (validated.get("third_party_provider_name") or (vendor.name if vendor else "")).strip()
            p_phone = (validated.get("third_party_provider_phone") or (vendor.phone or vendor.whatsapp if vendor else "")).strip()
            if not p_name or not p_phone:
                return Response(
                    {"detail": "3rd-party service requires provider name and phone number."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        item = ServiceCatalogItem(**validated)
        item.save()
        _apply_service_catalog_nested_relations(item, data)
        item.refresh_from_db()
        return Response(serialize_service_catalog_item(item), status=status.HTTP_201_CREATED)


class AdminServiceCatalogDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def _get(self, pk):
        return get_object_or_404(
            ServiceCatalogItem.objects.select_related("third_party_vendor").prefetch_related(
                "default_materials__inventory_item__product",
                "staff_assignments__employee",
                "staff_assignments__technician",
            ),
            pk=pk,
        )

    def get(self, request, pk):
        return Response(serialize_service_catalog_item(self._get(pk)))

    @transaction.atomic
    def patch(self, request, pk):
        item = self._get(pk)
        data = dict(request.data)
        if "third_party_vendor_id" in data and "third_party_vendor" not in data:
            data["third_party_vendor"] = data["third_party_vendor_id"] or None
        ser = ServiceCatalogItemWriteSerializer(item, data=data, partial=True)
        ser.is_valid(raise_exception=True)
        for k, v in ser.validated_data.items():
            setattr(item, k, v)
        if item.fulfillment_mode == ServiceFulfillmentMode.THIRD_PARTY:
            vendor = item.third_party_vendor
            p_name = (item.third_party_provider_name or (vendor.name if vendor else "")).strip()
            p_phone = (item.third_party_provider_phone or (vendor.phone or vendor.whatsapp if vendor else "")).strip()
            if not p_name or not p_phone:
                return Response(
                    {"detail": "3rd-party service requires provider name and phone number."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        item.save()
        _apply_service_catalog_nested_relations(item, data)
        item.refresh_from_db()
        return Response(serialize_service_catalog_item(self._get(item.pk)))

    @transaction.atomic
    def delete(self, request, pk):
        item = self._get(pk)
        if item.finished_good_links.exists():
            return Response(
                {"detail": "Cannot delete: service is linked to finished goods."},
                status=status.HTTP_409_CONFLICT,
            )
        item.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class AdminServiceCatalogOptionsView(APIView):
    """Lookup options for configuring services: raw materials, worker/labour staff, technicians, 3rd-party vendors."""

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        from accounting.models import EmployeeProfile, Vendor
        from service_desk.models import ServiceTechnician, ServiceTechnicianRole
        from service_desk.services.service_warranty_service import filter_worker_employees

        materials = (
            InventoryItem.objects.select_related("product")
            .filter(
                is_active=True,
                stock_item_type__in=[InventoryItemType.RAW_MATERIAL, InventoryItemType.ACCESSORY],
            )
            .order_by("stock_item_type", "product__name", "id")[:500]
        )
        employees = filter_worker_employees(
            EmployeeProfile.objects.select_related("staff_identity__user")
            .filter(is_active=True)
            .order_by("name", "id")[:300]
        )
        technicians = (
            ServiceTechnician.objects.select_related("employee__staff_identity__user", "staff_user")
            .filter(is_active=True)
            .order_by("role", "name", "id")[:300]
        )
        vendors = Vendor.objects.filter(is_active=True).order_by("name", "id")[:300]

        def _staff_info(emp: EmployeeProfile):
            identity = getattr(emp, "staff_identity", None)
            u = identity.user if identity and identity.user_id else None
            return (
                bool(u is not None and identity.login_enabled),
                u.username if u else None,
            )

        return Response(
            {
                "raw_materials": [
                    {
                        "id": m.id,
                        "sku": m.sku,
                        "name": m.product.name if m.product_id else (m.sku or f"Item #{m.id}"),
                        "stock_item_type": m.stock_item_type,
                        "unit_of_measure": m.unit_of_measure,
                        "unit_cost": str(m.standard_unit_cost or m.purchase_unit_cost or MONEY_ZERO),
                        "current_stock": str(m.current_stock_quantity()),
                    }
                    for m in materials
                ],
                "employees": [
                    {
                        "id": e.id,
                        "employee_code": e.employee_code,
                        "name": e.name,
                        "phone": e.phone,
                        "designation": e.designation,
                        "department": e.department,
                        "employment_type": e.employment_type,
                        "employment_type_label": e.get_employment_type_display(),
                        "has_staff_login": _staff_info(e)[0],
                        "staff_username": _staff_info(e)[1],
                        "base_salary": str(e.base_salary or MONEY_ZERO),
                        "daily_wage_rate": str(e.daily_wage_rate or MONEY_ZERO),
                        "hourly_wage_rate": str(e.hourly_wage_rate or MONEY_ZERO),
                        "piece_rate_amount": str(e.piece_rate_amount or MONEY_ZERO),
                    }
                    for e in employees
                ],
                "technicians": [
                    {
                        "id": t.id,
                        "name": t.name,
                        "phone": t.phone,
                        "role": t.role,
                        "role_label": t.get_role_display(),
                        "engagement_type": t.engagement_type,
                        "engagement_type_label": t.get_engagement_type_display(),
                        "employee_id": t.employee_id,
                        "staff_username": (
                            t.staff_user.username
                            if t.staff_user_id
                            else (
                                t.employee.staff_identity.user.username
                                if t.employee_id and getattr(t.employee, "staff_identity", None)
                                else None
                            )
                        ),
                        "default_labour_rate": str(t.default_labour_rate or MONEY_ZERO),
                    }
                    for t in technicians
                ],
                "vendors": [
                    {
                        "id": v.id,
                        "vendor_code": v.vendor_code,
                        "name": v.name,
                        "phone": v.phone or v.whatsapp or "",
                        "contact_person": v.contact_person,
                        "address": v.address,
                    }
                    for v in vendors
                ],
                "roles": [{"value": k, "label": v} for k, v in ServiceTechnicianRole.choices],
                "service_types": [{"value": v, "label": l} for v, l in ServiceType.choices],
                "fulfillment_modes": [{"value": v, "label": l} for v, l in ServiceFulfillmentMode.choices],
            }
        )


class AdminServiceCatalogSyncPimView(APIView):
    """Synchronize all SERVICE records bi-directionally across ServiceCatalogItem, Product, and PimProduct."""

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        from inventory.services.service_catalog_sync_service import sync_all_services

        stats = sync_all_services()
        return Response({"status": "ok", **stats})


# ---------------------------------------------------------------------------
# Service type choices endpoint (for frontend dropdowns)
# ---------------------------------------------------------------------------

class AdminServiceTypeChoicesView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        return Response({
            "service_types": [{"value": v, "label": l} for v, l in ServiceType.choices],
        })


# ---------------------------------------------------------------------------
# Finished Goods — list + profile detail
# ---------------------------------------------------------------------------

class AdminFinishedGoodsListView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        def _extra(item, d):
            d["accessory_count"] = item.accessory_links.count()
            d["service_count"] = item.service_links.count()
            d["has_bom"] = hasattr(item, "manufacturing_boms") and item.manufacturing_boms.filter(status="ACTIVE").exists()

        return Response(_filtered_catalog_list(request, item_type=InventoryItemType.FINISHED_GOOD, extra_row_fn=_extra))


class AdminFinishedGoodProfileView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, pk):
        item = get_object_or_404(
            InventoryItem.objects
            .select_related("product", "product__category_master", "product__subcategory_master", "default_stock_location")
            .prefetch_related(
                "accessory_links__accessory__product",
                "service_links__service",
                "manufacturing_boms__lines__inventory_item__product",
            ),
            pk=pk,
            stock_item_type=InventoryItemType.FINISHED_GOOD,
        )
        accessories = [FGAccessoryLinkSerializer(lnk).data for lnk in item.accessory_links.all()]
        services = [FGServiceLinkSerializer(lnk).data for lnk in item.service_links.all()]
        active_bom = None
        for bom in item.manufacturing_boms.all():
            if bom.status == "ACTIVE" and bom.is_default:
                active_bom = {
                    "id": bom.id,
                    "bom_no": bom.bom_no,
                    "revision_no": bom.revision_no,
                    "status": bom.status,
                    "lines": [
                        {
                            "id": ln.id,
                            "inventory_item_id": ln.inventory_item_id,
                            "product_name": ln.inventory_item.product.name,
                            "product_code": ln.inventory_item.product.product_code,
                            "item_type": ln.inventory_item.stock_item_type,
                            "quantity_per_unit": str(ln.quantity_per_unit),
                            "wastage_percent": str(ln.wastage_percent),
                            "unit_of_measure": ln.inventory_item.unit_of_measure,
                        }
                        for ln in bom.lines.all()
                    ],
                }
                break

        return Response({
            "profile": _inventory_item_summary(item),
            "accessories": accessories,
            "services": services,
            "active_bom": active_bom,
            "bom_count": item.manufacturing_boms.count(),
        })


# ---------------------------------------------------------------------------
# Raw Materials list
# ---------------------------------------------------------------------------

class AdminRawMaterialsListView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        def _extra(item, d):
            d["bom_usage_count"] = item.manufacturing_bom_lines.count()

        return Response(_filtered_catalog_list(request, item_type=InventoryItemType.RAW_MATERIAL, extra_row_fn=_extra))


class AdminRawMaterialDetailView(APIView):
    """PATCH/DELETE a single raw material inventory item."""
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def _get(self, pk):
        return get_object_or_404(
            InventoryItem.objects.select_related("product"),
            pk=pk, stock_item_type=InventoryItemType.RAW_MATERIAL,
        )

    def get(self, request, pk):
        item = self._get(pk)
        d = _inventory_item_summary(item)
        d["bom_usage_count"] = item.manufacturing_bom_lines.count()
        return Response(d)

    @transaction.atomic
    def patch(self, request, pk):
        item = self._get(pk)
        data = request.data
        prod = item.product
        if "name" in data:
            prod.name = (data["name"] or "").strip()
        if "base_price" in data:
            from decimal import Decimal, InvalidOperation
            try:
                prod.base_price = Decimal(str(data["base_price"]))
            except (InvalidOperation, TypeError):
                pass
        if "category" in data:
            prod.category = (data["category"] or "").strip()
        if "subcategory" in data:
            prod.subcategory = (data["subcategory"] or "").strip()
        if "is_active" in data:
            prod.is_active = bool(data["is_active"])
        prod.save(update_fields=["name", "base_price", "category", "subcategory", "is_active"])
        if "unit_of_measure" in data:
            item.unit_of_measure = (data["unit_of_measure"] or "").strip()
        if "standard_unit_cost" in data:
            from decimal import Decimal, InvalidOperation
            try:
                item.standard_unit_cost = Decimal(str(data["standard_unit_cost"]))
            except (InvalidOperation, TypeError):
                pass
        if "reorder_level_qty" in data:
            from decimal import Decimal, InvalidOperation
            try:
                item.reorder_level_qty = Decimal(str(data["reorder_level_qty"]))
            except (InvalidOperation, TypeError):
                pass
        if "barcode" in data:
            item.barcode = (data["barcode"] or "").strip() or None
        if "is_active" in data:
            item.is_active = bool(data["is_active"])
        item.save()
        d = _inventory_item_summary(item)
        d["bom_usage_count"] = item.manufacturing_bom_lines.count()
        return Response(d)

    @transaction.atomic
    def delete(self, request, pk):
        item = self._get(pk)
        if item.manufacturing_bom_lines.exists():
            return Response(
                {"detail": "Cannot delete: raw material is used in one or more BOMs."},
                status=status.HTTP_409_CONFLICT,
            )
        product = item.product
        item.delete()
        product.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------------
# Accessories list
# ---------------------------------------------------------------------------

class AdminAccessoriesListView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        def _extra(item, d):
            d["linked_fg_count"] = item.linked_to_finished_goods.count()

        return Response(_filtered_catalog_list(request, item_type=InventoryItemType.ACCESSORY, extra_row_fn=_extra))


class AdminAccessoryDetailView(APIView):
    """PATCH/DELETE a single accessory inventory item."""
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def _get(self, pk):
        return get_object_or_404(
            InventoryItem.objects.select_related("product", "variant_group"),
            pk=pk, stock_item_type=InventoryItemType.ACCESSORY,
        )

    def get(self, request, pk):
        item = self._get(pk)
        d = _inventory_item_summary(item)
        fg_links = item.linked_to_finished_goods.select_related("finished_good__product").all()
        d["linked_fg_count"] = fg_links.count()
        d["linked_finished_goods"] = [
            {
                "id": lnk.id,
                "finished_good_id": lnk.finished_good_id,
                "product_name": lnk.finished_good.product.name,
                "product_code": lnk.finished_good.product.product_code,
                "sku": lnk.finished_good.sku,
                "charge_mode": lnk.charge_mode,
                "sale_price": str(lnk.sale_price),
                "quantity": str(lnk.quantity),
                "is_default_included": lnk.is_default_included,
                "notes": lnk.notes,
            }
            for lnk in fg_links
        ]
        return Response(d)

    @transaction.atomic
    def patch(self, request, pk):
        item = self._get(pk)
        data = request.data
        prod = item.product
        if "name" in data:
            prod.name = (data["name"] or "").strip()
        if "base_price" in data:
            from decimal import Decimal, InvalidOperation
            try:
                prod.base_price = Decimal(str(data["base_price"]))
            except (InvalidOperation, TypeError):
                pass
        if "category" in data:
            prod.category = (data["category"] or "").strip()
        if "subcategory" in data:
            prod.subcategory = (data["subcategory"] or "").strip()
        if "is_active" in data:
            prod.is_active = bool(data["is_active"])
        prod.save(update_fields=["name", "base_price", "category", "subcategory", "is_active"])
        if "unit_of_measure" in data:
            item.unit_of_measure = (data["unit_of_measure"] or "PCS").strip()
        if "standard_unit_cost" in data:
            from decimal import Decimal, InvalidOperation
            try:
                item.standard_unit_cost = Decimal(str(data["standard_unit_cost"]))
            except (InvalidOperation, TypeError):
                pass
        if "reorder_level_qty" in data:
            from decimal import Decimal, InvalidOperation
            try:
                item.reorder_level_qty = Decimal(str(data["reorder_level_qty"]))
            except (InvalidOperation, TypeError):
                pass
        if "barcode" in data:
            item.barcode = (data["barcode"] or "").strip() or None
        if "is_active" in data:
            item.is_active = bool(data["is_active"])
        if "variant_group" in data:
            vg_id = data["variant_group"]
            if vg_id:
                from inventory.models import AccessoryVariantGroup
                item.variant_group = get_object_or_404(AccessoryVariantGroup, pk=vg_id)
            else:
                item.variant_group = None
        if "variant_label" in data:
            item.variant_label = (data["variant_label"] or "").strip()
        item.save()
        return self.get(request, pk)

    @transaction.atomic
    def delete(self, request, pk):
        item = self._get(pk)
        if item.linked_to_finished_goods.exists():
            return Response(
                {"detail": "Cannot delete: accessory is linked to one or more finished goods."},
                status=status.HTTP_409_CONFLICT,
            )
        product = item.product
        item.delete()
        product.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------------
# FG Accessory Links CRUD
# ---------------------------------------------------------------------------

class AdminFGAccessoryLinksView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def _fg(self, fg_pk):
        return get_object_or_404(InventoryItem, pk=fg_pk, stock_item_type=InventoryItemType.FINISHED_GOOD)

    def get(self, request, fg_pk):
        self._fg(fg_pk)
        links = FinishedGoodAccessoryLink.objects.filter(finished_good_id=fg_pk).select_related(
            "accessory__product"
        )
        return Response([FGAccessoryLinkSerializer(lnk).data for lnk in links])

    @transaction.atomic
    def post(self, request, fg_pk):
        fg = self._fg(fg_pk)
        ser = FGAccessoryLinkWriteSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        d = ser.validated_data
        if FinishedGoodAccessoryLink.objects.filter(finished_good=fg, accessory=d["accessory"]).exists():
            return Response({"detail": "This accessory is already linked to the finished good."}, status=status.HTTP_409_CONFLICT)
        link = FinishedGoodAccessoryLink(finished_good=fg, **d)
        link.save()
        return Response(FGAccessoryLinkSerializer(link).data, status=status.HTTP_201_CREATED)


class AdminFGAccessoryLinkDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def _link(self, fg_pk, pk):
        return get_object_or_404(FinishedGoodAccessoryLink, pk=pk, finished_good_id=fg_pk)

    @transaction.atomic
    def patch(self, request, fg_pk, pk):
        link = self._link(fg_pk, pk)
        ser = FGAccessoryLinkWriteSerializer(data=request.data, partial=True)
        ser.is_valid(raise_exception=True)
        for k, v in ser.validated_data.items():
            if k != "accessory":
                setattr(link, k, v)
        link.save()
        return Response(FGAccessoryLinkSerializer(link).data)

    @transaction.atomic
    def delete(self, request, fg_pk, pk):
        link = self._link(fg_pk, pk)
        link.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------------
# FG Service Links CRUD
# ---------------------------------------------------------------------------

class AdminFGServiceLinksView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def _fg(self, fg_pk):
        return get_object_or_404(InventoryItem, pk=fg_pk, stock_item_type=InventoryItemType.FINISHED_GOOD)

    def get(self, request, fg_pk):
        self._fg(fg_pk)
        links = FinishedGoodServiceLink.objects.filter(finished_good_id=fg_pk).select_related("service")
        return Response([FGServiceLinkSerializer(lnk).data for lnk in links])

    @transaction.atomic
    def post(self, request, fg_pk):
        fg = self._fg(fg_pk)
        ser = FGServiceLinkWriteSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        d = ser.validated_data
        if FinishedGoodServiceLink.objects.filter(finished_good=fg, service=d["service"]).exists():
            return Response({"detail": "This service is already linked to the finished good."}, status=status.HTTP_409_CONFLICT)
        link = FinishedGoodServiceLink(finished_good=fg, **d)
        link.save()
        return Response(FGServiceLinkSerializer(link).data, status=status.HTTP_201_CREATED)


class AdminFGServiceLinkDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def _link(self, fg_pk, pk):
        return get_object_or_404(FinishedGoodServiceLink, pk=pk, finished_good_id=fg_pk)

    @transaction.atomic
    def patch(self, request, fg_pk, pk):
        link = self._link(fg_pk, pk)
        ser = FGServiceLinkWriteSerializer(data=request.data, partial=True)
        ser.is_valid(raise_exception=True)
        for k, v in ser.validated_data.items():
            if k != "service":
                setattr(link, k, v)
        link.save()
        return Response(FGServiceLinkSerializer(link).data)

    @transaction.atomic
    def delete(self, request, fg_pk, pk):
        link = self._link(fg_pk, pk)
        link.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------------
# Unified Inventory Overview — all types in one call
# ---------------------------------------------------------------------------

class AdminInventoryOverviewView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        from django.db.models import Count
        fg_count = InventoryItem.objects.filter(stock_item_type=InventoryItemType.FINISHED_GOOD).count()
        rm_count = InventoryItem.objects.filter(stock_item_type=InventoryItemType.RAW_MATERIAL).count()
        acc_count = InventoryItem.objects.filter(stock_item_type=InventoryItemType.ACCESSORY).count()
        svc_count = ServiceCatalogItem.objects.filter(status=ServiceCatalogItemStatus.ACTIVE).count()
        acc_links = FinishedGoodAccessoryLink.objects.count()
        svc_links = FinishedGoodServiceLink.objects.count()
        return Response({
            "finished_goods": fg_count,
            "raw_materials": rm_count,
            "accessories": acc_count,
            "active_services": svc_count,
            "accessory_links": acc_links,
            "service_links": svc_links,
        })
