"""Bi-directional synchronization between ServiceCatalogItem, Product(item_type=SERVICE), and PimProduct(product_type=SERVICE)."""
from __future__ import annotations

import threading
from contextlib import contextmanager
from decimal import Decimal

from django.db import transaction

from inventory.models import ServiceCatalogItem, ServiceCatalogItemStatus, ServiceType

_sync_state = threading.local()


def is_service_sync_active() -> bool:
    return bool(getattr(_sync_state, "active", False))


@contextmanager
def service_sync_guard():
    prev = is_service_sync_active()
    _sync_state.active = True
    try:
        yield
    finally:
        _sync_state.active = prev


def _infer_service_type(*texts: str) -> str:
    combined = " ".join(t or "" for t in texts).lower()
    if any(w in combined for w in ("polish", "finishing", "lacquer", "melamine", "pu ")):
        return ServiceType.POLISH
    if any(w in combined for w in ("install", "assembly", "fitting", "setup", "mount")):
        return ServiceType.INSTALLATION
    if any(w in combined for w in ("delivery", "transport", "shipping", "freight", "shifting")):
        return ServiceType.DELIVERY
    if any(w in combined for w in ("warranty",)):
        return ServiceType.WARRANTY
    if any(w in combined for w in ("amc", "maint", "service plan", "annual")):
        return ServiceType.MAINTENANCE
    if any(w in combined for w in ("repair", "fix", "carpenter", "hinge", "upholster")):
        return ServiceType.REPAIR
    if any(w in combined for w in ("addon", "add-on", "upgrade")):
        return ServiceType.ADDON
    return ServiceType.OTHER


def sync_catalog_item_to_product_and_pim(catalog_item: ServiceCatalogItem):
    """Ensure a ServiceCatalogItem is mirrored to Product(item_type='SERVICE') and PimProduct(product_type='SERVICE')."""
    if is_service_sync_active():
        return None, None

    from products_core.models import Product
    from products_pim.services import ensure_pim_product_for_product
    from subscriptions.enums import ProductItemType, ProductStockType

    code = (catalog_item.code or "").strip().upper()
    if not code:
        return None, None

    with service_sync_guard():
        is_active = catalog_item.status == ServiceCatalogItemStatus.ACTIVE
        product = Product.objects.filter(product_code__iexact=code).first()
        if product is None:
            product = Product.objects.create(
                product_code=code,
                sku=code,
                name=catalog_item.name,
                description=catalog_item.description or "",
                category=catalog_item.category or "Services",
                base_price=catalog_item.standard_price or Decimal("0.00"),
                gst_rate=catalog_item.tax_rate_percent or Decimal("0.00"),
                hsn_sac_code=catalog_item.hsn_sac_code or "",
                unit_of_measure="Per Job",
                item_type=ProductItemType.SERVICE,
                stock_type=ProductStockType.NON_STOCK,
                is_active=is_active,
                is_emi_enabled=False,
                is_rent_enabled=False,
                is_lease_enabled=False,
                is_direct_sale_enabled=True,
                warranty_enabled=False,
            )
        else:
            changed_fields = []
            updates = {
                "name": catalog_item.name,
                "description": catalog_item.description or "",
                "category": catalog_item.category or product.category or "Services",
                "base_price": catalog_item.standard_price or Decimal("0.00"),
                "gst_rate": catalog_item.tax_rate_percent or Decimal("0.00"),
                "hsn_sac_code": catalog_item.hsn_sac_code or "",
                "item_type": ProductItemType.SERVICE,
                "stock_type": ProductStockType.NON_STOCK,
                "is_active": is_active,
            }
            for field, val in updates.items():
                if getattr(product, field) != val:
                    setattr(product, field, val)
                    changed_fields.append(field)
            if changed_fields:
                product.save(update_fields=changed_fields)

        pim_product = ensure_pim_product_for_product(product)
        if pim_product is not None:
            pim_updates = []
            if pim_product.product_type != "SERVICE":
                pim_product.product_type = "SERVICE"
                pim_updates.append("product_type")
            if pim_product.description != (catalog_item.description or ""):
                pim_product.description = catalog_item.description or ""
                pim_updates.append("description")
            if pim_product.is_active != is_active:
                pim_product.is_active = is_active
                pim_updates.append("is_active")
            if pim_updates:
                pim_product.save(update_fields=pim_updates)
        return product, pim_product


