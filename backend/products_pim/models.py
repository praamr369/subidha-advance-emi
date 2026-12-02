from django.db import models
from django.core.validators import MaxValueValidator, MinValueValidator
from django.utils.text import slugify
import uuid


class AttributeDataType(models.TextChoices):
    TEXT = "TEXT", "Text"
    NUMBER = "NUMBER", "Number (Integer)"
    DECIMAL = "DECIMAL", "Decimal"
    CHOICE = "CHOICE", "Single Choice"
    MULTI_CHOICE = "MULTI_CHOICE", "Multiple Choice"
    BOOLEAN = "BOOLEAN", "Yes/No"
    DATE = "DATE", "Date"


class ProductCategory(models.Model):
    PRODUCT_TYPE_CHOICES = [
        ("FINISHED_GOOD", "Finished Good"),
        ("ACCESSORY", "Accessory"),
        ("RAW_MATERIAL", "Raw Material"),
        ("SERVICE", "Service"),
        ("ALL", "All Types"),
    ]
    name = models.CharField(max_length=100)
    slug = models.SlugField(unique=True)
    description = models.TextField(blank=True)
    icon = models.CharField(max_length=10, blank=True)
    product_type = models.CharField(
        max_length=20,
        choices=PRODUCT_TYPE_CHOICES,
        default="FINISHED_GOOD",
        db_index=True,
    )
    display_order = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ["display_order", "name"]
        verbose_name = "Product Category"
        verbose_name_plural = "Product Categories"

    def save(self, *args, **kwargs):
        if not self.slug:
            self.slug = slugify(self.name)[:100] or "category"
        super().save(*args, **kwargs)

    def __str__(self):
        return self.name


class ProductSubcategory(models.Model):
    category = models.ForeignKey(ProductCategory, on_delete=models.CASCADE, related_name="subcategories")
    name = models.CharField(max_length=100)
    slug = models.SlugField()
    description = models.TextField(blank=True)
    display_order = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ["display_order", "name"]
        unique_together = ("category", "slug")
        verbose_name = "Product Subcategory"
        verbose_name_plural = "Product Subcategories"

    def save(self, *args, **kwargs):
        if not self.slug:
            self.slug = slugify(self.name)[:100] or "subcategory"
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.category.name} / {self.name}"


class CategoryAttribute(models.Model):
    category = models.ForeignKey(ProductCategory, on_delete=models.CASCADE, related_name="attributes")
    subcategory = models.ForeignKey(
        ProductSubcategory, on_delete=models.CASCADE, related_name="attributes", null=True, blank=True
    )
    name = models.CharField(max_length=100)
    slug = models.SlugField()
    data_type = models.CharField(max_length=20, choices=AttributeDataType.choices, default=AttributeDataType.TEXT)
    is_required = models.BooleanField(default=False)
    is_variant_defining = models.BooleanField(default=False, help_text="Creates separate SKUs per value")
    min_value = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    max_value = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    display_order = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ["display_order", "name"]
        unique_together = ("category", "subcategory", "slug")
        verbose_name = "Category Attribute"
        verbose_name_plural = "Category Attributes"

    def save(self, *args, **kwargs):
        if not self.slug:
            self.slug = slugify(self.name)[:100] or "attribute"
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.category.name} / {self.name}"


class AttributeOption(models.Model):
    attribute = models.ForeignKey(CategoryAttribute, on_delete=models.CASCADE, related_name="options")
    value = models.CharField(max_length=200)
    display_name = models.CharField(max_length=200, blank=True)
    display_order = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True)
    # Extra cost added to the base price when this option is selected (for add-ons: polish, hydraulic lift, etc.)
    extra_cost = models.DecimalField(max_digits=10, decimal_places=2, default=0)

    class Meta:
        ordering = ["display_order", "value"]
        unique_together = ("attribute", "value")

    def __str__(self):
        return f"{self.attribute.name}: {self.value}"

    def save(self, *args, **kwargs):
        if not self.display_name:
            self.display_name = self.value
        super().save(*args, **kwargs)


