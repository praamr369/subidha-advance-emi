from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from rest_framework import serializers
from subscriptions.models import Address, PincodeDatabase, ServiceZone
from customers.services.address_service import validate_pincode, lookup_pincode


def _quantize_coord(value, min_val: float, max_val: float, label: str):
    if value is None:
        return None
    if isinstance(value, bool):
        raise serializers.ValidationError(f"{label} must be a valid number.")
    try:
        dec = Decimal(str(value).strip())
    except (InvalidOperation, ValueError, TypeError):
        raise serializers.ValidationError(f"{label} must be a valid number.")
    if not dec.is_finite():
        raise serializers.ValidationError(f"{label} must be a finite number.")
    if dec < Decimal(str(min_val)) or dec > Decimal(str(max_val)):
        raise serializers.ValidationError(f"{label} must be between {min_val} and {max_val}.")
    return dec.quantize(Decimal("0.000001"), rounding=ROUND_HALF_UP)

class PincodeSerializer(serializers.Serializer):
    """Pincode lookup serializer"""
    postal_code = serializers.CharField(max_length=6, min_length=6)
    
    def validate_postal_code(self, value):
        if not validate_pincode(value):
            raise serializers.ValidationError("Invalid pincode format. Must be 6 digits.")
        return value

class PincodeDetailSerializer(serializers.ModelSerializer):
    """Pincode details response"""
    class Meta:
        model = PincodeDatabase
        fields = ['postal_code', 'city', 'district', 'state', 'region', 'latitude', 'longitude']
        read_only_fields = fields

class AddressListSerializer(serializers.ModelSerializer):
    """Address list serializer"""
    pincode_details = serializers.SerializerMethodField()
    
    class Meta:
        model = Address
        fields = [
            'id', 'address_type', 'line1', 'line2', 'city', 'district',
            'state', 'postal_code', 'country', 'latitude', 'longitude',
            'is_primary', 'is_delivery_address', 'is_billing_address',
            'created_at', 'updated_at', 'pincode_details'
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']
    
    def get_pincode_details(self, obj):
        try:
            pincode_data = PincodeDatabase.objects.get(postal_code=obj.postal_code)
            return {
                'city': pincode_data.city,
                'state': pincode_data.state,
                'district': pincode_data.district,
            }
        except PincodeDatabase.DoesNotExist:
            return None

class AddressDetailSerializer(serializers.ModelSerializer):
    """Address detail serializer (full info)"""
    pincode_details = serializers.SerializerMethodField()
    
    class Meta:
        model = Address
        fields = [
            'id', 'address_type', 'line1', 'line2', 'city', 'district',
            'state', 'postal_code', 'country', 'latitude', 'longitude',
            'is_primary', 'is_delivery_address', 'is_billing_address',
            'created_at', 'updated_at', 'pincode_details'
        ]
        read_only_fields = [
            'id', 'created_at', 'updated_at', 'pincode_details'
        ]
    
    def get_pincode_details(self, obj):
        try:
            pincode_data = PincodeDatabase.objects.get(postal_code=obj.postal_code)
            return {
                'postal_code': pincode_data.postal_code,
                'city': pincode_data.city,
                'state': pincode_data.state,
                'district': pincode_data.district,
                'region': pincode_data.region,
                'latitude': float(pincode_data.latitude) if pincode_data.latitude else None,
                'longitude': float(pincode_data.longitude) if pincode_data.longitude else None,
            }
        except PincodeDatabase.DoesNotExist:
            return None
    
    def validate_postal_code(self, value):
        if not validate_pincode(value):
            raise serializers.ValidationError("Invalid pincode format. Must be 6 digits.")
        try:
            PincodeDatabase.objects.get(postal_code=value)
        except PincodeDatabase.DoesNotExist:
            raise serializers.ValidationError("Pincode not found in our database.")
        return value

class AddressCreateSerializer(serializers.ModelSerializer):
    """Create/update address serializer (supports device GPS latitude/longitude)"""
    district = serializers.CharField(max_length=100, required=False, allow_blank=True)
    state = serializers.CharField(max_length=100, required=False, allow_blank=True)
    country = serializers.CharField(max_length=100, required=False, allow_blank=True)
    latitude = serializers.DecimalField(
        max_digits=9, decimal_places=6, required=False, allow_null=True
    )
    longitude = serializers.DecimalField(
        max_digits=9, decimal_places=6, required=False, allow_null=True
    )

    class Meta:
        model = Address
        fields = [
            'address_type', 'line1', 'line2', 'city', 'district', 'state',
            'postal_code', 'country', 'latitude', 'longitude',
            'is_primary', 'is_delivery_address', 'is_billing_address'
        ]

    def validate_postal_code(self, value):
        if not validate_pincode(value):
            raise serializers.ValidationError("Invalid pincode format. Must be 6 digits.")
        return str(value).strip()

    def validate_latitude(self, value):
        return _quantize_coord(value, -90.0, 90.0, "Latitude")

    def validate_longitude(self, value):
        return _quantize_coord(value, -180.0, 180.0, "Longitude")

    def to_internal_value(self, data):
        # Real phone navigator.geolocation returns 10-15 decimal places (e.g. 23.68891234567891).
        # Quantize valid finite numeric coordinates to 6 decimals BEFORE DRF DecimalField checks max_digits.
        mutable = data.copy() if hasattr(data, "copy") else dict(data)
        errors = {}
        for field_name, min_val, max_val, label in (
            ("latitude", -90.0, 90.0, "Latitude"),
            ("longitude", -180.0, 180.0, "Longitude"),
        ):
            if field_name not in mutable:
                continue
            raw_val = mutable.get(field_name)
            if raw_val is None:
                continue
            if isinstance(raw_val, str) and raw_val.strip() == "":
                mutable[field_name] = None
                continue
            try:
                mutable[field_name] = str(_quantize_coord(raw_val, min_val, max_val, label))
            except serializers.ValidationError as exc:
                errors[field_name] = exc.detail
        if errors:
            raise serializers.ValidationError(errors)
        return super().to_internal_value(mutable)

    def validate(self, attrs):
        # On PATCH, fall back to existing instance coordinate when only one field is supplied.
        has_lat = "latitude" in attrs
        has_lon = "longitude" in attrs
        lat = attrs["latitude"] if has_lat else (self.instance.latitude if self.instance else None)
        lon = attrs["longitude"] if has_lon else (self.instance.longitude if self.instance else None)
        if (lat is None) ^ (lon is None):
            raise serializers.ValidationError(
                "Both latitude and longitude must be provided together."
            )
        return attrs

class ServiceZoneSerializer(serializers.ModelSerializer):
    """Service zone availability"""
    vendor_name = serializers.CharField(source='vendor.username', read_only=True)
    
    class Meta:
        model = ServiceZone
        fields = [
            'id', 'vendor_id', 'vendor_name', 'city', 'state',
            'delivery_days', 'delivery_cost_base', 'delivery_cost_per_km',
            'is_active'
        ]
        read_only_fields = fields

class VendorAvailabilitySerializer(serializers.Serializer):
    """Response for vendor availability check"""
    available = serializers.BooleanField()
    vendor_id = serializers.IntegerField()
    delivery_days = serializers.IntegerField(required=False)
    delivery_cost = serializers.DecimalField(max_digits=10, decimal_places=2, required=False)
    city = serializers.CharField(required=False)
    state = serializers.CharField(required=False)
    reason = serializers.CharField(required=False)
