from __future__ import annotations

from django.utils.dateparse import parse_date
from rest_framework import permissions
from rest_framework import serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView

from api.v1.permissions import IsAdmin
from accounting.services.accounting_bridge_reconciliation_purchase_bill_read_service import BridgeReconciliationFilters, build_accounting_bridge_reconciliation
from accounting.services.accounting_bridge_safe_post_service import batch_post_bridge_candidates, batch_preview_bridge_candidates, post_bridge_candidate, preview_bridge_candidate, verify_bridge_reconciliation_item

STATUS_ALIASES = {"POSTED_UNVERIFIED", "BLOCKED", "UNSUPPORTED"}


def _positive_int(value, *, default: int, maximum: int | None = None) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        parsed = default
    parsed = max(1, parsed)
    if maximum is not None:
        parsed = min(parsed, maximum)
    return parsed


def _row_matches_status_alias(row: dict, requested_status: str) -> bool:
    value = (requested_status or "").strip().upper()
    row_status = str(row.get("status") or "").strip().upper()
    reconciliation_state = str(row.get("reconciliation_state") or "").strip().upper()
    if value == "POSTED_UNVERIFIED":
        return reconciliation_state == "POSTED_UNVERIFIED" or bool(row.get("posted_unverified"))
    if value == "BLOCKED":
        return row_status.startswith("BLOCKED")
    if value == "UNSUPPORTED":
        return row_status == "UNSUPPORTED_SOURCE"
    return row_status == value


class BridgeCandidatePostSerializer(serializers.Serializer):
    idempotency_key = serializers.CharField(required=True, allow_blank=False, trim_whitespace=True)
    confirm = serializers.BooleanField(required=False, default=False)
    confirm_text = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)
    posting_note = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True, max_length=1000)

    def validate(self, attrs):
        confirmed = bool(attrs.get("confirm")) or (attrs.get("confirm_text") or "").strip().upper() in {"POST", "CONFIRM", "POST BRIDGE"}
        if not confirmed:
            raise serializers.ValidationError("Explicit confirm=true or confirm_text is required before posting.")
        attrs["confirmed"] = confirmed
        return attrs


class BridgeBatchPreviewSerializer(serializers.Serializer):
    candidate_ids = serializers.ListField(child=serializers.CharField(allow_blank=False), allow_empty=False, max_length=200)


class BridgeBatchPostSerializer(BridgeBatchPreviewSerializer):
    idempotency_keys = serializers.DictField(child=serializers.CharField(allow_blank=False), required=True)
    confirm = serializers.BooleanField(required=False, default=False)
    confirm_text = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)
    posting_note = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True, max_length=1000)

    def validate(self, attrs):
        confirmed = bool(attrs.get("confirm")) or (attrs.get("confirm_text") or "").strip().upper() in {"POST", "CONFIRM", "POST BRIDGE"}
        if not confirmed:
            raise serializers.ValidationError("Explicit confirm=true or confirm_text is required before batch posting.")
        attrs["confirmed"] = confirmed
        return attrs


class BridgeVerifySerializer(serializers.Serializer):
    note = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True, max_length=1000)
    run_id = serializers.IntegerField(required=False, allow_null=True)


class AccountingBridgeReconciliationView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        requested_status = (request.query_params.get("status") or "").strip().upper() or None
        service_status = None if requested_status in STATUS_ALIASES else requested_status
        filters = BridgeReconciliationFilters(
            module=(request.query_params.get("module") or "").strip() or None,
            event_key=(request.query_params.get("event_key") or "").strip() or None,
            date_from=parse_date(request.query_params.get("date_from") or ""),
            date_to=parse_date(request.query_params.get("date_to") or ""),
            status=service_status,
            customer=(request.query_params.get("customer") or "").strip() or None,
            vendor=(request.query_params.get("vendor") or "").strip() or None,
            partner=(request.query_params.get("partner") or "").strip() or None,
            financial_year=(request.query_params.get("financial_year") or "").strip() or None,
            accounting_period=(request.query_params.get("accounting_period") or "").strip() or None,
            source_type=(request.query_params.get("source_type") or "").strip() or None,
            source_model=(request.query_params.get("source_model") or "").strip() or None,
            account=(request.query_params.get("account") or "").strip() or None,
        )
        payload = build_accounting_bridge_reconciliation(filters)
        rows = payload.get("results", [])
        if requested_status in STATUS_ALIASES:
            rows = [row for row in rows if _row_matches_status_alias(row, requested_status)]

        page = _positive_int(request.query_params.get("page"), default=1)
        page_size = _positive_int(request.query_params.get("page_size"), default=200, maximum=500)
        total_count = len(rows)
        offset = (page - 1) * page_size
        payload = {
            **payload,
            "results": rows[offset : offset + page_size],
            "pagination": {
                "count": total_count,
                "page": page,
                "page_size": page_size,
                "total_pages": (total_count + page_size - 1) // page_size if page_size else 1,
            },
        }
        return Response(payload)


class AccountingBridgeCandidatePreviewView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, candidate_id: str):
        try:
            return Response(preview_bridge_candidate(candidate_id))
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except Exception as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_404_NOT_FOUND)