class PimProduct(models.Model):
    uuid = models.UUIDField(default=uuid.uuid4, editable=False, db_index=True)
    code = models.CharField(max_length=100, unique=True)
    brand = models.CharField(max_length=150, blank=True)
    
    # Warranty config
    warranty_enabled = models.BooleanField(default=True, help_text="Enable warranty coverage for this product")
    warranty_months_manufacturing = models.PositiveIntegerField(default=12, help_text="Manufacturing defect warranty (months)")
    warranty_months_structural = models.PositiveIntegerField(default=36, help_text="Structural warranty for furniture (months, 0 = none)")
    warranty_months_extended_max = models.PositiveIntegerField(default=12, help_text="Max months for extended warranty plan")
    extended_warranty_cost_percentage = models.DecimalField(max_digits=4, decimal_places=2, default=7.5, help_text="Extended warranty cost as % of product price")
    # Link to the operational product master (subscriptions.Product). This makes the
    # PIM record the rich-editing layer of a single operational product, so editing
    # attributes/variants here reflects on the product used for inventory,
    # subscription, EMI, rent, lease, and direct sale. Nullable so the FK can be
    # added additively and backfilled by matching code == product_code.
    source_product = models.ForeignKey(
        "products_core.Product",
        on_delete=models.PROTECT,
        related_name="pim",
        null=True,
        blank=True,
        db_index=True,
    )
    category_id: int
    subcategory_id: int | None
    parent_id: int | None
    source_product_id: int | None
    name = models.CharField(max_length=300)
    description = models.TextField(blank=True)
    category = models.ForeignKey(ProductCategory, on_delete=models.PROTECT, related_name="products")
    subcategory = models.ForeignKey(
        ProductSubcategory, on_delete=models.PROTECT, related_name="products", null=True, blank=True
    )
    base_price = models.DecimalField(max_digits=14, decimal_places=2, default=0, validators=[MinValueValidator(0)])
    cost_price = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    wholesale_price = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(0)],
        help_text="Dedicated B2B wholesale price for vendor sales/transfers (independent of retail/contract price).",
    )
    rent_monthly_yield_percent = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    lease_monthly_yield_percent = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    image = models.ImageField(upload_to="pim/products/", null=True, blank=True)
    is_active = models.BooleanField(default=True)
    is_published = models.BooleanField(default=False)
    # Per-SKU portal capabilities. Defaults preserve existing product behavior.
    is_emi_enabled = models.BooleanField(default=True)
    is_rent_enabled = models.BooleanField(default=False)
    is_lease_enabled = models.BooleanField(default=False)
    is_direct_sale_enabled = models.BooleanField(default=True)
    variant_generating_attributes = models.ManyToManyField(
        CategoryAttribute, blank=True, related_name="used_for_variants"
    )
    locked_attributes = models.JSONField(
        default=list,
        blank=True,
        help_text="Attribute IDs manually locked by operator",
    )
    # Self-referential FK: set when this PIM product is a variant SKU generated
    # under a base product (its code matches a ProductVariant.sku).
    parent = models.ForeignKey(
        "self",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="child_pim_products",
        db_index=True,
    )
    PRODUCT_TYPE_CHOICES = [
        ("FINISHED_GOOD", "Finished Good"),
        ("RAW_MATERIAL", "Raw Material"),
        ("ACCESSORY", "Accessory"),
        ("SERVICE", "Service"),
    ]
    product_type = models.CharField(
        max_length=20,
        choices=PRODUCT_TYPE_CHOICES,
        default="FINISHED_GOOD",
        db_index=True,
    )
    # Real outer size for the customer "View in your room" AR, in centimetres
    # (width = side to side, depth = front to back). With width+depth set, the
    # product gets an auto-built size preview even without an uploaded 3D model;
    # height blank = floor footprint only. Variants inherit the base's size.
    ar_width_cm = models.DecimalField(
        max_digits=5, decimal_places=1, null=True, blank=True,
        validators=[MinValueValidator(1), MaxValueValidator(500)],
    )
    ar_depth_cm = models.DecimalField(
        max_digits=5, decimal_places=1, null=True, blank=True,
        validators=[MinValueValidator(1), MaxValueValidator(500)],
    )
    ar_height_cm = models.DecimalField(
        max_digits=5, decimal_places=1, null=True, blank=True,
        validators=[MinValueValidator(1), MaxValueValidator(500)],
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name"]
        verbose_name = "PIM Product"
        verbose_name_plural = "PIM Products"

    def save(self, *args, **kwargs):
        if self.image:
            from products_core.services.image_optimizer import optimize_image_field
            optimize_image_field(self, "image")
        super().save(*args, **kwargs)

    def __str__(self):
        return f"[{self.code}] {self.name}"


class ProductAttribute(models.Model):
    product = models.ForeignKey(PimProduct, on_delete=models.CASCADE, related_name="attributes")
    attribute = models.ForeignKey(CategoryAttribute, on_delete=models.PROTECT)
    value_text = models.TextField(blank=True)
    value_number = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    value_boolean = models.BooleanField(null=True, blank=True)
    value_date = models.DateField(null=True, blank=True)

    class Meta:
        unique_together = ("product", "attribute")
        verbose_name = "Product Attribute Value"

    def __str__(self):
        return f"{self.product.code} / {self.attribute.name}"

    @property
    def display_value(self):
        dtype = self.attribute.data_type
        if dtype in (AttributeDataType.TEXT, AttributeDataType.CHOICE, AttributeDataType.MULTI_CHOICE):
            return self.value_text
        if dtype in (AttributeDataType.NUMBER, AttributeDataType.DECIMAL):
            return str(self.value_number) if self.value_number is not None else ""
        if dtype == AttributeDataType.BOOLEAN:
            return "Yes" if self.value_boolean else "No"
        if dtype == AttributeDataType.DATE:
            return str(self.value_date) if self.value_date else ""
        return self.value_text


class ProductVariant(models.Model):
    uuid = models.UUIDField(default=uuid.uuid4, editable=False, db_index=True)
    product = models.ForeignKey(PimProduct, on_delete=models.CASCADE, related_name="variants")
    operational_product = models.OneToOneField(
        "products_core.Product",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="pim_variant"
    )
    product_id: int
    operational_product_id: int | None
    sku = models.CharField(max_length=150, unique=True)
    variant_name = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        help_text="Custom name override for this variant SKU; if blank, auto-derived from product name and attributes",
    )
    barcode = models.CharField(max_length=100, unique=True, null=True, blank=True)
    price = models.DecimalField(max_digits=14, decimal_places=2, validators=[MinValueValidator(0)])
    cost_price = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    wholesale_price = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(0)],
        help_text="Dedicated B2B wholesale price for this variant SKU.",
    )
    image = models.URLField(max_length=500, null=True, blank=True, help_text="CDN URL to image")
    video = models.URLField(max_length=500, null=True, blank=True, help_text="CDN URL to video")
    quantity_on_hand = models.IntegerField(default=0)
    reorder_level = models.IntegerField(default=0)
    is_active = models.BooleanField(default=True)
    
    # Optional variant-level overrides for brand, description, and warranty.
    # When blank/null, the variant seamlessly inherits from the base PimProduct.
    brand = models.CharField(
        max_length=150,
        blank=True,
        default="",
        help_text="Brand override for this variant; if blank, inherits from base product",
    )
    description = models.TextField(
        blank=True,
        default="",
        help_text="Description override for this variant; if blank, inherits from base product",
    )
    warranty_enabled = models.BooleanField(
        null=True,
        blank=True,
        help_text="Warranty override for this variant; null inherits from base product",
    )
    warranty_months_manufacturing = models.PositiveIntegerField(
        null=True,
        blank=True,
        help_text="Manufacturing warranty months override",
    )
    warranty_months_structural = models.PositiveIntegerField(
        null=True,
        blank=True,
        help_text="Structural warranty months override",
    )
    warranty_months_extended_max = models.PositiveIntegerField(
        null=True,
        blank=True,
        help_text="Extended warranty max months override",
    )
    extended_warranty_cost_percentage = models.DecimalField(
        max_digits=4,
        decimal_places=2,
        null=True,
        blank=True,
        help_text="Extended warranty cost % override",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["sku"]
        verbose_name = "Product Variant"
        verbose_name_plural = "Product Variants"

    def __str__(self):
        return self.sku

    @property
    def is_low_stock(self):
        return self.quantity_on_hand <= self.reorder_level

    def save(self, *args, **kwargs):
        if self.variant_name and len(self.variant_name) > 255:
            self.variant_name = self.variant_name[:252] + "..."
        if self.sku and len(self.sku) > 150:
            self.sku = self.sku[:150]
        if self.barcode and len(self.barcode) > 100:
            self.barcode = self.barcode[:100]
        if not self.barcode:
            import random
            while True:
                # Generate a 13-digit pseudo-EAN13 starting with 200 (Commonly used for internal barcodes)
                base = "200" + "".join([str(random.randint(0, 9)) for _ in range(9)])
                
                # Calculate EAN13 check digit
                # sum_even uses 0-indexed positions 1, 3, 5, 7, 9, 11
                # sum_odd uses 0-indexed positions 0, 2, 4, 6, 8, 10
                sum_even = sum(int(base[i]) for i in range(1, 12, 2)) * 3
                sum_odd = sum(int(base[i]) for i in range(0, 12, 2))
                check_digit = (10 - ((sum_even + sum_odd) % 10)) % 10
                new_barcode = base + str(check_digit)
                
                if not ProductVariant.objects.filter(barcode=new_barcode).exists():
                    self.barcode = new_barcode
                    break
        super().save(*args, **kwargs)


class VariantAttributeValue(models.Model):
    variant = models.ForeignKey(ProductVariant, on_delete=models.CASCADE, related_name="attribute_values")
    attribute = models.ForeignKey(CategoryAttribute, on_delete=models.PROTECT)
    value_text = models.TextField(blank=True)
    value_number = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    value_boolean = models.BooleanField(null=True, blank=True)

    class Meta:
        unique_together = ("variant", "attribute")
        verbose_name = "Variant Attribute Value"

    def __str__(self):
        return f"{self.variant.sku} / {self.attribute.name}"


class ProductAsset(models.Model):
    product = models.ForeignKey(PimProduct, on_delete=models.CASCADE, related_name="assets")
    image = models.ImageField(upload_to="pim/assets/")
    is_hero = models.BooleanField(default=False)
    mapped_attribute_option = models.ForeignKey(
        AttributeOption, on_delete=models.SET_NULL, null=True, blank=True, related_name="mapped_assets"
    )
    display_order = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["display_order", "-created_at"]
        verbose_name = "Product Asset"
        verbose_name_plural = "Product Assets"

    def save(self, *args, **kwargs):
        if self.image:
            from products_core.services.image_optimizer import optimize_image_field
            optimize_image_field(self, "image")
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.product.code} - Asset {self.id}"


