# pyright: reportIncompatibleMethodOverride=false
# pyright: reportAttributeAccessIssue=false
from typing import cast
from django.db import transaction
from django.db.models import Q
from products_pim.services.sync_service import PIMSyncService
from rest_framework import viewsets, status
from django.utils.decorators import method_decorator
from django.views.decorators.cache import cache_page
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from rest_framework.parsers import MultiPartParser, FormParser, JSONParser
from rest_framework.request import Request
from api.v1.pagination import AdminListPagination
from api.v1.permissions import IsAdmin

from .models import (
    ProductCategory,
    ProductSubcategory,
    CategoryAttribute,
    AttributeOption,
    PimProduct,
    ProductVariant,
    VariantAttributeValue,
    ProductAttribute,
    AttributeDataType,
    ProductMediaItem,
)
from .serializers import (
    ProductCategorySerializer,
    ProductSubcategorySerializer,
    CategoryAttributeSerializer,
    AttributeOptionSerializer,
    PimProductListSerializer,
    PimProductDetailSerializer,
    PimProductCreateUpdateSerializer,
    ProductVariantSerializer,
    ProductVariantCreateSerializer,
    VariantAttributeValueSerializer,
    ProductMediaItemSerializer,
    PriceListQuoteRequestSerializer,
)

_ALLOWED_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".bmp"}
_ALLOWED_VIDEO_EXTS = {".mp4", ".webm", ".mov", ".m4v", ".3gp"}
_IMAGE_MIME_TO_EXT = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "image/avif": ".avif",
    "image/bmp": ".bmp",
}
_VIDEO_MIME_TO_EXT = {
    "video/mp4": ".mp4",
    "video/webm": ".webm",
    "video/quicktime": ".mov",
    "video/x-m4v": ".m4v",
    "video/3gpp": ".3gp",
}


def _copy_non_file_data(request) -> dict:
    """Copy non-file fields without deepcopying TemporaryUploadedFile handles.

    Django's QueryDict.copy() calls copy.deepcopy(), which raises
    `TypeError: cannot pickle 'BufferedRandom' instances` for any multipart
    upload larger than FILE_UPLOAD_MAX_MEMORY_SIZE (2.5 MB).
    """
    raw = request.data
    file_keys = set(request.FILES.keys())
    out: dict = {}
    if hasattr(raw, "keys"):
        for key in raw.keys():
            if key in file_keys:
                continue
            out[key] = raw.get(key)
    return out


def _save_pim_upload(request, file_obj, *, folder: str, kind: str) -> str:
    """Validate format/size, save upload with clean UUID filename, return URL."""
    import os
    import uuid
    from django.core.files.storage import default_storage
    from rest_framework.exceptions import ValidationError

    orig_name = str(getattr(file_obj, "name", "") or "").strip()
    _, raw_ext = os.path.splitext(orig_name)
    ext = raw_ext.lower()
    content_type = str(getattr(file_obj, "content_type", "") or "").split(";")[0].strip().lower()
    size = int(getattr(file_obj, "size", 0) or 0)
    upper_kind = str(kind or "IMAGE").upper()

    if size <= 0:
        raise ValidationError({"file": "Uploaded file is empty."})

    if upper_kind == "IMAGE":
        if size > 25 * 1024 * 1024:
            raise ValidationError({"file": "Image must be under 25 MB."})
        if ext not in _ALLOWED_IMAGE_EXTS:
            ext = _IMAGE_MIME_TO_EXT.get(content_type, "")
        if not ext:
            raise ValidationError(
                {"file": "Unsupported image format. Upload PNG, JPG, JPEG, WEBP, GIF, AVIF, or BMP."}
            )
        if ext in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}:
            try:
                from PIL import Image

                file_obj.seek(0)
                with Image.open(file_obj) as img:
                    img.verify()
            except Exception as exc:
                raise ValidationError(
                    {"file": "Uploaded file is not a valid or readable image."}
                ) from exc
            finally:
                file_obj.seek(0)
    elif upper_kind == "VIDEO":
        if size > 50 * 1024 * 1024:
            raise ValidationError({"file": "Video must be under 50 MB."})
        if ext not in _ALLOWED_VIDEO_EXTS:
            ext = _VIDEO_MIME_TO_EXT.get(content_type, "")
        if not ext:
            raise ValidationError(
                {"file": "Unsupported video format. Upload MP4, WEBM, MOV, M4V, or 3GP."}
            )
    elif upper_kind == "MODEL_3D":
        if size > 25 * 1024 * 1024:
            raise ValidationError({"file": "3D model must be under 25 MB."})
        file_obj.seek(0)
        head = file_obj.read(4)
        file_obj.seek(0)
        if ext == ".usdz":
            if head != b"PK\x03\x04":
                raise ValidationError({"ios_file": "This does not look like a valid .usdz file."})
        else:
            if ext != ".glb" or head != b"glTF":
                raise ValidationError({"file": "This does not look like a valid .glb file."})
    else:
        if not ext:
            ext = ".bin"

    filename = f"{uuid.uuid4().hex[:12]}{ext}"
    file_obj.seek(0)
    path = default_storage.save(f"{folder}/{filename}", file_obj)
    return request.build_absolute_uri(default_storage.url(path))


class AttributeOptionViewSet(viewsets.ModelViewSet):
    permission_classes = [IsAuthenticated, IsAdmin]
    queryset = AttributeOption.objects.all()
    serializer_class = AttributeOptionSerializer

    def get_queryset(self):
        qs = AttributeOption.objects.all()
        request = cast(Request, self.request)
        attribute_id = request.query_params.get("attribute")
        if attribute_id:
            qs = qs.filter(attribute_id=attribute_id)
        return qs.order_by("display_order", "id")

    def create(self, request, *args, **kwargs):
        attribute_id = request.data.get("attribute")
        value = str(request.data.get("value", "")).strip()
        if attribute_id and value:
            existing = AttributeOption.objects.filter(
                attribute_id=attribute_id,
                value__iexact=value,
            ).first()
            if existing:
                serializer = self.get_serializer(existing)
                return Response(serializer.data, status=status.HTTP_200_OK)
        return super().create(request, *args, **kwargs)


class ProductCategoryViewSet(viewsets.ModelViewSet):
    permission_classes = [IsAuthenticated, IsAdmin]
    serializer_class = ProductCategorySerializer

    def get_queryset(self):
        qs = ProductCategory.objects.filter(is_active=True).prefetch_related("subcategories", "attributes")
        ptype = (self.request.query_params.get("product_type") or "").strip().upper()
        strict = str(self.request.query_params.get("strict") or "").strip().lower() in ("1", "true", "yes")
        if ptype:
            from django.db.models import Q
            if strict and ptype != "ALL":
                qs = qs.filter(product_type=ptype)
            else:
                qs = qs.filter(Q(product_type=ptype) | Q(product_type="ALL"))
        return qs

    @action(detail=True, methods=["get"])
    def with_attributes(self, request, pk=None):
        category = self.get_object()
        serializer = ProductCategorySerializer(category)
        return Response(serializer.data)


class ProductSubcategoryViewSet(viewsets.ModelViewSet):
    permission_classes = [IsAuthenticated, IsAdmin]
    queryset = ProductSubcategory.objects.all()
    serializer_class = ProductSubcategorySerializer

    def get_queryset(self):
        qs = ProductSubcategory.objects.filter(is_active=True).select_related("category").prefetch_related("attributes")
        request = cast(Request, self.request)
        category_id = request.query_params.get("category")
        ptype = (request.query_params.get("product_type") or "").strip().upper()
        strict = str(request.query_params.get("strict") or "").strip().lower() in ("1", "true", "yes")
        if category_id:
            qs = qs.filter(category_id=category_id)
        if ptype:
            if strict and ptype != "ALL":
                qs = qs.filter(category__product_type=ptype)
            else:
                qs = qs.filter(Q(category__product_type=ptype) | Q(category__product_type="ALL"))
        return qs


class CategoryAttributeViewSet(viewsets.ModelViewSet):
    permission_classes = [IsAuthenticated, IsAdmin]
    queryset = CategoryAttribute.objects.all()
    serializer_class = CategoryAttributeSerializer
    pagination_class = AdminListPagination

    def get_queryset(self):
        qs = CategoryAttribute.objects.all().prefetch_related("options")
        request = cast(Request, self.request)
        is_active_param = request.query_params.get("is_active")
        if is_active_param is not None:
            if is_active_param.lower() in ("true", "1"):
                qs = qs.filter(is_active=True)
            elif is_active_param.lower() in ("false", "0"):
                qs = qs.filter(is_active=False)
        category_id = request.query_params.get("category")
        subcategory_param = request.query_params.get("subcategory")
        if category_id:
            qs = qs.filter(category_id=category_id)
        if subcategory_param is not None:
            if subcategory_param.lower() in ("none", "null", "0", ""):
                qs = qs.filter(subcategory__isnull=True)
            else:
                qs = qs.filter(Q(subcategory_id=subcategory_param) | Q(subcategory__isnull=True))
        return qs


