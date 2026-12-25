# pyright: reportMissingImports=false, reportMissingModuleSource=false
from django.conf import settings  # pyright: ignore[reportMissingModuleSource]
from django.db.models import Q
from django.utils.text import slugify # type: ignore
from rest_framework import serializers
from .models import (
    ProductCategory,
    ProductSubcategory,
    CategoryAttribute,
    AttributeOption,
    PimProduct,
    ProductAttribute,
    ProductVariant,
    VariantAttributeValue,
    AttributeDataType,
    ProductMediaItem,
    MediaKind,
)


def _auto_slug(name, fallback):
    # Mirrors the models' save(): slug derived from name when not given.
    return slugify(name or "")[:100] or fallback


def _reject_taken_slug(queryset, *, instance, slug, label):
    """400 instead of the unique-constraint IntegrityError (500) save() would hit."""
    if instance is not None:
        queryset = queryset.exclude(pk=instance.pk)
    if queryset.filter(slug=slug).exists():
        raise serializers.ValidationError(
            {"name": f'A {label} with this name already exists here (slug "{slug}"). Use a different name.'}
        )


class AttributeOptionSerializer(serializers.ModelSerializer):
    class Meta:
        model = AttributeOption
        fields = ["id", "attribute", "value", "display_name", "display_order", "extra_cost"]


class CategoryAttributeSerializer(serializers.ModelSerializer):
    options = AttributeOptionSerializer(many=True, read_only=True)

    class Meta:
        model = CategoryAttribute
        # `category` is required (an attribute belongs to a category); `subcategory`
        # is optional. Both must be writable so the manage page can create an
        # attribute on a chosen category/subcategory.
        fields = [
            "id", "category", "subcategory", "name", "slug", "data_type", "is_required",
            "is_variant_defining", "min_value", "max_value",
            "display_order", "is_active", "options",
        ]
        extra_kwargs = {
            "slug": {"read_only": True},
            "subcategory": {"required": False, "allow_null": True},
        }

    def validate(self, attrs):
        attrs = super().validate(attrs)
        instance = self.instance
        category = attrs.get("category", getattr(instance, "category", None))
        subcategory = attrs["subcategory"] if "subcategory" in attrs else getattr(instance, "subcategory", None)
        slug = instance.slug if instance is not None else _auto_slug(attrs.get("name"), "attribute")
        # unique_together (category, subcategory, slug); NULL subcategory = category-level attribute.
        scope = CategoryAttribute.objects.filter(category=category)
        scope = scope.filter(subcategory=subcategory) if subcategory is not None else scope.filter(subcategory__isnull=True)
        _reject_taken_slug(scope, instance=instance, slug=slug, label="attribute")
        return attrs


class ProductSubcategorySerializer(serializers.ModelSerializer):
    attributes = serializers.SerializerMethodField()

    class Meta:
        model = ProductSubcategory
        # `category` must be writable — a subcategory belongs to a category (NOT
        # NULL). It was previously omitted, so POSTs silently dropped it and hit an
        # integrity error on category_id. `slug` is read-only: the model derives it
        # from name in save(), and marking it read-only keeps the model's
        # unique_together (category, slug) from forcing slug into the request body.
        fields = ["id", "category", "name", "slug", "display_order", "attributes"]
        extra_kwargs = {"slug": {"read_only": True}}

    def validate(self, attrs):
        attrs = super().validate(attrs)
        instance = self.instance
        category = attrs.get("category", getattr(instance, "category", None))
        slug = instance.slug if instance is not None else _auto_slug(attrs.get("name"), "subcategory")
        _reject_taken_slug(
            ProductSubcategory.objects.filter(category=category), instance=instance, slug=slug, label="subcategory"
        )
        return attrs

    def get_attributes(self, obj):
        attrs = CategoryAttribute.objects.filter(subcategory=obj, is_active=True).prefetch_related("options")
        return CategoryAttributeSerializer(attrs, many=True).data


class ProductCategorySerializer(serializers.ModelSerializer):
    subcategories = ProductSubcategorySerializer(many=True, read_only=True)
    attributes = serializers.SerializerMethodField()

    class Meta:
        model = ProductCategory
        fields = ["id", "name", "slug", "icon", "product_type", "display_order", "subcategories", "attributes"]
        extra_kwargs = {"slug": {"required": False, "allow_blank": True}}

    def validate(self, attrs):
        attrs = super().validate(attrs)
        instance = self.instance
        if attrs.get("slug"):
            slug = attrs["slug"]
        elif instance is not None and "slug" not in attrs:
            return attrs  # slug unchanged; renaming never re-derives it
        else:
            slug = _auto_slug(attrs.get("name", getattr(instance, "name", "")), "category")
        _reject_taken_slug(ProductCategory.objects.all(), instance=instance, slug=slug, label="category")
        return attrs

    def get_attributes(self, obj):
        attrs = CategoryAttribute.objects.filter(category=obj, subcategory__isnull=True, is_active=True).prefetch_related("options")
        return CategoryAttributeSerializer(attrs, many=True).data


class ProductAttributeSerializer(serializers.ModelSerializer):
    attribute_name = serializers.CharField(source="attribute.name", read_only=True)
    attribute_slug = serializers.CharField(source="attribute.slug", read_only=True)
    data_type = serializers.CharField(source="attribute.data_type", read_only=True)
    is_required = serializers.BooleanField(source="attribute.is_required", read_only=True)
    is_variant_defining = serializers.BooleanField(source="attribute.is_variant_defining", read_only=True)
    is_active = serializers.BooleanField(source="attribute.is_active", read_only=True)
    options = AttributeOptionSerializer(source="attribute.options", many=True, read_only=True)
    display_value = serializers.CharField(read_only=True)

    class Meta:
        model = ProductAttribute
        fields = [
            "id", "attribute", "attribute_name", "attribute_slug", "data_type",
            "is_required", "is_variant_defining", "is_active", "options",
            "value_text", "value_number", "value_boolean", "value_date", "display_value",
        ]


class VariantAttributeValueSerializer(serializers.ModelSerializer):
    attribute_name = serializers.CharField(source="attribute.name", read_only=True)
    attribute_slug = serializers.CharField(source="attribute.slug", read_only=True)
    data_type = serializers.CharField(source="attribute.data_type", read_only=True)
    is_variant_defining = serializers.BooleanField(source="attribute.is_variant_defining", read_only=True)
    is_active = serializers.BooleanField(source="attribute.is_active", read_only=True)

    class Meta:
        model = VariantAttributeValue
        fields = [
            "id", "attribute", "attribute_name", "attribute_slug",
            "data_type", "is_variant_defining", "is_active",
            "value_text", "value_number", "value_boolean",
        ]


def _validate_media_location(value: str) -> str:
    """Allow http(s) URLs (including local/internal hosts) or relative /media/ paths."""
    cleaned = (value or "").strip()
    if not cleaned:
        return ""
    if cleaned.startswith(("http://", "https://", "/")):
        return cleaned
    raise serializers.ValidationError("Enter a valid http(s) URL or relative media path.")


