"""
Service Catalog List Service

Server-side filtering, pagination, and KPI aggregation for the Service Catalog workbench.
"""

from __future__ import annotations

from django.db.models import Count, Q

from inventory.models import (
    ServiceCatalogItem,
    ServiceCatalogItemStatus,
    ServiceFulfillmentMode,
    ServiceType,
)


def serialize_service_catalog_item(
    service: ServiceCatalogItem,
    *,
    pim_id_by_code: dict[str, int] | None = None,
    product_id_by_code: dict[str, int] | None = None,
) -> dict:
    """Serialize a ServiceCatalogItem with attached raw materials, workforce/3rd-party, estimates & PIM links."""
    code_key = (service.code or "").strip().upper()
    if pim_id_by_code is None or product_id_by_code is None:
        from products_core.models import Product
        from products_pim.models import PimProduct

        if pim_id_by_code is None:
            pim_match = PimProduct.objects.filter(code__iexact=code_key, parent__isnull=True).only("id").first()
            pim_id = pim_match.id if pim_match else None
        else:
            pim_id = pim_id_by_code.get(code_key)
        if product_id_by_code is None:
            prod_match = Product.objects.filter(product_code__iexact=code_key).only("id").first()
            prod_id = prod_match.id if prod_match else None
        else:
            prod_id = product_id_by_code.get(code_key)
    else:
        pim_id = pim_id_by_code.get(code_key)
        prod_id = product_id_by_code.get(code_key)

    materials = [
        {
            "id": m.id,
            "inventory_item_id": m.inventory_item_id,
            "inventory_sku": m.inventory_item.sku if m.inventory_item_id else None,
            "material_name": m.material_name,
            "unit_of_measure": m.unit_of_measure,
            "default_quantity": str(m.default_quantity),
            "estimated_unit_cost": str(m.estimated_unit_cost),
            "estimated_total_cost": str(m.estimated_total_cost),
            "is_billable_to_customer": m.is_billable_to_customer,
            "customer_charge_amount": str(m.customer_charge_amount),
            "sort_order": m.sort_order,
            "notes": m.notes,
        }
        for m in service.default_materials.all()
    ]

    staff_assignments = [
        {
            "id": s.id,
            "employee_id": s.employee_id,
            "employee_code": s.employee.employee_code if s.employee_id else None,
            "technician_id": s.technician_id,
            "staff_name": s.staff_name,
            "staff_phone": s.staff_phone,
            "role_label": s.role_label,
            "labour_charge": str(s.labour_charge),
            "is_primary": s.is_primary,
            "sort_order": s.sort_order,
            "notes": s.notes,
        }
        for s in service.staff_assignments.all()
    ]

    return {
        "id": service.id,
        "code": service.code,
        "name": service.name,
        "description": service.description,
        "category": service.category or "",
        "service_type": service.service_type,
        "service_type_label": dict(ServiceType.choices).get(service.service_type, "Other"),
        "standard_price": str(service.standard_price),
        "tax_rate_percent": str(service.tax_rate_percent),
        "status": service.status,
        "hsn_sac_code": service.hsn_sac_code or "",
        "notes": service.notes or "",
        "fulfillment_mode": service.fulfillment_mode,
        "fulfillment_mode_label": dict(ServiceFulfillmentMode.choices).get(
            service.fulfillment_mode, service.fulfillment_mode
        ),
        "third_party_vendor_id": service.third_party_vendor_id,
        "third_party_vendor_name": service.third_party_vendor.name if service.third_party_vendor_id else None,
        "third_party_provider_name": service.third_party_provider_name,
        "third_party_provider_phone": service.third_party_provider_phone,
        "third_party_provider_details": service.third_party_provider_details,
        "estimated_labour_cost": str(service.estimated_labour_cost),
        "estimated_material_cost": str(service.estimated_material_cost),
        "estimated_other_cost": str(service.estimated_other_cost),
        "total_estimated_cost": str(service.total_estimated_cost),
        "estimated_margin": str(service.estimated_margin),
        "estimated_duration_hours": (
            str(service.estimated_duration_hours) if service.estimated_duration_hours is not None else None
        ),
        "default_materials": materials,
        "staff_assignments": staff_assignments,
        "pim_product_id": pim_id,
        "source_product_id": prod_id,
        "created_at": service.created_at.isoformat() if service.created_at else None,
        "updated_at": service.updated_at.isoformat() if service.updated_at else None,
    }


