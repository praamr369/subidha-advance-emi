from rest_framework import permissions, status
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.capabilities import require_capability
from django.core.exceptions import ValidationError as DjangoValidationError
from core.upload_security import UploadValidationError, validate_upload
from api.v1.permissions import IsAdmin
from api.v1.serializers.business_setup import (
    BackupJobCreateSerializer,
    BusinessProfileSerializer,
    BusinessResetRequestSerializer,
    BusinessResetResponseSerializer,
    DocumentNumberingStateSerializer,
    DocumentNumberingUpdateSerializer,
    DocumentPrintSettingsSerializer,
    EmailSMTPSettingsSerializer,
    EmailSMTPTestRequestSerializer,
    ModularResetExecuteRequestSerializer,
    ResetScopePreviewRequestSerializer,
    RestoreExecuteRequestSerializer,
    SetupSnapshotImportSerializer,
    LocalSandboxSeedSerializer,
    LocalSandboxResetSerializer,
    RestorePreviewRequestSerializer,
    SetupChecklistSerializer,
)
from subscriptions.models_business_setup import BusinessDataBackupJob, BusinessDataRestoreJob
from subscriptions.services.business_setup_service import (
    get_active_business_profile,
    get_reset_preview,
    upsert_business_profile,
)
from subscriptions.services.business_reset_service import (
    BusinessResetOptions,
    RESET_CONFIRMATION,
    build_business_reset_plan,
    execute_business_reset,
)
from contracts.services.document_numbering_service import (
    NUMBERING_BY_KEY,
    get_document_numbering_state,
    upsert_document_numbering,
)
from contracts.services.document_print_settings_service import get_or_create_document_print_settings
from subscriptions.services.email_smtp_settings_service import (
    get_env_email_smtp_status,
    get_or_create_email_smtp_settings,
    record_test_result,
    send_env_test_email,
    send_test_email,
)
from subscriptions.services.audit_service import log_audit
from subscriptions.models import AuditLog
from subscriptions.services.business_reset_governance_service import (
    build_reset_preview,
    create_backup_job,
    create_restore_preview,
    create_setup_snapshot_restore_preview,
    execute_modular_reset,
    execute_restore,
    list_backup_jobs,
    list_reset_scopes,
)
from subscriptions.services.setup_readiness_service import get_setup_readiness
from subscriptions.services.setup_snapshot_service import (
    SetupSnapshotImportError,
    export_setup_snapshot,
    import_setup_snapshot,
    is_setup_import_allowed,
)
from subscriptions.services.local_sandbox_seed_service import seed_local_sandbox
from subscriptions.services.selective_reset_service import execute_selective_reset
from subscriptions.services.setup_checklist_service import compute_setup_checklist
from django.conf import settings


def _desired_accounting_tax_mode(profile) -> str:
    if not getattr(profile, "is_gst_registered", False):
        return "GST_UNREGISTERED"
    if getattr(profile, "gst_composition_scheme", False):
        return "GST_COMPOSITION"
    return "GST_REGULAR"


def _build_accounting_tax_status(profile, *, synced: bool = False) -> dict:
    from accounting.services.tax_profile_service import get_active_business_tax_profile

    tax_profile = get_active_business_tax_profile()
    desired_mode = _desired_accounting_tax_mode(profile)
    actual_mode = (tax_profile.mode or "GST_UNREGISTERED").strip().upper()
    in_sync = (
        actual_mode == desired_mode
        and (tax_profile.gstin or "").strip().upper() == (profile.gstin or "").strip().upper()
    )
    return {
        "accounting_mode": actual_mode,
        "accounting_gstin": tax_profile.gstin or "",
        "desired_mode": desired_mode,
        "in_sync": in_sync,
        "synced": synced,
    }