class ProductVariantSerializer(serializers.ModelSerializer):
    image = serializers.CharField(
        max_length=500,
        required=False,
        allow_null=True,
        allow_blank=True,
        validators=[_validate_media_location],
    )
    video = serializers.CharField(
        max_length=500,
        required=False,
        allow_null=True,
        allow_blank=True,
        validators=[_validate_media_location],
    )
    attribute_values = VariantAttributeValueSerializer(many=True, read_only=True)
    quantity_on_hand = serializers.SerializerMethodField()
    is_low_stock = serializers.SerializerMethodField()
    variant_label = serializers.SerializerMethodField()
    variant_name = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    product_name = serializers.SerializerMethodField()
    # Publish status comes from the linked child PimProduct, not the variant itself
    is_published = serializers.SerializerMethodField()
    child_pim_id = serializers.SerializerMethodField()
    operational_product_id = serializers.IntegerField(source="operational_product.id", read_only=True, default=None)
    effective_brand = serializers.SerializerMethodField()
    effective_warranty_enabled = serializers.SerializerMethodField()
    effective_warranty_months_manufacturing = serializers.SerializerMethodField()
    effective_warranty_months_structural = serializers.SerializerMethodField()
    effective_warranty_months_extended_max = serializers.SerializerMethodField()
    effective_extended_warranty_cost_percentage = serializers.SerializerMethodField()
    costing_summary = serializers.SerializerMethodField()

    class Meta:
        model = ProductVariant
        fields = [
            "id", "sku", "variant_name", "product_name", "barcode", "price", "cost_price", "wholesale_price", "image", "video",
            "quantity_on_hand", "reorder_level", "is_active",
            "attribute_values", "is_low_stock", "variant_label",
            "is_published", "child_pim_id", "operational_product_id",
            "brand", "description",
            "warranty_enabled", "warranty_months_manufacturing", "warranty_months_structural",
            "warranty_months_extended_max", "extended_warranty_cost_percentage",
            "effective_brand", "effective_warranty_enabled",
            "effective_warranty_months_manufacturing", "effective_warranty_months_structural",
            "effective_warranty_months_extended_max", "effective_extended_warranty_cost_percentage",
            "costing_summary",
        ]

    def get_costing_summary(self, obj):
        from inventory.services.valuation_service import compute_product_costing_summary

        return compute_product_costing_summary(variant=obj)

    def get_quantity_on_hand(self, obj):
        if obj.operational_product_id:
            try:
                op = obj.operational_product
                if op and hasattr(op, "inventory_profile") and op.inventory_profile:
                    live_qty = int(op.inventory_profile.current_stock_quantity())
                    if obj.quantity_on_hand != live_qty:
                        ProductVariant.objects.filter(pk=obj.pk).update(quantity_on_hand=live_qty)
                        obj.quantity_on_hand = live_qty
                    return live_qty
            except Exception:
                pass
        return obj.quantity_on_hand or 0

    def get_is_low_stock(self, obj):
        qty = self.get_quantity_on_hand(obj)
        reorder = obj.reorder_level or 0
        return qty <= reorder

    def get_variant_label(self, obj):
        vals = obj.attribute_values.all()
        parts = []
        for v in vals:
            if v.value_text:
                parts.append(v.value_text)
            elif v.value_number is not None:
                parts.append(str(v.value_number).rstrip('0').rstrip('.') if '.' in str(v.value_number) else str(v.value_number))
            elif v.value_boolean is not None:
                parts.append("Yes" if v.value_boolean else "No")
        return " / ".join(parts) if parts else obj.sku

    def get_is_published(self, obj):
        return obj.product.is_published if obj.product_id else False

    def get_child_pim_id(self, obj):
        return obj.product_id

    def get_product_name(self, obj):
        if getattr(obj, "variant_name", None) and str(obj.variant_name).strip():
            return str(obj.variant_name).strip()
        if obj.operational_product and obj.operational_product.name:
            return obj.operational_product.name
        child = PimProduct.objects.filter(code=obj.sku, parent_id=obj.product_id).first()
        if child and child.name:
            return child.name
        from products_pim.services.sync_service import PIMSyncService
        return PIMSyncService.get_variant_display_name(obj)

    def get_effective_brand(self, obj):
        if obj.brand and obj.brand.strip():
            return obj.brand.strip()
        if obj.product_id and obj.product and obj.product.brand:
            return obj.product.brand.strip()
        return ""

    def get_effective_warranty_enabled(self, obj):
        if obj.warranty_enabled is not None:
            return bool(obj.warranty_enabled)
        if obj.product_id and obj.product:
            return bool(obj.product.warranty_enabled)
        return True

    def get_effective_warranty_months_manufacturing(self, obj):
        if obj.warranty_months_manufacturing is not None:
            return obj.warranty_months_manufacturing
        if obj.product_id and obj.product:
            return obj.product.warranty_months_manufacturing
        return 12

    def get_effective_warranty_months_structural(self, obj):
        if obj.warranty_months_structural is not None:
            return obj.warranty_months_structural
        if obj.product_id and obj.product:
            return obj.product.warranty_months_structural
        return 0

    def get_effective_warranty_months_extended_max(self, obj):
        if obj.warranty_months_extended_max is not None:
            return obj.warranty_months_extended_max
        if obj.product_id and obj.product:
            return obj.product.warranty_months_extended_max
        return 0

    def get_effective_extended_warranty_cost_percentage(self, obj):
        if obj.extended_warranty_cost_percentage is not None:
            return str(obj.extended_warranty_cost_percentage)
        if obj.product_id and obj.product:
            return str(obj.product.extended_warranty_cost_percentage)
        return "0.00"


def get_pim_stock_map(pim_products):
    """
    Returns a dict mapping pim_product_id -> int(stock_qty).
    Fetches physical stock from InventoryItem and ProductVariant in batch queries.
    """
    if not pim_products:
        return {}

    op_ids = {p.source_product_id for p in pim_products if p.source_product_id}
    skus = {p.code for p in pim_products if p.code}

    from inventory.models import InventoryItem
    from inventory.services.stock_on_hand_service import _annotate_stock_qty
    from products_pim.models import ProductVariant

    inv_items = _annotate_stock_qty(
        InventoryItem.objects.filter(Q(product_id__in=op_ids) | Q(sku__in=skus))
    ).values("product_id", "sku", "physical_qty")

    stock_by_op = {item["product_id"]: max(0, int(item["physical_qty"])) for item in inv_items if item["product_id"]}
    stock_by_sku = {item["sku"]: max(0, int(item["physical_qty"])) for item in inv_items if item["sku"]}

    variant_stocks = dict(
        ProductVariant.objects.filter(sku__in=skus).values_list("sku", "quantity_on_hand")
    )

    stock_map = {}
    child_map = {}

    for p in pim_products:
        qty = 0
        if p.source_product_id and p.source_product_id in stock_by_op:
            qty = stock_by_op[p.source_product_id]
        elif p.code in stock_by_sku:
            qty = stock_by_sku[p.code]
        elif p.code in variant_stocks and variant_stocks[p.code] is not None:
            qty = max(0, int(variant_stocks[p.code]))
        stock_map[p.id] = qty

        if p.parent_id:
            child_map.setdefault(p.parent_id, []).append(qty)

    # For blueprints whose child variant SKUs were not in this batch, fetch them in one query
    root_ids_without_children = [p.id for p in pim_products if not p.parent_id and p.id not in child_map]
    if root_ids_without_children:
        child_pims = list(PimProduct.objects.filter(parent_id__in=root_ids_without_children))
        if child_pims:
            child_stock_map = get_pim_stock_map(child_pims)
            for cp in child_pims:
                child_map.setdefault(cp.parent_id, []).append(child_stock_map.get(cp.id, 0))

    # For parent blueprints, if they have children, blueprint stock = sum of child stock (or own stock if higher)
    for p in pim_products:
        if not p.parent_id and p.id in child_map:
            total_child_stock = sum(child_map[p.id])
            stock_map[p.id] = max(stock_map.get(p.id, 0), total_child_stock)

    return stock_map


def get_single_pim_stock(obj):
    """Fallback single-item physical stock calculation."""
    from inventory.models import InventoryItem
    from inventory.services.stock_on_hand_service import _annotate_stock_qty
    from products_pim.models import ProductVariant

    if obj.source_product_id:
        inv = _annotate_stock_qty(InventoryItem.objects.filter(product_id=obj.source_product_id)).values("physical_qty").first()
        if inv:
            return max(0, int(inv["physical_qty"]))
    if obj.code:
        inv = _annotate_stock_qty(InventoryItem.objects.filter(sku=obj.code)).values("physical_qty").first()
        if inv:
            return max(0, int(inv["physical_qty"]))
        var = ProductVariant.objects.filter(sku=obj.code).values("quantity_on_hand").first()
        if var and var["quantity_on_hand"] is not None:
            return max(0, int(var["quantity_on_hand"]))

    if not obj.parent_id:
        children = list(obj.child_pim_products.all())
        if children:
            cmap = get_pim_stock_map(children)
            return sum(cmap.values())
    return 0