def build_service_catalog_list(
    search: str | None = None,
    status: str | None = None,
    category: str | None = None,
    service_type: str | None = None,
    fulfillment_mode: str | None = None,
    page: int = 1,
    page_size: int = 50,
) -> dict:
    """Build paginated service catalog list with server-side filtering and KPI aggregation."""
    from products_core.models import Product
    from products_pim.models import PimProduct

    queryset = ServiceCatalogItem.objects.select_related("third_party_vendor").prefetch_related(
        "default_materials__inventory_item__product",
        "staff_assignments__employee",
        "staff_assignments__technician",
    )

    if search:
        queryset = queryset.filter(
            Q(name__icontains=search)
            | Q(code__icontains=search)
            | Q(category__icontains=search)
            | Q(third_party_provider_name__icontains=search)
            | Q(third_party_provider_phone__icontains=search)
        )

    if status:
        queryset = queryset.filter(status=status)

    if category:
        queryset = queryset.filter(category__icontains=category)

    if service_type:
        queryset = queryset.filter(service_type=service_type)

    if fulfillment_mode:
        queryset = queryset.filter(fulfillment_mode=fulfillment_mode)

    filtered_count = queryset.count()

    all_services = ServiceCatalogItem.objects.all()
    summary_stats = all_services.aggregate(
        active_count=Count("id", filter=Q(status=ServiceCatalogItemStatus.ACTIVE)),
        inactive_count=Count("id", filter=Q(status=ServiceCatalogItemStatus.INACTIVE)),
        in_house_count=Count("id", filter=Q(fulfillment_mode=ServiceFulfillmentMode.IN_HOUSE_STAFF)),
        third_party_count=Count("id", filter=Q(fulfillment_mode=ServiceFulfillmentMode.THIRD_PARTY)),
    )

    categories = list(
        ServiceCatalogItem.objects.filter(category__gt="")
        .values_list("category", flat=True)
        .distinct()
        .order_by("category")
    )

    service_types = [{"value": v, "label": l} for v, l in ServiceType.choices]
    fulfillment_modes = [{"value": v, "label": l} for v, l in ServiceFulfillmentMode.choices]

    summary = {
        "total_services": all_services.count(),
        "active_count": summary_stats.get("active_count") or 0,
        "inactive_count": summary_stats.get("inactive_count") or 0,
        "in_house_count": summary_stats.get("in_house_count") or 0,
        "third_party_count": summary_stats.get("third_party_count") or 0,
        "categories": categories,
        "service_types": service_types,
        "fulfillment_modes": fulfillment_modes,
    }

    start_idx = (page - 1) * page_size
    end_idx = start_idx + page_size
    paginated_items = list(queryset.order_by("category", "name", "id")[start_idx:end_idx])

    num_pages = (filtered_count + page_size - 1) // page_size if filtered_count > 0 else 1

    codes = [(s.code or "").strip().upper() for s in paginated_items if s.code]
    pim_id_by_code = {
        (p["code"] or "").strip().upper(): p["id"]
        for p in PimProduct.objects.filter(code__in=codes, parent__isnull=True).values("id", "code")
    }
    product_id_by_code = {
        (p["product_code"] or "").strip().upper(): p["id"]
        for p in Product.objects.filter(product_code__in=codes).values("id", "product_code")
    }

    results = [
        serialize_service_catalog_item(
            service,
            pim_id_by_code=pim_id_by_code,
            product_id_by_code=product_id_by_code,
        )
        for service in paginated_items
    ]

    return {
        "count": filtered_count,
        "page": page,
        "page_size": page_size,
        "num_pages": num_pages,
        "summary": summary,
        "results": results,
    }