def sync_product_to_catalog_item(product) -> ServiceCatalogItem | None:
    """Ensure a Product(item_type='SERVICE') is mirrored to ServiceCatalogItem."""
    if is_service_sync_active():
        return None
    if getattr(product, "item_type", None) != "SERVICE":
        return None

    code = (getattr(product, "product_code", "") or "").strip().upper()
    if not code:
        return None

    with service_sync_guard():
        cat_master = getattr(product, "category_master", None)
        service_category = (getattr(product, "category", "") or "").strip() or (
            cat_master.name if cat_master else "Services"
        )
        tax_rate = product.gst_rate if product.gst_rate is not None else Decimal("18.00")
        target_status = (
            ServiceCatalogItemStatus.ACTIVE if product.is_active else ServiceCatalogItemStatus.INACTIVE
        )

        catalog_item = ServiceCatalogItem.objects.filter(code__iexact=code).first()
        if catalog_item is None:
            catalog_item = ServiceCatalogItem.objects.create(
                code=code,
                name=product.name,
                description=getattr(product, "description", "") or "",
                category=service_category[:80],
                service_type=_infer_service_type(product.name, service_category),
                standard_price=product.base_price or Decimal("0.00"),
                tax_rate_percent=tax_rate,
                status=target_status,
                hsn_sac_code=(getattr(product, "hsn_sac_code", "") or "")[:20],
            )
        else:
            catalog_item.name = product.name
            catalog_item.description = getattr(product, "description", "") or ""
            catalog_item.category = service_category[:80]
            catalog_item.standard_price = product.base_price or Decimal("0.00")
            catalog_item.tax_rate_percent = tax_rate
            catalog_item.status = target_status
            catalog_item.hsn_sac_code = (getattr(product, "hsn_sac_code", "") or "")[:20]
            catalog_item.save()
        return catalog_item


def sync_pim_product_to_catalog_item(pim_product) -> ServiceCatalogItem | None:
    """Ensure a PimProduct(product_type='SERVICE') is mirrored to Product & ServiceCatalogItem."""
    if is_service_sync_active():
        return None
    if getattr(pim_product, "product_type", None) != "SERVICE" or getattr(pim_product, "parent_id", None):
        return None

    from products_core.models import Product
    from subscriptions.enums import ProductItemType, ProductStockType

    code = (getattr(pim_product, "code", "") or "").strip().upper()
    if not code:
        return None

    with service_sync_guard():
        product = getattr(pim_product, "source_product", None)
        cat_name = pim_product.category.name if getattr(pim_product, "category_id", None) else "Services"
        if product is None:
            product = Product.objects.filter(product_code__iexact=code).first()
        if product is None:
            product = Product.objects.create(
                product_code=code,
                sku=code,
                name=pim_product.name,
                description=pim_product.description or "",
                category=cat_name,
                base_price=pim_product.base_price or Decimal("0.00"),
                unit_of_measure="Per Job",
                item_type=ProductItemType.SERVICE,
                stock_type=ProductStockType.NON_STOCK,
                is_active=pim_product.is_active,
                is_emi_enabled=False,
                is_rent_enabled=False,
                is_lease_enabled=False,
                is_direct_sale_enabled=True,
                warranty_enabled=False,
            )
            type(pim_product).objects.filter(pk=pim_product.pk).update(source_product=product)
            pim_product.source_product = product
        else:
            product.name = pim_product.name
            product.description = pim_product.description or ""
            product.base_price = pim_product.base_price or Decimal("0.00")
            product.is_active = pim_product.is_active
            product.item_type = ProductItemType.SERVICE
            product.category = cat_name or product.category
            product.save()

    return sync_product_to_catalog_item(product)


@transaction.atomic
def sync_all_services() -> dict[str, int]:
    """Idempotently synchronize all SERVICE records across Product, PimProduct, and ServiceCatalogItem."""
    from products_core.models import Product
    from products_pim.models import PimProduct

    synced_from_pim = 0
    synced_from_products = 0
    synced_to_pim = 0

    for pim in PimProduct.objects.filter(product_type="SERVICE", parent__isnull=True).select_related("category", "source_product"):
        if sync_pim_product_to_catalog_item(pim) is not None:
            synced_from_pim += 1

    for prod in Product.objects.filter(item_type="SERVICE").select_related("category_master"):
        if sync_product_to_catalog_item(prod) is not None:
            synced_from_products += 1

    for cat_item in ServiceCatalogItem.objects.all():
        prod, pim = sync_catalog_item_to_product_and_pim(cat_item)
        if prod is not None or pim is not None:
            synced_to_pim += 1

    return {
        "synced_from_pim": synced_from_pim,
        "synced_from_products": synced_from_products,
        "synced_to_pim": synced_to_pim,
    }