def _resolve_absolute_media_url(request, field_file):
    if not field_file:
        return None
    if isinstance(field_file, str):
        val = field_file
    else:
        try:
            val = field_file.url
        except Exception:
            return None
    if not val:
        return None
    if val.startswith("http://") or val.startswith("https://"):
        return val
    if not val.startswith("/"):
        media_url = getattr(settings, "MEDIA_URL", "/media/")
        val = f"{media_url}{val}"
    if request:
        return request.build_absolute_uri(val)
    return val


def _find_matching_variant(obj):
    if not obj or not getattr(obj, "parent_id", None) or not getattr(obj, "parent", None):
        return None
    try:
        for v in obj.parent.variants.all():
            if getattr(v, "sku", None) == obj.code:
                return v
    except Exception:
        return None
    return None


def resolve_pim_variant_id(obj):
    variant = _find_matching_variant(obj)
    return variant.id if variant else None


def resolve_pim_image_url(
    obj,
    request=None,
    _visited: set[int] | None = None,
    _allow_variant_fallback: bool = True,
):
    """
    Resolve canonical image URL for a PimProduct instance.
    Checks in order:
    1. Direct obj.image
    2. obj.media_items (kind=IMAGE, is_hero first, then any image)
    3. If variant (has parent), parent.media_items scoped to matching variant SKU (is_hero first)
    4. If variant (has parent), parent.variants matching sku code image
    5. If base blueprint, any variant image or variant-scoped media
    6. obj.assets (hero first, then any)
    7. Parent blueprint image/media/assets if child variant
    """
    if not obj:
        return None
    obj_id = getattr(obj, "id", None)
    visited = set(_visited or ())
    if obj_id is not None:
        if obj_id in visited:
            return None
        visited.add(obj_id)

    if getattr(obj, "image", None):
        resolved = _resolve_absolute_media_url(request, obj.image)
        if resolved:
            return resolved

    # Own media items (prioritizing shared ALL_VARIANTS hero first; when resolving
    # as a parent fallback for a sibling child variant, NEVER leak another variant's
    # private scope="VARIANT" photo!)
    if hasattr(obj, "media_items"):
        try:
            media_list = [
                m for m in obj.media_items.all()
                if getattr(m, "kind", None) == "IMAGE"
                and getattr(m, "file", None)
                and (
                    _allow_variant_fallback
                    or getattr(m, "scope", "ALL_VARIANTS") == "ALL_VARIANTS"
                )
            ]
            if media_list:
                media_list.sort(
                    key=lambda m: (
                        getattr(m, "scope", "ALL_VARIANTS") != "ALL_VARIANTS",
                        not getattr(m, "is_hero", False),
                        getattr(m, "display_order", 0),
                        -getattr(m, "id", 0),
                    )
                )
                return _resolve_absolute_media_url(request, media_list[0].file)
        except Exception:
            pass

    # Variant SKU match on parent (variant-scoped ProductMediaItem first, then ProductVariant.image)
    if getattr(obj, "parent_id", None) and getattr(obj, "parent", None):
        own_variant = _find_matching_variant(obj)
        if own_variant and hasattr(obj.parent, "media_items"):
            try:
                p_media = [
                    m for m in obj.parent.media_items.all()
                    if getattr(m, "kind", None) == "IMAGE"
                    and getattr(m, "scope", None) == "VARIANT"
                    and getattr(m, "variant_id", None) == own_variant.id
                    and getattr(m, "file", None)
                ]
                p_media.sort(key=lambda m: (not getattr(m, "is_hero", False), getattr(m, "display_order", 0), -getattr(m, "id", 0)))
                if p_media:
                    return _resolve_absolute_media_url(request, p_media[0].file)
            except Exception:
                pass
        if own_variant and getattr(own_variant, "image", None):
            return _resolve_absolute_media_url(request, own_variant.image)

    # Base blueprint variants (only allowed when resolving the base row itself,
    # NEVER when resolving a parent fallback for a child variant SKU)
    if _allow_variant_fallback and not getattr(obj, "parent_id", None) and hasattr(obj, "variants"):
        try:
            for v in obj.variants.all():
                if getattr(v, "image", None):
                    return _resolve_absolute_media_url(request, v.image)
        except Exception:
            pass

    # Assets
    if hasattr(obj, "assets"):
        try:
            assets_list = list(obj.assets.all())
            hero_a = next((a for a in assets_list if getattr(a, "is_hero", False) and getattr(a, "image", None)), None)
            if hero_a and hero_a.image:
                resolved = _resolve_absolute_media_url(request, hero_a.image)
                if resolved:
                    return resolved
            first_a = next((a for a in assets_list if getattr(a, "image", None)), None)
            if first_a and first_a.image:
                resolved = _resolve_absolute_media_url(request, first_a.image)
                if resolved:
                    return resolved
        except Exception:
            pass

    # Parent fallback: only inherit SHARED (ALL_VARIANTS) parent media/assets,
    # never a sibling variant's private photo!
    if getattr(obj, "parent_id", None) and getattr(obj, "parent", None):
        return resolve_pim_image_url(
            obj.parent,
            request=request,
            _visited=visited,
            _allow_variant_fallback=False,
        )

    return None


def _format_pim_attr_value(val_obj) -> str:
    text_val = (getattr(val_obj, "value_text", "") or "").strip()
    if text_val:
        return text_val
    num_val = getattr(val_obj, "value_number", None)
    if num_val is not None:
        num_str = str(num_val)
        return num_str.rstrip("0").rstrip(".") if "." in num_str else num_str
    bool_val = getattr(val_obj, "value_boolean", None)
    if bool_val is not None:
        return "Yes" if bool_val else "No"
    date_val = getattr(val_obj, "value_date", None)
    if date_val is not None:
        return str(date_val)
    return ""


def operational_product_prefetch_paths(prefix: str = "") -> tuple[str, ...]:
    """Return prefetch paths needed to resolve operational Product PIM metadata without N+1 queries."""
    p = f"{prefix}__" if prefix else ""
    return (
        f"{p}pim_variant__attribute_values__attribute",
        f"{p}pim_variant__media_items",
        f"{p}pim_variant__product__attributes__attribute",
        f"{p}pim_variant__product__media_items",
        f"{p}pim_variant__product__assets",
        f"{p}pim_variant__product__variants",
        f"{p}pim__attributes__attribute",
        f"{p}pim__media_items",
        f"{p}pim__assets",
        f"{p}pim__variants",
        f"{p}pim__parent__media_items",
        f"{p}pim__parent__assets",
        f"{p}pim__parent__variants",
    )


def resolve_operational_product_image_url(product, request=None) -> str | None:
    """Resolve canonical thumbnail URL for an operational Product across variant media, image, and PIM blueprint."""
    if not product:
        return None

    try:
        pim_var = getattr(product, "pim_variant", None)
    except Exception:
        pim_var = None

    if pim_var is not None:
        try:
            var_media = [
                m
                for m in pim_var.media_items.all()
                if getattr(m, "kind", None) == MediaKind.IMAGE and getattr(m, "file", None)
            ]
            if var_media:
                var_media.sort(
                    key=lambda m: (
                        not getattr(m, "is_hero", False),
                        getattr(m, "display_order", 0),
                        -getattr(m, "id", 0),
                    )
                )
                resolved = _resolve_absolute_media_url(request, var_media[0].file)
                if resolved:
                    return resolved
        except Exception:
            pass

        if getattr(pim_var, "image", None):
            resolved = _resolve_absolute_media_url(request, pim_var.image)
            if resolved:
                return resolved

    if getattr(product, "image", None):
        resolved = _resolve_absolute_media_url(request, product.image)
        if resolved:
            return resolved

    try:
        pim_list = list(product.pim.all())
    except Exception:
        pim_list = []

    for pim_obj in pim_list:
        resolved = resolve_pim_image_url(pim_obj, request=request)
        if resolved:
            return resolved

    if pim_var is not None and getattr(pim_var, "product", None):
        resolved = resolve_pim_image_url(pim_var.product, request=request)
        if resolved:
            return resolved

    return None


