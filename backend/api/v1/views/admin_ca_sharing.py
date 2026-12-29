from __future__ import annotations

from django.core.exceptions import ValidationError as DjangoValidationError
from django.http import HttpResponse
from rest_framework import permissions, serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView

from accounting.services.ca_report_sharing_service import (
    build_filtered_ca_pack,
    build_gst_threshold_status,
    compute_next_scheduled_send_date,
    get_or_create_ca_sharing_settings,
    previous_month_period,
    send_ca_report_pack,
)
from api.v1.permissions import IsAdmin
from business_setup.models.ca_sharing import CAReportShareLog, CAReportSharingSettings


class CAReportSharingSettingsSerializer(serializers.ModelSerializer):
    selected_report_keys = serializers.SerializerMethodField()

    class Meta:
        model = CAReportSharingSettings
        fields = [
            "id",
            "is_enabled",
            "ca_name",
            "ca_firm_name",
            "ca_email",
            "cc_emails",
            "ca_phone",
            "ca_membership_no",
            "send_day_of_month",
            "share_gstr1_sales",
            "share_gstr2_purchases",
            "share_cash_bank_book",
            "share_trial_balance",
            "include_non_gst_registers",
            "notes",
            "last_sent_at",
            "last_sent_period",
            "last_sent_status",
            "selected_report_keys",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "last_sent_at",
            "last_sent_period",
            "last_sent_status",
            "selected_report_keys",
            "updated_at",
        ]

    def get_selected_report_keys(self, obj):
        return obj.selected_report_keys()


class CAReportShareLogSerializer(serializers.ModelSerializer):
    sent_by_username = serializers.CharField(source="sent_by.username", read_only=True, default=None)

    class Meta:
        model = CAReportShareLog
        fields = [
            "id",
            "period_year",
            "period_month",
            "recipient_email",
            "cc_emails",
            "reports_included",
            "attachment_filename",
            "trigger_mode",
            "status",
            "error_message",
            "sent_by_username",
            "created_at",
        ]


def _build_payload(cfg: CAReportSharingSettings) -> dict:
    logs = CAReportShareLog.objects.select_related("sent_by").order_by("-created_at", "-id")[:25]
    next_date = compute_next_scheduled_send_date(cfg)
    default_year, default_month = previous_month_period()
    return {
        "settings": CAReportSharingSettingsSerializer(cfg).data,
        "next_scheduled_date": next_date.isoformat(),
        "default_period": {"year": default_year, "month": default_month},
        "gst_status": build_gst_threshold_status(),
        "logs": CAReportShareLogSerializer(logs, many=True).data,
    }


class AdminCaSharingSettingsView(APIView):
    """GET/PATCH /api/v1/admin/compliance/ca-sharing/"""

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        cfg = get_or_create_ca_sharing_settings()
        return Response(_build_payload(cfg), status=status.HTTP_200_OK)

    def patch(self, request):
        cfg = get_or_create_ca_sharing_settings()
        serializer = CAReportSharingSettingsSerializer(cfg, data=request.data or {}, partial=True)
        serializer.is_valid(raise_exception=True)
        try:
            cfg = serializer.save()
        except DjangoValidationError as exc:
            detail = exc.message_dict if getattr(exc, "message_dict", None) else {"detail": list(exc.messages)}
            return Response(detail, status=status.HTTP_400_BAD_REQUEST)
        return Response(_build_payload(cfg), status=status.HTTP_200_OK)


class AdminCaSharingSendView(APIView):
    """POST /api/v1/admin/compliance/ca-sharing/send/"""

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        cfg = get_or_create_ca_sharing_settings()
        default_year, default_month = previous_month_period()
        try:
            year = int(request.data.get("year") or default_year)
            month = int(request.data.get("month") or default_month)
        except (TypeError, ValueError):
            return Response({"detail": "Invalid year or month."}, status=status.HTTP_400_BAD_REQUEST)
        if month < 1 or month > 12 or year < 2000 or year > 2100:
            return Response({"detail": "Month must be 1–12 and year must be valid."}, status=status.HTTP_400_BAD_REQUEST)

        recipient_override = (request.data.get("recipient_email") or "").strip() or None
        try:
            log_row = send_ca_report_pack(
                year=year,
                month=month,
                settings_obj=cfg,
                trigger_mode=CAReportShareLog.TriggerMode.MANUAL,
                performed_by=request.user,
                recipient_override=recipient_override,
            )
        except DjangoValidationError as exc:
            msg = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": msg}, status=status.HTTP_400_BAD_REQUEST)

        http_status = status.HTTP_200_OK if log_row.status == CAReportShareLog.Status.SENT else status.HTTP_502_BAD_GATEWAY
        return Response(CAReportShareLogSerializer(log_row).data, status=http_status)


class AdminCaSharingDownloadView(APIView):
    """GET /api/v1/admin/compliance/ca-sharing/download/?year=YYYY&month=MM"""

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        cfg = get_or_create_ca_sharing_settings()
        default_year, default_month = previous_month_period()
        try:
            year = int(request.query_params.get("year") or default_year)
            month = int(request.query_params.get("month") or default_month)
        except (TypeError, ValueError):
            return Response({"detail": "Invalid year or month."}, status=status.HTTP_400_BAD_REQUEST)
        if month < 1 or month > 12 or year < 2000 or year > 2100:
            return Response({"detail": "Month must be 1–12 and year must be valid."}, status=status.HTTP_400_BAD_REQUEST)

        filename, zip_bytes, _ = build_filtered_ca_pack(
            year=year,
            month=month,
            settings_obj=cfg,
            performed_by=request.user,
        )
        response = HttpResponse(zip_bytes, content_type="application/zip")
        response["Content-Disposition"] = f'attachment; filename="{filename}"'
        return response
