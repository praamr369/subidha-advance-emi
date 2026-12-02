from django.db import transaction
from products_pim.models import ProductVariant, PimProduct
from products_core.models import Product, ProductCategoryMaster, ProductSubcategoryMaster

class PIMSyncService:
    @staticmethod
    def get_variant_display_name(variant: ProductVariant) -> str:
        if getattr(variant, "variant_name", None) and str(variant.variant_name).strip():
            return str(variant.variant_name).strip()[:255]
        pim_product = variant.product
        attributes = []
        # Prefer variant-defining attributes first so operational titles stay concise (e.g. Size, Color)
        v_attrs = list(variant.attribute_values.select_related('attribute').all())
        variant_defining_attrs = [va for va in v_attrs if getattr(va.attribute, 'is_variant_defining', False)]
        chosen_attrs = variant_defining_attrs if variant_defining_attrs else v_attrs

        for v_attr in chosen_attrs:
            val = v_attr.value_text
            if not val and v_attr.value_number is not None:
                val = str(v_attr.value_number).rstrip('0').rstrip('.')
            if not val and v_attr.value_boolean is not None:
                val = "Yes" if v_attr.value_boolean else "No"
                
            if val:
                attributes.append(f"{v_attr.attribute.name}: {val}")
                
        if attributes:
            display_name = f"{pim_product.name} ({', '.join(attributes)})"
        else:
            display_name = pim_product.name

        # Product.name in products_core has max_length=255. Ensure safety against DB overflow!
        if len(display_name) > 255:
            display_name = display_name[:252] + "..."
        return display_name

    @staticmethod
    @transaction.atomic
    def rename_variant_sku(variant: ProductVariant, old_sku: str) -> ProductVariant:
        """Synchronize an admin-approved SKU rename across PIM and operations.

        Foreign-key history is preserved; only the human-readable identifier
        fields are changed. The caller must have already validated the new SKU
        on ``variant``.
        """
        new_sku = (variant.sku or "").strip()
        old_sku = (old_sku or "").strip()
        if not old_sku or old_sku == new_sku:
            return variant

        if ProductVariant.objects.exclude(pk=variant.pk).filter(sku=new_sku).exists():
            from rest_framework.exceptions import ValidationError
            raise ValidationError({"sku": "A variant already uses this SKU."})

        from products_core.models import Product as CoreProduct
        from products_pim.models import PimProduct

        child = PimProduct.objects.filter(code=old_sku, parent_id=variant.product_id).first()
        if child:
            if PimProduct.objects.exclude(pk=child.pk).filter(code=new_sku).exists():
                from rest_framework.exceptions import ValidationError
                raise ValidationError({"sku": "A PIM product already uses this code."})
            child.code = new_sku
            child.save(update_fields=["code", "updated_at"])

        operational = variant.operational_product
        if operational:
            if CoreProduct.objects.exclude(pk=operational.pk).filter(product_code=new_sku).exists():
                from rest_framework.exceptions import ValidationError
                raise ValidationError({"sku": "An operational product already uses this code."})
            operational.product_code = new_sku
            operational.sku = new_sku
            operational.save(update_fields=["product_code", "sku"])

        return variant

    @staticmethod
    @transaction.atomic
    def sync_variant_to_operational_product(variant: ProductVariant) -> Product:
        """
        Syncs a ProductVariant to the operational products_core.Product.
        If it doesn't exist, it creates one.
        """
        pim_product = variant.product
        
        # Get or create the core Product based on SKU
        # Using SKU as the immutable link key between variant and operational product if link is missing
        if variant.operational_product:
            core_product = variant.operational_product
        else:
            # Fallback to search by sku, or create
            sku_key = (variant.sku or "")[:50]
            core_product, created = Product.objects.get_or_create(
                product_code=sku_key,
                defaults={
                    "name": PIMSyncService.get_variant_display_name(variant)[:255],
                    "base_price": variant.price,
                }
            )
            # Link them
            variant.operational_product = core_product
            variant.save(update_fields=['operational_product'])

        # Update core_product fields
        core_product.name = PIMSyncService.get_variant_display_name(variant)[:255]
        core_product.base_price = variant.price
        core_product.wholesale_price = variant.wholesale_price
        
        old_product_code = core_product.product_code
        core_product.sku = (variant.sku or "")[:60]
        core_product.product_code = (variant.sku or "")[:50]
        core_product.is_active = variant.is_active
        if variant.image:
            core_product.image = variant.image
            
        # Determine effective brand and description (variant override takes priority; falls back to parent PimProduct)
        effective_brand = variant.brand.strip() if (variant.brand and variant.brand.strip()) else (pim_product.brand or "")
        core_product.brand = effective_brand

        if variant.description and variant.description.strip():
            core_product.description = variant.description.strip()
        elif not getattr(core_product, "description", ""):
            core_product.description = pim_product.description or ""

        # Determine effective warranty (variant override takes priority; falls back to parent PimProduct)
        effective_we = variant.warranty_enabled if variant.warranty_enabled is not None else pim_product.warranty_enabled
        effective_mfg = variant.warranty_months_manufacturing if variant.warranty_months_manufacturing is not None else pim_product.warranty_months_manufacturing
        effective_struct = variant.warranty_months_structural if variant.warranty_months_structural is not None else pim_product.warranty_months_structural
        effective_ext_max = variant.warranty_months_extended_max if variant.warranty_months_extended_max is not None else pim_product.warranty_months_extended_max
        effective_ext_cost = variant.extended_warranty_cost_percentage if variant.extended_warranty_cost_percentage is not None else pim_product.extended_warranty_cost_percentage

        core_product.warranty_enabled = effective_we
        core_product.warranty_months_manufacturing = effective_mfg
        core_product.warranty_months_structural = effective_struct
        core_product.warranty_months_extended_max = effective_ext_max
        core_product.extended_warranty_cost_percentage = effective_ext_cost
        if pim_product.product_type:
            core_product.item_type = pim_product.product_type
            if pim_product.product_type in ("ACCESSORY", "RAW_MATERIAL"):
                core_product.is_emi_enabled = False
                core_product.is_rent_enabled = False
                core_product.is_lease_enabled = False

        child_pim = PimProduct.objects.filter(code=variant.sku, parent_id=pim_product.id).first()
        if child_pim:
            if child_pim.source_product_id != core_product.id:
                child_pim.source_product = core_product
            child_pim.name = core_product.name
            child_pim.wholesale_price = variant.wholesale_price
            child_pim.brand = effective_brand
            if variant.description and variant.description.strip():
                child_pim.description = variant.description.strip()
            elif not child_pim.description:
                child_pim.description = pim_product.description or ""
            child_pim.warranty_enabled = effective_we
            child_pim.warranty_months_manufacturing = effective_mfg
            child_pim.warranty_months_structural = effective_struct
            child_pim.warranty_months_extended_max = effective_ext_max
            child_pim.extended_warranty_cost_percentage = effective_ext_cost
            if pim_product.product_type:
                child_pim.product_type = pim_product.product_type
            child_pim.save()

        
        # Try to sync category if names match, this is best-effort since models are separate
        if pim_product.category:
            core_product.category = pim_product.category.name
            try:
                cat = ProductCategoryMaster.objects.filter(name=pim_product.category.name).first()
                if cat:
                    core_product.category_master = cat
            except Exception:
                pass
                
        if pim_product.subcategory:
            core_product.subcategory = pim_product.subcategory.name
            try:
                subcat = ProductSubcategoryMaster.objects.filter(name=pim_product.subcategory.name).first()
                if subcat:
                    core_product.subcategory_master = subcat
            except Exception:
                pass

        # Sync PIM attributes into the core product's base_specs JSON dictionary
        base_specs = {}
        
        # 1. Base product attributes
        for p_attr in pim_product.attributes.select_related('attribute').all():
            base_specs[p_attr.attribute.slug] = p_attr.display_value
            
        # 2. Variant-specific attribute overrides
        for v_attr in variant.attribute_values.select_related('attribute').all():
            dtype = v_attr.attribute.data_type
            if dtype in ('TEXT', 'CHOICE', 'MULTI_CHOICE'):
                val = v_attr.value_text
            elif dtype in ('NUMBER', 'DECIMAL'):
                if v_attr.value_number is not None:
                    val = float(v_attr.value_number)
                elif v_attr.value_text:
                    try:
                        val = float(v_attr.value_text)
                    except (ValueError, TypeError):
                        val = v_attr.value_text
                else:
                    val = None
            elif dtype == 'BOOLEAN':
                if v_attr.value_boolean is not None:
                    val = v_attr.value_boolean
                elif v_attr.value_text:
                    val = True if str(v_attr.value_text).strip().lower() in ('yes', 'true', '1') else False if str(v_attr.value_text).strip().lower() in ('no', 'false', '0') else None
                else:
                    val = None
            else:
                val = v_attr.value_text
            base_specs[v_attr.attribute.slug] = val
            
        core_product.base_specs = base_specs

        core_product.save()

        try:
            from inventory.services.inventory_profile_service import prepare_inventory_profile_for_product
            item, _ = prepare_inventory_profile_for_product(product_id=core_product.id, stock_tracking_enabled=True)
            if variant.cost_price is not None and item:
                item.standard_unit_cost = variant.cost_price
                item.save(update_fields=["standard_unit_cost"])
        except Exception as e:
            import logging
            logging.getLogger(__name__).warning("Failed to prepare inventory profile for variant %s: %s", variant.sku, e)
            
        if old_product_code and old_product_code != variant.sku:
            try:
                from subscriptions.models import Product as RegisterProduct
                register = RegisterProduct.objects.filter(product_code=old_product_code).first()
                if register:
                    register.product_code = variant.sku
                    register.save(update_fields=["product_code"])
            except Exception:
                pass

        return core_product

    @staticmethod
    @transaction.atomic
    def sync_pim_product_to_operational_product(pim_product: PimProduct) -> Product:
        """
        Syncs a PimProduct (blueprint, standalone, or variant SKU) to an operational
        products_core.Product and ensures its InventoryItem profile is prepared.
        """
        from decimal import Decimal
        from inventory.services.inventory_profile_service import prepare_inventory_profile_for_product

        # 1. Resolve or create operational Product
        core_product = None
        if pim_product.source_product:
            core_product = pim_product.source_product
        else:
            sku_key = (pim_product.code or "")[:50]
            core_product = Product.objects.filter(product_code=sku_key).first()
            if not core_product and pim_product.code:
                core_product = Product.objects.filter(sku=(pim_product.code or "")[:60]).first()
            if not core_product:
                core_product = Product.objects.create(
                    product_code=sku_key,
                    sku=(pim_product.code or "")[:60],
                    name=(pim_product.name or pim_product.code)[:255],
                    base_price=pim_product.base_price or Decimal("0.00"),
                    is_active=pim_product.is_active,
                )
            pim_product.source_product = core_product
            pim_product.save(update_fields=["source_product"])

        # 2. Update core_product fields
        core_product.name = (pim_product.name or core_product.name or pim_product.code)[:255]
        if pim_product.base_price is not None:
            core_product.base_price = pim_product.base_price
        core_product.wholesale_price = pim_product.wholesale_price
        core_product.product_code = (pim_product.code or "")[:50]
        core_product.sku = (pim_product.code or "")[:60]
        core_product.is_active = pim_product.is_active
        if pim_product.brand:
            core_product.brand = pim_product.brand
        if pim_product.description:
            core_product.description = pim_product.description
        if pim_product.product_type:
            core_product.item_type = pim_product.product_type
            if pim_product.product_type in ("ACCESSORY", "RAW_MATERIAL"):
                core_product.is_emi_enabled = False
                core_product.is_rent_enabled = False
                core_product.is_lease_enabled = False
        if pim_product.category:
            core_product.category = pim_product.category.name
            try:
                cat = ProductCategoryMaster.objects.filter(name__iexact=pim_product.category.name).first()
                if not cat:
                    cat, _ = ProductCategoryMaster.objects.get_or_create(
                        name=pim_product.category.name,
                        defaults={"is_active": True},
                    )
                core_product.category_master = cat
            except Exception:
                cat = None
            if pim_product.subcategory:
                core_product.subcategory = pim_product.subcategory.name
                try:
                    subcat = ProductSubcategoryMaster.objects.filter(
                        name__iexact=pim_product.subcategory.name,
                        **({"category": cat} if cat else {}),
                    ).first()
                    if not subcat and cat is not None:
                        subcat, _ = ProductSubcategoryMaster.objects.get_or_create(
                            category=cat,
                            name=pim_product.subcategory.name,
                            defaults={"is_active": True},
                        )
                    core_product.subcategory_master = subcat
                except Exception:
                    pass
            else:
                core_product.subcategory = ""
                core_product.subcategory_master = None
        elif pim_product.subcategory:
            core_product.subcategory = pim_product.subcategory.name

        core_product.save()

        # 3. Ensure InventoryItem profile exists
        try:
            item, _ = prepare_inventory_profile_for_product(
                product_id=core_product.id,
                stock_tracking_enabled=True,
            )
            if pim_product.cost_price is not None and item:
                item.standard_unit_cost = pim_product.cost_price
                item.save(update_fields=["standard_unit_cost"])
        except Exception as e:
            import logging
            logging.getLogger(__name__).warning("Failed to prepare inventory profile for PIM product %s: %s", pim_product.code, e)

        # 4. If this is a child variant product, link with ProductVariant
        if pim_product.parent_id:
            variant = ProductVariant.objects.filter(product_id=pim_product.parent_id, sku=pim_product.code).first()
            if not variant:
                variant = ProductVariant.objects.filter(sku=pim_product.code).first()
            if variant:
                v_updates = []
                if variant.operational_product_id != core_product.id:
                    variant.operational_product = core_product
                    v_updates.append("operational_product")
                if variant.wholesale_price != pim_product.wholesale_price:
                    variant.wholesale_price = pim_product.wholesale_price
                    v_updates.append("wholesale_price")
                if v_updates:
                    variant.save(update_fields=v_updates)
            else:
                try:
                    ProductVariant.objects.create(
                        product=pim_product.parent,
                        operational_product=core_product,
                        sku=pim_product.code,
                        price=pim_product.base_price or Decimal("0.00"),
                        cost_price=pim_product.cost_price,
                        quantity_on_hand=0,
                        reorder_level=2,
                        is_active=pim_product.is_active,
                    )
                except Exception as e:
                    import logging
                    logging.getLogger(__name__).warning("Could not auto-create ProductVariant for child PIM %s: %s", pim_product.code, e)

        # 5. Also sync any variants if this is a parent product
        for variant in pim_product.variants.all():
            PIMSyncService.sync_variant_to_operational_product(variant)

        return core_product