class AccountingBridgeCandidatePostView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, candidate_id: str):
        serializer = BridgeCandidatePostSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            result = post_bridge_candidate(candidate_id=candidate_id, idempotency_key=serializer.validated_data["idempotency_key"], confirmed=serializer.validated_data["confirmed"], posting_note=serializer.validated_data.get("posting_note") or "", actor=request.user)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(result, status=status.HTTP_200_OK)


class AccountingBridgeBatchPreviewView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        serializer = BridgeBatchPreviewSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(batch_preview_bridge_candidates(serializer.validated_data["candidate_ids"]))


ASYNC_BATCH_POST_THRESHOLD = 10


class AccountingBridgeBatchPostView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        import hashlib
        import json
        from django.db import transaction
        from system_jobs.models import SystemJobLog, SystemJobStatus
        from system_jobs.tasks import _should_enqueue_celery, batch_post_bridge_candidates_async

        serializer = BridgeBatchPostSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        candidate_ids = serializer.validated_data["candidate_ids"]
        idempotency_keys = serializer.validated_data["idempotency_keys"]
        confirmed = serializer.validated_data["confirmed"]
        posting_note = serializer.validated_data.get("posting_note") or ""

        raw_run_async = request.data.get("run_async")
        if raw_run_async is None:
            want_async = len(candidate_ids) > ASYNC_BATCH_POST_THRESHOLD
        else:
            want_async = str(raw_run_async).strip().lower() in {"true", "1", "yes", "on"}

        can_async = want_async and _should_enqueue_celery() and hasattr(batch_post_bridge_candidates_async, "delay")
        if can_async:
            digest_payload = json.dumps(
                {
                    "candidate_ids": sorted(str(cid) for cid in candidate_ids),
                    "idempotency_keys": {str(k): str(v) for k, v in sorted(idempotency_keys.items())},
                    "actor_id": request.user.pk,
                },
                sort_keys=True,
            ).encode("utf-8")
            job_key = f"bridge-batch-post:{hashlib.sha256(digest_payload).hexdigest()[:40]}"
            log, _created = SystemJobLog.objects.get_or_create(
                idempotency_key=job_key,
                defaults={
                    "job_type": "batch_post_bridge_candidates",
                    "status": SystemJobStatus.PENDING,
                },
            )
            if log.status == SystemJobStatus.SUCCESS:
                summary = log.result_summary or {}
                return Response({**summary, "queued": False, "job_id": log.id, "status": log.status}, status=status.HTTP_200_OK)

            def _enqueue():
                try:
                    batch_post_bridge_candidates_async.delay(
                        job_key=job_key,
                        candidate_ids=candidate_ids,
                        idempotency_keys=idempotency_keys,
                        confirmed=confirmed,
                        posting_note=posting_note,
                        actor_id=request.user.pk,
                    )
                except Exception:
                    # Broker blip fallback: execute safely via durable idempotent runner
                    batch_post_bridge_candidates_async(
                        job_key=job_key,
                        candidate_ids=candidate_ids,
                        idempotency_keys=idempotency_keys,
                        confirmed=confirmed,
                        posting_note=posting_note,
                        actor_id=request.user.pk,
                    )

            transaction.on_commit(_enqueue)
            return Response(
                {
                    "queued": True,
                    "job_id": log.id,
                    "idempotency_key": job_key,
                    "status": log.status,
                    "status_url": f"/api/v1/admin/accounting/bridge-reconciliation/batch-post/status/{log.id}/",
                    "selected_count": len(candidate_ids),
                    "posted_count": 0,
                    "already_posted_count": 0,
                    "skipped_already_posted_count": 0,
                    "blocked_count": 0,
                    "created_journal_ids": [],
                    "reconciliation_pending_count": 0,
                    "posted": [],
                    "already_posted": [],
                    "errors": {},
                },
                status=status.HTTP_202_ACCEPTED,
            )

        return Response(
            batch_post_bridge_candidates(
                candidate_ids=candidate_ids,
                idempotency_keys=idempotency_keys,
                confirmed=confirmed,
                posting_note=posting_note,
                actor=request.user,
            )
        )


class AccountingBridgeBatchPostStatusView(APIView):
    """Poll status of an async bulk accounting bridge posting job."""

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, job_id: int):
        from django.shortcuts import get_object_or_404
        from system_jobs.models import SystemJobLog

        log = get_object_or_404(
            SystemJobLog,
            pk=job_id,
            job_type="batch_post_bridge_candidates",
        )
        return Response(
            {
                "job_id": log.id,
                "idempotency_key": log.idempotency_key,
                "status": log.status,
                "retry_count": log.retry_count,
                "started_at": log.started_at.isoformat() if log.started_at else None,
                "finished_at": log.finished_at.isoformat() if log.finished_at else None,
                "failure_reason": log.failure_reason or "",
                "result_summary": log.result_summary or {},
            }
        )


class AccountingBridgeReconciliationItemVerifyView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, pk: int):
        serializer = BridgeVerifySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            result = verify_bridge_reconciliation_item(item_id=pk, actor=request.user, note=serializer.validated_data.get("note") or "", run_id=serializer.validated_data.get("run_id"))
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(result, status=status.HTTP_200_OK)