def _sync_business_profile_to_accounting_tax(profile) -> None:
    from django.db import transaction
    from accounting.services.tax_profile_service import get_or_create_default_business_tax_profile

    with transaction.atomic():
        tax_profile = get_or_create_default_business_tax_profile()
        tax_profile.mode = _desired_accounting_tax_mode(profile)
        tax_profile.gstin = (profile.gstin or "").strip().upper()
        if profile.legal_name:
            tax_profile.legal_name = profile.legal_name
        update_fields = ["mode", "gstin", "legal_name"]
        if hasattr(tax_profile, "state_code") and profile.gst_state_code:
            tax_profile.state_code = profile.gst_state_code
            update_fields.append("state_code")
        tax_profile.save(update_fields=update_fields)


def _canonical_business_address(profile) -> str:
    return ", ".join(
        part for part in (
            profile.address_line_1,
            profile.address_line_2,
            profile.landmark,
            profile.city,
            profile.district,
            profile.state,
            profile.postal_code,
            profile.country,
        ) if (part or "").strip()
    )


def _normalize_phone_cmp(raw: str) -> str:
    digits = "".join(ch for ch in (raw or "") if ch.isdigit())
    if len(digits) > 10 and digits.startswith("91"):
        digits = digits[2:]
    return digits


def _normalize_text_cmp(raw: str) -> str:
    return " ".join((raw or "").split()).strip().lower()


def _build_identity_sync_status(profile) -> dict:
    from business_setup.models.core import PublicBusinessProfile

    source_name = (profile.trade_name or profile.legal_name or "").strip()
    source_phone = (profile.primary_phone or "").strip()
    source_alt_phone = (profile.alternate_phone or "").strip()
    source_email = (profile.primary_email or "").strip()
    source_address = _canonical_business_address(profile)
    source_website = (profile.website_url or "").strip()
    source_logo = (profile.logo_url or "").strip()

    allowed_phones = {
        _normalize_phone_cmp(p) for p in (source_phone, source_alt_phone) if _normalize_phone_cmp(p)
    }

    pub = PublicBusinessProfile.objects.filter(is_active=True).first()
    ps = get_or_create_document_print_settings()

    mismatches = []
    checks = [
        ("public", "display_name", "Public Display Name", source_name, (pub.display_name if pub else "") or "", "text"),
        ("public", "support_phone", "Public Support Phone", source_phone, (pub.support_phone if pub else "") or "", "phone"),
        ("public", "support_email", "Public Support Email", source_email, (pub.support_email if pub else "") or "", "text"),
        ("public", "address_text", "Public Address", source_address, (pub.address_text if pub else "") or "", "text"),
        ("public", "public_logo_url", "Public Logo URL", source_logo, (pub.public_logo_url if pub else "") or "", "text"),
        ("print", "business_name", "Print Business Name", source_name, ps.business_name or "", "text"),
        ("print", "print_phone", "Print Phone", source_phone, ps.print_phone or "", "phone"),
        ("print", "print_email", "Print Email", source_email, ps.print_email or "", "text"),
        ("print", "print_address", "Print Address", source_address, ps.print_address or "", "text"),
        ("print", "print_website", "Print Website", source_website, ps.print_website or "", "text"),
    ]
    for target, field, label, expected, actual, kind in checks:
        clean_actual = actual.strip()
        if not expected:
            continue
        if kind == "phone":
            norm_actual = _normalize_phone_cmp(clean_actual)
            in_match = bool(norm_actual and norm_actual in allowed_phones)
        else:
            in_match = _normalize_text_cmp(clean_actual) == _normalize_text_cmp(expected)
        if not in_match:
            mismatches.append(
                {
                    "target": target,
                    "field": field,
                    "label": label,
                    "source_value": expected,
                    "current_value": clean_actual,
                    "is_missing": not bool(clean_actual),
                }
            )
    return {
        "in_sync": len(mismatches) == 0,
        "mismatch_count": len(mismatches),
        "mismatches": mismatches,
    }