def resolve_operational_product_attributes(product) -> dict[str, str]:
    """Resolve full deduplicated human-readable attributes dict for an operational Product."""
    attrs: dict[str, str] = {}
    if not product:
        return attrs

    try:
        pim_var = getattr(product, "pim_variant", None)
    except Exception:
        pim_var = None

    if pim_var is not None:
        try:
            v_attrs = sorted(
                list(pim_var.attribute_values.all()),
                key=lambda va: (
                    getattr(getattr(va, "attribute", None), "display_order", 0) or 0,
                    getattr(getattr(va, "attribute", None), "name", "") or "",
                    getattr(va, "id", 0) or 0,
                ),
            )
            for v_attr in v_attrs:
                attr_name = (getattr(getattr(v_attr, "attribute", None), "name", "") or "").strip()
                val = _format_pim_attr_value(v_attr)
                if attr_name and val:
                    attrs[attr_name] = val
        except Exception:
            pass

        pim_parent = getattr(pim_var, "product", None)
        if pim_parent is not None:
            try:
                for p_attr in pim_parent.attributes.all():
                    attr_name = (getattr(getattr(p_attr, "attribute", None), "name", "") or "").strip()
                    val = _format_pim_attr_value(p_attr)
                    if attr_name and attr_name not in attrs and val:
                        attrs[attr_name] = val
            except Exception:
                pass

    try:
        pim_list = list(product.pim.all())
    except Exception:
        pim_list = []
    for pim_obj in pim_list:
        try:
            for p_attr in pim_obj.attributes.all():
                attr_name = (getattr(getattr(p_attr, "attribute", None), "name", "") or "").strip()
                val = _format_pim_attr_value(p_attr)
                if attr_name and attr_name not in attrs and val:
                    attrs[attr_name] = val
        except Exception:
            pass

    base_specs = getattr(product, "base_specs", None)
    if isinstance(base_specs, dict):
        existing_norm = {
            k.lower().replace("-", " ").replace("_", " ").strip(): k
            for k in attrs
        }
        for raw_k, raw_v in base_specs.items():
            key_str = str(raw_k).strip()
            if not key_str or key_str.startswith("__") or raw_v is None:
                continue
            if isinstance(raw_v, bool):
                val_str = "Yes" if raw_v else "No"
            elif isinstance(raw_v, (list, tuple)):
                val_str = ", ".join(str(x).strip() for x in raw_v if str(x).strip())
            else:
                val_str = str(raw_v).strip()
            if not val_str or val_str.lower() == "null":
                continue
            norm_k = key_str.lower().replace("-", " ").replace("_", " ").strip()
            if norm_k not in existing_norm:
                pretty_k = (
                    key_str.replace("-", " ").replace("_", " ").title()
                    if ("-" in key_str or "_" in key_str or key_str.islower())
                    else key_str
                )
                attrs[pretty_k] = val_str
                existing_norm[norm_k] = pretty_k

    return attrs


def resolve_operational_product_display_name(product) -> str:
    """Resolve full canonical PIM display name for an operational Product without truncation or duplicate parens."""
    if not product:
        return ""

    raw_name = (getattr(product, "name", "") or "").strip()

    try:
        pim_var = getattr(product, "pim_variant", None)
    except Exception:
        pim_var = None

    if pim_var is not None:
        explicit_vname = (getattr(pim_var, "variant_name", "") or "").strip()
        if explicit_vname:
            return explicit_vname

        pim_parent = getattr(pim_var, "product", None)
        base_name = (getattr(pim_parent, "name", "") or "").strip() or raw_name
        try:
            v_attrs = sorted(
                list(pim_var.attribute_values.all()),
                key=lambda va: (
                    getattr(getattr(va, "attribute", None), "display_order", 0) or 0,
                    getattr(getattr(va, "attribute", None), "name", "") or "",
                    getattr(va, "id", 0) or 0,
                ),
            )
        except Exception:
            v_attrs = []
        defining = [
            va
            for va in v_attrs
            if getattr(getattr(va, "attribute", None), "is_variant_defining", False)
        ]
        chosen = defining if defining else v_attrs
        formatted = []
        for va in chosen:
            attr_name = (getattr(getattr(va, "attribute", None), "name", "") or "").strip()
            val = _format_pim_attr_value(va)
            if attr_name and val:
                formatted.append(f"{attr_name}: {val}")
        if formatted and base_name:
            return f"{base_name} ({', '.join(formatted)})"
        return raw_name or base_name

    if raw_name:
        return raw_name

    try:
        pim_first = next(iter(product.pim.all()), None)
        if pim_first and getattr(pim_first, "name", None):
            return str(pim_first.name).strip()
    except Exception:
        pass
    return ""


def _media_dict(
    *,
    item_id,
    kind,
    scope,
    file_url,
    title="",
    is_hero=False,
    display_order=0,
    variant_id=None,
    variant_sku=None,
    source="media_item",
    is_own=True,
    inherited=False,
):
    return {
        "id": item_id,
        "kind": kind,
        "scope": scope,
        "file_url": file_url,
        "title": title or "",
        "is_hero": bool(is_hero),
        "display_order": int(display_order or 0),
        "variant": variant_id,
        "variant_sku": variant_sku,
        "source": source,
        "is_own": is_own,
        "inherited": inherited,
    }