class MediaKind(models.TextChoices):
    IMAGE = "IMAGE", "Image"
    VIDEO = "VIDEO", "Video"
    # Real-scale .glb model (metres) for the customer "View in your room" AR.
    MODEL_3D = "MODEL_3D", "3D model (AR)"


class MediaScope(models.TextChoices):
    ALL_VARIANTS = "ALL_VARIANTS", "Shared across all variants"
    VARIANT = "VARIANT", "Specific variant only"


class ProductMediaItem(models.Model):
    """Unified media gallery — images and videos at product level or per-variant."""
    product = models.ForeignKey(PimProduct, on_delete=models.CASCADE, related_name="media_items")
    variant = models.ForeignKey(
        ProductVariant, on_delete=models.CASCADE, null=True, blank=True, related_name="media_items"
    )
    kind = models.CharField(max_length=10, choices=MediaKind.choices, default=MediaKind.IMAGE)
    scope = models.CharField(max_length=20, choices=MediaScope.choices, default=MediaScope.ALL_VARIANTS)
    file = models.URLField(max_length=500, help_text="CDN URL to the asset", default="", blank=True)
    # MODEL_3D only: optional hand-made .usdz for iPhone Quick Look. Without it the
    # viewer converts the .glb on the device, which works but can lose material detail.
    ios_file = models.URLField(max_length=500, null=True, blank=True, help_text="CDN URL to iOS specific asset")
    title = models.CharField(max_length=200, blank=True)
    is_hero = models.BooleanField(default=False, help_text="Hero image shown as primary in catalog")
    display_order = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["display_order", "-created_at"]
        verbose_name = "Product Media Item"
        verbose_name_plural = "Product Media Items"

    def __str__(self):
        return f"{self.product.code} / {self.kind} / {self.id}"

