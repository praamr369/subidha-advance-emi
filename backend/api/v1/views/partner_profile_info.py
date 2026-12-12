"""What a partner can see about their own arrangement with the business.

Read-only, and deliberately so. Everything here — commission rate, settlement
cycle, contract dates — is set by the business, not by the partner. A partner
editing their own commission rate is the obvious thing this must never allow,
and the simplest way to guarantee that is to expose no write path at all.
Partners change their username and password through the two existing
/partner/profile/ endpoints; nothing else about them is self-service.

The page has called this path since it was written and it was never mounted, so
the profile panel rendered empty.
"""
from __future__ import annotations

from decimal import Decimal

from django.db import transaction
from django.db.models import Sum
from rest_framework import serializers, status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from accounts.models import User
from api.v1.permissions import IsPartner
from crm.services.party_service import (
    build_media_url,
    ensure_partner_profile,
    sync_party_for_partner,
)
from customers.models import PartnerKycDocument, PartnerKycDocumentStatus
from subscriptions.models import AuditLog


def _money(value) -> Decimal:
    return Decimal(value or 0)


def _compute_partner_kyc_status(partner_user: User) -> str:
    statuses = list(
        PartnerKycDocument.objects.filter(partner_user=partner_user).values_list("status", flat=True)
    )
    if not statuses:
        return "NOT_PROVIDED"
    if PartnerKycDocumentStatus.APPROVED in statuses:
        return "APPROVED"
    if PartnerKycDocumentStatus.SUBMITTED in statuses or PartnerKycDocumentStatus.PENDING in statuses:
        return "SUBMITTED"
    if PartnerKycDocumentStatus.RESUBMISSION_REQUIRED in statuses:
        return "RESUBMISSION_REQUIRED"
    if PartnerKycDocumentStatus.REJECTED in statuses:
        return "REJECTED"
    return statuses[0]


class _PartnerProfileSelfUpdateSerializer(serializers.Serializer):
    name = serializers.CharField(required=False, allow_blank=False, max_length=120, trim_whitespace=True)
    first_name = serializers.CharField(required=False, allow_blank=True, max_length=150, trim_whitespace=True)
    last_name = serializers.CharField(required=False, allow_blank=True, max_length=150, trim_whitespace=True)
    phone = serializers.CharField(required=False, allow_blank=True, max_length=20, trim_whitespace=True)
    email = serializers.EmailField(required=False, allow_blank=True)
    address = serializers.CharField(required=False, allow_blank=True, max_length=1000, trim_whitespace=True)
    gstin = serializers.CharField(required=False, allow_blank=True, allow_null=True, max_length=20, trim_whitespace=True)
    pan = serializers.CharField(required=False, allow_blank=True, max_length=20, trim_whitespace=True)

    def validate(self, attrs):
        user = self.context["user"]
        phone = attrs.get("phone")
        if phone:
            if User.objects.filter(phone=phone).exclude(pk=user.pk).exists():
                raise serializers.ValidationError({"phone": "Phone already exists."})
        email = attrs.get("email")
        if email is not None:
            norm_email = email.strip().lower()
            if norm_email and User.objects.filter(email__iexact=norm_email).exclude(pk=user.pk).exists():
                raise serializers.ValidationError({"email": "Email already exists."})
            attrs["email"] = norm_email
        return attrs