def resolve_pim_media_gallery(obj, request=None):
    """Return ordered image & video thumbnails for a PimProduct (base or variant SKU)."""
    if not obj:
        return []

    items = []
    seen_urls = set()

    def _add(entry):
        url = entry.get("file_url")
        if not url or url in seen_urls:
            return
        seen_urls.add(url)
        items.append(entry)

    def _serialize_media_item(m, *, is_own, inherited):
        url = _resolve_absolute_media_url(request, getattr(m, "file", None))
        if not url:
            return None
        return _media_dict(
            item_id=m.id,
            kind=m.kind,
            scope=m.scope,
            file_url=url,
            title=getattr(m, "title", "") or "",
            is_hero=bool(getattr(m, "is_hero", False)),
            display_order=getattr(m, "display_order", 0),
            variant_id=getattr(m, "variant_id", None),
            variant_sku=getattr(getattr(m, "variant", None), "sku", None) if getattr(m, "variant_id", None) else None,
            source="media_item",
            is_own=is_own,
            inherited=inherited,
        )

    if getattr(obj, "parent_id", None) and getattr(obj, "parent", None):
        own_variant = _find_matching_variant(obj)
        parent_media = list(obj.parent.media_items.all()) if hasattr(obj.parent, "media_items") else []

        # 1. Variant-scoped media on parent
        if own_variant:
            v_media = [
                m for m in parent_media
                if getattr(m, "kind", None) in ("IMAGE", "VIDEO")
                and getattr(m, "scope", None) == "VARIANT"
                and getattr(m, "variant_id", None) == own_variant.id
            ]
            v_media.sort(key=lambda m: (m.kind != "IMAGE", not m.is_hero, m.display_order, -m.id))
            for m in v_media:
                entry = _serialize_media_item(m, is_own=True, inherited=False)
                if entry:
                    _add(entry)

        # 2. Direct media_items on child PimProduct (if any)
        if hasattr(obj, "media_items"):
            direct_media = [m for m in obj.media_items.all() if getattr(m, "kind", None) in ("IMAGE", "VIDEO")]
            direct_media.sort(key=lambda m: (m.kind != "IMAGE", not m.is_hero, m.display_order, -m.id))
            for m in direct_media:
                entry = _serialize_media_item(m, is_own=True, inherited=False)
                if entry:
                    _add(entry)

        # 3. Legacy variant single image/video fields
        if own_variant and getattr(own_variant, "image", None):
            _add(_media_dict(
                item_id=None,
                kind="IMAGE",
                scope="VARIANT",
                file_url=_resolve_absolute_media_url(request, own_variant.image),
                title=obj.code,
                is_hero=not any(i["kind"] == "IMAGE" and i["is_hero"] for i in items),
                variant_id=own_variant.id,
                variant_sku=own_variant.sku,
                source="variant_image",
                is_own=True,
                inherited=False,
            ))
        if own_variant and getattr(own_variant, "video", None):
            _add(_media_dict(
                item_id=None,
                kind="VIDEO",
                scope="VARIANT",
                file_url=_resolve_absolute_media_url(request, own_variant.video),
                title=f"{obj.code} video",
                variant_id=own_variant.id,
                variant_sku=own_variant.sku,
                source="variant_video",
                is_own=True,
                inherited=False,
            ))

        # 4. Legacy child PimProduct.image
        if getattr(obj, "image", None):
            _add(_media_dict(
                item_id=None,
                kind="IMAGE",
                scope="VARIANT",
                file_url=_resolve_absolute_media_url(request, obj.image),
                title=obj.code,
                is_hero=not any(i["kind"] == "IMAGE" and i["is_hero"] for i in items),
                variant_id=own_variant.id if own_variant else None,
                variant_sku=obj.code,
                source="product_image",
                is_own=True,
                inherited=False,
            ))

        # 5. Inherited shared media from parent blueprint (for fallback thumbnail display)
        shared_media = [
            m for m in parent_media
            if getattr(m, "kind", None) in ("IMAGE", "VIDEO")
            and getattr(m, "scope", None) == "ALL_VARIANTS"
        ]
        shared_media.sort(key=lambda m: (m.kind != "IMAGE", not m.is_hero, m.display_order, -m.id))
        for m in shared_media:
            entry = _serialize_media_item(m, is_own=False, inherited=True)
            if entry:
                _add(entry)
        if getattr(obj.parent, "image", None):
            _add(_media_dict(
                item_id=None,
                kind="IMAGE",
                scope="ALL_VARIANTS",
                file_url=_resolve_absolute_media_url(request, obj.parent.image),
                title=obj.parent.code,
                source="product_image",
                is_own=False,
                inherited=True,
            ))
        return items

    # Base product (root blueprint)
    if hasattr(obj, "media_items"):
        all_media = [m for m in obj.media_items.all() if getattr(m, "kind", None) in ("IMAGE", "VIDEO")]
        shared = [m for m in all_media if getattr(m, "scope", None) == "ALL_VARIANTS"]
        shared.sort(key=lambda m: (m.kind != "IMAGE", not m.is_hero, m.display_order, -m.id))
        for m in shared:
            entry = _serialize_media_item(m, is_own=True, inherited=False)
            if entry:
                _add(entry)

    if getattr(obj, "image", None):
        _add(_media_dict(
            item_id=None,
            kind="IMAGE",
            scope="ALL_VARIANTS",
            file_url=_resolve_absolute_media_url(request, obj.image),
            title=obj.code,
            is_hero=not any(i["kind"] == "IMAGE" and i["is_hero"] for i in items),
            source="product_image",
            is_own=True,
            inherited=False,
        ))

    if hasattr(obj, "assets"):
        assets_list = sorted(
            [a for a in obj.assets.all() if getattr(a, "image", None)],
            key=lambda a: (not getattr(a, "is_hero", False), getattr(a, "display_order", 0), -getattr(a, "id", 0)),
        )
        for a in assets_list:
            _add(_media_dict(
                item_id=None,
                kind="IMAGE",
                scope="ALL_VARIANTS",
                file_url=_resolve_absolute_media_url(request, a.image),
                title=obj.code,
                is_hero=bool(getattr(a, "is_hero", False)) and not any(i["kind"] == "IMAGE" and i["is_hero"] for i in items),
                source="product_asset",
                is_own=True,
                inherited=False,
            ))

    # Include variant-scoped previews on base row if base has no shared media yet (read-only preview)
    if not items and hasattr(obj, "media_items"):
        variant_media = [
            m for m in obj.media_items.all()
            if getattr(m, "kind", None) in ("IMAGE", "VIDEO") and getattr(m, "scope", None) == "VARIANT"
        ]
        variant_media.sort(key=lambda m: (m.kind != "IMAGE", not m.is_hero, m.display_order, -m.id))
        for m in variant_media[:6]:
            entry = _serialize_media_item(m, is_own=False, inherited=False)
            if entry:
                _add(entry)

    if not items and hasattr(obj, "variants"):
        for v in obj.variants.all():
            if getattr(v, "image", None):
                _add(_media_dict(
                    item_id=None,
                    kind="IMAGE",
                    scope="VARIANT",
                    file_url=_resolve_absolute_media_url(request, v.image),
                    title=v.sku,
                    variant_id=v.id,
                    variant_sku=v.sku,
                    source="variant_image",
                    is_own=False,
                    inherited=False,
                ))

    return items


class PimProductListSerializer(serializers.ModelSerializer):
    category_name = serializers.SerializerMethodField()
    category_product_type = serializers.SerializerMethodField()
    subcategory_name = serializers.SerializerMethodField()
    attributes = ProductAttributeSerializer(many=True, read_only=True)
    variant_count = serializers.SerializerMethodField()
    parent_id = serializers.IntegerField(source="parent.id", read_only=True, default=None)
    parent_code = serializers.CharField(source="parent.code", read_only=True, default=None)
    parent_name = serializers.CharField(source="parent.name", read_only=True, default=None)
    parent_is_published = serializers.SerializerMethodField()
    child_count = serializers.SerializerMethodField()
    full_name = serializers.SerializerMethodField()
    current_stock_qty = serializers.SerializerMethodField()
    image = serializers.SerializerMethodField()
    variant_id = serializers.SerializerMethodField()
    media_items = serializers.SerializerMethodField()
    service_catalog_summary = serializers.SerializerMethodField()

    class Meta:
        model = PimProduct
        fields = [
            "id", "code", "brand", "name", "full_name", "category", "category_name", "category_product_type",
            "subcategory", "subcategory_name", "base_price", "cost_price", "wholesale_price",
            "is_active", "is_published", "product_type", "variant_count", "variant_id",
            "parent_id", "parent_code", "parent_name", "parent_is_published", "child_count",
            "attributes", "current_stock_qty", "image", "media_items", "service_catalog_summary",
        ]

    def get_service_catalog_summary(self, obj):
        if getattr(obj, "product_type", None) != "SERVICE" or getattr(obj, "parent_id", None):
            return None
        from inventory.models import ServiceCatalogItem

        code = (obj.code or "").strip().upper()
        if not code:
            return None
        svc = (
            ServiceCatalogItem.objects.prefetch_related("default_materials", "staff_assignments")
            .filter(code__iexact=code)
            .first()
        )
        if svc is None:
            return None
        return {
            "id": svc.id,
            "code": svc.code,
            "service_type": svc.service_type,
            "fulfillment_mode": svc.fulfillment_mode,
            "third_party_provider_name": svc.third_party_provider_name,
            "third_party_provider_phone": svc.third_party_provider_phone,
            "estimated_labour_cost": str(svc.estimated_labour_cost),
            "estimated_material_cost": str(svc.estimated_material_cost),
            "estimated_other_cost": str(svc.estimated_other_cost),
            "total_estimated_cost": str(svc.total_estimated_cost),
            "materials_count": svc.default_materials.count(),
            "staff_count": svc.staff_assignments.count(),
            "staff_names": [s.staff_name for s in svc.staff_assignments.all()[:4]],
        }

    def get_image(self, obj):
        return resolve_pim_image_url(obj, request=self.context.get("request"))

    def get_variant_id(self, obj):
        return resolve_pim_variant_id(obj)

    def get_media_items(self, obj):
        return resolve_pim_media_gallery(obj, request=self.context.get("request"))

    def get_current_stock_qty(self, obj):
        stock_map = self.context.get("stock_map")
        if stock_map is not None and obj.id in stock_map:
            return stock_map[obj.id]
        return get_single_pim_stock(obj)

    def get_parent_is_published(self, obj):
        if obj.parent_id and obj.parent:
            return obj.parent.is_published
        return None

    def get_full_name(self, obj):
        if obj.parent_id and obj.parent:
            # We can use the source_product's name if it's already updated, 
            # otherwise fetch the variant and compute it.
            if obj.source_product and obj.source_product.name and obj.source_product.name != obj.name:
                return obj.source_product.name
            from products_pim.models import ProductVariant
            variant = ProductVariant.objects.filter(sku=obj.code).prefetch_related('attribute_values__attribute').first()
            if variant:
                from products_pim.services.sync_service import PIMSyncService
                return PIMSyncService.get_variant_display_name(variant)
        return obj.name

    def _effective_category(self, obj):
        """Return own category unless it's the Unclassified sentinel; fall back to parent."""
        cat = obj.category
        if cat and cat.slug != "unclassified":
            return cat
        if obj.parent_id and obj.parent:
            return obj.parent.category
        return cat

    def _effective_subcategory(self, obj):
        if obj.subcategory:
            return obj.subcategory
        if obj.parent_id and obj.parent:
            return obj.parent.subcategory
        return None

    def get_category_name(self, obj):
        cat = self._effective_category(obj)
        return cat.name if cat else None

    def get_category_product_type(self, obj):
        cat = self._effective_category(obj)
        return cat.product_type if cat else None

    def get_subcategory_name(self, obj):
        sub = self._effective_subcategory(obj)
        return sub.name if sub else None

    def get_variant_count(self, obj):
        return obj.variants.filter(is_active=True).count()

    def get_current_stock_qty(self, obj):
        return get_single_pim_stock(obj)

    def get_child_count(self, obj):
        return obj.child_pim_products.count()


