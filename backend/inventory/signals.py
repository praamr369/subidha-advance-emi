"""
Inventory signals for syncing services between Product and ServiceCatalogItem models.
"""

from django.db.models.signals import post_save
from django.dispatch import receiver


@receiver(post_save, sender='products_core.Product')
def sync_service_product_to_catalog(sender, instance, created, update_fields, **kwargs):
    """When a Product with item_type=SERVICE is created or updated, sync ServiceCatalogItem."""
    if getattr(instance, "item_type", None) != "SERVICE":
        return
    from inventory.services.service_catalog_sync_service import sync_product_to_catalog_item

    sync_product_to_catalog_item(instance)


@receiver(post_save, sender='inventory.ServiceCatalogItem')
def sync_catalog_service_to_pim(sender, instance, created, update_fields, **kwargs):
    """When a ServiceCatalogItem is created or updated, sync Product(SERVICE) and PimProduct(SERVICE)."""
    from inventory.services.service_catalog_sync_service import sync_catalog_item_to_product_and_pim

    sync_catalog_item_to_product_and_pim(instance)


@receiver(post_save, sender='products_pim.PimProduct')
def sync_pim_service_to_catalog(sender, instance, created, update_fields, **kwargs):
    """When a PimProduct with product_type=SERVICE is created or updated, sync Product and ServiceCatalogItem."""
    if getattr(instance, "product_type", None) != "SERVICE" or getattr(instance, "parent_id", None):
        return
    from inventory.services.service_catalog_sync_service import sync_pim_product_to_catalog_item

    sync_pim_product_to_catalog_item(instance)


def ready():
    """
    Called when the app is ready. We import signals here to ensure they're registered.
    """
    pass


from django.db.models.signals import post_delete

@receiver(post_save, sender='products_core.ProductRelationship')
def sync_product_relationship_to_fg_accessory(sender, instance, created, **kwargs):
    """
    Sync PIM ProductRelationships (ACCESSORY) to Inventory FinishedGoodAccessoryLinks.
    """
    if instance.relationship_type != "ACCESSORY":
        return
        
    from inventory.models import InventoryItem, FinishedGoodAccessoryLink
    
    if not instance.related_product:
        return
        
    acc_item = None
    if instance.related_variant_sku:
        acc_item = InventoryItem.objects.filter(sku=instance.related_variant_sku).first()
        
    if not acc_item:
        acc_item = InventoryItem.objects.filter(product=instance.related_product).first()
        
    if not acc_item:
        return
        
    # Determine the target FG inventory items
    target_fgs = []
    if instance.parent_variant_sku:
        fg_item = InventoryItem.objects.filter(sku=instance.parent_variant_sku).first()
        if fg_item:
            target_fgs.append(fg_item)
    else:
        # Applies to all FG variants for this base product
        target_fgs = list(InventoryItem.objects.filter(product=instance.product))
        try:
            from products_pim.models import ProductVariant
            var_skus = list(ProductVariant.objects.filter(product__operational_product=instance.product).values_list('sku', flat=True))
            if var_skus:
                target_fgs.extend(list(InventoryItem.objects.filter(sku__in=var_skus)))
        except Exception:
            pass
        
    charge_mode = getattr(instance, 'charge_mode', None) or ('FREE' if instance.is_price_included_in_parent else 'CHARGEABLE')
    from decimal import Decimal
    sale_price = getattr(instance, 'sale_price', Decimal('0.00')) if charge_mode == 'CHARGEABLE' else Decimal('0.00')
    sourcing_type = getattr(instance, 'sourcing_type', None) or 'SUPPLIED_WITH_PARENT'
    sourcing_vendor_id = getattr(instance, 'sourcing_vendor_id', None)
    isolation_mode = getattr(instance, 'isolation_mode', None) or 'SHARED_POOL'
    for fg in set(target_fgs):
        FinishedGoodAccessoryLink.objects.update_or_create(
            finished_good=fg,
            accessory=acc_item,
            defaults={
                'charge_mode': charge_mode,
                'sale_price': sale_price,
                'is_default_included': True,
                'quantity': instance.quantity if instance.quantity else 1,
                'sourcing_type': sourcing_type,
                'sourcing_vendor_id': sourcing_vendor_id,
                'isolation_mode': isolation_mode,
                'notes': instance.notes,
            }
        )

@receiver(post_delete, sender='products_core.ProductRelationship')
def sync_delete_product_relationship_from_fg(sender, instance, **kwargs):
    if instance.relationship_type != "ACCESSORY":
        return
        
    from inventory.models import InventoryItem, FinishedGoodAccessoryLink
    if not instance.related_product:
        return
        
    acc_item = None
    if instance.related_variant_sku:
        acc_item = InventoryItem.objects.filter(sku=instance.related_variant_sku).first()
        
    if not acc_item:
        acc_item = InventoryItem.objects.filter(product=instance.related_product).first()
        
    if not acc_item:
        return
        
    if instance.parent_variant_sku:
        fg_item = InventoryItem.objects.filter(sku=instance.parent_variant_sku).first()
        if fg_item:
            FinishedGoodAccessoryLink.objects.filter(finished_good=fg_item, accessory=acc_item).delete()
    else:
        fg_items = list(InventoryItem.objects.filter(product=instance.product))
        try:
            from products_pim.models import ProductVariant
            var_skus = list(ProductVariant.objects.filter(product__operational_product=instance.product).values_list('sku', flat=True))
            if var_skus:
                fg_items.extend(list(InventoryItem.objects.filter(sku__in=var_skus)))
        except Exception:
            pass
        for fg in set(fg_items):
            FinishedGoodAccessoryLink.objects.filter(finished_good=fg, accessory=acc_item).delete()