class PimProductViewSet(viewsets.ModelViewSet):
    permission_classes = [IsAuthenticated, IsAdmin]
    queryset = PimProduct.objects.all()
    serializer_class = PimProductListSerializer
    # The project default paginator ignores ?page_size (always 20 rows), which made
    # the admin PIM tree show only 20 blueprints and broke its page maths.
    pagination_class = AdminListPagination

    def _build_pim_product_snapshot(self, product):
        return {
            "id": product.id,
            "code": product.code or "",
            "name": product.name or "",
            "brand": product.brand or "",
            "base_price": str(product.base_price) if product.base_price is not None else "0.00",
            "cost_price": str(product.cost_price) if product.cost_price is not None else None,
            "wholesale_price": str(product.wholesale_price) if product.wholesale_price is not None else None,
            "description": product.description or "",
            "is_published": product.is_published,
            "category_id": product.category_id,
            "category_name": getattr(getattr(product, "category", None), "name", ""),
            "subcategory_id": product.subcategory_id,
            "subcategory_name": getattr(getattr(product, "subcategory", None), "name", ""),
            "parent_id": product.parent_id,
            "parent_code": getattr(getattr(product, "parent", None), "code", ""),
            "is_variant_sku": bool(product.parent_id),
            "product_type": getattr(product, "product_type", "FINISHED_GOOD"),
            "warranty_enabled": product.warranty_enabled,
            "warranty_months_manufacturing": product.warranty_months_manufacturing,
            "warranty_months_structural": product.warranty_months_structural,
        }

    def _record_pim_product_audit(self, product, old_snapshot, action_type, user, event_name="PIM_PRODUCT_UPDATED"):
        try:
            from subscriptions.services.audit_service import log_audit
            from audit.models import AuditLog

            new_snapshot = self._build_pim_product_snapshot(product)
            changes = {}
            if old_snapshot:
                for field in [
                    "code", "name", "brand", "base_price", "cost_price", "wholesale_price", "description",
                    "is_published", "category_id", "subcategory_id", "product_type",
                    "warranty_enabled", "warranty_months_manufacturing", "warranty_months_structural"
                ]:
                    old_v = old_snapshot.get(field)
                    new_v = new_snapshot.get(field)
                    if str(old_v) != str(new_v):
                        changes[field] = {"old": old_v, "new": new_v}
            else:
                changes = {"initial_state": new_snapshot}

            log_audit(
                action_type=action_type,
                instance=product,
                performed_by=user if getattr(user, "is_authenticated", False) else None,
                metadata={
                    "event": event_name,
                    "code": product.code,
                    "name": product.name,
                    "product_id": product.id,
                    "parent_id": product.parent_id,
                    "parent_code": getattr(getattr(product, "parent", None), "code", ""),
                    "is_child_product": bool(product.parent_id),
                    "changes": changes,
                    "snapshot": new_snapshot,
                },
            )
        except Exception as e:
            import logging
            logging.getLogger(__name__).warning("Failed to record pim product audit log: %s", e)

    def perform_create(self, serializer):
        from audit.models import AuditLog
        product = serializer.save()
        # Keep operational product item_type in sync if linked
        if product.source_product_id:
            sp = product.source_product
            if getattr(sp, "item_type", None) != product.product_type:
                sp.item_type = product.product_type
                sp.save(update_fields=["item_type"])
        if product.product_type:
            product.child_pim_products.exclude(product_type=product.product_type).update(product_type=product.product_type)

        self._record_pim_product_audit(
            product,
            old_snapshot=None,
            action_type=AuditLog.ActionType.PIM_PRODUCT_CREATED,
            user=self.request.user if getattr(self, "request", None) and self.request.user.is_authenticated else None,
            event_name="PIM_PRODUCT_CREATED",
        )

    def update(self, request, *args, **kwargs):
        partial = kwargs.pop('partial', False)
        instance = self.get_object()
        old_snapshot = self._build_pim_product_snapshot(instance)
        serializer = self.get_serializer(instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)
        self.perform_update(serializer)

        from audit.models import AuditLog
        instance.refresh_from_db()
        self._record_pim_product_audit(
            instance,
            old_snapshot=old_snapshot,
            action_type=AuditLog.ActionType.PIM_PRODUCT_UPDATED,
            user=request.user,
            event_name="PIM_PRODUCT_UPDATED",
        )
        return Response(PimProductDetailSerializer(instance, context=self.get_serializer_context()).data)

    def perform_update(self, serializer):
        instance = self.get_object()
        old_type = instance.product_type
        old_code = instance.code
        old_name = instance.name
        old_cat_id = instance.category_id
        old_sub_id = instance.subcategory_id
        
        pim_product = serializer.save()

        # Propagate category / subcategory change from blueprint to child PIM products that matched old category
        if pim_product.category_id != old_cat_id or pim_product.subcategory_id != old_sub_id:
            pim_product.child_pim_products.filter(
                Q(category_id=old_cat_id) | Q(category__slug="unclassified")
            ).update(category_id=pim_product.category_id, subcategory_id=pim_product.subcategory_id)

        # Synchronize product_type across operational source product, child PIM items, variants, and inventory items
        if pim_product.product_type != old_type or pim_product.product_type:
            if pim_product.source_product_id:
                sp = pim_product.source_product
                if getattr(sp, "item_type", None) != pim_product.product_type:
                    sp.item_type = pim_product.product_type
                    sp.save(update_fields=["item_type"])
                try:
                    from inventory.models import InventoryItem
                    InventoryItem.objects.filter(product=sp).exclude(stock_item_type=pim_product.product_type).update(stock_item_type=pim_product.product_type)
                except Exception:
                    pass
            # Sync all child variant PIM products
            pim_product.child_pim_products.exclude(product_type=pim_product.product_type).update(product_type=pim_product.product_type)
            # Sync operational products linked to child PIM products
            for child in pim_product.child_pim_products.select_related("source_product").all():
                if child.source_product and getattr(child.source_product, "item_type", None) != pim_product.product_type:
                    child.source_product.item_type = pim_product.product_type
                    child.source_product.save(update_fields=["item_type"])
                    try:
                        from inventory.models import InventoryItem
                        InventoryItem.objects.filter(product=child.source_product).exclude(stock_item_type=pim_product.product_type).update(stock_item_type=pim_product.product_type)
                    except Exception:
                        pass
            # Sync operational products linked to ProductVariants
            for variant in pim_product.variants.select_related("operational_product").all():
                if variant.operational_product and getattr(variant.operational_product, "item_type", None) != pim_product.product_type:
                    variant.operational_product.item_type = pim_product.product_type
                    variant.operational_product.save(update_fields=["item_type"])
                    try:
                        from inventory.models import InventoryItem
                        InventoryItem.objects.filter(product=variant.operational_product).exclude(stock_item_type=pim_product.product_type).update(stock_item_type=pim_product.product_type)
                    except Exception:
                        pass
        
        name_changed = pim_product.name != old_name
        code_changed = pim_product.code != old_code
        
        if name_changed or code_changed:
            from products_pim.services.sync_service import PIMSyncService
            from products_core.models import Product as CoreProduct
            
            # Sync variants automatically
            for variant in pim_product.variants.select_related("operational_product").all():
                op = variant.operational_product
                
                # If code changed, rename SKU safely if it starts with old_code
                if code_changed and variant.sku and old_code and variant.sku.startswith(old_code):
                    old_variant_sku = variant.sku
                    new_sku = pim_product.code + old_variant_sku[len(old_code):]
                    variant.sku = new_sku
                    variant.save(update_fields=["sku"])
                    try:
                        PIMSyncService.rename_variant_sku(variant, old_sku=old_variant_sku)
                    except Exception:
                        pass
                
                # If name changed, update op.name and child_pim.name
                if name_changed:
                    if op:
                        op.name = PIMSyncService.get_variant_display_name(variant)
                        op.save(update_fields=["name"])
                    
                    # Update variant's PimProduct (child_pim)
                    child_pim = op.pim.first() if op and hasattr(op, "pim") else None
                    if not child_pim:
                        child_pim = PimProduct.objects.filter(code=variant.sku).first()
                    if child_pim:
                        child_pim.name = pim_product.name
                        child_pim.save(update_fields=["name", "updated_at"])


    def get_queryset(self):
        qs = PimProduct.objects.select_related("category", "subcategory", "parent__category", "parent__subcategory", "source_product").prefetch_related(
            "attributes__attribute__options",
            "variants__attribute_values__attribute",
            "child_pim_products",
            "media_items__variant",
            "parent__media_items__variant",
            "parent__variants",
            "assets",
            "parent__assets",
        )
        request = cast(Request, self.request)
        category_id = request.query_params.get("category")
        subcategory_id = request.query_params.get("subcategory")
        search = request.query_params.get("search")
        is_published = request.query_params.get("is_published")
        product_type = request.query_params.get("product_type") or request.query_params.get("type")
        # Tree view: page through blueprints only (?roots_only=true), then load their
        # variant SKUs with ?parent=<id>,<id>,… so every blueprint is reachable page by page.
        roots_only = (
            request.query_params.get("roots_only", "").lower() == "true"
            or self.action == "tree_summary"
        )
        parent_ids = [p for p in (request.query_params.get("parent") or "").split(",") if p.isdigit()]
        if product_type:
            resolved_type = product_type.strip().upper()
            # Variants inherit product_type from base blueprint, but checking parent__product_type is safe too
            qs = qs.filter(Q(product_type=resolved_type) | Q(parent__product_type=resolved_type))
        if roots_only:
            qs = qs.filter(parent__isnull=True)
        if parent_ids:
            qs = qs.filter(parent_id__in=parent_ids)
        if category_id:
            category_ids = [c for c in category_id.split(",") if c]
            if category_ids:
                # Match own category OR parent's category (variants inherit from base)
                qs = qs.filter(
                    Q(category_id__in=category_ids) | Q(parent__category_id__in=category_ids)
                )
        if subcategory_id:
            # Match own subcategory OR parent's subcategory (variants may have null subcategory)
            qs = qs.filter(
                Q(subcategory_id=subcategory_id) | Q(parent__subcategory_id=subcategory_id)
            )
        if search:
            match = (
                Q(name__icontains=search) 
                | Q(code__icontains=search)
                | Q(product_type__icontains=search)
                | Q(attributes__value_text__icontains=search)
                # products_core.Product has no SEO fields; its searchable
                # catalog fields are deliberately kept to the stable product
                # code, name, and description contract.
                | Q(source_product__product_code__icontains=search)
                | Q(source_product__name__icontains=search)
                | Q(source_product__description__icontains=search)
            )
            if roots_only:
                # A blueprint is also found through any of its variant SKUs.
                match |= (
                    Q(child_pim_products__name__icontains=search) 
                    | Q(child_pim_products__code__icontains=search)
                    | Q(child_pim_products__attributes__value_text__icontains=search)
                )
            qs = qs.filter(match).distinct()
        if is_published is not None:
            qs = qs.filter(is_published=is_published.lower() == "true")
        in_stock = request.query_params.get("in_stock")
        if in_stock is not None:
            is_in_stock = in_stock.lower() in ("true", "1", "yes")
            from inventory.models import InventoryItem
            from inventory.services.stock_on_hand_service import _annotate_stock_qty
            from products_pim.models import ProductVariant

            in_stock_inv = _annotate_stock_qty(InventoryItem.objects.all()).filter(physical_qty__gt=0)
            in_stock_prod_ids = list(in_stock_inv.values_list("product_id", flat=True))
            in_stock_skus = list(in_stock_inv.values_list("sku", flat=True))
            variant_skus = list(ProductVariant.objects.filter(quantity_on_hand__gt=0).values_list("sku", flat=True))
            all_in_stock_skus = set(in_stock_skus) | set(variant_skus)

            stock_q = (
                Q(source_product_id__in=in_stock_prod_ids)
                | Q(code__in=all_in_stock_skus)
                | Q(child_pim_products__source_product_id__in=in_stock_prod_ids)
                | Q(child_pim_products__code__in=all_in_stock_skus)
            )
            if is_in_stock:
                qs = qs.filter(stock_q).distinct()
            else:
                qs = qs.exclude(stock_q).distinct()
        return qs

    def list(self, request, *args, **kwargs):
        queryset = self.filter_queryset(self.get_queryset())

        page = self.paginate_queryset(queryset)
        if page is not None:
            from .serializers import get_pim_stock_map
            stock_map = get_pim_stock_map(page)
            context = {**self.get_serializer_context(), "stock_map": stock_map}
            serializer = self.get_serializer(page, many=True, context=context)
            return self.get_paginated_response(serializer.data)

        from .serializers import get_pim_stock_map
        stock_map = get_pim_stock_map(queryset)
        context = {**self.get_serializer_context(), "stock_map": stock_map}
        serializer = self.get_serializer(queryset, many=True, context=context)
        return Response(serializer.data)

    def get_serializer_class(self):
        if self.action in ("create", "update", "partial_update"):
            return PimProductCreateUpdateSerializer
        if self.action == "retrieve":
            return PimProductDetailSerializer
        return PimProductListSerializer

    @action(detail=True, methods=["get"])
    def with_attributes(self, request, pk=None):
        product = self.get_object()
        serializer = PimProductDetailSerializer(product, context=self.get_serializer_context())
        return Response(serializer.data)

    @action(detail=True, methods=["post"])
    def publish(self, request, pk=None):
        """
        Publish a blueprint PimProduct and cascade to all its variant children.
        - Sets is_published=True on the base PimProduct
        - Sets is_published=True on every child PimProduct (variant entries)
        - Activates all linked ProductVariant operational records (is_active=True)
        Returns counts so the frontend can show a meaningful confirmation.
        """
        product = self.get_object()
        old_snapshot = self._build_pim_product_snapshot(product)
        product.is_published = True
        product.save(update_fields=["is_published"])
        child_count = product.child_pim_products.filter(is_published=False).update(is_published=True)
        variant_count = product.variants.filter(is_active=False).update(is_active=True)

        from products_pim.services.sync_service import PIMSyncService
        try:
            PIMSyncService.sync_pim_product_to_operational_product(product)
            for child in product.child_pim_products.all():
                PIMSyncService.sync_pim_product_to_operational_product(child)
        except Exception as exc:
            import logging
            logging.getLogger(__name__).warning("Publish sync error for %s: %s", product.code, exc)

        from audit.models import AuditLog
        self._record_pim_product_audit(
            product,
            old_snapshot=old_snapshot,
            action_type=AuditLog.ActionType.PIM_PRODUCT_UPDATED,
            user=request.user,
            event_name="PIM_PRODUCT_PUBLISHED",
        )
        return Response({
            "published": True,
            "child_pim_published": child_count,
            "variants_activated": variant_count,
            "total_variants": product.variants.count(),
        })

    @action(detail=True, methods=["post"])
    def unpublish(self, request, pk=None):
        """
        Unpublish a blueprint and all its variant children.
        Does NOT deactivate ProductVariant records (keeps operational data intact).
        """
        product = self.get_object()
        old_snapshot = self._build_pim_product_snapshot(product)
        product.is_published = False
        product.save(update_fields=["is_published"])
        child_count = product.child_pim_products.filter(is_published=True).update(is_published=False)

        from audit.models import AuditLog
        self._record_pim_product_audit(
            product,
            old_snapshot=old_snapshot,
            action_type=AuditLog.ActionType.PIM_PRODUCT_UPDATED,
            user=request.user,
            event_name="PIM_PRODUCT_UNPUBLISHED",
        )
        return Response({
            "published": False,
            "child_pim_unpublished": child_count,
        })

    @action(detail=False, methods=["post"], url_path="bulk-publish")
    def bulk_publish(self, request):
        """Bulk publish or unpublish selected PIM products safely.

        The operation is limited to explicit product IDs and cascades to child
        variant blueprints, matching the single-product publish controls. It
        changes catalog visibility only; operational product, stock, payment,
        and contract records are not deleted or rewritten.
        """
        raw_ids = request.data.get("product_ids")
        if not isinstance(raw_ids, list) or not raw_ids:
            return Response({"detail": "product_ids must be a non-empty list."}, status=status.HTTP_400_BAD_REQUEST)
        if len(raw_ids) > 500:
            return Response({"detail": "Select no more than 500 products at a time."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            product_ids = list({int(value) for value in raw_ids})
        except (TypeError, ValueError):
            return Response({"detail": "product_ids must contain only numeric IDs."}, status=status.HTTP_400_BAD_REQUEST)
        raw_published = request.data.get("published")
        if isinstance(raw_published, bool):
            published = raw_published
        elif isinstance(raw_published, str) and raw_published.strip().lower() in {"true", "false"}:
            published = raw_published.strip().lower() == "true"
        else:
            return Response({"detail": "published must be true or false."}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            products = list(
                PimProduct.objects.select_for_update(of=("self",)).filter(id__in=product_ids)
            )
            found_ids = {product.id for product in products}
            missing_ids = sorted(set(product_ids) - found_ids)
            affected_ids = set(found_ids)
            cascade = bool(request.data.get("cascade", False))
            if cascade:
                for product in products:
                    affected_ids.update(product.child_pim_products.values_list("id", flat=True))
            changed = PimProduct.objects.filter(id__in=affected_ids).update(is_published=published)
            activated_variants = 0
            if published:
                from products_pim.models import ProductVariant
                affected_codes = list(PimProduct.objects.filter(id__in=affected_ids).values_list("code", flat=True))
                activated_variants += ProductVariant.objects.filter(sku__in=affected_codes, is_active=False).update(is_active=True)
                for product in products:
                    activated_variants += product.variants.filter(is_active=False).update(is_active=True)

            from products_pim.services.sync_service import PIMSyncService
            for prod in PimProduct.objects.filter(id__in=affected_ids):
                try:
                    PIMSyncService.sync_pim_product_to_operational_product(prod)
                except Exception as exc:
                    import logging
                    logging.getLogger(__name__).warning("Bulk publish sync error for %s: %s", prod.code, exc)

        return Response({
            "published": published,
            "requested": len(product_ids),
            "matched": len(found_ids),
            "missing_ids": missing_ids,
            "affected_products": changed,
            "variants_activated": activated_variants,
        })

    @action(detail=False, methods=["post"], url_path="price-list-quote")
    def price_list_quote(self, request):
        """Generate tailored multi-scheme, multi-tenure price list quote for products.

        Computes exact pricing across Direct Sale, Rent (6m, 9m, 12m, 24m),
        Lease (12m, 24m, 36m), and SFEMI (12m, and 15m Special Promotion),
        including public QR codes and ready-to-send customer WhatsApp text.
        """
        from products_pim.services.price_list_quote_service import generate_price_list_quote

        serializer = PriceListQuoteRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        quote = generate_price_list_quote(**serializer.validated_data)
        return Response(quote, status=status.HTTP_200_OK)



    @action(detail=True, methods=["get", "patch"], url_path="variants_publish_control")
    def variants_publish_control(self, request, pk=None):
        pim = self.get_object()
        
        # If this is a variant, redirect logic to its base product
        if pim.parent_id:
            pim = pim.parent

        if request.method == "GET":
            from .bridge_views import ProductPimVariantPublishControlView
            view = ProductPimVariantPublishControlView()
            return Response({
                "base": view._base_response(pim, pim.source_product_id),
                "variants": view._variant_rows(pim),
            })
            
        elif request.method == "PATCH":
            data = request.data
            from .bridge_views import ProductPimVariantPublishControlView
            view = ProductPimVariantPublishControlView()

            # Bulk toggle all
            if "all" in data:
                flag = bool(data["all"])
                pim.is_published = flag
                pim.save(update_fields=["is_published"])
                pim.child_pim_products.all().update(is_published=flag)
                return Response({
                    "base": view._base_response(pim, pim.source_product_id),
                    "variants": view._variant_rows(pim),
                })

            # Toggle base publish + business line flags + price
            base_update_fields = []
            if "base_published" in data:
                pim.is_published = bool(data["base_published"])
                base_update_fields.append("is_published")
            for flag_field in ("is_emi_enabled", "is_rent_enabled", "is_lease_enabled", "is_direct_sale_enabled"):
                if flag_field in data:
                    setattr(pim, flag_field, bool(data[flag_field]))
                    base_update_fields.append(flag_field)
            if "base_price" in data and data["base_price"] is not None:
                from decimal import Decimal, InvalidOperation
                try:
                    pim.base_price = Decimal(str(data["base_price"]))
                    base_update_fields.append("base_price")
                except (InvalidOperation, ValueError):
                    pass
            if "wholesale_price" in data:
                from decimal import Decimal, InvalidOperation
                raw_wp = data.get("wholesale_price")
                if raw_wp is None or str(raw_wp).strip() == "":
                    pim.wholesale_price = None
                    base_update_fields.append("wholesale_price")
                else:
                    try:
                        pim.wholesale_price = Decimal(str(raw_wp))
                        base_update_fields.append("wholesale_price")
                    except (InvalidOperation, ValueError):
                        pass
            if base_update_fields:
                pim.save(update_fields=base_update_fields)
                # Sync business line flags to the linked operational product
                op_flag_fields = [f for f in base_update_fields if f.startswith("is_")]
                if op_flag_fields and pim.source_product_id:
                    from subscriptions.models import Product as OperationalProduct
                    op = OperationalProduct.objects.filter(pk=pim.source_product_id).first()
                    if op:
                        for f in op_flag_fields:
                            if hasattr(op, f):
                                setattr(op, f, getattr(pim, f))
                        op.save(update_fields=[f for f in op_flag_fields if hasattr(op, f)])

            # Per-variant toggles
            from products_pim.models import PimProduct
            variant_updates = data.get("variants", [])
            if variant_updates:
                child_ids = set(pim.child_pim_products.values_list("id", flat=True))
                variants_by_sku = {v.sku: v.id for v in pim.variants.all()}
                variant_to_child = {}
                for child in pim.child_pim_products.all():
                    if child.code in variants_by_sku:
                        variant_to_child[variants_by_sku[child.code]] = child.id
                any_published_now = False
                for row in variant_updates:
                    vid = row.get("id")
                    flag = bool(row.get("is_published", False))
                    mode_fields = {key: bool(row[key]) for key in ("is_emi_enabled", "is_rent_enabled", "is_lease_enabled", "is_direct_sale_enabled") if key in row}
                    if vid in child_ids:
                        PimProduct.objects.filter(pk=vid).update(is_published=flag, **mode_fields)
                    elif vid in variant_to_child:
                        PimProduct.objects.filter(pk=variant_to_child[vid]).update(is_published=flag, **mode_fields)
                    target_id = vid if vid in child_ids else variant_to_child.get(vid)
                    if target_id and mode_fields:
                        child = PimProduct.objects.filter(pk=target_id).select_related("source_product").first()
                        if child and child.source_product_id:
                            for field, value in mode_fields.items():
                                setattr(child.source_product, field, value)
                            child.source_product.save(update_fields=list(mode_fields))
                    if flag:
                        any_published_now = True
                        if target_id:
                            child = PimProduct.objects.filter(pk=target_id).first()
                            if child:
                                from products_pim.models import ProductVariant
                                ProductVariant.objects.filter(sku=child.code, is_active=False).update(is_active=True)

                pim.refresh_from_db(fields=["is_published"])

            return Response({
                "base": view._base_response(pim, pim.source_product_id),
                "variants": view._variant_rows(pim),
            })

    @action(detail=True, methods=["post"])
    def auto_bom(self, request, pk=None):
        """
        Auto-generate a ManufacturingBom for this PimProduct variant based on its
        attribute values (wood species, thickness, side rail, dasa, ply, hydraulic, polish).

        Works on variant (child) PimProducts only. Call once per variant after setting
        all attributes. Creates a DRAFT BOM with lines for each mapped raw material.
        Re-calling replaces the existing DRAFT BOM lines (safe to re-run after attr changes).
        """
        from products_pim.services.bom_bridge_service import auto_bom_for_variant
        product = self.get_object()
        if not product.parent_id:
            return Response(
                {"error": "auto_bom works on variant PimProducts only (those with a parent). "
                           "Call this on a child variant, not the base blueprint."},
                status=400,
            )
        result = auto_bom_for_variant(product)
        if "error" in result:
            return Response({"error": result["error"]}, status=400)
        return Response(result, status=200)

    @action(detail=True, methods=["get"])
    def bom_status(self, request, pk=None):
        """
        Return BOM summary for this variant PimProduct:
        existing BOMs, line counts, and linked services.
        """
        from products_core.models import Product as CoreProduct
        from inventory.models import InventoryItem
        from manufacturing.models import ManufacturingBom

        product = self.get_object()
        core = CoreProduct.objects.filter(product_code=product.code).first()
        if not core:
            return Response({"boms": [], "services": [], "warning": "No operational product found"})

        try:
            fg = core.inventory_profile
        except InventoryItem.DoesNotExist:
            return Response({"boms": [], "services": [], "warning": "No inventory profile found"})

        boms = ManufacturingBom.objects.filter(
            finished_good_inventory_item=fg
        ).prefetch_related("lines__inventory_item__product").order_by("-revision_no")

        bom_data = []
        for bom in boms:
            bom_data.append({
                "id": bom.pk,
                "bom_no": bom.bom_no,
                "status": bom.status,
                "revision_no": bom.revision_no,
                "is_default": bom.is_default,
                "lines": [
                    {
                        "inventory_item_id": line.inventory_item_id,
                        "product_code": line.inventory_item.product.product_code,
                        "name": line.inventory_item.product.name,
                        "qty": str(line.quantity_per_unit),
                        "unit": line.inventory_item.unit_of_measure,
                        "wastage_pct": str(line.wastage_percent),
                        "notes": line.notes,
                    }
                    for line in bom.lines.all()
                ],
            })

        services = []
        for link in fg.service_links.select_related("service").all():
            services.append({
                "service_code": link.service.code,
                "service_name": link.service.name,
                "service_type": link.service.service_type,
                "charge_mode": link.charge_mode,
                "price": str(link.sale_price or link.service.standard_price),
                "is_default": link.is_default_included,
            })

        return Response({
            "product_code": product.code,
            "inventory_item_id": fg.pk,
            "boms": bom_data,
            "services": services,
        })

    @action(detail=True, methods=["get"])
    def variants(self, request, pk=None):
        product = self.get_object()
        variants = product.variants.filter(is_active=True).select_related("product").prefetch_related("attribute_values__attribute")
        return Response(ProductVariantSerializer(variants, many=True).data)

    @action(detail=True, methods=["post"])
    def create_variant(self, request, pk=None):
        product = self.get_object()
        serializer = ProductVariantCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        variant = serializer.save(product=product)
        PIMSyncService.sync_variant_to_operational_product(variant)
        return Response(ProductVariantSerializer(variant).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"])
    def push_to_variants(self, request, pk=None):
        """Push parent product fields (description, name, brand, warranty) to all linked operational products."""
        product = self.get_object()
        push_description = request.data.get("push_description", False)
        push_name = request.data.get("push_name", False)
        push_brand = request.data.get("push_brand", False)
        push_warranty = request.data.get("push_warranty", False)
        updated = 0
        for variant in product.variants.select_related("operational_product").all():
            variant_dirty = []
            if push_brand:
                variant.brand = product.brand or ""
                variant_dirty.append("brand")
            if push_description:
                variant.description = product.description or ""
                variant_dirty.append("description")
            if push_warranty:
                variant.warranty_enabled = product.warranty_enabled
                variant.warranty_months_manufacturing = product.warranty_months_manufacturing
                variant.warranty_months_structural = product.warranty_months_structural
                variant.warranty_months_extended_max = product.warranty_months_extended_max
                variant.extended_warranty_cost_percentage = product.extended_warranty_cost_percentage
                variant_dirty.extend([
                    "warranty_enabled", "warranty_months_manufacturing", "warranty_months_structural",
                    "warranty_months_extended_max", "extended_warranty_cost_percentage"
                ])
            if variant_dirty:
                variant.save(update_fields=list(set(variant_dirty)))

            op = variant.operational_product
            if op:
                changed = False
                if push_description and hasattr(op, "description"):
                    op.description = product.description or ""
                    changed = True
                if push_name:
                    op.name = PIMSyncService.get_variant_display_name(variant)
                    changed = True
                if push_brand and hasattr(op, "brand"):
                    op.brand = product.brand or ""
                    changed = True
                if push_warranty:
                    op.warranty_enabled = product.warranty_enabled
                    op.warranty_months_manufacturing = product.warranty_months_manufacturing
                    op.warranty_months_structural = product.warranty_months_structural
                    op.warranty_months_extended_max = product.warranty_months_extended_max
                    op.extended_warranty_cost_percentage = product.extended_warranty_cost_percentage
                    changed = True
                if changed:
                    op.save()
                
            # Also update the variant's PIM record if it exists
            child_pim = op.pim.first() if (op and hasattr(op, "pim")) else None
            if not child_pim:
                child_pim = PimProduct.objects.filter(code=variant.sku, parent_id=product.id).first()

            if child_pim:
                update_fields = []
                if push_description and child_pim.description != product.description:
                    child_pim.description = product.description or ""
                    update_fields.append("description")
                if push_name and child_pim.name != product.name:
                    child_pim.name = product.name
                    update_fields.append("name")
                if push_brand and child_pim.brand != product.brand:
                    child_pim.brand = product.brand or ""
                    update_fields.append("brand")
                if push_warranty:
                    child_pim.warranty_enabled = product.warranty_enabled
                    child_pim.warranty_months_manufacturing = product.warranty_months_manufacturing
                    child_pim.warranty_months_structural = product.warranty_months_structural
                    child_pim.warranty_months_extended_max = product.warranty_months_extended_max
                    child_pim.extended_warranty_cost_percentage = product.extended_warranty_cost_percentage
                    update_fields.extend([
                        "warranty_enabled", "warranty_months_manufacturing", "warranty_months_structural",
                        "warranty_months_extended_max", "extended_warranty_cost_percentage"
                    ])
                if update_fields:
                    child_pim.save(update_fields=list(set(update_fields)))
                    
            updated += 1
        return Response({"updated": updated, "total_variants": product.variants.count()})

    @action(detail=False, methods=["get"])
    def register_status(self, request):
        """Cross-module status: all subscription products with PIM + inventory sync state."""
        from django.db.models import Q
        try:
            from subscriptions.models import Product as SubProduct
        except ImportError:
            return Response({"error": "subscriptions app not available"}, status=500)

        pim_code_to_id = dict(PimProduct.objects.values_list("code", "id"))
        pim_codes = set(pim_code_to_id.keys())

        qs = SubProduct.objects.filter(is_active=True).exclude(product_code="")

        search = request.query_params.get("search", "").strip()
        synced_filter = request.query_params.get("synced", "")
        category_filter = request.query_params.get("category", "")
        page = max(1, int(request.query_params.get("page", 1)))
        page_size = min(100, max(10, int(request.query_params.get("page_size", 50))))

        if search:
            qs = qs.filter(
                Q(name__icontains=search) 
                | Q(product_code__icontains=search) 
                | Q(category__icontains=search)
                | Q(seo_title__icontains=search)
                | Q(seo_description__icontains=search)
            )

        if category_filter:
            cat_ids = [c for c in category_filter.split(",") if c]
            if cat_ids:
                cat_names = set(ProductCategory.objects.filter(id__in=cat_ids).values_list("name", flat=True))
                if cat_names:
                    qs = qs.filter(category__in=cat_names)

        all_products = list(qs.values(
            "id", "product_code", "name", "category", "subcategory",
            "base_price", "is_active", "item_type", "stock_type",
        ))

        total = len(all_products)
        synced_codes = {sp["product_code"] for sp in all_products} & pim_codes
        synced_count = len(synced_codes)
        not_synced_count = total - synced_count

        results = []
        for sp in all_products:
            pim_id = pim_code_to_id.get(sp["product_code"])
            is_synced = pim_id is not None
            if synced_filter == "true" and not is_synced:
                continue
            if synced_filter == "false" and is_synced:
                continue
            results.append({
                **sp,
                "pim_product_id": pim_id,
                "pim_synced": is_synced,
            })

        start = (page - 1) * page_size
        return Response({
            "total_register": total,
            "total_pim": PimProduct.objects.count(),
            "synced_count": synced_count,
            "not_synced_count": not_synced_count,
            "count": len(results),
            "results": results[start: start + page_size],
        })

    @action(detail=False, methods=["post"])
    def sync_from_register(self, request):
        """Bulk-import subscription products into PIM. Matches by product_code."""
        try:
            from subscriptions.models import Product as SubProduct
        except ImportError:
            return Response({"error": "subscriptions app not available"}, status=500)

        product_ids = request.data.get("product_ids", [])
        sync_all = request.data.get("all", False)

        if sync_all:
            sub_qs = SubProduct.objects.filter(is_active=True).exclude(product_code="")
        elif product_ids:
            sub_qs = SubProduct.objects.filter(id__in=product_ids).exclude(product_code="")
        else:
            return Response({"error": "Provide product_ids list or all=true"}, status=400)

        # Get/create Unclassified catch-all category
        unclassified, _ = ProductCategory.objects.get_or_create(
            slug="unclassified",
            defaults={"name": "Unclassified", "icon": "📦", "display_order": 999}
        )

        # Build category name → PIM category map for auto-matching
        cat_map = {c.name.lower(): c for c in ProductCategory.objects.all()}

        # Build SKU→parent-PimProduct map so variant products get linked automatically
        from .models import ProductVariant as PimVariant
        sku_to_parent = {
            v.sku: v.product_id
            for v in PimVariant.objects.values_list("sku", "product_id").iterator()
        }

        created = updated = skipped = 0
        errors = []

        # Cache parent PimProduct objects so variants can inherit category/subcategory
        parent_cache: dict[int, PimProduct | None] = {}

        for sp in sub_qs:
            try:
                parent_id = sku_to_parent.get(sp.product_code)

                # Variants inherit category/subcategory from their parent; only
                # base products use the subscription product's own category text.
                if parent_id:
                    if parent_id not in parent_cache:
                        try:
                            parent_cache[parent_id] = PimProduct.objects.get(pk=parent_id)
                        except PimProduct.DoesNotExist:
                            parent_cache[parent_id] = None
                    parent_obj = parent_cache[parent_id]
                    cat = parent_obj.category if parent_obj else unclassified
                    subcat = parent_obj.subcategory if parent_obj else None
                else:
                    cat_key = (sp.category or "").strip().lower()
                    cat = cat_map.get(cat_key, unclassified)
                    subcat = None

                sp_brand = getattr(sp, "brand", "") or ""
                pim, was_created = PimProduct.objects.get_or_create(
                    code=sp.product_code,
                    defaults={
                        "name": sp.name,
                        "brand": sp_brand,
                        "base_price": sp.base_price,
                        "description": sp.description or "",
                        "category": cat,
                        "subcategory": subcat,
                        "source_product": sp,
                        "is_active": sp.is_active,
                        "is_published": False,
                        "parent_id": parent_id,
                    },
                )
                if was_created:
                    created += 1
                else:
                    if pim.source_product_id != sp.id:
                        pim.source_product = sp
                        pim.save(update_fields=["source_product"])
                    changed = []
                    if str(pim.base_price) != str(sp.base_price):
                        pim.base_price = sp.base_price
                        changed.append("base_price")
                    if pim.name != sp.name:
                        pim.name = sp.name
                        changed.append("name")
                    if sp_brand and pim.brand != sp_brand:
                        pim.brand = sp_brand
                        changed.append("brand")
                    if parent_id and pim.parent_id != parent_id:
                        pim.parent_id = parent_id
                        changed.append("parent_id")
                    # Inherit category/subcategory from parent when variant has wrong category
                    if parent_id and cat and pim.category_id != cat.pk:
                        pim.category = cat
                        changed.append("category")
                    if parent_id and pim.subcategory_id != (subcat.pk if subcat else None):
                        pim.subcategory = subcat
                        changed.append("subcategory")
                    if changed:
                        pim.save(update_fields=changed)
                        updated += 1
                    else:
                        skipped += 1
            except Exception as exc:
                errors.append({"code": sp.product_code, "error": str(exc)})

        return Response({
            "created": created,
            "updated": updated,
            "skipped": skipped,
            "errors": errors[:20],
            "total_processed": created + updated + skipped + len(errors),
        })

    @action(detail=True, methods=["post"])
    def adopt_orphan_variants(self, request, pk=None):
        """
        For a base product, find all child_pim_products that have no ProductVariant record
        and create the missing records, linking them to the base product and their
        existing operational (products_core) product.
        """
        try:
            from products_core.models import Product as CoreProduct
            base = self.get_object()
            adopted = []
            skipped = []
            errors = []

            for child in base.child_pim_products.all():
                if ProductVariant.objects.filter(sku=child.code).exists():
                    skipped.append(child.code)
                    continue
                # Find the operational product by product_code matching the child's code
                core = CoreProduct.objects.filter(product_code=child.code).first()
                try:
                    from django.db import transaction
                    from decimal import Decimal
                    with transaction.atomic():
                        pv = ProductVariant.objects.create(
                            product=base,
                            operational_product=core,
                            sku=child.code,
                            price=(core.base_price if core else child.base_price) or Decimal("0"),
                            quantity_on_hand=0,
                            reorder_level=5,
                            is_active=True,
                        )
                        PIMSyncService.sync_variant_to_operational_product(pv)
                        pv.refresh_from_db()
                        core = pv.operational_product
                        
                        if core and child.source_product != core:
                            child.source_product = core
                            child.save(update_fields=["source_product"])
                        adopted.append(child.code)
                except Exception as exc:
                    errors.append({"code": child.code, "error": str(exc)})

            status_code = 200 if not errors else 400
            if errors and not adopted:
                msg = "Failed to adopt orphans due to errors."
            elif errors:
                msg = f"Adopted {len(adopted)} orphan variant(s), but encountered errors."
            else:
                msg = f"Adopted {len(adopted)} orphan variant(s). {len(skipped)} already linked."

            return Response({
                "adopted": adopted,
                "skipped": skipped,
                "errors": errors,
                "message": msg,
            }, status=status_code)
        except Exception as exc:
            import traceback
            traceback.print_exc()
            return Response({
                "message": f"Critical error during adoption: {str(exc)}",
                "adopted": [],
                "skipped": [],
                "errors": [{"code": "CRITICAL", "error": str(exc)}]
            }, status=500)

    @action(detail=True, methods=["post"])
    def clean_stale_locks(self, request, pk=None):
        """Remove locked_attributes IDs that have no saved value on this product."""
        product = self.get_object()
        before = list(product.locked_attributes or [])
        valued_ids = set(
            ProductAttribute.objects.filter(
                product=product,
                attribute_id__in=before,
            ).exclude(
                value_text="",
                value_number__isnull=True,
                value_boolean__isnull=True,
                value_date__isnull=True,
            ).values_list("attribute_id", flat=True)
        )
        cleaned = [aid for aid in before if aid in valued_ids]
        removed = [aid for aid in before if aid not in valued_ids]
        product.locked_attributes = cleaned
        product.save(update_fields=["locked_attributes"])
        return Response({
            "before": before,
            "after": cleaned,
            "removed": removed,
            "message": f"Removed {len(removed)} stale lock(s) with no saved value.",
        })

    @action(detail=False, methods=["post"])
    def relink_parents(self, request):
        """
        Re-detect and assign parent PimProduct for all orphan (parentless) variant PIM products.
        Two strategies in order:
        1. Exact SKU match: PimProduct.code == ProductVariant.sku -> parent is variant.product
        2. Code prefix: PimProduct.code starts with another PimProduct.code + separator ('-' or '_')
        """
        # Strategy 1: exact SKU match
        sku_to_parent = {
            sku: product_id
            for sku, product_id in ProductVariant.objects.values_list("sku", "product_id").iterator()
        }
        # Strategy 2: build prefix map from all base PIM products sorted longest-first
        all_codes = list(PimProduct.objects.values_list("code", "id"))
        # Sort by code length descending so we match the most specific prefix first
        code_id_pairs = sorted(all_codes, key=lambda x: len(x[0]), reverse=True)

        updated = []
        orphans = PimProduct.objects.filter(parent__isnull=True)

        for pim in orphans:
            # Strategy 1
            parent_id = sku_to_parent.get(pim.code)
            if parent_id and parent_id != pim.pk:
                pim.parent_id = parent_id
                updated.append(pim)
                continue

            # Strategy 2: find longest other-product code that is a strict prefix
            for base_code, base_id in code_id_pairs:
                if base_id == pim.pk:
                    continue
                sep_pos = len(base_code)
                if (
                    pim.code.startswith(base_code)
                    and len(pim.code) > sep_pos
                    and pim.code[sep_pos] in ("-", "_")
                ):
                    pim.parent_id = base_id
                    updated.append(pim)
                    break

        if updated:
            PimProduct.objects.bulk_update(updated, ["parent_id"])

        return Response({"linked": len(updated), "message": f"Linked {len(updated)} orphan PIM product(s) to parent."})

    @action(detail=False, methods=["post"])
    def repair_variant_categories(self, request):
        """
        Fix variant PimProducts whose category/subcategory don't match their parent.
        Iterates all child PimProducts (parent != null) and copies category+subcategory
        from their parent. Safe to call multiple times (idempotent).
        """
        variants = PimProduct.objects.filter(parent__isnull=False).select_related("parent__category", "parent__subcategory")
        repaired = []
        for v in variants:
            parent = v.parent
            if not parent:
                continue
            changed = []
            if parent.category_id and v.category_id != parent.category_id:
                v.category_id = parent.category_id
                changed.append("category_id")
            if v.subcategory_id != parent.subcategory_id:
                v.subcategory_id = parent.subcategory_id
                changed.append("subcategory_id")
            if changed:
                v.save(update_fields=changed)
                repaired.append(v.code)
        return Response({
            "repaired": repaired,
            "count": len(repaired),
            "message": f"Repaired {len(repaired)} variant(s) to match parent category.",
        })

    @action(detail=False, methods=["get"])
    def tree_summary(self, request):
        """Counts for the PIM tree view — blueprints and their variant SKUs — under its filters."""
        blueprints = self.get_queryset()
        return Response({
            "blueprints": blueprints.count(),
            "published": blueprints.filter(is_published=True).count(),
            "draft": blueprints.filter(is_published=False).count(),
            "variant_skus": PimProduct.objects.filter(parent_id__in=blueprints.order_by().values("pk")).count(),
        })

    # ── "View in your room" AR ───────────────────────────────────────────────

    @action(detail=True, methods=["get"])
    def ar_size_suggestion(self, request, pk=None):
        """AR size (cm) read from this product's attributes — for the admin to confirm, never auto-saved."""
        from .services.ar_service import suggest_ar_size

        return Response({"suggestion": suggest_ar_size(self.get_object())})

    @action(detail=False, methods=["post"])
    def fill_ar_sizes(self, request):
        """Fill *blank* AR sizes from attributes on every active finished good. Never overwrites."""
        from decimal import Decimal

        from .models import PimProduct
        from .services.ar_service import suggest_ar_size

        def dec(value):
            return None if value is None else Decimal(str(value))

        filled = []
        blank = PimProduct.objects.filter(
            is_active=True, product_type="FINISHED_GOOD", ar_width_cm__isnull=True
        ).select_related("parent")
        for pim in blank:
            suggestion = suggest_ar_size(pim)
            if not suggestion:
                continue
            pim.ar_width_cm = dec(suggestion["width_cm"])
            pim.ar_depth_cm = dec(suggestion["depth_cm"])
            pim.ar_height_cm = dec(suggestion["height_cm"])
            pim.save(update_fields=["ar_width_cm", "ar_depth_cm", "ar_height_cm", "updated_at"])
            filled.append({"id": pim.id, "code": pim.code, "name": pim.name, **suggestion})
        return Response({"filled": len(filled), "products": filled[:200]})

    @action(detail=False, methods=["get"])
    def ar_coverage(self, request):
        """How many finished goods customers can place in their room, and which still can't."""
        from django.db.models import Exists, OuterRef, Q

        from .models import MediaKind, PimProduct, ProductMediaItem

        qs = PimProduct.objects.filter(is_active=True, product_type="FINISHED_GOOD")
        if request.query_params.get("published_only", "true").lower() != "false":
            qs = qs.filter(is_published=True)
        qs = qs.annotate(
            has_model=Exists(
                ProductMediaItem.objects.filter(kind=MediaKind.MODEL_3D).filter(
                    Q(product_id=OuterRef("pk")) | Q(product_id=OuterRef("parent_id"))
                )
            )
        )
        sized = Q(ar_width_cm__isnull=False, ar_depth_cm__isnull=False) | Q(
            parent__ar_width_cm__isnull=False, parent__ar_depth_cm__isnull=False
        )
        ready = Q(has_model=True) | sized
        missing = qs.exclude(ready).order_by("name")
        return Response({
            "total": qs.count(),
            "with_model": qs.filter(has_model=True).count(),
            "size_preview_only": qs.filter(sized, has_model=False).count(),
            "not_ready": missing.count(),
            "missing": [
                {"id": p.id, "code": p.code, "name": p.name, "is_published": p.is_published}
                for p in missing[:200]
            ],
        })

    @action(detail=False, methods=["get"])
    def summary(self, request):
        total = PimProduct.objects.count()
        published = PimProduct.objects.filter(is_published=True).count()
        by_category = list(
            ProductCategory.objects.values("id", "name").annotate(
                product_count=__import__("django.db.models", fromlist=["Count"]).Count("products")
            )
        )
        return Response({"total": total, "published": published, "by_category": by_category})

    @action(detail=False, methods=["get"])
    def low_stock(self, request):
        variants = ProductVariant.objects.filter(
            quantity_on_hand__lte=__import__("django.db.models", fromlist=["F"]).F("reorder_level"),
            is_active=True,
        ).select_related("product__category")
        return Response(ProductVariantSerializer(variants, many=True).data)

    @action(detail=True, methods=["get", "post"])
    def accessories(self, request, pk=None):
        from .serializers import PimProductRelationshipSerializer
        from products_core.models import ProductRelationship
        product = self.get_object()

        if not product.source_product_id:
            return Response({"error": "PIM product is not published/linked to an operational product yet."}, status=400)

        if request.method == "GET":
            qs = ProductRelationship.objects.filter(product=product.source_product_id, parent_variant__isnull=True)
            return Response(PimProductRelationshipSerializer(qs, many=True).data)

        # POST method: adding a new accessory
        related_pim_id = request.data.get("related_pim_id")
        if not related_pim_id:
            return Response({"error": "related_pim_id is required."}, status=400)
            
        try:
            related_pim = PimProduct.objects.get(pk=related_pim_id)
        except PimProduct.DoesNotExist:
            return Response({"error": "Related PIM product not found."}, status=404)
            
        if not related_pim.source_product_id:
            return Response({"error": "Related PIM product is not published/linked to an operational product yet."}, status=400)

        rel, created = ProductRelationship.objects.get_or_create(
            product=product.source_product,
            related_product=related_pim.source_product,
            defaults={
                "parent_variant": None,
                "related_variant": None,
                "parent_variant_sku": None,
                "related_variant_sku": None,
            }
        )
        return Response(PimProductRelationshipSerializer(rel).data, status=201 if created else 200)

    @action(detail=True, methods=["delete"], url_path=r"accessories/(?P<accessory_id>\d+)")
    def delete_accessory(self, request, pk=None, accessory_id=None):
        from products_core.models import ProductRelationship
        product = self.get_object()
        
        if not product.source_product_id:
            return Response({"error": "PIM product not linked."}, status=400)
            
        try:
            rel = ProductRelationship.objects.get(pk=accessory_id, product=product.source_product_id)
            rel.delete()
            return Response(status=204)
        except ProductRelationship.DoesNotExist:
            return Response({"error": "Accessory relationship not found."}, status=404)

class ProductVariantViewSet(viewsets.ModelViewSet):
    permission_classes = [IsAuthenticated, IsAdmin]
    queryset = ProductVariant.objects.all()
    serializer_class = ProductVariantSerializer

    def get_queryset(self):
        qs = ProductVariant.objects.select_related("product").prefetch_related("attribute_values__attribute")
        request = cast(Request, self.request)
        product_id = request.query_params.get("product")
        if product_id:
            qs = qs.filter(product_id=product_id)
        return qs

    def get_serializer_class(self):
        if self.action in ("create", "update", "partial_update"):
            return ProductVariantCreateSerializer
        return ProductVariantSerializer

    def _build_variant_snapshot(self, variant):
        attr_vals = {}
        try:
            for av in variant.attribute_values.select_related("attribute").all():
                val = av.value_text or (str(av.value_number) if av.value_number is not None else None)
                if val is None and av.value_boolean is not None:
                    val = "Yes" if av.value_boolean else "No"
                attr_vals[av.attribute.name] = val
        except Exception:
            pass

        return {
            "id": variant.id,
            "sku": variant.sku or "",
            "variant_name": variant.variant_name or "",
            "price": str(variant.price) if variant.price is not None else "0.00",
            "cost_price": str(variant.cost_price) if variant.cost_price is not None else None,
            "wholesale_price": str(variant.wholesale_price) if variant.wholesale_price is not None else None,
            "barcode": variant.barcode or "",
            "quantity_on_hand": variant.quantity_on_hand,
            "reorder_level": variant.reorder_level,
            "is_active": variant.is_active,
            "brand": variant.brand or "",
            "image": variant.image or "",
            "video": variant.video or "",
            "attributes": attr_vals,
        }

    def _record_variant_audit(self, variant, old_snapshot, action_type, user, event_name="PRODUCT_VARIANT_UPDATED"):
        try:
            from subscriptions.services.audit_service import log_audit
            from audit.models import AuditLog

            new_snapshot = self._build_variant_snapshot(variant)
            changes = {}
            if old_snapshot:
                for field in [
                    "sku", "variant_name", "price", "cost_price", "wholesale_price", "barcode",
                    "quantity_on_hand", "reorder_level", "is_active", "brand", "image", "video"
                ]:
                    old_val = old_snapshot.get(field)
                    new_val = new_snapshot.get(field)
                    if str(old_val) != str(new_val):
                        changes[field] = {"old": old_val, "new": new_val}

                old_attrs = old_snapshot.get("attributes", {})
                new_attrs = new_snapshot.get("attributes", {})
                if old_attrs != new_attrs:
                    changes["attributes"] = {"old": old_attrs, "new": new_attrs}
            else:
                changes = {"initial_state": new_snapshot}

            product_code = getattr(getattr(variant, "product", None), "code", "")

            log_audit(
                action_type=action_type,
                instance=variant,
                performed_by=user if getattr(user, "is_authenticated", False) else None,
                metadata={
                    "event": event_name,
                    "sku": variant.sku,
                    "variant_id": variant.id,
                    "product_id": variant.product_id,
                    "product_code": product_code,
                    "changes": changes,
                    "snapshot": new_snapshot,
                },
            )
        except Exception as e:
            import logging
            logging.getLogger(__name__).warning("Failed to record variant audit log: %s", e)

    def _handle_variant_file_uploads(self, request):
        data = _copy_non_file_data(request)
        if "image" in request.FILES:
            data["image"] = _save_pim_upload(
                request,
                request.FILES["image"],
                folder="pim/variants",
                kind="IMAGE",
            )
        if "video" in request.FILES:
            data["video"] = _save_pim_upload(
                request,
                request.FILES["video"],
                folder="pim/variants/videos",
                kind="VIDEO",
            )
        return data

    def create(self, request, *args, **kwargs):
        data = self._handle_variant_file_uploads(request)
        serializer = self.get_serializer(data=data)
        serializer.is_valid(raise_exception=True)
        self.perform_create(serializer)
        headers = self.get_success_headers(serializer.data)
        from rest_framework.response import Response
        from rest_framework import status
        return Response(serializer.data, status=status.HTTP_201_CREATED, headers=headers)

    def perform_create(self, serializer):
        from audit.models import AuditLog
        variant = serializer.save()
        PIMSyncService.sync_variant_to_operational_product(variant)
        self._record_variant_audit(
            variant,
            old_snapshot=None,
            action_type=AuditLog.ActionType.PRODUCT_VARIANT_CREATED,
            user=self.request.user if getattr(self, "request", None) and self.request.user.is_authenticated else None,
            event_name="PRODUCT_VARIANT_CREATED",
        )

    def update(self, request, *args, **kwargs):
        partial = kwargs.pop('partial', False)
        instance = self.get_object()
        old_sku = instance.sku
        old_snapshot = self._build_variant_snapshot(instance)
        data = self._handle_variant_file_uploads(request)
        serializer = self.get_serializer(instance, data=data, partial=partial)
        serializer.is_valid(raise_exception=True)
        self.perform_update(serializer)
        if "sku" in data and instance.sku != old_sku:
            PIMSyncService.rename_variant_sku(instance, old_sku)
            PIMSyncService.sync_variant_to_operational_product(instance)
        if getattr(instance, '_prefetched_objects_cache', None):
            instance._prefetched_objects_cache = {}

        from audit.models import AuditLog
        instance.refresh_from_db()
        self._record_variant_audit(
            instance,
            old_snapshot=old_snapshot,
            action_type=AuditLog.ActionType.PRODUCT_VARIANT_UPDATED,
            user=request.user,
            event_name="PRODUCT_VARIANT_UPDATED",
        )

        from rest_framework.response import Response
        return Response(serializer.data)

    def perform_update(self, serializer):
        variant = serializer.save()
        PIMSyncService.sync_variant_to_operational_product(variant)

    @action(detail=True, methods=["patch"])
    def update_stock(self, request, pk=None):
        variant = self.get_object()
        old_snapshot = self._build_variant_snapshot(variant)
        qty = request.data.get("quantity_on_hand")
        reorder = request.data.get("reorder_level")
        if qty is not None:
            variant.quantity_on_hand = int(qty)
        if reorder is not None:
            variant.reorder_level = int(reorder)
        variant.save(update_fields=["quantity_on_hand", "reorder_level"])
        PIMSyncService.sync_variant_to_operational_product(variant)

        from audit.models import AuditLog
        self._record_variant_audit(
            variant,
            old_snapshot=old_snapshot,
            action_type=AuditLog.ActionType.PRODUCT_VARIANT_UPDATED,
            user=request.user,
            event_name="PRODUCT_VARIANT_STOCK_UPDATED",
        )

        # Synchronize with inventory stock ledger if inventory profile exists
        if qty is not None and variant.operational_product:
            try:
                op = variant.operational_product
                inv = getattr(op, "inventory_profile", None)
                if inv and inv.stock_tracking_enabled:
                    current_live = int(inv.current_stock_quantity())
                    target_qty = int(qty)
                    diff = target_qty - current_live
                    if diff != 0:
                        from decimal import Decimal
                        from inventory.models import StockMovementType
                        from inventory.services.stock_movement_service import post_movement
                        mov_type = StockMovementType.ADJUSTMENT_IN if diff > 0 else StockMovementType.ADJUSTMENT_OUT
                        post_movement(
                            inventory_item=inv,
                            movement_type=mov_type,
                            quantity=Decimal(str(abs(diff))),
                            reference_model="PIMVariantUpdate",
                            reference_id=variant.id,
                            posted_by=request.user if request.user.is_authenticated else None,
                            notes=f"Stock updated via PIM to {target_qty} units",
                        )
            except Exception as e:
                import logging
                logging.getLogger(__name__).warning("Failed to sync stock to inventory ledger: %s", e)

        return Response(ProductVariantSerializer(variant).data)

    @action(detail=True, methods=["patch"])
    def update_pricing(self, request, pk=None):
        from decimal import Decimal, InvalidOperation

        variant = self.get_object()
        old_snapshot = self._build_variant_snapshot(variant)
        price = request.data.get("price")
        cost_price = request.data.get("cost_price")
        update_fields = []
        if price is not None:
            variant.price = price
            update_fields.append("price")
        if cost_price is not None:
            variant.cost_price = cost_price
            update_fields.append("cost_price")
        if "wholesale_price" in request.data:
            raw_wp = request.data.get("wholesale_price")
            if raw_wp is None or str(raw_wp).strip() == "":
                variant.wholesale_price = None
            else:
                try:
                    variant.wholesale_price = Decimal(str(raw_wp).strip())
                except (InvalidOperation, TypeError, ValueError):
                    pass
            update_fields.append("wholesale_price")
        if update_fields:
            variant.save(update_fields=update_fields)
        PIMSyncService.sync_variant_to_operational_product(variant)

        from audit.models import AuditLog
        self._record_variant_audit(
            variant,
            old_snapshot=old_snapshot,
            action_type=AuditLog.ActionType.PRODUCT_VARIANT_UPDATED,
            user=request.user,
            event_name="PRODUCT_VARIANT_PRICING_UPDATED",
        )
        return Response(ProductVariantSerializer(variant).data)

    @action(detail=True, methods=["patch"])
    def update_attributes(self, request, pk=None):
        """Update variant attributes, pricing, and barcode; syncs to operational product and child PIM product."""
        from decimal import Decimal, InvalidOperation
        from django.db import transaction

        try:
            with transaction.atomic():
                variant = self.get_object()
                old_sku = variant.sku
                old_snapshot = self._build_variant_snapshot(variant)
                dirty_fields = []

            # Scalar fields with robust type coercion
            if "price" in request.data:
                raw_price = request.data.get("price")
                if raw_price is not None and str(raw_price).strip() != "":
                    try:
                        variant.price = Decimal(str(raw_price).strip())
                        dirty_fields.append("price")
                    except (InvalidOperation, TypeError, ValueError):
                        pass

            if "cost_price" in request.data:
                raw_cost = request.data.get("cost_price")
                if raw_cost is not None and str(raw_cost).strip() != "":
                    try:
                        variant.cost_price = Decimal(str(raw_cost).strip())
                    except (InvalidOperation, TypeError, ValueError):
                        variant.cost_price = None
                else:
                    variant.cost_price = None
                dirty_fields.append("cost_price")

            if "wholesale_price" in request.data:
                raw_wp = request.data.get("wholesale_price")
                if raw_wp is not None and str(raw_wp).strip() != "":
                    try:
                        variant.wholesale_price = Decimal(str(raw_wp).strip())
                    except (InvalidOperation, TypeError, ValueError):
                        variant.wholesale_price = None
                else:
                    variant.wholesale_price = None
                dirty_fields.append("wholesale_price")

            if "barcode" in request.data:
                raw_bc = request.data.get("barcode")
                variant.barcode = str(raw_bc).strip()[:100] if raw_bc and str(raw_bc).strip() != "" else None
                dirty_fields.append("barcode")

            if "reorder_level" in request.data:
                raw_rl = request.data.get("reorder_level")
                if raw_rl is not None and str(raw_rl).strip() != "":
                    try:
                        variant.reorder_level = int(raw_rl)
                    except (TypeError, ValueError):
                        variant.reorder_level = 0
                else:
                    variant.reorder_level = 0
                dirty_fields.append("reorder_level")

            if request.data.get("sku") is not None:
                new_sku = str(request.data.get("sku")).strip()[:150]
                if new_sku and new_sku != variant.sku:
                    variant.sku = new_sku
                    dirty_fields.append("sku")

            if "variant_name" in request.data or "name" in request.data or "product_name" in request.data:
                raw_name = request.data.get("variant_name") if "variant_name" in request.data else (request.data.get("name") if "name" in request.data else request.data.get("product_name"))
                v_name = str(raw_name).strip() if raw_name is not None and str(raw_name).strip() != "" else None
                if v_name and len(v_name) > 255:
                    v_name = v_name[:252] + "..."
                variant.variant_name = v_name
                dirty_fields.append("variant_name")

            if "brand" in request.data:
                raw_brand = request.data.get("brand")
                variant.brand = str(raw_brand).strip()[:150] if raw_brand is not None else ""
                dirty_fields.append("brand")

            if "description" in request.data:
                raw_desc = request.data.get("description")
                variant.description = str(raw_desc).strip() if raw_desc is not None else ""
                dirty_fields.append("description")

            if "warranty_enabled" in request.data:
                raw_we = request.data.get("warranty_enabled")
                variant.warranty_enabled = bool(raw_we) if raw_we is not None else None
                dirty_fields.append("warranty_enabled")

            if "warranty_months_manufacturing" in request.data:
                raw_wmm = request.data.get("warranty_months_manufacturing")
                if raw_wmm is not None and str(raw_wmm).strip() != "":
                    try:
                        variant.warranty_months_manufacturing = int(raw_wmm)
                    except (TypeError, ValueError):
                        variant.warranty_months_manufacturing = None
                else:
                    variant.warranty_months_manufacturing = None
                dirty_fields.append("warranty_months_manufacturing")

            if "warranty_months_structural" in request.data:
                raw_wms = request.data.get("warranty_months_structural")
                if raw_wms is not None and str(raw_wms).strip() != "":
                    try:
                        variant.warranty_months_structural = int(raw_wms)
                    except (TypeError, ValueError):
                        variant.warranty_months_structural = None
                else:
                    variant.warranty_months_structural = None
                dirty_fields.append("warranty_months_structural")

            if "warranty_months_extended_max" in request.data:
                raw_wme = request.data.get("warranty_months_extended_max")
                if raw_wme is not None and str(raw_wme).strip() != "":
                    try:
                        variant.warranty_months_extended_max = int(raw_wme)
                    except (TypeError, ValueError):
                        variant.warranty_months_extended_max = None
                else:
                    variant.warranty_months_extended_max = None
                dirty_fields.append("warranty_months_extended_max")

            if "extended_warranty_cost_percentage" in request.data:
                raw_ewc = request.data.get("extended_warranty_cost_percentage")
                if raw_ewc is not None and str(raw_ewc).strip() != "":
                    try:
                        variant.extended_warranty_cost_percentage = Decimal(str(raw_ewc).strip())
                    except (InvalidOperation, TypeError, ValueError):
                        variant.extended_warranty_cost_percentage = None
                else:
                    variant.extended_warranty_cost_percentage = None
                dirty_fields.append("extended_warranty_cost_percentage")

            if dirty_fields:
                variant.save(update_fields=dirty_fields)

            if variant.sku != old_sku:
                PIMSyncService.rename_variant_sku(variant, old_sku)

            # Find matching child PIM product if present
            child_pim = PimProduct.objects.filter(code=variant.sku, parent_id=variant.product_id).first()
            if not child_pim and old_sku:
                child_pim = PimProduct.objects.filter(code=old_sku, parent_id=variant.product_id).first()

            if child_pim:
                child_dirty = []
                if "price" in dirty_fields and variant.price is not None:
                    child_pim.base_price = variant.price
                    child_dirty.append("base_price")
                if "cost_price" in dirty_fields:
                    child_pim.cost_price = variant.cost_price
                    child_dirty.append("cost_price")
                if "variant_name" in dirty_fields and variant.variant_name:
                    child_pim.name = variant.variant_name[:255]
                    child_dirty.append("name")
                if "brand" in dirty_fields:
                    child_pim.brand = variant.brand or variant.product.brand
                    child_dirty.append("brand")
                if "description" in dirty_fields:
                    child_pim.description = variant.description or variant.product.description
                    child_dirty.append("description")
                if "warranty_enabled" in dirty_fields:
                    child_pim.warranty_enabled = variant.warranty_enabled if variant.warranty_enabled is not None else variant.product.warranty_enabled
                    child_dirty.append("warranty_enabled")
                if "warranty_months_manufacturing" in dirty_fields:
                    child_pim.warranty_months_manufacturing = variant.warranty_months_manufacturing if variant.warranty_months_manufacturing is not None else variant.product.warranty_months_manufacturing
                    child_dirty.append("warranty_months_manufacturing")
                if "warranty_months_structural" in dirty_fields:
                    child_pim.warranty_months_structural = variant.warranty_months_structural if variant.warranty_months_structural is not None else variant.product.warranty_months_structural
                    child_dirty.append("warranty_months_structural")
                if "warranty_months_extended_max" in dirty_fields:
                    child_pim.warranty_months_extended_max = variant.warranty_months_extended_max if variant.warranty_months_extended_max is not None else variant.product.warranty_months_extended_max
                    child_dirty.append("warranty_months_extended_max")
                if "extended_warranty_cost_percentage" in dirty_fields:
                    child_pim.extended_warranty_cost_percentage = variant.extended_warranty_cost_percentage if variant.extended_warranty_cost_percentage is not None else variant.product.extended_warranty_cost_percentage
                    child_dirty.append("extended_warranty_cost_percentage")
                if child_dirty:
                    child_pim.save(update_fields=child_dirty)

            # Explicit removal of attributes for this variant
            remove_attr_ids = request.data.get("remove_attributes", [])
            if remove_attr_ids:
                VariantAttributeValue.objects.filter(variant=variant, attribute_id__in=remove_attr_ids).delete()
                if child_pim:
                    try:
                        ProductAttribute.objects.filter(product=child_pim, attribute_id__in=remove_attr_ids).delete()
                    except Exception:
                        pass

            # Attribute values (upsert per attribute id)
            for av in request.data.get("attribute_values", []):
                attribute_id = av.get("attribute")
                if not attribute_id:
                    continue

                try:
                    attr_obj = CategoryAttribute.objects.get(id=attribute_id)
                except CategoryAttribute.DoesNotExist:
                    continue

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

                is_empty = (val_text == "" and val_num is None and val_bool is None)

                if is_empty:
                    VariantAttributeValue.objects.filter(variant=variant, attribute=attr_obj).delete()
                    if child_pim:
                        try:
                            ProductAttribute.objects.filter(product=child_pim, attribute=attr_obj).delete()
                        except Exception:
                            pass
                else:
                    existing_vav = VariantAttributeValue.objects.filter(variant=variant, attribute=attr_obj).first()
                    if existing_vav:
                        existing_vav.value_text = val_text
                        existing_vav.value_number = val_num
                        existing_vav.value_boolean = val_bool
                        existing_vav.save()
                        VariantAttributeValue.objects.filter(variant=variant, attribute=attr_obj).exclude(pk=existing_vav.pk).delete()
                    else:
                        VariantAttributeValue.objects.create(
                            variant=variant,
                            attribute=attr_obj,
                            value_text=val_text,
                            value_number=val_num,
                            value_boolean=val_bool,
                        )

                    if child_pim:
                        try:
                            existing_pa = ProductAttribute.objects.filter(product=child_pim, attribute=attr_obj).first()
                            if existing_pa:
                                existing_pa.value_text = val_text
                                existing_pa.value_number = val_num
                                existing_pa.value_boolean = val_bool
                                existing_pa.save()
                                ProductAttribute.objects.filter(product=child_pim, attribute=attr_obj).exclude(pk=existing_pa.pk).delete()
                            else:
                                ProductAttribute.objects.create(
                                    product=child_pim,
                                    attribute=attr_obj,
                                    value_text=val_text,
                                    value_number=val_num,
                                    value_boolean=val_bool,
                                )
                        except Exception:
                            pass

            try:
                PIMSyncService.sync_variant_to_operational_product(variant)
            except Exception as e:
                from rest_framework.exceptions import ValidationError
                raise ValidationError({"detail": f"Failed to sync operational product: {str(e)}"})

            variant.refresh_from_db()
            # Re-prefetch for correct serialisation
            variant = ProductVariant.objects.prefetch_related(
                "attribute_values__attribute"
            ).get(pk=variant.pk)

            from audit.models import AuditLog
            self._record_variant_audit(
                variant,
                old_snapshot=old_snapshot,
                action_type=AuditLog.ActionType.PRODUCT_VARIANT_UPDATED,
                user=request.user,
                event_name="PRODUCT_VARIANT_ATTRIBUTES_UPDATED",
            )
            return Response(ProductVariantSerializer(variant).data)
        except Exception as exc:
            import logging
            logger = logging.getLogger(__name__)
            logger.exception("Failed to update variant attributes for variant %s: %s", pk, exc)
            return Response(
                {"detail": str(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=True, methods=["post"], url_path="copy-from")
    def copy_from(self, request, pk=None):
        """
        Copy defined attributes (VariantAttributeValue) and/or attached relations
        (ProductRelationship accessories, add-ons, etc.) from a source variant
        directly to this target variant.
        """
        from django.db import transaction
        from products_core.models import ProductRelationship

        target_variant = self.get_object()
        source_variant_id = request.data.get("source_variant_id")
        source_sku = request.data.get("source_sku")
        copy_attributes = request.data.get("copy_attributes", True)
        copy_relations = request.data.get("copy_relations", True)
        copy_pricing = request.data.get("copy_pricing", False)
        overwrite_attributes = request.data.get("overwrite_attributes", True)

        if not source_variant_id and not source_sku:
            return Response(
                {"detail": "source_variant_id or source_sku is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        source_variant = None
        if source_variant_id:
            source_variant = ProductVariant.objects.filter(pk=source_variant_id).first()
        elif source_sku:
            source_variant = ProductVariant.objects.filter(sku=source_sku).first()

        if not source_variant:
            return Response(
                {"detail": f"Source variant with id '{source_variant_id}' or sku '{source_sku}' not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        if source_variant.id == target_variant.id:
            return Response(
                {"detail": "Source and target variants cannot be the same."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            with transaction.atomic():
                copied_attrs_count = 0
                copied_relations_count = 0

                # 1. Copy Attributes
                if copy_attributes:
                    target_child_pim = PimProduct.objects.filter(
                        code=target_variant.sku, parent_id=target_variant.product_id
                    ).first()

                    source_attr_vals = list(
                        VariantAttributeValue.objects.filter(variant=source_variant).select_related("attribute")
                    )

                    source_attr_ids = {sav.attribute_id for sav in source_attr_vals}

                    if overwrite_attributes:
                        # Remove existing attributes on target that aren't in source
                        VariantAttributeValue.objects.filter(variant=target_variant).exclude(
                            attribute_id__in=source_attr_ids
                        ).delete()
                        if target_child_pim:
                            try:
                                ProductAttribute.objects.filter(product=target_child_pim).exclude(
                                    attribute_id__in=source_attr_ids
                                ).delete()
                            except Exception:
                                pass

                    for sav in source_attr_vals:
                        VariantAttributeValue.objects.update_or_create(
                            variant=target_variant,
                            attribute=sav.attribute,
                            defaults={
                                "value_text": sav.value_text,
                                "value_number": sav.value_number,
                                "value_boolean": sav.value_boolean,
                            },
                        )
                        copied_attrs_count += 1

                        if target_child_pim:
                            try:
                                ProductAttribute.objects.update_or_create(
                                    product=target_child_pim,
                                    attribute=sav.attribute,
                                    defaults={
                                        "value_text": sav.value_text,
                                        "value_number": sav.value_number,
                                        "value_boolean": sav.value_boolean,
                                    },
                                )
                            except Exception:
                                pass

                    try:
                        PIMSyncService.sync_variant_to_operational_product(target_variant)
                    except Exception as e:
                        import logging
                        logging.getLogger(__name__).warning("PIMSyncService error during copy_from: %s", e)

                # 2. Copy Relations & Add-ons
                if copy_relations:
                    source_rels = ProductRelationship.objects.filter(
                        parent_variant_sku=source_variant.sku
                    ).select_related("product", "related_product")

                    if not source_rels.exists() and hasattr(source_variant, "operational_product") and source_variant.operational_product:
                        source_rels = ProductRelationship.objects.filter(
                            product=source_variant.operational_product
                        ).select_related("product", "related_product")

                    for srel in source_rels:
                        t_product = srel.product
                        if hasattr(source_variant, "operational_product") and srel.product_id == source_variant.operational_product_id:
                            if hasattr(target_variant, "operational_product") and target_variant.operational_product:
                                t_product = target_variant.operational_product

                        existing_rel = ProductRelationship.objects.filter(
                            product=t_product,
                            related_product=srel.related_product,
                            relationship_type=srel.relationship_type,
                            parent_variant_sku=target_variant.sku,
                            related_variant=srel.related_variant,
                        ).first()

                        if existing_rel:
                            existing_rel.quantity = srel.quantity
                            existing_rel.is_price_included_in_parent = srel.is_price_included_in_parent
                            existing_rel.notes = srel.notes
                            existing_rel.related_variant_sku = srel.related_variant_sku
                            existing_rel.save()
                        else:
                            ProductRelationship.objects.create(
                                product=t_product,
                                parent_variant_sku=target_variant.sku,
                                related_product=srel.related_product,
                                related_variant=srel.related_variant,
                                related_variant_sku=srel.related_variant_sku,
                                relationship_type=srel.relationship_type,
                                quantity=srel.quantity,
                                is_price_included_in_parent=srel.is_price_included_in_parent,
                                notes=srel.notes,
                            )
                        copied_relations_count += 1

                # 3. Optional pricing, brand, and warranty copy
                copy_brand = request.data.get("copy_brand", False)
                copy_warranty = request.data.get("copy_warranty", False)
                variant_update_fields = []
                if copy_pricing:
                    target_variant.price = source_variant.price
                    if source_variant.cost_price is not None:
                        target_variant.cost_price = source_variant.cost_price
                    variant_update_fields.extend(["price", "cost_price"])
                if copy_brand:
                    target_variant.brand = source_variant.brand
                    variant_update_fields.append("brand")
                if copy_warranty:
                    target_variant.warranty_enabled = source_variant.warranty_enabled
                    target_variant.warranty_months_manufacturing = source_variant.warranty_months_manufacturing
                    target_variant.warranty_months_structural = source_variant.warranty_months_structural
                    target_variant.warranty_months_extended_max = source_variant.warranty_months_extended_max
                    target_variant.extended_warranty_cost_percentage = source_variant.extended_warranty_cost_percentage
                    variant_update_fields.extend([
                        "warranty_enabled", "warranty_months_manufacturing", "warranty_months_structural",
                        "warranty_months_extended_max", "extended_warranty_cost_percentage"
                    ])
                if variant_update_fields:
                    target_variant.save(update_fields=list(set(variant_update_fields)))
                    try:
                        PIMSyncService.sync_variant_to_operational_product(target_variant)
                    except Exception:
                        pass

                target_variant.refresh_from_db()
                target_variant = ProductVariant.objects.prefetch_related(
                    "attribute_values__attribute"
                ).get(pk=target_variant.pk)

                return Response({
                    "message": f"Successfully copied from {source_variant.sku} to {target_variant.sku}.",
                    "copied_attributes_count": copied_attrs_count,
                    "copied_relations_count": copied_relations_count,
                    "variant": ProductVariantSerializer(target_variant).data,
                })
        except Exception as exc:
            import logging
            logger = logging.getLogger(__name__)
            logger.exception("Failed to copy variant data: %s", exc)
            return Response(
                {"detail": str(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )


class ProductMediaItemViewSet(viewsets.ModelViewSet):
    """CRUD for product media gallery items (images + videos)."""
    permission_classes = [IsAuthenticated, IsAdmin]
    parser_classes = [MultiPartParser, FormParser, JSONParser]
    queryset = ProductMediaItem.objects.all()
    serializer_class = ProductMediaItemSerializer

    def get_queryset(self):
        qs = ProductMediaItem.objects.select_related("variant")
        request = cast(Request, self.request)
        product_id = request.query_params.get("product")
        variant_id = request.query_params.get("variant")
        kind = request.query_params.get("kind")
        if product_id:
            qs = qs.filter(product_id=product_id)
        if variant_id:
            qs = qs.filter(variant_id=variant_id)
        if kind:
            qs = qs.filter(kind=kind)
        return qs

    def _handle_file_uploads(self, request, fallback_kind="IMAGE"):
        data = _copy_non_file_data(request)
        kind = str(data.get("kind") or fallback_kind or "IMAGE").upper()
        if "file" in request.FILES:
            data["file"] = _save_pim_upload(
                request,
                request.FILES["file"],
                folder="pim/gallery",
                kind=kind,
            )
        if "ios_file" in request.FILES:
            data["ios_file"] = _save_pim_upload(
                request,
                request.FILES["ios_file"],
                folder="pim/models/ios",
                kind="MODEL_3D",
            )
        return data

    def _clear_hero_in_scope(self, item):
        qs = ProductMediaItem.objects.filter(
            product=item.product,
            kind=item.kind,
            scope=item.scope,
            is_hero=True,
        ).exclude(pk=item.pk)
        if item.scope == "VARIANT" and item.variant_id:
            qs = qs.filter(variant_id=item.variant_id)
        elif item.scope == "ALL_VARIANTS":
            qs = qs.filter(variant__isnull=True)
        qs.update(is_hero=False)

    def create(self, request, *args, **kwargs):
        data = self._handle_file_uploads(request)
        serializer = self.get_serializer(data=data)
        serializer.is_valid(raise_exception=True)
        self.perform_create(serializer)
        instance = serializer.instance
        if instance and instance.is_hero:
            self._clear_hero_in_scope(instance)
        headers = self.get_success_headers(serializer.data)
        from rest_framework.response import Response
        from rest_framework import status
        return Response(serializer.data, status=status.HTTP_201_CREATED, headers=headers)

    def update(self, request, *args, **kwargs):
        partial = kwargs.pop('partial', False)
        instance = self.get_object()
        data = self._handle_file_uploads(request, fallback_kind=instance.kind)
        serializer = self.get_serializer(instance, data=data, partial=partial)
        serializer.is_valid(raise_exception=True)
        self.perform_update(serializer)
        if instance.is_hero:
            self._clear_hero_in_scope(instance)
        from rest_framework.response import Response
        return Response(serializer.data)

    @action(detail=True, methods=["post"])
    def set_hero(self, request, pk=None):
        """Mark this item as the hero of its kind/scope; clears hero on matching items in that same scope."""
        item = self.get_object()
        self._clear_hero_in_scope(item)
        item.is_hero = True
        item.save(update_fields=["is_hero"])
        return Response(ProductMediaItemSerializer(item, context={"request": request}).data)