class PimProductDetailSerializer(serializers.ModelSerializer):
    category_name = serializers.SerializerMethodField()
    category_product_type = serializers.SerializerMethodField()
    subcategory_name = serializers.SerializerMethodField()
    attributes = ProductAttributeSerializer(many=True, read_only=True)
    variants = ProductVariantSerializer(many=True, read_only=True)
    variant_count = serializers.SerializerMethodField()
    parent_id = serializers.IntegerField(source="parent.id", read_only=True, default=None)
    parent_code = serializers.CharField(source="parent.code", read_only=True, default=None)
    parent_name = serializers.CharField(source="parent.name", read_only=True, default=None)
    # For variant PimProducts: the base product's locked/shared attribute values
    inherited_attribute_values = serializers.SerializerMethodField()
    # For variant PimProducts: the SKU-specific VariantAttributeValues from ProductVariant
    variant_attribute_values = serializers.SerializerMethodField()
    current_stock_qty = serializers.SerializerMethodField()
    image = serializers.SerializerMethodField()
    variant_id = serializers.SerializerMethodField()
    media_items = serializers.SerializerMethodField()
    costing_summary = serializers.SerializerMethodField()
    service_catalog_summary = serializers.SerializerMethodField()

    class Meta:
        model = PimProduct
        fields = [
            "id", "code", "brand", "name", "description", "category", "category_name", "category_product_type",
            "subcategory", "subcategory_name", "base_price", "cost_price", "wholesale_price",
            "is_active", "is_published", "product_type", "locked_attributes",
            "ar_width_cm", "ar_depth_cm", "ar_height_cm",
            "warranty_enabled", "warranty_months_manufacturing", "warranty_months_structural",
            "warranty_months_extended_max", "extended_warranty_cost_percentage",
            "parent_id", "parent_code", "parent_name",
            "created_at", "updated_at",
            "rent_monthly_yield_percent", "lease_monthly_yield_percent",
            "is_emi_enabled", "is_rent_enabled", "is_lease_enabled", "is_direct_sale_enabled",
            "attributes", "variants", "variant_count", "variant_id",
            "inherited_attribute_values", "variant_attribute_values", "current_stock_qty", "image", "media_items",
            "costing_summary", "service_catalog_summary",
        ]

    def get_service_catalog_summary(self, obj):
        if getattr(obj, "product_type", None) != "SERVICE" or getattr(obj, "parent_id", None):
            return None
        from inventory.models import ServiceCatalogItem
        from inventory.services.service_catalog_list_service import serialize_service_catalog_item

        code = (obj.code or "").strip().upper()
        if not code:
            return None
        svc = (
            ServiceCatalogItem.objects.select_related("third_party_vendor")
            .prefetch_related(
                "default_materials__inventory_item__product",
                "staff_assignments__employee",
                "staff_assignments__technician",
            )
            .filter(code__iexact=code)
            .first()
        )
        return serialize_service_catalog_item(svc) if svc else None

    def get_costing_summary(self, obj):
        from inventory.services.valuation_service import compute_product_costing_summary

        return compute_product_costing_summary(pim_product=obj)

    def get_category_product_type(self, obj):
        cat = self._effective_category(obj)
        return cat.product_type if cat else None

    def _effective_category(self, obj):
        cat = obj.category
        if cat and getattr(cat, "slug", "") != "unclassified":
            return cat
        if obj.parent_id and obj.parent:
            return obj.parent.category
        return cat

    def _effective_subcategory(self, obj):
        if obj.subcategory:
            return obj.subcategory
        if obj.parent_id and obj.parent:
            return obj.parent.subcategory
        return None

    def get_category_name(self, obj):
        cat = self._effective_category(obj)
        return cat.name if cat else None

    def get_category_product_type(self, obj):
        cat = self._effective_category(obj)
        return cat.product_type if cat else None

    def get_subcategory_name(self, obj):
        sub = self._effective_subcategory(obj)
        return sub.name if sub else None

    def get_variant_count(self, obj):
        return obj.variants.filter(is_active=True).count()

    def get_current_stock_qty(self, obj):
        return get_single_pim_stock(obj)

    def get_inherited_attribute_values(self, obj):
        """Return base product's ProductAttribute values for variant PimProducts."""
        if not obj.parent_id:
            return []
        attrs = ProductAttribute.objects.filter(
            product_id=obj.parent_id
        ).select_related("attribute")
        return ProductAttributeSerializer(attrs, many=True).data

    def get_variant_attribute_values(self, obj):
        """Return VariantAttributeValues from the ProductVariant matching this PimProduct's code."""
        if not obj.parent_id:
            return []
        variant = (
            ProductVariant.objects
            .filter(sku=obj.code)
            .prefetch_related("attribute_values__attribute")
            .first()
        )
        if not variant:
            return []
        return VariantAttributeValueSerializer(variant.attribute_values.all(), many=True).data

    def get_image(self, obj):
        return resolve_pim_image_url(obj, request=self.context.get("request"))

    def get_variant_id(self, obj):
        return resolve_pim_variant_id(obj)

    def get_media_items(self, obj):
        return resolve_pim_media_gallery(obj, request=self.context.get("request"))


