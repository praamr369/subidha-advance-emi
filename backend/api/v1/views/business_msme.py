"""MSME / Udyam registration details.

A small, self-contained slice of BusinessProfile rather than a model of its
own: Udyam registration describes the same legal entity the business profile
already describes, and splitting it would create two rows that must agree about
who the business is.

Why it is worth a dedicated endpoint rather than folding into
/admin/business-profile/: the MSME category determines the payment terms a
buyer owes this business under the MSMED Act 2006 s.15, so it is edited, cited
and audited on its own. The settings page that maintains it has called this
path since it was written.
"""
from __future__ import annotations

import re
from datetime import date
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path

from django.db import transaction
from rest_framework import status
from rest_framework.decorators import api_view, parser_classes, permission_classes
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response

from api.v1.permissions import IsAdmin
from business_setup.models import BusinessProfile

EDITABLE_FIELDS = ("udyam_number", "enterprise_type", "enterprise_name", "nic_code")
ENTERPRISE_TYPES = {"MICRO", "SMALL", "MEDIUM", ""}
UDYAM_REGEX = re.compile(r"^UDYAM-[A-Z]{2}-\d{2}-\d{7}$")
CERTIFICATE_ALLOWED_EXTENSIONS = {".pdf", ".jpg", ".jpeg", ".png", ".webp"}
CERTIFICATE_MAX_BYTES = 5 * 1024 * 1024


def _certificate_url(profile: BusinessProfile | None, request=None) -> str | None:
    if profile is None or not profile.udyam_certificate_file:
        return None
    try:
        url = profile.udyam_certificate_file.url
    except ValueError:
        return None
    return request.build_absolute_uri(url) if request is not None else url


def _row(profile: BusinessProfile | None, request=None) -> dict:
    if profile is None:
        return {
            "udyam_number": "",
            "enterprise_type": "",
            "enterprise_name": "",
            "nic_code": "",
            "registered_at": None,
            "valid_until": None,
            "turnover_cr": None,
            "investment_lakh": None,
            "certificate_url": None,
            "is_registered": False,
        }
    return {
        "udyam_number": profile.udyam_number,
        "enterprise_type": profile.enterprise_type,
        "enterprise_name": profile.enterprise_name,
        "nic_code": profile.nic_code,
        "registered_at": profile.udyam_registered_at.isoformat() if profile.udyam_registered_at else None,
        "valid_until": profile.udyam_valid_until.isoformat() if profile.udyam_valid_until else None,
        "turnover_cr": float(profile.msme_turnover_cr) if profile.msme_turnover_cr is not None else None,
        "investment_lakh": float(profile.msme_investment_lakh) if profile.msme_investment_lakh is not None else None,
        "certificate_url": _certificate_url(profile, request=request),
        "is_registered": bool(profile.udyam_number),
    }


def _parse_iso_date(raw, field_label: str) -> tuple[date | None, str | None]:
    if raw is None or str(raw).strip() == "":
        return None, None
    text = str(raw).strip()[:10]
    try:
        return date.fromisoformat(text), None
    except ValueError:
        return None, f"{field_label} must be a valid date (YYYY-MM-DD)."


def _parse_non_negative_decimal(raw, field_label: str) -> tuple[Decimal | None, str | None]:
    if raw is None or str(raw).strip() == "":
        return None, None
    if isinstance(raw, bool):
        return None, f"{field_label} must be a valid number."
    try:
        val = Decimal(str(raw).strip())
    except (InvalidOperation, ValueError, TypeError):
        return None, f"{field_label} must be a valid number."
    if not val.is_finite() or val < Decimal("0"):
        return None, f"{field_label} must be a non-negative number."
    return val.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), None


def _is_truthy(val) -> bool:
    if isinstance(val, bool):
        return val
    return str(val or "").strip().lower() in {"1", "true", "yes", "on"}


