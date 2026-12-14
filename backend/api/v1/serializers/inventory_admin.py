from __future__ import annotations

from decimal import Decimal

from django.utils import timezone
from rest_framework import serializers

from inventory.models import InventoryItem, InventoryItemType, PurchaseNeed, PurchaseNeedStatus, StockLocation
from inventory.services.purchase_need_service import ensure_primary_warehouse
from inventory.services.inventory_profile_service import get_inventory_profile_status
from inventory.services.sell_to_delivered_report_service import _resolve_item_type, _resolve_need_channel


class AdminPurchaseNeedSerializer(serializers.ModelSerializer):
    """Stock need / purchase need row exposed as operational \"stock need\"."""

    source_type = serializers.CharField(source="source_module", read_only=True)
    notes = serializers.CharField(source="note", read_only=True)
    product_code = serializers.SerializerMethodField()
    sku = serializers.SerializerMethodField()
    item_type = serializers.SerializerMethodField()
    current_available_qty = serializers.SerializerMethodField()
    reorder_level_qty = serializers.SerializerMethodField()
    origin_channel = serializers.SerializerMethodField()
    trigger_reason = serializers.SerializerMethodField()
    purchase_request_id = serializers.SerializerMethodField()
    purchase_request_no = serializers.SerializerMethodField()
    purchase_order_id = serializers.SerializerMethodField()
    purchase_order_no = serializers.SerializerMethodField()
    customer_name = serializers.SerializerMethodField()

    class Meta:
        model = PurchaseNeed
        fields = [
            "id",
            "need_no",
            "source_type",
            "source_module",
            "source_object_id",
            "origin_channel",
            "trigger_reason",
            "product",
            "product_name_snapshot",
            "product_code",
            "sku",
            "item_type",
            "warehouse",
            "branch",
            "customer",
            "customer_name",
            "required_quantity",
            "available_quantity",
            "shortage_quantity",
            "current_available_qty",
            "reorder_level_qty",
            "priority",
            "status",
            "demand_snapshot",
            "purchase_request_id",
            "purchase_request_no",
            "purchase_order_id",
            "purchase_order_no",
            "notes",
            "fulfilled_at",
            "created_by",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "need_no",
            "product_name_snapshot",
            "created_by",
            "created_at",
            "updated_at",
        ]

    def _snapshot(self, obj: PurchaseNeed) -> dict:
        return obj.demand_snapshot if isinstance(obj.demand_snapshot, dict) else {}

    def _inv_item(self, obj: PurchaseNeed):
        prod = getattr(obj, "product", None)
        return getattr(prod, "inventory_profile", None) if prod is not None else None

    def get_product_code(self, obj: PurchaseNeed) -> str | None:
        return self._snapshot(obj).get("product_code") or getattr(obj.product, "product_code", None)

    def get_sku(self, obj: PurchaseNeed) -> str | None:
        inv = self._inv_item(obj)
        return self._snapshot(obj).get("sku") or getattr(inv, "sku", None) or getattr(obj.product, "sku", None)

    def get_item_type(self, obj: PurchaseNeed) -> str:
        snap_type = self._snapshot(obj).get("item_type")
        if snap_type:
            return str(snap_type).upper()
        return _resolve_item_type(getattr(obj, "product", None), self._inv_item(obj))

    def get_current_available_qty(self, obj: PurchaseNeed) -> str:
        metrics_map = self.context.get("metrics_by_product") if isinstance(self.context, dict) else None
        if isinstance(metrics_map, dict) and obj.product_id in metrics_map:
            return f"{metrics_map[obj.product_id]['available_qty']:.3f}"
        inv = self._inv_item(obj)
        if inv is None or not inv.stock_tracking_enabled:
            return "0.000"
        return f"{Decimal(str(inv.available_qty() or '0.000')):.3f}"

    def get_reorder_level_qty(self, obj: PurchaseNeed) -> str:
        metrics_map = self.context.get("metrics_by_product") if isinstance(self.context, dict) else None
        if isinstance(metrics_map, dict) and obj.product_id in metrics_map:
            return f"{metrics_map[obj.product_id]['reorder_level_qty']:.3f}"
        inv = self._inv_item(obj)
        if inv is None:
            return str(self._snapshot(obj).get("reorder_level_qty") or "0.000")
        return f"{Decimal(str(inv.reorder_level_qty or '0.000')):.3f}"

    def get_origin_channel(self, obj: PurchaseNeed) -> str:
        return _resolve_need_channel(obj)

    def get_trigger_reason(self, obj: PurchaseNeed) -> str:
        return str(self._snapshot(obj).get("trigger_reason") or "")

    def get_purchase_request_id(self, obj: PurchaseNeed):
        return self._snapshot(obj).get("purchase_request_id")

    def get_purchase_request_no(self, obj: PurchaseNeed):
        return self._snapshot(obj).get("purchase_request_no")

    def get_purchase_order_id(self, obj: PurchaseNeed):
        return self._snapshot(obj).get("purchase_order_id")

    def get_purchase_order_no(self, obj: PurchaseNeed):
        return self._snapshot(obj).get("purchase_order_no")

    def get_customer_name(self, obj: PurchaseNeed) -> str | None:
        cust = getattr(obj, "customer", None)
        return getattr(cust, "name", None) or None