class PimProductCreateUpdateSerializer(serializers.ModelSerializer):
    attributes = serializers.ListField(child=serializers.DictField(), write_only=True, required=False)
    remove_attributes = serializers.ListField(child=serializers.IntegerField(), write_only=True, required=False)

    class Meta:
        model = PimProduct
        fields = [
            "id", "code", "brand", "name", "description", "category",
            "subcategory", "base_price", "cost_price", "wholesale_price", "rent_monthly_yield_percent", "lease_monthly_yield_percent",
            "is_emi_enabled", "is_rent_enabled", "is_lease_enabled", "is_direct_sale_enabled",
            "is_active", "is_published", "product_type", "locked_attributes", "attributes", "remove_attributes",
            "ar_width_cm", "ar_depth_cm", "ar_height_cm", "parent", "image",
            "warranty_enabled", "warranty_months_manufacturing", "warranty_months_structural",
            "warranty_months_extended_max", "extended_warranty_cost_percentage",
        ]
        extra_kwargs = {"image": {"required": False, "allow_null": True}}

    def validate(self, attrs):
        attrs = super().validate(attrs)
        category = attrs.get("category", getattr(self.instance, "category", None))
        has_explicit_sub = "subcategory" in attrs
        subcategory = attrs.get("subcategory", getattr(self.instance, "subcategory", None))
        if subcategory and category and subcategory.category_id != category.id:
            if has_explicit_sub:
                raise serializers.ValidationError({
                    "subcategory": f"Subcategory '{subcategory.name}' belongs to '{subcategory.category.name}', not '{category.name}'."
                })
            # Category changed on PATCH without explicitly specifying a new subcategory: clear stale subcategory
            attrs["subcategory"] = None
        return attrs

    def _save_attributes(self, product, attrs_data):
        for attr_data in attrs_data:
            attribute_id = attr_data.get("attribute")
            if not attribute_id:
                continue
            v_text = (attr_data.get("value_text") or "").strip()
            v_num = attr_data.get("value_number")
            v_bool = attr_data.get("value_boolean")
            v_date = attr_data.get("value_date")
            has_val = bool(v_text) or (v_num is not None) or (v_bool is not None) or bool(v_date)

            if has_val:
                ProductAttribute.objects.update_or_create(
                    product=product,
                    attribute_id=attribute_id,
                    defaults={
                        "value_text": v_text,
                        "value_number": v_num,
                        "value_boolean": v_bool,
                        "value_date": v_date,
                    },
                )
            else:
                ProductAttribute.objects.filter(product=product, attribute_id=attribute_id).delete()

    def _clean_locked_attributes(self, product):
        """Remove any locked_attributes IDs that are not actually mapped to the product."""
        if not product.locked_attributes:
            return
        mapped_ids = set(
            ProductAttribute.objects.filter(
                product=product,
                attribute_id__in=product.locked_attributes,
            ).values_list("attribute_id", flat=True)
        )
        cleaned = [aid for aid in product.locked_attributes if aid in mapped_ids]
        if len(cleaned) != len(product.locked_attributes):
            product.locked_attributes = cleaned
            product.save(update_fields=["locked_attributes"])

    def _sync_to_register(self, pim_product):
        try:
            from products_pim.services.sync_service import PIMSyncService
            PIMSyncService.sync_pim_product_to_operational_product(pim_product)
        except Exception as e:
            import logging
            logging.getLogger(__name__).warning("Failed to sync PIM product to operational product: %s", e)

    def create(self, validated_data):
        attrs_data = validated_data.pop("attributes", [])
        validated_data.pop("remove_attributes", [])
        product = super().create(validated_data)
        self._save_attributes(product, attrs_data)
        self._clean_locked_attributes(product)
        self._sync_to_register(product)
        return product

    def update(self, instance, validated_data):
        attrs_data = validated_data.pop("attributes", [])
        remove_ids = validated_data.pop("remove_attributes", [])
        old_code = instance.code
        product = super().update(instance, validated_data)
        if product.code != old_code:
            self._sync_product_code(product, old_code)
        if remove_ids:
            ProductAttribute.objects.filter(product=product, attribute_id__in=remove_ids).delete()
            if product.child_pim_products.exists():
                ProductAttribute.objects.filter(product__in=product.child_pim_products.all(), attribute_id__in=remove_ids).delete()
            
            # Remove associated VariantAttributeValue records from variants of this product
            from products_pim.models import VariantAttributeValue
            VariantAttributeValue.objects.filter(variant__product=product, attribute_id__in=remove_ids).delete()

            # Also remove from locked_attributes if present
            if product.locked_attributes:
                cleaned = [aid for aid in product.locked_attributes if aid not in remove_ids]
                if len(cleaned) != len(product.locked_attributes):
                    product.locked_attributes = cleaned
                    product.save(update_fields=["locked_attributes"])
        self._save_attributes(product, attrs_data)
        self._clean_locked_attributes(product)
        self._sync_to_register(product)
        return product

    def _sync_product_code(self, pim_product, old_code):
        """Keep linked operational/register identifiers aligned with a PIM rename."""
        from subscriptions.models import Product as RegisterProduct

        core = pim_product.source_product
        if core and core.product_code == old_code:
            core.product_code = pim_product.code
            if core.sku == old_code:
                core.sku = pim_product.code
            core.save(update_fields=["product_code", "sku"])

        register = RegisterProduct.objects.filter(product_code=old_code).first()
        if register:
            register.product_code = pim_product.code
            register.save(update_fields=["product_code"])


class ProductVariantCreateSerializer(serializers.ModelSerializer):
    image = serializers.CharField(
        max_length=500,
        required=False,
        allow_null=True,
        allow_blank=True,
        validators=[_validate_media_location],
    )
    video = serializers.CharField(
        max_length=500,
        required=False,
        allow_null=True,
        allow_blank=True,
        validators=[_validate_media_location],
    )
    attribute_values = serializers.ListField(child=serializers.DictField(), write_only=True, required=False)

    class Meta:
        model = ProductVariant
        fields = [
            "id", "sku", "variant_name", "barcode", "price", "cost_price", "wholesale_price", "image", "video",
            "quantity_on_hand", "reorder_level", "attribute_values",
            "brand", "description",
            "warranty_enabled", "warranty_months_manufacturing", "warranty_months_structural",
            "warranty_months_extended_max", "extended_warranty_cost_percentage",
        ]

    def _save_attribute_value(self, variant, av):
        attribute_id = av.get("attribute")
        if not attribute_id:
            return
        try:
            from .models import CategoryAttribute, AttributeDataType
            from decimal import Decimal, InvalidOperation
            attr_obj = CategoryAttribute.objects.get(id=attribute_id)
        except Exception:
            return

        raw_text = av.get("value_text")
        raw_num = av.get("value_number")
        raw_bool = av.get("value_boolean")

        val_text = str(raw_text).strip() if raw_text is not None else ""
        val_num = None
        val_bool = None

        if attr_obj.data_type in (AttributeDataType.NUMBER, AttributeDataType.DECIMAL):
            if raw_num is not None:
                try:
                    val_num = Decimal(str(raw_num))
                except (InvalidOperation, TypeError, ValueError):
                    val_num = None
            elif val_text != "":
                try:
                    val_num = Decimal(val_text)
                except (InvalidOperation, TypeError, ValueError):
                    val_num = None
            if val_num is not None and val_text == "":
                val_text = str(val_num).rstrip('0').rstrip('.') if '.' in str(val_num) else str(val_num)
        elif attr_obj.data_type == AttributeDataType.BOOLEAN:
            if raw_bool is not None:
                val_bool = bool(raw_bool)
            elif val_text != "":
                low = val_text.lower()
                if low in ("yes", "true", "1"):
                    val_bool = True
                elif low in ("no", "false", "0"):
                    val_bool = False
            if val_bool is not None:
                val_text = "Yes" if val_bool else "No"
        else:
            if raw_num is not None and not val_text:
                val_text = str(raw_num)
            elif raw_bool is not None and not val_text:
                val_text = "Yes" if raw_bool else "No"

        if val_text != "" or val_num is not None or val_bool is not None:
            VariantAttributeValue.objects.create(
                variant=variant,
                attribute=attr_obj,
                value_text=val_text,
                value_number=val_num,
                value_boolean=val_bool,
            )

    def create(self, validated_data):
        av_data = validated_data.pop("attribute_values", [])
        if "barcode" not in validated_data or not validated_data["barcode"]:
            validated_data["barcode"] = validated_data.get("sku")
        variant = super().create(validated_data)
        for av in av_data:
            self._save_attribute_value(variant, av)
        return variant

    def update(self, instance, validated_data):
        av_data = validated_data.pop("attribute_values", None)
        old_sku = instance.sku

        variant = super().update(instance, validated_data)

        if av_data is not None:
            VariantAttributeValue.objects.filter(variant=variant).delete()
            for av in av_data:
                self._save_attribute_value(variant, av)

        try:
            from products_pim.services.sync_service import PIMSyncService
            PIMSyncService.sync_variant_to_operational_product(variant)
        except ImportError:
            pass

        # If SKU was changed, update Operational and Register products
        if old_sku and old_sku != variant.sku:
            try:
                from products_core.models import Product as CoreProduct
                from subscriptions.models import Product as RegisterProduct
                
                # Update Core Product SKU and product_code
                core = variant.operational_product
                if not core:
                    core = CoreProduct.objects.filter(product_code=old_sku).first()
                if core:
                    core.sku = variant.sku
                    core.product_code = variant.sku
                    core.save(update_fields=["sku", "product_code"])
                    
                # Update Register Product
                register = RegisterProduct.objects.filter(product_code=old_sku).first()
                if register:
                    register.product_code = variant.sku
                    register.save(update_fields=["product_code"])
            except Exception:
                pass

        return variant

