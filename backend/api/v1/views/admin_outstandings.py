from __future__ import annotations

from django.http import HttpResponse
from rest_framework import permissions, status
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from api.v1.permissions import IsAdmin
from api.v1.serializers.billing import (
    AssessOutstandingPenaltySerializer,
    CollectOutstandingPenaltySerializer,
    OutstandingSchedulePenaltySerializer,
    TriggerOutstandingReminderSerializer,
    WaiveOutstandingPenaltySerializer,
)
from api.v1.serializers.reminders import PaymentReminderSerializer
from billing.services.outstanding_ledger_service import (
    build_outstanding_csv,
    build_outstanding_ledger,
    parse_outstanding_filters,
)
from billing.services.outstanding_schedule_penalty_service import (
    assess_manual_outstanding_penalty,
    build_penalty_summary_for_target,
    collect_outstanding_penalty,
    update_outstanding_schedule_and_penalty_config,
    waive_outstanding_penalty,
)
from reminders.services.reminder_generation_service import create_strict_outstanding_reminder


class _AdminBase(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]


class AdminOutstandingsView(_AdminBase):
    def get(self, request, *args, **kwargs):
        filters = parse_outstanding_filters(request.query_params)
        payload = build_outstanding_ledger(filters=filters)
        return Response(payload)


class AdminOutstandingsExportCsvView(_AdminBase):
    def get(self, request, *args, **kwargs):
        filters = parse_outstanding_filters(request.query_params)
        csv_text = build_outstanding_csv(filters=filters)
        response = HttpResponse(csv_text, content_type="text/csv")
        response["Content-Disposition"] = 'attachment; filename="admin-outstandings.csv"'
        return response


class AdminOutstandingSchedulePenaltyView(_AdminBase):
    """GET or POST/PATCH scheduled due date & manual penalty setup for Direct Sale or Legacy Outstanding."""

    def get(self, request, source_type: str, source_id: int):
        try:
            summary = build_penalty_summary_for_target(
                source_type=source_type,
                source_id=int(source_id),
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        return Response(summary)

    def post(self, request, source_type: str, source_id: int):
        serializer = OutstandingSchedulePenaltySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        kwargs = dict(serializer.validated_data)
        try:
            summary = update_outstanding_schedule_and_penalty_config(
                source_type=source_type,
                source_id=int(source_id),
                performed_by=request.user,
                **kwargs,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        return Response(summary)

    patch = post


class AdminOutstandingPenaltyAssessView(_AdminBase):
    """Manually assess an overdue penalty on a Direct Sale or Legacy Outstanding."""

    def post(self, request, source_type: str, source_id: int):
        serializer = AssessOutstandingPenaltySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            penalty = assess_manual_outstanding_penalty(
                source_type=source_type,
                source_id=int(source_id),
                performed_by=request.user,
                **serializer.validated_data,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        summary = build_penalty_summary_for_target(
            source_type=penalty.source_type,
            source_id=int(source_id),
        )
        return Response({"penalty_id": penalty.id, "summary": summary}, status=status.HTTP_201_CREATED)


class AdminOutstandingPenaltyCollectView(_AdminBase):
    """Collect payment toward an assessed manual OutstandingPenalty."""

    def post(self, request, penalty_id: int):
        serializer = CollectOutstandingPenaltySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            penalty = collect_outstanding_penalty(
                penalty_id=int(penalty_id),
                performed_by=request.user,
                **serializer.validated_data,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        target_id = penalty.direct_sale_id or penalty.opening_outstanding_id
        summary = build_penalty_summary_for_target(
            source_type=penalty.source_type,
            source_id=target_id,
        )
        return Response({"penalty_id": penalty.id, "summary": summary})


class AdminOutstandingPenaltyWaiveView(_AdminBase):
    """Manually waive unpaid balance of an OutstandingPenalty (append-only)."""

    def post(self, request, penalty_id: int):
        serializer = WaiveOutstandingPenaltySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            penalty = waive_outstanding_penalty(
                penalty_id=int(penalty_id),
                performed_by=request.user,
                **serializer.validated_data,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        target_id = penalty.direct_sale_id or penalty.opening_outstanding_id
        summary = build_penalty_summary_for_target(
            source_type=penalty.source_type,
            source_id=target_id,
        )
        return Response({"penalty_id": penalty.id, "summary": summary})


class AdminOutstandingRemindView(_AdminBase):
    """Trigger a strict Direct Sale or Legacy reminder immediately."""

    def post(self, request, source_type: str, source_id: int):
        serializer = TriggerOutstandingReminderSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            reminder = create_strict_outstanding_reminder(
                source_type=source_type,
                source_id=int(source_id),
                performed_by=request.user,
                **serializer.validated_data,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        return Response(
            {"created": True, "reminder": PaymentReminderSerializer(reminder).data},
            status=status.HTTP_201_CREATED,
        )
