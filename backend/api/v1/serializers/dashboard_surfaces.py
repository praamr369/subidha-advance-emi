from rest_framework import serializers

from subscriptions.services.dashboard_canonical_financial_summary_service import (
    WINDOW_CUSTOM,
    WINDOW_DEFAULT,
    WINDOW_LAST_30_DAYS,
    WINDOW_THIS_MONTH,
)


class DashboardWindowQuerySerializer(serializers.Serializer):
    window = serializers.ChoiceField(
        choices=[
            WINDOW_DEFAULT,
            WINDOW_THIS_MONTH,
            WINDOW_LAST_30_DAYS,
            WINDOW_CUSTOM,
        ],
        required=False,
        default=WINDOW_DEFAULT,
    )
    as_of = serializers.DateField(required=False)
    start_date = serializers.DateField(required=False)
    end_date = serializers.DateField(required=False)
    branch_id = serializers.IntegerField(required=False, min_value=1, allow_null=True)
    branch = serializers.IntegerField(required=False, min_value=1, allow_null=True)

    def validate(self, attrs):
        attrs = super().validate(attrs)
        start_date = attrs.get("start_date")
        end_date = attrs.get("end_date")
        if start_date and end_date and start_date > end_date:
            attrs["start_date"] = end_date
            attrs["end_date"] = start_date
        if not attrs.get("branch_id") and attrs.get("branch"):
            attrs["branch_id"] = attrs.get("branch")
        attrs.pop("branch", None)
        return attrs


class DashboardSurfaceQuerySerializer(DashboardWindowQuerySerializer):
    limit = serializers.IntegerField(required=False, min_value=1, max_value=50, default=10)
    page = serializers.IntegerField(required=False, min_value=1, default=1)
    page_size = serializers.IntegerField(required=False, min_value=1, max_value=100)
    ordering = serializers.CharField(required=False, allow_blank=True, default="")

    def validate(self, attrs):
        attrs = super().validate(attrs)
        limit = attrs.get("limit")
        page_size = attrs.get("page_size")
        attrs["page_size"] = page_size or limit or 10
        attrs["ordering"] = (attrs.get("ordering") or "").strip()
        return attrs