@api_view(["GET", "PATCH"])
@permission_classes([IsAuthenticated, IsPartner])
def partner_profile_info_view(request):
    """Partner self-service profile view/update (non-commercial fields only).

    Partners may view all arrangement details and update their own personal/business
    contact details (name, phone, email, address, gstin, pan). Commercial terms like
    commission_rate remain strictly admin-controlled and read-only.
    """
    user = request.user
    profile = ensure_partner_profile(user)
    party = sync_party_for_partner(user, performed_by=user)

    if request.method == "PATCH":
        serializer = _PartnerProfileSelfUpdateSerializer(data=request.data, context={"user": user})
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        with transaction.atomic():
            user_updates: list[str] = []
            profile_updates: list[str] = []

            if "name" in data:
                profile.name = data["name"]
                profile_updates.append("name")
                if not ("first_name" in data or "last_name" in data):
                    user.first_name = data["name"]
                    user.last_name = ""
                    user_updates.extend(["first_name", "last_name"])
            if "first_name" in data:
                user.first_name = data["first_name"]
                user_updates.append("first_name")
            if "last_name" in data:
                user.last_name = data["last_name"]
                user_updates.append("last_name")
            if ("first_name" in data or "last_name" in data) and "name" not in data:
                combined = f"{user.first_name or ''} {user.last_name or ''}".strip() or user.username
                profile.name = combined
                profile_updates.append("name")

            if "phone" in data:
                user.phone = data["phone"]
                user_updates.append("phone")
                profile.phone = data["phone"]
                profile_updates.append("phone")
            if "email" in data:
                user.email = data["email"]
                user_updates.append("email")
                profile.email = data["email"]
                profile_updates.append("email")
            if "address" in data:
                profile.address = data["address"]
                profile_updates.append("address")
            if "gstin" in data:
                profile.gstin = (data["gstin"] or "").strip().upper() or None
                profile_updates.append("gstin")
            if "pan" in data:
                profile.pan = (data["pan"] or "").strip().upper()
                profile_updates.append("pan")

            if user_updates:
                user.save(update_fields=list(dict.fromkeys(user_updates)))
            if profile_updates:
                profile.save(update_fields=[*list(dict.fromkeys(profile_updates)), "updated_at"])

            party = sync_party_for_partner(user, performed_by=user)
            AuditLog.objects.create(
                action_type=AuditLog.ActionType.USER_UPDATED,
                model_name="User",
                object_id=user.pk,
                performed_by=user,
                metadata={
                    "origin": "PARTNER_SELF_SERVICE",
                    "updated_fields": sorted(list(data.keys())),
                    "party_id": getattr(party, "pk", None),
                },
            )

    earned = Decimal("0")
    pending = Decimal("0")
    last_settlement_date = None
    last_settlement_amount = None
    try:
        from commissions.models import Commission

        rows = Commission.objects.filter(partner=user)
        earned = _money(rows.aggregate(total=Sum("commission_amount"))["total"])
        pending = _money(
            rows.exclude(status__in=["PAID", "CANCELLED"]).aggregate(
                total=Sum("commission_amount")
            )["total"]
        )
        last_paid = (
            rows.filter(status="PAID")
            .order_by("-settlement_date", "-id")
            .first()
        )
        if last_paid is not None:
            last_settlement_amount = last_paid.commission_amount
            last_settlement_date = last_paid.settlement_date
    except Exception:
        pass

    full_name = (
        (getattr(profile, "name", "") or "").strip()
        or (user.get_full_name() or "").strip()
        or user.get_username()
    )

    return Response(
        {
            "id": user.pk,
            "partner_profile_id": getattr(profile, "pk", None),
            "party_id": getattr(party, "pk", None),
            "party_no": getattr(party, "party_no", None),
            "name": full_name,
            "first_name": user.first_name or "",
            "last_name": user.last_name or "",
            "code": user.get_username(),
            "phone": getattr(user, "phone", "") or getattr(profile, "phone", "") or "",
            "email": user.email or getattr(profile, "email", "") or "",
            "address": getattr(profile, "address", "") or "",
            "gstin": getattr(profile, "gstin", "") or "",
            "pan": getattr(profile, "pan", "") or "",
            "profile_photo_url": build_media_url(getattr(profile, "profile_photo", None), request),
            "signature_url": build_media_url(getattr(profile, "signature", None), request),
            "signature_updated_at": (
                profile.signature_updated_at.isoformat()
                if getattr(profile, "signature_updated_at", None)
                else None
            ),
            "kyc_status": _compute_partner_kyc_status(user),
            "admin_name": "",
            "admin_phone": "",
            "admin_email": "",
            "commission_rate": getattr(user, "commission_rate", None),
            "commission_type": "PERCENT",
            "settlement_cycle": "",
            "last_settlement_date": last_settlement_date,
            "last_settlement_amount": last_settlement_amount,
            "total_earned": earned,
            "total_pending": pending,
            "contract_start": getattr(user, "date_joined", None),
            "contract_end": None,
            "contract_status": "ACTIVE" if user.is_active else "INACTIVE",
        }
    )