@api_view(["GET", "PATCH"])
@permission_classes([IsAdmin])
@parser_classes([JSONParser, MultiPartParser, FormParser])
def business_msme_view(request):
    profile = BusinessProfile.get_current()

    if request.method == "GET":
        return Response(_row(profile, request=request))

    if profile is None:
        return Response(
            {
                "detail": (
                    "No business profile exists yet. Complete the business "
                    "profile before recording an MSME registration — the "
                    "registration describes that same entity."
                )
            },
            status=status.HTTP_400_BAD_REQUEST,
        )

    errors: dict[str, list[str]] = {}
    updates: dict[str, object] = {}

    if "udyam_number" in request.data:
        udyam = str(request.data.get("udyam_number") or "").strip().upper()
        if udyam and not UDYAM_REGEX.match(udyam):
            errors["udyam_number"] = ["Udyam number must follow the format UDYAM-XX-00-0000000."]
        else:
            updates["udyam_number"] = udyam

    if "enterprise_type" in request.data:
        raw_et = request.data.get("enterprise_type")
        normalised = str(raw_et or "").strip().upper()
        if normalised not in ENTERPRISE_TYPES:
            errors["enterprise_type"] = [f"'{raw_et}' is not a valid MSME category (MICRO, SMALL, MEDIUM)."]
        else:
            updates["enterprise_type"] = normalised

    if "enterprise_name" in request.data:
        updates["enterprise_name"] = str(request.data.get("enterprise_name") or "").strip()[:200]

    if "nic_code" in request.data:
        updates["nic_code"] = str(request.data.get("nic_code") or "").strip()[:20]

    eff_registered = profile.udyam_registered_at
    eff_valid_until = profile.udyam_valid_until

    if "registered_at" in request.data:
        parsed_reg, err = _parse_iso_date(request.data.get("registered_at"), "Registered On")
        if err:
            errors["registered_at"] = [err]
        else:
            updates["udyam_registered_at"] = parsed_reg
            eff_registered = parsed_reg

    if "valid_until" in request.data:
        parsed_val, err = _parse_iso_date(request.data.get("valid_until"), "Valid Until")
        if err:
            errors["valid_until"] = [err]
        else:
            updates["udyam_valid_until"] = parsed_val
            eff_valid_until = parsed_val

    if eff_registered and eff_valid_until and eff_valid_until < eff_registered:
        errors["valid_until"] = ["Valid Until date cannot be earlier than Registered On date."]

    if "turnover_cr" in request.data:
        parsed_t, err = _parse_non_negative_decimal(request.data.get("turnover_cr"), "Annual Turnover")
        if err:
            errors["turnover_cr"] = [err]
        else:
            updates["msme_turnover_cr"] = parsed_t

    if "investment_lakh" in request.data:
        parsed_i, err = _parse_non_negative_decimal(request.data.get("investment_lakh"), "Investment")
        if err:
            errors["investment_lakh"] = [err]
        else:
            updates["msme_investment_lakh"] = parsed_i

    uploaded_file = request.FILES.get("udyam_certificate") or request.FILES.get("certificate_file")
    clear_cert = _is_truthy(request.data.get("clear_certificate"))
    if uploaded_file is not None:
        ext = Path(getattr(uploaded_file, "name", "") or "").suffix.lower()
        if ext not in CERTIFICATE_ALLOWED_EXTENSIONS:
            errors["udyam_certificate"] = ["Certificate must be a PDF, JPG, JPEG, PNG, or WEBP file."]
        elif (getattr(uploaded_file, "size", 0) or 0) > CERTIFICATE_MAX_BYTES:
            errors["udyam_certificate"] = ["Certificate file size must be 5 MB or smaller."]
        else:
            updates["udyam_certificate_file"] = uploaded_file
    elif clear_cert:
        updates["udyam_certificate_file"] = None

    if errors:
        return Response(errors, status=status.HTTP_400_BAD_REQUEST)

    if updates:
        with transaction.atomic():
            for field, value in updates.items():
                setattr(profile, field, value)
            profile.save(update_fields=list(updates.keys()))

    return Response(_row(profile, request=request))