class AdminPurchaseNeedCreateSerializer(serializers.ModelSerializer):
    warehouse = serializers.PrimaryKeyRelatedField(
        queryset=PurchaseNeed._meta.get_field("warehouse").remote_field.model.objects.all(),
        required=False,
        allow_null=True,
    )
    notes = serializers.CharField(source="note", required=False, allow_blank=True, default="")

    class Meta:
        model = PurchaseNeed
        fields = [
            "product",
            "warehouse",
            "branch",
            "customer",
            "required_quantity",
            "available_quantity",
            "shortage_quantity",
            "priority",
            "status",
            "source_module",
            "source_object_id",
            "notes",
        ]

    def validate_required_quantity(self, value):
        qty = Decimal(str(value))
        if qty <= Decimal("0"):
            raise serializers.ValidationError("required_quantity must be positive.")
        return qty

    def validate(self, attrs):
        attrs = super().validate(attrs)
        attrs.setdefault("source_module", PurchaseNeed.SourceModule.GENERAL)
        attrs.setdefault("status", PurchaseNeedStatus.OPEN)
        avail = Decimal(str(attrs.get("available_quantity") or "0"))
        short = Decimal(str(attrs.get("shortage_quantity") or "0"))
        req = Decimal(str(attrs.get("required_quantity") or "0"))
        if short <= Decimal("0"):
            inferred = req - avail
            attrs["shortage_quantity"] = max(Decimal("0.000"), inferred)
            attrs["available_quantity"] = avail
        return attrs

    def create(self, validated_data):
        request = self.context["request"]
        warehouse = validated_data.get("warehouse") or ensure_primary_warehouse()
        validated_data["warehouse"] = warehouse
        validated_data.setdefault("created_by", request.user if request.user.is_authenticated else None)
        return PurchaseNeed.objects.create(**validated_data)


class AdminPurchaseNeedPatchSerializer(serializers.ModelSerializer):
    notes = serializers.CharField(source="note", required=False, allow_blank=True)

    class Meta:
        model = PurchaseNeed
        fields = ["status", "priority", "branch", "notes", "fulfilled_at", "required_quantity", "shortage_quantity"]

    def validate_status(self, value):
        allowed = {c[0] for c in PurchaseNeedStatus.choices}
        cleaned = (value or "").strip().upper()
        if cleaned not in allowed:
            raise serializers.ValidationError("Invalid status.")
        return cleaned

    def update(self, instance, validated_data):
        note = validated_data.pop("note", serializers.empty)
        if note is not serializers.empty:
            validated_data["note"] = note
        new_status = validated_data.get("status", instance.status)
        terminal = {
            PurchaseNeedStatus.FULFILLED,
            PurchaseNeedStatus.CLOSED,
            PurchaseNeedStatus.RECEIVED,
            PurchaseNeedStatus.CANCELLED,
        }
        if new_status in terminal and not validated_data.get("fulfilled_at") and not instance.fulfilled_at:
            validated_data["fulfilled_at"] = timezone.now()
        return super().update(instance, validated_data)


class AdminInventoryProfileListSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    product_code = serializers.CharField(source="product.product_code", read_only=True)
    stock_tracking_status = serializers.SerializerMethodField()

    class Meta:
        model = InventoryItem
        fields = [
            "id",
            "inventory_code",
            "product",
            "product_name",
            "product_code",
            "sku",
            "stock_tracking_enabled",
            "stock_tracking_status",
            "is_active",
        ]

    def get_stock_tracking_status(self, obj):
        return get_inventory_profile_status(obj)


class AdminInventoryProfileDetailSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    product_code = serializers.CharField(source="product.product_code", read_only=True)
    product_base_price = serializers.DecimalField(source="product.base_price", max_digits=12, decimal_places=2, read_only=True)
    stock_tracking_status = serializers.SerializerMethodField()
    margin_preview = serializers.SerializerMethodField()
    included_accessories_cost = serializers.SerializerMethodField()
    total_cost = serializers.SerializerMethodField()

    class Meta:
        model = InventoryItem
        fields = [
            "id",
            "inventory_code",
            "product",
            "product_name",
            "product_code",
            "product_base_price",
            "sku",
            "unit_of_measure",
            "stock_tracking_enabled",
            "stock_tracking_status",
            "is_active",
            "reorder_level_qty",
            "default_stock_location",
            "preferred_stock_location",
            "valuation_method",
            "costing_method",
            "standard_unit_cost",
            "purchase_unit_cost",
            "manufacturing_cost_enabled",
            "manufacturing_raw_material_cost",
            "manufacturing_labour_cost",
            "manufacturing_overhead_cost",
            "manufacturing_finished_goods_output_qty",
            "margin_preview",
            "included_accessories_cost",
            "total_cost",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "product", "created_at", "updated_at", "stock_tracking_status", "margin_preview", "included_accessories_cost", "total_cost"]

    def get_stock_tracking_status(self, obj):
        return get_inventory_profile_status(obj)

    def _get_cost_breakdown(self, obj):
        base_price = obj.product.base_price or Decimal("0.00")
        base_cost = obj.standard_unit_cost or obj.purchase_unit_cost or Decimal("0.00")
        if base_cost == Decimal("0.00") and getattr(obj, "manufacturing_cost_enabled", False):
            raw = obj.manufacturing_raw_material_cost or Decimal("0.00")
            labour = obj.manufacturing_labour_cost or Decimal("0.00")
            overhead = obj.manufacturing_overhead_cost or Decimal("0.00")
            base_cost = raw + labour + overhead
        
        included_cost = Decimal("0.00")
        if hasattr(obj.product, 'related_products'):
            for rel in obj.product.related_products.filter(is_price_included_in_parent=True):
                related_inv = getattr(rel.related_product, 'inventory_profile', None)
                rel_cost = (related_inv.standard_unit_cost or related_inv.purchase_unit_cost) if related_inv else Decimal("0.00")
                if rel_cost:
                    included_cost += (rel_cost * (rel.quantity or Decimal("1.00")))
        
        total_cost = base_cost + included_cost
        margin = base_price - total_cost
        
        if obj.standard_unit_cost is None and included_cost == Decimal("0.00"):
            pass
            
        return {
            "base_price": base_price,
            "base_cost": base_cost,
            "included_cost": included_cost,
            "total_cost": total_cost,
            "margin": margin
        }

    def get_margin_preview(self, obj):
        return str(self._get_cost_breakdown(obj)["margin"])

    def get_included_accessories_cost(self, obj):
        return str(self._get_cost_breakdown(obj)["included_cost"])

    def get_total_cost(self, obj):
        return str(self._get_cost_breakdown(obj)["total_cost"])


class AdminInventoryProfileUpdateSerializer(serializers.ModelSerializer):
    preferred_stock_location = serializers.PrimaryKeyRelatedField(
        queryset=StockLocation.objects.filter(is_active=True).order_by("name", "id"),
        required=False,
        allow_null=True,
    )

    class Meta:
        model = InventoryItem
        fields = [
            "sku",
            "reorder_level_qty",
            "default_stock_location",
            "preferred_stock_location",
            "valuation_method",
            "costing_method",
            "standard_unit_cost",
            "purchase_unit_cost",
            "manufacturing_cost_enabled",
            "manufacturing_raw_material_cost",
            "manufacturing_labour_cost",
            "manufacturing_overhead_cost",
            "manufacturing_finished_goods_output_qty",
            "is_active",
        ]