class AdminBusinessIdentitySyncView(APIView):
    """POST /api/v1/admin/business-profile/sync-identity/ — sync from BusinessProfile (SSOT)."""

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        from django.db import transaction
        from business_setup.models.core import PublicBusinessProfile

        profile = get_active_business_profile()
        if not profile:
            return Response(
                {"detail": "Business profile must be created before syncing."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        target = str((request.data or {}).get("target") or "all").strip().lower()
        overwrite = bool((request.data or {}).get("overwrite", False))
        if target not in {"public", "print", "all"}:
            return Response({"target": ["Must be 'public', 'print', or 'all'."]}, status=status.HTTP_400_BAD_REQUEST)

        source_name = (profile.trade_name or profile.legal_name or "").strip()
        source_phone = (profile.primary_phone or "").strip()
        source_email = (profile.primary_email or "").strip()
        source_address = _canonical_business_address(profile)
        source_website = (profile.website_url or "").strip()
        source_logo = (profile.logo_url or "").strip()

        updated_public: list[str] = []
        updated_print: list[str] = []

        with transaction.atomic():
            if target in {"public", "all"}:
                pub = PublicBusinessProfile.objects.filter(is_active=True).first()
                if pub is None:
                    pub = PublicBusinessProfile(is_active=True)
                mapping = {
                    "display_name": source_name,
                    "support_phone": source_phone,
                    "support_email": source_email,
                    "address_text": source_address,
                    "public_logo_url": source_logo,
                }
                for field, value in mapping.items():
                    if not value:
                        continue
                    current = (getattr(pub, field, "") or "").strip()
                    if overwrite or not current:
                        if current != value:
                            setattr(pub, field, value)
                            updated_public.append(field)
                if updated_public or pub.pk is None:
                    pub.save()

            if target in {"print", "all"}:
                ps = get_or_create_document_print_settings()
                mapping = {
                    "business_name": source_name,
                    "print_phone": source_phone,
                    "print_email": source_email,
                    "print_address": source_address,
                    "print_website": source_website,
                }
                for field, value in mapping.items():
                    if not value:
                        continue
                    current = (getattr(ps, field, "") or "").strip()
                    if overwrite or not current:
                        if current != value:
                            setattr(ps, field, value)
                            updated_print.append(field)
                if updated_print:
                    ps.save()

        return Response(
            {
                "updated_public": updated_public,
                "updated_print": updated_print,
                "identity_sync_status": _build_identity_sync_status(profile),
                "message": (
                    f"Synced {len(updated_public) + len(updated_print)} field(s) from Business Profile."
                    if (updated_public or updated_print)
                    else "Everything is already aligned with Business Profile."
                ),
            },
            status=status.HTTP_200_OK,
        )


class AdminBusinessProfileView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def get(self, request):
        if request.query_params.get("section") == "document-print-settings":
            settings_obj = get_or_create_document_print_settings()
            return Response(
                DocumentPrintSettingsSerializer(settings_obj, context={"request": request}).data,
                status=status.HTTP_200_OK,
            )
        profile = get_active_business_profile()
        if not profile:
            return Response({"detail": "Business profile is not configured yet."}, status=status.HTTP_404_NOT_FOUND)
        payload = BusinessProfileSerializer(profile).data
        settings_obj = get_or_create_document_print_settings()
        payload["document_print_settings"] = DocumentPrintSettingsSerializer(settings_obj, context={"request": request}).data
        payload["accounting_tax_status"] = _build_accounting_tax_status(profile)
        payload["identity_sync_status"] = _build_identity_sync_status(profile)
        return Response(payload)

    def put(self, request):
        return self._save(request, partial=False)

    def patch(self, request):
        return self._save(request, partial=True)

    def _save(self, request, partial: bool):
        if request.query_params.get("section") == "document-print-settings":
            settings_obj = get_or_create_document_print_settings()
            serializer = DocumentPrintSettingsSerializer(
                settings_obj,
                data=request.data,
                partial=True,
                context={"request": request},
            )
            serializer.is_valid(raise_exception=True)
            settings_obj = serializer.save()
            return Response(
                DocumentPrintSettingsSerializer(settings_obj, context={"request": request}).data,
                status=status.HTTP_200_OK,
            )
        instance = get_active_business_profile()
        serializer = BusinessProfileSerializer(instance=instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)
        validated = dict(serializer.validated_data)
        sync_tax_profile = bool(validated.pop("sync_tax_profile", False))
        try:
            profile = upsert_business_profile(data=validated, instance=instance)
        except DjangoValidationError as exc:
            detail = exc.message_dict if hasattr(exc, "message_dict") else {"non_field_errors": exc.messages}
            return Response(detail, status=status.HTTP_400_BAD_REQUEST)
        if sync_tax_profile:
            _sync_business_profile_to_accounting_tax(profile)
        payload = BusinessProfileSerializer(profile).data
        settings_obj = get_or_create_document_print_settings()
        payload["document_print_settings"] = DocumentPrintSettingsSerializer(settings_obj, context={"request": request}).data
        payload["accounting_tax_status"] = _build_accounting_tax_status(profile, synced=sync_tax_profile)
        payload["identity_sync_status"] = _build_identity_sync_status(profile)
        return Response(payload, status=status.HTTP_200_OK)


class AdminEmailSmtpSettingsView(APIView):
    """
    Admin-only SMTP transport settings (e.g. Gmail app-password login) used to
    send outbound email such as customer/user OTP password-reset codes. The
    app password is write-only: it is accepted on PATCH but never echoed back
    in plain text or ciphertext by GET/PATCH responses.
    """

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def _serialize_with_env_status(self, settings_obj):
        data = dict(EmailSMTPSettingsSerializer(settings_obj).data)
        env_status = get_env_email_smtp_status()
        data["env_fallback_active"] = bool(env_status["enabled"] and not settings_obj.is_enabled)
        data["env_smtp_host"] = env_status["smtp_host"] if env_status["enabled"] else ""
        data["env_smtp_port"] = env_status["smtp_port"] if env_status["enabled"] else None
        data["env_from_email"] = env_status["from_email"] if env_status["enabled"] else ""
        data["env_from_name"] = env_status["from_name"] if env_status["enabled"] else ""
        return data

    def get(self, request):
        settings_obj = get_or_create_email_smtp_settings()
        return Response(self._serialize_with_env_status(settings_obj), status=status.HTTP_200_OK)

    def patch(self, request):
        settings_obj = get_or_create_email_smtp_settings()
        serializer = EmailSMTPSettingsSerializer(settings_obj, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        settings_obj = serializer.save()
        log_audit(
            action_type=AuditLog.ActionType.EMAIL_SMTP_SETTINGS_UPDATED,
            instance=settings_obj,
            performed_by=request.user,
            metadata={
                "smtp_host": settings_obj.smtp_host,
                "smtp_username": settings_obj.smtp_username,
                "is_enabled": settings_obj.is_enabled,
            },
        )
        return Response(self._serialize_with_env_status(settings_obj), status=status.HTTP_200_OK)


class AdminEmailSmtpTestView(APIView):
    """
    Sends one real test email using the currently saved SMTP settings, so an
    admin can verify Gmail app-password credentials before relying on them
    for live customer/user OTP delivery.
    """

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        serializer = EmailSMTPTestRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        recipient = serializer.validated_data["recipient"]

        settings_obj = get_or_create_email_smtp_settings()
        use_env = False
        if not settings_obj.smtp_username or not settings_obj.has_app_password:
            env_status = get_env_email_smtp_status()
            if env_status["enabled"]:
                use_env = True
            else:
                return Response(
                    {"detail": "Save an SMTP username and app password before sending a test email."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        try:
            if use_env:
                send_env_test_email(recipient=recipient)
            else:
                send_test_email(settings_obj=settings_obj, recipient=recipient)
        except Exception as exc:
            record_test_result(settings_obj=settings_obj, success=False, message=str(exc))
            log_audit(
                action_type=AuditLog.ActionType.EMAIL_SMTP_TEST_SENT,
                instance=settings_obj,
                performed_by=request.user,
                metadata={"recipient": recipient, "success": False, "source": "ENV" if use_env else "DB", "error": str(exc)},
            )
            return Response({"detail": f"Test email failed: {exc}"}, status=status.HTTP_400_BAD_REQUEST)

        record_test_result(settings_obj=settings_obj, success=True, message=f"Test email sent to {recipient}.")
        log_audit(
            action_type=AuditLog.ActionType.EMAIL_SMTP_TEST_SENT,
            instance=settings_obj,
            performed_by=request.user,
            metadata={"recipient": recipient, "success": True, "source": "ENV" if use_env else "DB"},
        )
        return Response(AdminEmailSmtpSettingsView()._serialize_with_env_status(settings_obj), status=status.HTTP_200_OK)


class BusinessSetupChecklistView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        payload = compute_setup_checklist()
        serializer = SetupChecklistSerializer(payload)
        return Response(serializer.data)


class BusinessSetupDocumentNumberingView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        payload = get_document_numbering_state()
        serializer = DocumentNumberingStateSerializer(payload)
        return Response(serializer.data, status=status.HTTP_200_OK)

    def patch(self, request):
        serializer = DocumentNumberingUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        key = serializer.validated_data["key"]
        current = get_document_numbering_state()
        sequence_row = next((row for row in current["sequences"] if row["key"] == key), None)
        if sequence_row is None:
            return Response({"key": ["Unsupported numbering key."]}, status=status.HTTP_400_BAD_REQUEST)
        spec = NUMBERING_BY_KEY[key]
        try:
            upsert_document_numbering(
                key=key,
                prefix=serializer.validated_data.get("prefix", sequence_row["prefix"]),
                pattern=serializer.validated_data.get("pattern", sequence_row.get("pattern") or sequence_row.get("default_pattern") or ""),
                suffix=serializer.validated_data.get("suffix", sequence_row.get("suffix") or ""),
                reset_policy=serializer.validated_data.get("reset_policy", sequence_row.get("reset_policy") or "YEARLY"),
                next_number=serializer.validated_data.get("next_number", sequence_row["next_number"]),
                padding=serializer.validated_data.get("padding", sequence_row["padding"]),
                performed_by=request.user,
            )
        except ValueError as exc:
            return Response({"detail": str(exc), "key": key, "series_code": spec.series_code}, status=status.HTTP_400_BAD_REQUEST)
        payload = get_document_numbering_state()
        return Response(DocumentNumberingStateSerializer(payload).data, status=status.HTTP_200_OK)


class BusinessSetupResetPreviewView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        preserve_username = (request.query_params.get("preserve_username") or "").strip()
        preserved_username = preserve_username or (request.user.username or "").strip()
        options = BusinessResetOptions(
            preserve_usernames=(preserved_username,),
            preserve_superusers=False,
            delete_non_preserved_users=True,
            clear_auth_artifacts=True,
        )
        plan = build_business_reset_plan(options=options)
        return Response(
            {
                "mode": "read_only_preview",
                "business_setup_master_counts": get_reset_preview(),
                "reset_plan": plan,
                "warnings": [
                    "Preview is dry-run only; no data is mutated.",
                    "Real reset requires confirm=true and preserved admin username.",
                ],
            }
        )


class BusinessSetupResetExecuteView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    @require_capability("business_setup.reset")
    def post(self, request):
        serializer = BusinessResetRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        preserve_username = serializer.validated_data["preserve_username"]
        delete_non_preserved_users = bool(serializer.validated_data["delete_non_preserved_users"])
        clear_auth_artifacts = bool(serializer.validated_data["clear_auth_artifacts"])
        dry_run = bool(serializer.validated_data["dry_run"])
        confirm = bool(serializer.validated_data["confirm"])

        if (request.user.username or "").strip() != preserve_username:
            return Response(
                {"detail": "Reset can only be executed by the preserved admin username."},
                status=status.HTTP_403_FORBIDDEN,
            )

        options = BusinessResetOptions(
            preserve_usernames=(preserve_username,),
            preserve_superusers=False,
            delete_non_preserved_users=delete_non_preserved_users,
            clear_auth_artifacts=clear_auth_artifacts,
        )

        try:
            payload = execute_business_reset(
                options=options,
                confirm=RESET_CONFIRMATION if confirm else "",
                dry_run=dry_run,
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        payload["deleted_counts"] = {
            "target_models": payload.get("targets", {}).get("model_count", 0),
            "target_rows": payload.get("targets", {}).get("total_rows", 0),
            "auth_artifact_models": payload.get("auth_artifacts", {}).get("model_count", 0),
            "auth_artifact_rows": payload.get("auth_artifacts", {}).get("total_rows", 0),
            "deletable_user_count": payload.get("deletable_user_count", 0),
        }
        payload["post_reset_checklist"] = compute_setup_checklist()
        payload["next_setup_steps"] = [
            "business profile",
            "branch",
            "cash desk/counter",
            "finance accounts",
            "chart of accounts mapping",
            "staff",
            "products",
            "batch",
        ]
        response_serializer = BusinessResetResponseSerializer(instance=payload)
        return Response(response_serializer.data, status=status.HTTP_200_OK)


class BusinessSetupResetScopesView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        return Response({"scopes": list_reset_scopes()}, status=status.HTTP_200_OK)


class BusinessSetupModularResetPreviewView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        serializer = ResetScopePreviewRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        payload = build_reset_preview(
            scopes=list(data["scopes"]),
            preserve_username=data["preserve_username"],
            preserve_user_ids=list(data.get("preserve_user_ids") or []),
        )
        return Response(payload, status=status.HTTP_200_OK)


class BusinessSetupModularResetExecuteView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    @require_capability("business_setup.reset")
    def post(self, request):
        serializer = ModularResetExecuteRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            payload = execute_modular_reset(
                scopes=list(data["scopes"]),
                preserve_username=data["preserve_username"],
                confirmation_phrase=data["confirmation_phrase"],
                backup_job_id=data.get("backup_job_id"),
                performed_by=request.user,
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(payload, status=status.HTTP_200_OK)


class BusinessSetupBackupJobsView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        jobs = list_backup_jobs(limit=100)
        return Response(
            {
                "jobs": [
                    {
                        "id": job.id,
                        "job_type": job.job_type,
                        "status": job.status,
                        "scopes": job.scopes,
                        "checksum": job.checksum,
                        "row_counts": job.row_counts,
                        "created_at": job.created_at,
                        "completed_at": job.completed_at,
                        "expires_at": job.expires_at,
                        "requested_by": getattr(job.requested_by, "username", None),
                    }
                    for job in jobs
                ]
            },
            status=status.HTTP_200_OK,
        )

    def post(self, request):
        serializer = BackupJobCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        job = create_backup_job(
            requested_by=request.user,
            scopes=list(serializer.validated_data["scopes"]),
            job_type=serializer.validated_data["job_type"],
        )
        return Response({"id": job.id, "status": job.status, "checksum": job.checksum}, status=status.HTTP_201_CREATED)


class BusinessSetupBackupJobDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        job = BusinessDataBackupJob.objects.select_related("requested_by").filter(pk=pk).first()
        if not job:
            return Response({"detail": "Backup job not found."}, status=status.HTTP_404_NOT_FOUND)
        return Response(
            {
                "id": job.id,
                "job_type": job.job_type,
                "status": job.status,
                "scopes": job.scopes,
                "checksum": job.checksum,
                "file_path": job.file_path,
                "row_counts": job.row_counts,
                "metadata": job.metadata,
                "error_message": job.error_message,
                "requested_by": getattr(job.requested_by, "username", None),
                "created_at": job.created_at,
                "completed_at": job.completed_at,
                "expires_at": job.expires_at,
            },
            status=status.HTTP_200_OK,
        )


class BusinessSetupBackupJobDownloadView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        from pathlib import Path
        from django.http import FileResponse

        job = BusinessDataBackupJob.objects.filter(pk=pk).first()
        if not job:
            return Response({"detail": "Backup job not found."}, status=status.HTTP_404_NOT_FOUND)
        file_path = Path(job.file_path)
        if not file_path.exists():
            return Response({"detail": "Backup file not found on server."}, status=status.HTTP_404_NOT_FOUND)
        return FileResponse(open(file_path, "rb"), as_attachment=True, filename=file_path.name)


class BusinessSetupRestorePreviewView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        serializer = RestorePreviewRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        restore_type = data.get("restore_type") or "FULL_BACKUP_RESTORE_PREVIEW"
        try:
            if restore_type == "SETUP_SNAPSHOT_RESTORE_PREVIEW":
                payload = data.get("snapshot_payload")
                if not isinstance(payload, dict):
                    return Response({"detail": "snapshot_payload JSON object is required for setup snapshot preview."}, status=status.HTTP_400_BAD_REQUEST)
                preserve_admin = (data.get("preserve_admin_username") or request.user.username or "").strip()
                job = create_setup_snapshot_restore_preview(
                    requested_by=request.user,
                    snapshot_payload=payload,
                    preserve_admin_username=preserve_admin,
                )
            else:
                backup_job_id = data.get("backup_job_id")
                if not backup_job_id:
                    return Response({"detail": "backup_job_id is required for this restore preview type."}, status=status.HTTP_400_BAD_REQUEST)
                backup_job = BusinessDataBackupJob.objects.filter(pk=backup_job_id).first()
                if not backup_job:
                    return Response({"detail": "Backup job not found."}, status=status.HTTP_404_NOT_FOUND)
                job = create_restore_preview(
                    requested_by=request.user,
                    backup_job=backup_job,
                    scopes=list(data.get("scopes") or []),
                )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response({"restore_job_id": job.id, "status": job.status, "preview": job.preview}, status=status.HTTP_200_OK)


class BusinessSetupRestoreExecuteView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        serializer = RestoreExecuteRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        job = BusinessDataRestoreJob.objects.select_related("backup_job").filter(pk=serializer.validated_data["restore_job_id"]).first()
        if not job:
            return Response({"detail": "Restore job not found."}, status=status.HTTP_404_NOT_FOUND)
        try:
            updated = execute_restore(
                restore_job=job,
                confirmation_phrase=serializer.validated_data["confirmation_phrase"],
                requested_by=request.user,
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response({"id": updated.id, "status": updated.status, "completed_at": updated.completed_at}, status=status.HTTP_200_OK)


class BusinessSetupRestoreJobsView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        jobs = BusinessDataRestoreJob.objects.select_related("requested_by", "backup_job").order_by("-created_at")[:100]
        return Response(
            {
                "jobs": [
                    {
                        "id": job.id,
                        "status": job.status,
                        "backup_job_id": job.backup_job_id,
                        "selected_scopes": job.selected_scopes,
                        "preview": job.preview,
                        "error_message": job.error_message,
                        "created_at": job.created_at,
                        "completed_at": job.completed_at,
                        "requested_by": getattr(job.requested_by, "username", None),
                    }
                    for job in jobs
                ]
            },
            status=status.HTTP_200_OK,
        )


class BusinessSetupRestoreJobDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        job = BusinessDataRestoreJob.objects.select_related("requested_by", "backup_job", "approved_by").filter(pk=pk).first()
        if not job:
            return Response({"detail": "Restore job not found."}, status=status.HTTP_404_NOT_FOUND)
        return Response(
            {
                "id": job.id,
                "status": job.status,
                "backup_job_id": job.backup_job_id,
                "selected_scopes": job.selected_scopes,
                "package_type": job.package_type,
                "package_checksum": job.package_checksum,
                "preview": job.preview,
                "error_message": job.error_message,
                "requested_by": getattr(job.requested_by, "username", None),
                "approved_by": getattr(job.approved_by, "username", None),
                "created_at": job.created_at,
                "completed_at": job.completed_at,
            },
            status=status.HTTP_200_OK,
        )


def _sandbox_enabled() -> bool:
    env = (getattr(settings, "ENVIRONMENT_NAME", "") or "").lower()
    return bool(settings.DEBUG or env in {"development", "test", "local"})


class AdminSetupReadinessView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        return Response(get_setup_readiness(), status=status.HTTP_200_OK)


class AdminSetupSnapshotExportView(APIView):
    """Export setup/config/master data as a portable snapshot (download JSON).

    Read-only. Allowed for admins in ALL environments (including production) so
    operators can save settings before a redeploy. Never includes transactional
    records, auth users, or secrets.
    """

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        payload = export_setup_snapshot(
            exported_by=getattr(request.user, "username", None)
        ).payload
        return Response(payload, status=status.HTTP_200_OK)


class AdminSetupSnapshotImportView(APIView):
    """Import a setup snapshot (write). Permitted only in dev/staging/test.

    Production import is fail-closed (blocked) — production settings must be
    changed through their own controlled screens, not bulk import.
    """

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        serializer = SetupSnapshotImportSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        dry_run = bool(data.get("dry_run", True))

        # Environment guard applies to writes only; dry-run preview is allowed
        # everywhere so operators can inspect a package.
        if not dry_run and not is_setup_import_allowed():
            return Response(
                {"detail": "Setup snapshot import is disabled in this environment (production)."},
                status=status.HTTP_403_FORBIDDEN,
            )
        if not dry_run and not data.get("confirm"):
            return Response({"detail": "Set confirm=true to apply import."}, status=status.HTTP_400_BAD_REQUEST)

        try:
            result = import_setup_snapshot(payload=data["payload"], dry_run=dry_run)
        except SetupSnapshotImportError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(result, status=status.HTTP_200_OK)


class AdminLocalSandboxSeedView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        if not _sandbox_enabled():
            return Response({"detail": "Local sandbox tools are disabled in this environment."}, status=status.HTTP_403_FORBIDDEN)
        serializer = LocalSandboxSeedSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        if not serializer.validated_data.get("confirm"):
            return Response({"detail": "confirm=true is required."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            result = seed_local_sandbox(performed_by=request.user)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(result, status=status.HTTP_200_OK)


class AdminLocalSandboxResetView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        if not _sandbox_enabled():
            return Response({"detail": "Local sandbox tools are disabled in this environment."}, status=status.HTTP_403_FORBIDDEN)
        serializer = LocalSandboxResetSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            result = execute_selective_reset(**serializer.validated_data)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(result, status=status.HTTP_200_OK)


class AdminServerDateView(APIView):
    """Return the current server date so the frontend can verify the Indian FY without trusting the browser clock."""
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        from django.utils import timezone
        now = timezone.now()
        return Response({
            "server_date": now.date().isoformat(),
            "server_datetime": now.isoformat(),
        }, status=status.HTTP_200_OK)


class AdminBusinessLogoUploadView(APIView):
    """
    POST /api/v1/admin/business-setup/profile/logo/upload/
    Accepts multipart/form-data with 'file'. Saves to storage and returns URL.
    """
    permission_classes = [permissions.IsAuthenticated, IsAdmin]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        file = request.FILES.get("file")
        if not file:
            return Response({"detail": "File is required. Send as 'file'."}, status=status.HTTP_400_BAD_REQUEST)

        # Validate by real content signature, not the client Content-Type.
        # SVG is intentionally NOT accepted: it is XML that can carry inline
        # <script>, so a logo upload would otherwise be a stored-XSS vector.
        try:
            validate_upload(
                file,
                allowed_kinds={"jpeg", "png", "webp"},
                max_bytes=5 * 1024 * 1024,
                label="image",
            )
        except UploadValidationError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        from django.core.files.storage import default_storage
        import os
        import uuid

        # validate_upload() has already rewritten file.name to a safe extension.
        ext = os.path.splitext(file.name)[1].lower() or ".img"
        filename = f"business/logos/logo_{uuid.uuid4().hex[:12]}{ext}"

        path = default_storage.save(filename, file)
        url = request.build_absolute_uri(default_storage.url(path))
        
        return Response({"url": url}, status=status.HTTP_201_CREATED)
