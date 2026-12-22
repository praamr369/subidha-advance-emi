from django.contrib import admin

from products_core.models import ProductSearchAlias, ProductSearchIndex
from products_core.services.multilingual_search_service import invalidate_search_caches


@admin.register(ProductSearchAlias)
class ProductSearchAliasAdmin(admin.ModelAdmin):
    list_display = ("concept_key", "display_label_en", "display_label_bn", "display_label_hi", "product", "is_active", "created_at")
    list_filter = ("is_active",)
    search_fields = ("concept_key", "display_label_en", "display_label_bn", "display_label_hi")
    raw_id_fields = ("product",)

    def save_model(self, request, obj, form, change):
        super().save_model(request, obj, form, change)
        invalidate_search_caches()


@admin.register(ProductSearchIndex)
class ProductSearchIndexAdmin(admin.ModelAdmin):
    list_display = ("product", "embedding_model", "embedding_dimensions", "indexed_at")
    list_filter = ("embedding_model",)
    search_fields = ("product__name", "product__product_code", "search_text")
    readonly_fields = (
        "product",
        "search_text",
        "concept_keys",
        "embedding_model",
        "embedding_dimensions",
        "content_hash",
        "indexed_at",
    )
    exclude = ("embedding_bytes",)

    def has_add_permission(self, request):
        return False

    def has_delete_permission(self, request, obj=None):
        return False