from products_core.models import ProductRelationship

class PimProductRelationshipSerializer(serializers.ModelSerializer):
    related_pim_product_id = serializers.IntegerField(source='related_product.pim.first.id', read_only=True)
    related_pim_product_name = serializers.CharField(source='related_product.pim.first.name', read_only=True)
    related_pim_product_code = serializers.CharField(source='related_product.pim.first.code', read_only=True)

    class Meta:
        model = ProductRelationship
        fields = [
            "id",
            "product",
            "parent_variant",
            "related_product",
            "related_variant",
            "parent_variant_sku",
            "related_variant_sku",
            "related_pim_product_id",
            "related_pim_product_name",
            "related_pim_product_code"
        ]
        read_only_fields = ["product"]



AR_MODEL_MAX_BYTES = 25 * 1024 * 1024  # matches nginx client_max_body_size


def _check_model_file(upload, *, suffix, magic, label):
    """Extension + magic-byte check so a renamed JPG/ZIP can't pose as a 3D model."""
    if isinstance(upload, str):
        if not upload.lower().endswith(suffix):
            raise serializers.ValidationError(f"{label} URL must end in {suffix}")
        return
    if not upload.name.lower().endswith(suffix):
        raise serializers.ValidationError(f"{label} must be a {suffix} file.")
    if upload.size > AR_MODEL_MAX_BYTES:
        raise serializers.ValidationError(f"{label} must be under 25 MB.")
    upload.seek(0)
    head = upload.read(len(magic))
    upload.seek(0)
    if head != magic:
        raise serializers.ValidationError(f"This does not look like a valid {suffix} file.")


class ProductMediaItemSerializer(serializers.ModelSerializer):
    file = serializers.CharField(
        max_length=500,
        required=False,
        allow_blank=True,
        validators=[_validate_media_location],
    )
    ios_file = serializers.CharField(
        max_length=500,
        required=False,
        allow_null=True,
        allow_blank=True,
        validators=[_validate_media_location],
    )
    file_url = serializers.SerializerMethodField()
    ios_file_url = serializers.SerializerMethodField()
    variant_sku = serializers.CharField(source="variant.sku", read_only=True, allow_null=True)

    class Meta:
        model = ProductMediaItem
        fields = [
            "id", "product", "variant", "variant_sku", "kind", "scope",
            "file", "file_url", "ios_file", "ios_file_url",
            "title", "is_hero", "display_order", "created_at",
        ]
        read_only_fields = ["id", "created_at", "file_url", "ios_file_url", "variant_sku"]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        kind = attrs.get("kind", getattr(self.instance, "kind", MediaKind.IMAGE))
        if kind == MediaKind.MODEL_3D:
            if attrs.get("file"):
                # glTF binary header: ASCII "glTF"
                _check_model_file(attrs["file"], suffix=".glb", magic=b"glTF", label="3D model")
            if attrs.get("ios_file"):
                # USDZ is an uncompressed zip: local-file header "PK\x03\x04"
                _check_model_file(attrs["ios_file"], suffix=".usdz", magic=b"PK\x03\x04", label="iPhone model")
        elif attrs.get("ios_file"):
            raise serializers.ValidationError({"ios_file": "Only 3D models take an iPhone (.usdz) file."})
        return attrs

    def _absolute(self, field_file):
        return _resolve_absolute_media_url(self.context.get("request"), field_file)

    def get_file_url(self, obj):
        return self._absolute(obj.file)

    def get_ios_file_url(self, obj):
        return self._absolute(obj.ios_file)


class PriceListQuoteRequestSerializer(serializers.Serializer):
    """Request payload serializer for generating multi-scheme, multi-tenure price list quotes."""

    product_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1),
        allow_empty=False,
        help_text="List of PIM product IDs to generate quotes for.",
    )
    include_variants = serializers.BooleanField(
        default=True,
        required=False,
        help_text="Whether to include child variant SKUs under selected base blueprints.",
    )
    schemes = serializers.ListField(
        child=serializers.CharField(),
        required=False,
        default=list,
        help_text="Price categories/schemes to include (e.g. DIRECT_SALE, RENT, LEASE, SFEMI).",
    )
    rent_tenures = serializers.ListField(
        child=serializers.IntegerField(min_value=3, max_value=60),
        required=False,
        default=lambda: [6, 9, 12, 24],
        help_text="Rent tenures in months (e.g. [6, 9, 12, 24]).",
    )
    lease_tenures = serializers.ListField(
        child=serializers.IntegerField(min_value=6, max_value=60),
        required=False,
        default=lambda: [12, 24, 36],
        help_text="Lease tenures in months (e.g. [12, 24, 36]).",
    )
    sfemi_tenures = serializers.ListField(
        child=serializers.IntegerField(min_value=12, max_value=15),
        required=False,
        default=lambda: [12, 15],
        help_text="SFEMI tenures in months (specifically [12, 15]).",
    )
    deposit_percent = serializers.DecimalField(
        max_digits=5,
        decimal_places=2,
        required=False,
        allow_null=True,
        min_value=0,
        max_value=100,
        help_text="Optional security deposit percent override (e.g. 20.00). Defaults to automatic price band.",
    )
    customer_name = serializers.CharField(
        max_length=200,
        required=False,
        allow_blank=True,
        default="",
        help_text="Customer name for personalized quotation.",
    )
    customer_phone = serializers.CharField(
        max_length=30,
        required=False,
        allow_blank=True,
        default="",
        help_text="Customer phone number for WhatsApp sharing.",
    )
    public_origin = serializers.CharField(
        max_length=255,
        required=False,
        allow_blank=True,
        default="https://subidhafurnitureasansol.com",
        help_text="Public site origin used for generating scannable QR URLs.",
    )
    category_id = serializers.IntegerField(
        required=False,
        allow_null=True,
        min_value=1,
        help_text="Optional category ID filter.",
    )
    exclude_unpriced = serializers.BooleanField(
        default=False,
        required=False,
        help_text="Whether to exclude products without a price (base_price <= 0).",
    )
    in_stock_only = serializers.BooleanField(
        default=False,
        required=False,
        help_text="Whether to only include in-stock products.",
    )

    def validate_product_ids(self, value):
        if len(value) > 1000:
            raise serializers.ValidationError("Select no more than 1,000 products at a time.")
        return list(dict.fromkeys(value))


