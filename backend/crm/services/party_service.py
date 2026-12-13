from __future__ import annotations

from pathlib import Path
from typing import Iterable
from uuid import uuid4
import base64

from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.files.base import ContentFile
from django.db import transaction
from django.utils import timezone

from accounts.models import PartnerIdentity, User, UserRole
from accounting.models import EmployeeProfile, PartnerProfile, Vendor
from core.upload_security import IMAGE_KINDS, UploadValidationError, validate_upload
from crm.models import PartyKind, PartyLink, PartyLinkRole, PartyMaster, Lead
from subscriptions.models import AuditLog, Customer, PublicLead
from subscriptions.services.audit_service import log_audit


PEOPLE_ROLES = {
    PartyLinkRole.LEAD,
    PartyLinkRole.CUSTOMER,
    PartyLinkRole.PARTNER,
    PartyLinkRole.STAFF,
}


def _normalize_phone(value: str | None) -> str:
    return (value or "").strip()


def _normalize_email(value: str | None) -> str:
    return (value or "").strip().lower()


def _display_name_from_user(user: User) -> str:
    full_name = f"{user.first_name or ''} {user.last_name or ''}".strip()
    return full_name or user.username


def _guess_party_kind(role_type: str) -> str:
    if role_type == PartyLinkRole.VENDOR:
        return PartyKind.ORGANIZATION
    return PartyKind.PERSON


def _source_filter(*, role_type: str, app_label: str, model: str, source_pk: int):
    return {
        "role_type": role_type,
        "source_app_label": app_label,
        "source_model": model,
        "source_pk": source_pk,
    }


def _find_candidate_party(*, role_type: str, phone: str, email: str) -> PartyMaster | None:
    queryset = PartyMaster.objects.all()
    if role_type in PEOPLE_ROLES:
        if phone:
            return queryset.filter(primary_phone=phone).order_by("id").first()
        if email:
            return queryset.filter(primary_email__iexact=email).order_by("id").first()
        return None

    if email:
        return (
            queryset.filter(primary_email__iexact=email, links__role_type=PartyLinkRole.VENDOR)
            .distinct()
            .order_by("id")
            .first()
        )
    return None


def _update_party_snapshot(
    *,
    party: PartyMaster,
    display_name: str,
    party_kind: str,
    phone: str,
    email: str,
    city: str,
    is_active: bool,
):
    update_fields: list[str] = []
    next_display_name = (display_name or "").strip()
    if next_display_name and (not party.display_name or party.display_name != next_display_name):
        party.display_name = next_display_name
        update_fields.append("display_name")
    if party.party_kind != party_kind:
        party.party_kind = party_kind
        update_fields.append("party_kind")
    if phone and party.primary_phone != phone:
        party.primary_phone = phone
        update_fields.append("primary_phone")
    if email and party.primary_email != email:
        party.primary_email = email
        update_fields.append("primary_email")
    if city and party.city != city:
        party.city = city
        update_fields.append("city")
    if party.is_active != is_active:
        party.is_active = is_active
        update_fields.append("is_active")
    if update_fields:
        party.save(update_fields=[*update_fields, "updated_at"])


def _create_party(
    *,
    role_type: str,
    display_name: str,
    phone: str,
    email: str,
    city: str,
    is_active: bool,
    performed_by=None,
) -> PartyMaster:
    party = PartyMaster.objects.create(
        display_name=(display_name or "").strip(),
        party_kind=_guess_party_kind(role_type),
        primary_phone=phone,
        primary_email=email,
        city=(city or "").strip(),
        is_active=is_active,
    )
    log_audit(
        action_type=AuditLog.ActionType.CRM_PARTY_CREATED,
        instance=party,
        performed_by=performed_by,
        metadata={
            "event": "CRM_PARTY_CREATED",
            "role_type": role_type,
            "party_no": party.party_no,
        },
    )
    return party


def _ensure_link(
    *,
    party: PartyMaster,
    role_type: str,
    app_label: str,
    model: str,
    source_pk: int,
    source_reference: str,
    metadata: dict | None,
    performed_by=None,
) -> PartyLink:
    link = PartyLink.objects.filter(**_source_filter(
        role_type=role_type,
        app_label=app_label,
        model=model,
        source_pk=source_pk,
    )).first()
    created = False
    if link is None:
        link = PartyLink.objects.create(
            party=party,
            role_type=role_type,
            source_app_label=app_label,
            source_model=model,
            source_pk=source_pk,
            source_reference=(source_reference or "").strip(),
            is_primary=True,
            metadata=metadata or {},
        )
        created = True
    else:
        update_fields: list[str] = []
        if link.party_id != party.id:
            link.party = party
            update_fields.append("party")
        normalized_reference = (source_reference or "").strip()
        if link.source_reference != normalized_reference:
            link.source_reference = normalized_reference
            update_fields.append("source_reference")
        next_metadata = metadata or {}
        if link.metadata != next_metadata:
            link.metadata = next_metadata
            update_fields.append("metadata")
        if not link.is_primary:
            link.is_primary = True
            update_fields.append("is_primary")
        if update_fields:
            link.save(update_fields=[*update_fields, "updated_at"])

    if created:
        log_audit(
            action_type=AuditLog.ActionType.CRM_PARTY_LINKED,
            instance=link,
            performed_by=performed_by,
            metadata={
                "event": "CRM_PARTY_LINKED",
                "party_id": party.id,
                "role_type": role_type,
                "source_model": model,
                "source_pk": source_pk,
            },
        )
    return link


def _sync_party(
    *,
    role_type: str,
    app_label: str,
    model: str,
    source_pk: int,
    display_name: str,
    phone: str = "",
    email: str = "",
    city: str = "",
    is_active: bool = True,
    source_reference: str = "",
    metadata: dict | None = None,
    profile_photo=None,
    signature=None,
    signature_updated_at=None,
    party: PartyMaster | None = None,
    performed_by=None,
) -> PartyMaster:
    normalized_phone = _normalize_phone(phone)
    normalized_email = _normalize_email(email)
    normalized_city = (city or "").strip()
    with transaction.atomic():
        link = PartyLink.objects.select_related("party").filter(
            **_source_filter(
                role_type=role_type,
                app_label=app_label,
                model=model,
                source_pk=source_pk,
            )
        ).first()
        if link and party is None:
            party = link.party
        if party is None:
            party = _find_candidate_party(
                role_type=role_type,
                phone=normalized_phone,
                email=normalized_email,
            )
        if party is None:
            party = _create_party(
                role_type=role_type,
                display_name=display_name,
                phone=normalized_phone,
                email=normalized_email,
                city=normalized_city,
                is_active=is_active,
                performed_by=performed_by,
            )
        _update_party_snapshot(
            party=party,
            display_name=display_name,
            party_kind=_guess_party_kind(role_type),
            phone=normalized_phone,
            email=normalized_email,
            city=normalized_city,
            is_active=is_active,
        )
        _ensure_link(
            party=party,
            role_type=role_type,
            app_label=app_label,
            model=model,
            source_pk=source_pk,
            source_reference=source_reference,
            metadata=metadata,
            performed_by=performed_by,
        )
        _sync_missing_party_media(
            party=party,
            owner=_resolve_owner_profile_object(
                role_type=role_type,
                source_pk=source_pk,
            ),
            profile_photo=profile_photo,
            signature=signature,
            signature_updated_at=signature_updated_at,
        )
        return party


def sync_party_for_lead(lead: PublicLead, *, party: PartyMaster | None = None, performed_by=None) -> PartyMaster:
    return _sync_party(
        role_type=PartyLinkRole.LEAD,
        app_label=PublicLead._meta.app_label,
        model="PublicLead",
        source_pk=lead.id,
        display_name=lead.name,
        phone=lead.phone,
        email=getattr(lead, "email", ""),
        city=lead.city,
        is_active=lead.status != "CLOSED",
        source_reference=f"LEAD-{lead.id}",
        metadata={
            "status": lead.status,
            "product_id": lead.product_id,
            "source": lead.source,
        },
        party=party,
        performed_by=performed_by,
    )


def sync_party_for_crm_lead(lead: Lead, *, party: PartyMaster | None = None, performed_by=None) -> PartyMaster:
    return _sync_party(
        role_type=PartyLinkRole.LEAD,
        app_label="crm",
        model="Lead",
        source_pk=lead.id,
        display_name=lead.name,
        phone=lead.phone,
        email=getattr(lead, "email", ""),
        city=getattr(lead, "address", ""),
        is_active=lead.stage not in ("LOST", "CONVERTED"),
        source_reference=f"CRM-LEAD-{lead.id}",
        metadata={
            "stage": lead.stage,
            "source": lead.source,
        },
        party=party,
        performed_by=performed_by,
    )


def sync_party_for_customer(customer: Customer, *, party: PartyMaster | None = None, performed_by=None) -> PartyMaster:
    user = getattr(customer, "user", None)
    return _sync_party(
        role_type=PartyLinkRole.CUSTOMER,
        app_label=Customer._meta.app_label,
        model="Customer",
        source_pk=customer.id,
        display_name=customer.name,
        phone=customer.phone,
        email=getattr(user, "email", ""),
        city=customer.city,
        is_active=getattr(user, "is_active", True),
        source_reference=f"CUST-{customer.id}",
        metadata={
            "user_id": customer.user_id,
            "kyc_status": customer.kyc_status,
        },
        profile_photo=getattr(customer, "profile_photo", None),
        signature=getattr(customer, "signature", None),
        signature_updated_at=getattr(customer, "signature_updated_at", None),
        party=party,
        performed_by=performed_by,
    )


def sync_party_for_partner(partner_user: User, *, party: PartyMaster | None = None, performed_by=None) -> PartyMaster:
    partner_profile = ensure_partner_profile(partner_user)
    return _sync_party(
        role_type=PartyLinkRole.PARTNER,
        app_label="accounts",
        model="User",
        source_pk=partner_user.id,
        display_name=_display_name_from_user(partner_user),
        phone=partner_user.phone,
        email=partner_user.email,
        city="",
        is_active=partner_user.is_active,
        source_reference=f"PARTNER-{partner_user.id}",
        metadata={
            "username": partner_user.username,
            "role": partner_user.role,
            "commission_rate": str(partner_user.commission_rate),
            "partner_profile_id": partner_profile.id if partner_profile else None,
        },
        profile_photo=getattr(partner_profile, "profile_photo", None),
        signature=getattr(partner_profile, "signature", None),
        signature_updated_at=getattr(partner_profile, "signature_updated_at", None),
        party=party,
        performed_by=performed_by,
    )


def sync_party_for_vendor(vendor: Vendor, *, party: PartyMaster | None = None, performed_by=None) -> PartyMaster:
    return _sync_party(
        role_type=PartyLinkRole.VENDOR,
        app_label="accounting",
        model="Vendor",
        source_pk=vendor.id,
        display_name=vendor.name,
        phone=vendor.phone,
        email=vendor.email,
        is_active=vendor.is_active,
        source_reference=f"VENDOR-{vendor.id}",
        metadata={
            "gstin": vendor.gstin,
            "state_code": vendor.state_code,
            "state_name": vendor.state_name,
        },
        profile_photo=getattr(vendor, "profile_photo", None),
        signature=getattr(vendor, "signature", None),
        signature_updated_at=getattr(vendor, "signature_updated_at", None),
        party=party,
        performed_by=performed_by,
    )


def sync_party_for_employee(employee: EmployeeProfile, *, party: PartyMaster | None = None, performed_by=None) -> PartyMaster:
    return _sync_party(
        role_type=PartyLinkRole.STAFF,
        app_label="accounting",
        model="EmployeeProfile",
        source_pk=employee.id,
        display_name=employee.name,
        phone=employee.phone,
        is_active=employee.is_active,
        source_reference=employee.employee_code,
        metadata={
            "employee_code": employee.employee_code,
            "designation": employee.designation,
            "department": employee.department,
        },
        profile_photo=getattr(employee, "profile_photo", None),
        signature=getattr(employee, "signature", None),
        signature_updated_at=getattr(employee, "signature_updated_at", None),
        party=party,
        performed_by=performed_by,
    )


def find_party_for_source(*, role_type: str, source_model: str, source_pk: int) -> PartyMaster | None:
    link = PartyLink.objects.select_related("party").filter(
        role_type=role_type,
        source_model=source_model,
        source_pk=source_pk,
    ).first()
    return link.party if link else None


def sync_all_party_master(*, performed_by=None) -> dict[str, int]:
    summary = {
        "leads": 0,
        "customers": 0,
        "partners": 0,
        "vendors": 0,
        "staff": 0,
    }
    for lead in PublicLead.objects.select_related("product").all():
        sync_party_for_lead(lead, performed_by=performed_by)
        summary["leads"] += 1
    for crm_lead in Lead.objects.all():
        sync_party_for_crm_lead(crm_lead, performed_by=performed_by)
        summary["leads"] += 1
    for customer in Customer.objects.select_related("user").all():
        sync_party_for_customer(customer, performed_by=performed_by)
        summary["customers"] += 1
    for partner in User.objects.filter(role=UserRole.PARTNER):
        sync_party_for_partner(partner, performed_by=performed_by)
        summary["partners"] += 1
    for vendor in Vendor.objects.all():
        sync_party_for_vendor(vendor, performed_by=performed_by)
        summary["vendors"] += 1
    for employee in EmployeeProfile.objects.all():
        sync_party_for_employee(employee, performed_by=performed_by)
        summary["staff"] += 1
    return summary


def seed_missing_party_links(*, performed_by=None) -> dict[str, int]:
    summary = {
        "leads": 0,
        "customers": 0,
        "partners": 0,
        "vendors": 0,
        "staff": 0,
    }

    existing_lead_ids = set(
        PartyLink.objects.filter(
            role_type=PartyLinkRole.LEAD,
            source_model="PublicLead",
        ).values_list("source_pk", flat=True)
    )
    for lead in PublicLead.objects.select_related("product").exclude(id__in=existing_lead_ids):
        sync_party_for_lead(lead, performed_by=performed_by)
        summary["leads"] += 1

    existing_crm_lead_ids = set(
        PartyLink.objects.filter(
            role_type=PartyLinkRole.LEAD,
            source_model="Lead",
            source_app_label="crm",
        ).values_list("source_pk", flat=True)
    )
    for crm_lead in Lead.objects.exclude(id__in=existing_crm_lead_ids):
        sync_party_for_crm_lead(crm_lead, performed_by=performed_by)
        summary["leads"] += 1

    _link_orphaned_outstandings(performed_by=performed_by)

    existing_customer_ids = set(
        PartyLink.objects.filter(
            role_type=PartyLinkRole.CUSTOMER,
            source_model="Customer",
        ).values_list("source_pk", flat=True)
    )
    for customer in Customer.objects.select_related("user").exclude(id__in=existing_customer_ids):
        sync_party_for_customer(customer, performed_by=performed_by)
        summary["customers"] += 1

    existing_partner_ids = set(
        PartyLink.objects.filter(
            role_type=PartyLinkRole.PARTNER,
            source_model="User",
        ).values_list("source_pk", flat=True)
    )
    for partner in User.objects.filter(role=UserRole.PARTNER).exclude(id__in=existing_partner_ids):
        sync_party_for_partner(partner, performed_by=performed_by)
        summary["partners"] += 1

    existing_vendor_ids = set(
        PartyLink.objects.filter(
            role_type=PartyLinkRole.VENDOR,
            source_model="Vendor",
        ).values_list("source_pk", flat=True)
    )
    for vendor in Vendor.objects.exclude(id__in=existing_vendor_ids):
        sync_party_for_vendor(vendor, performed_by=performed_by)
        summary["vendors"] += 1

    existing_employee_ids = set(
        PartyLink.objects.filter(
            role_type=PartyLinkRole.STAFF,
            source_model="EmployeeProfile",
        ).values_list("source_pk", flat=True)
    )
    for employee in EmployeeProfile.objects.exclude(id__in=existing_employee_ids):
        sync_party_for_employee(employee, performed_by=performed_by)
        summary["staff"] += 1

    return summary


def _link_orphaned_outstandings(*, performed_by=None) -> int:
    """Auto-create Customer + Party for outstandings that have a phone but no customer link."""
    from accounting.models import CustomerOpeningOutstanding
    from customers.services.customer_service import find_or_create_customer, normalize_phone
    from subscriptions.models import CustomerSource

    linked = 0
    orphans = CustomerOpeningOutstanding.objects.filter(
        customer__isnull=True,
    ).exclude(phone="")
    for outstanding in orphans:
        phone = normalize_phone(outstanding.phone)
        if not phone:
            continue
        customer, _ = find_or_create_customer(
            name=outstanding.customer_name,
            phone=phone,
            source=CustomerSource.IMPORT,
            created_by=performed_by,
        )
        outstanding.customer = customer
        outstanding.save(update_fields=["customer", "updated_at"])
        sync_party_for_customer(customer, performed_by=performed_by)
        linked += 1
    return linked


def summarize_role_types(links: Iterable[PartyLink]) -> list[str]:
    return sorted({link.role_type for link in links})


def build_media_url(file_field, request=None) -> str | None:
    if not file_field:
        return None
    try:
        url = file_field.url
    except Exception:
        return None
    if request is not None:
        try:
            return request.build_absolute_uri(url)
        except Exception:
            return url
    return url


def ensure_partner_profile(partner_user: User) -> PartnerProfile | None:
    """Resolve or lazily provision the PartnerProfile row for a PARTNER user."""
    if partner_user is None or getattr(partner_user, "role", None) != UserRole.PARTNER:
        return None
    identity = (
        PartnerIdentity.objects.select_related("partner")
        .filter(user=partner_user)
        .first()
    )
    if identity and identity.partner:
        return identity.partner

    with transaction.atomic():
        identity = (
            PartnerIdentity.objects.select_related("partner")
            .filter(user=partner_user)
            .first()
        )
        if identity and identity.partner:
            return identity.partner
        profile = PartnerProfile.objects.create(
            name=_display_name_from_user(partner_user),
            partner_code=(partner_user.username or "").strip(),
            phone=(getattr(partner_user, "phone", "") or "").strip(),
            email=(getattr(partner_user, "email", "") or "").strip(),
            is_active=bool(partner_user.is_active),
        )
        PartnerIdentity.objects.create(
            user=partner_user,
            partner=profile,
            login_enabled=bool(partner_user.is_active),
        )
        return profile


def _read_field_bytes(file_field) -> tuple[bytes, str] | None:
    if not file_field or not getattr(file_field, "name", ""):
        return None
    try:
        with file_field.open("rb") as fh:
            raw = fh.read()
    except Exception:
        return None
    if not raw:
        return None
    name = Path(file_field.name).name or "media.png"
    return raw, name


def _copy_field_bytes_to(target_obj, field_name: str, source_field) -> bool:
    loaded = _read_field_bytes(source_field)
    if loaded is None:
        return False
    raw, name = loaded
    getattr(target_obj, field_name).save(name, ContentFile(raw), save=False)
    return True


def _resolve_owner_profile_object(*, role_type: str, source_pk: int):
    if role_type == PartyLinkRole.CUSTOMER:
        return Customer.objects.filter(id=source_pk).first()
    if role_type == PartyLinkRole.PARTNER:
        pu = User.objects.filter(id=source_pk, role=UserRole.PARTNER).first()
        return ensure_partner_profile(pu) if pu else None
    if role_type == PartyLinkRole.VENDOR:
        return Vendor.objects.filter(id=source_pk).first()
    if role_type == PartyLinkRole.STAFF:
        return EmployeeProfile.objects.filter(id=source_pk).first()
    return None


def _sync_missing_party_media(
    *,
    party: PartyMaster,
    owner=None,
    profile_photo=None,
    signature=None,
    signature_updated_at=None,
) -> None:
    update_fields: list[str] = []
    if profile_photo and not party.profile_photo:
        if _copy_field_bytes_to(party, "profile_photo", profile_photo):
            update_fields.append("profile_photo")
    if signature and not party.signature:
        if _copy_field_bytes_to(party, "signature", signature):
            update_fields.append("signature")
            party.signature_updated_at = signature_updated_at or timezone.now()
            update_fields.append("signature_updated_at")
    if update_fields:
        party.save(update_fields=[*update_fields, "updated_at"])

    if owner is not None:
        owner_updates: list[str] = []
        if party.profile_photo and not getattr(owner, "profile_photo", None):
            if _copy_field_bytes_to(owner, "profile_photo", party.profile_photo):
                owner_updates.append("profile_photo")
        if party.signature and not getattr(owner, "signature", None):
            if _copy_field_bytes_to(owner, "signature", party.signature):
                owner.signature_updated_at = party.signature_updated_at or timezone.now()
                owner_updates.extend(["signature", "signature_updated_at"])
        if owner_updates:
            if hasattr(owner, "updated_at") and "updated_at" not in owner_updates:
                owner_updates.append("updated_at")
            owner.save(update_fields=owner_updates)


def decode_validated_image(
    *,
    file=None,
    signature_data: str | None = None,
    field_label: str = "Image",
    default_prefix: str = "media",
):
    """Validate an uploaded image or base64 data URI via magic-byte inspection."""
    candidate = file
    if candidate is None and signature_data:
        raw_uri = str(signature_data).strip()
        encoded = raw_uri.split("base64,", 1)[1] if "base64," in raw_uri else raw_uri
        try:
            raw_bytes = base64.b64decode(encoded, validate=True)
        except Exception as exc:
            raise DjangoValidationError(f"Invalid {field_label.lower()} base64 payload.") from exc
        if not raw_bytes:
            raise DjangoValidationError(f"{field_label} payload is empty.")
        candidate = ContentFile(raw_bytes, name=f"{default_prefix}-{uuid4().hex[:8]}.png")

    if candidate is None:
        return None

    try:
        validate_upload(candidate, allowed_kinds=IMAGE_KINDS, label=field_label)
    except UploadValidationError as exc:
        raise DjangoValidationError(str(exc)) from exc
    return candidate


def _resolve_linked_role_objects(party: PartyMaster) -> list[object]:
    links = list(party.links.all())
    owners: list[object] = []
    customer_ids = [lnk.source_pk for lnk in links if lnk.role_type == PartyLinkRole.CUSTOMER]
    partner_ids = [lnk.source_pk for lnk in links if lnk.role_type == PartyLinkRole.PARTNER]
    vendor_ids = [lnk.source_pk for lnk in links if lnk.role_type == PartyLinkRole.VENDOR]
    staff_ids = [lnk.source_pk for lnk in links if lnk.role_type == PartyLinkRole.STAFF]
    if customer_ids:
        owners.extend(Customer.objects.filter(id__in=customer_ids))
    if partner_ids:
        for pu in User.objects.filter(id__in=partner_ids, role=UserRole.PARTNER):
            profile = ensure_partner_profile(pu)
            if profile:
                owners.append(profile)
    if vendor_ids:
        owners.extend(Vendor.objects.filter(id__in=vendor_ids))
    if staff_ids:
        owners.extend(EmployeeProfile.objects.filter(id__in=staff_ids))
    return owners


def _sync_role_to_party(owner, *, update_photo: bool, update_signature: bool, performed_by=None) -> PartyMaster | None:
    party = None
    if isinstance(owner, Customer):
        party = sync_party_for_customer(owner, performed_by=performed_by)
    elif isinstance(owner, User) and owner.role == UserRole.PARTNER:
        party = sync_party_for_partner(owner, performed_by=performed_by)
    elif isinstance(owner, PartnerProfile):
        identity = getattr(owner, "partner_identity", None)
        if identity is None:
            identity = PartnerIdentity.objects.select_related("user").filter(partner=owner).first()
        if identity and identity.user:
            party = sync_party_for_partner(identity.user, performed_by=performed_by)
    elif isinstance(owner, Vendor):
        party = sync_party_for_vendor(owner, performed_by=performed_by)
    elif isinstance(owner, EmployeeProfile):
        party = sync_party_for_employee(owner, performed_by=performed_by)

    if party is None:
        return None

    party_updates: list[str] = []
    if update_photo and getattr(owner, "profile_photo", None):
        if _copy_field_bytes_to(party, "profile_photo", owner.profile_photo):
            party_updates.append("profile_photo")
    if update_signature and getattr(owner, "signature", None):
        if _copy_field_bytes_to(party, "signature", owner.signature):
            party.signature_updated_at = getattr(owner, "signature_updated_at", None) or timezone.now()
            party_updates.extend(["signature", "signature_updated_at"])
    if party_updates:
        party.save(update_fields=[*party_updates, "updated_at"])

    # Propagate updated media from the source role to every sibling role on the same Party.
    for sibling in _resolve_linked_role_objects(party):
        if sibling.__class__ is owner.__class__ and sibling.pk == owner.pk:
            continue
        sibling_updates: list[str] = []
        if update_photo and getattr(party, "profile_photo", None):
            if _copy_field_bytes_to(sibling, "profile_photo", party.profile_photo):
                sibling_updates.append("profile_photo")
        if update_signature and getattr(party, "signature", None):
            if _copy_field_bytes_to(sibling, "signature", party.signature):
                sibling.signature_updated_at = party.signature_updated_at or timezone.now()
                sibling_updates.extend(["signature", "signature_updated_at"])
        if sibling_updates:
            if hasattr(sibling, "updated_at") and "updated_at" not in sibling_updates:
                sibling_updates.append("updated_at")
            sibling.save(update_fields=sibling_updates)
    return party


@transaction.atomic
def save_party_media(
    target,
    *,
    photo_file=None,
    signature_file=None,
    signature_data: str | None = None,
    performed_by=None,
    propagate: bool = True,
) -> dict:
    """Validate and save profile_photo and/or signature onto a role profile and PartyMaster."""
    validated_photo = (
        decode_validated_image(file=photo_file, field_label="Profile photo", default_prefix="photo")
        if photo_file is not None
        else None
    )
    validated_sig = (
        decode_validated_image(
            file=signature_file,
            signature_data=signature_data,
            field_label="Signature",
            default_prefix="signature",
        )
        if (signature_file is not None or (signature_data and str(signature_data).strip()))
        else None
    )

    if validated_photo is None and validated_sig is None:
        raise DjangoValidationError("Provide a profile photo or signature image.")

    resolved_target = target
    if isinstance(target, User) and target.role == UserRole.PARTNER:
        resolved_target = ensure_partner_profile(target)

    update_fields: list[str] = []
    now = timezone.now()
    if validated_photo is not None:
        if hasattr(validated_photo, "seek"):
            validated_photo.seek(0)
        raw_photo_bytes = validated_photo.read()
        photo_name = Path(getattr(validated_photo, "name", "") or "photo.jpg").name
        resolved_target.profile_photo.save(photo_name, ContentFile(raw_photo_bytes), save=False)
        update_fields.append("profile_photo")

    if validated_sig is not None:
        if hasattr(validated_sig, "seek"):
            validated_sig.seek(0)
        raw_sig_bytes = validated_sig.read()
        sig_name = Path(getattr(validated_sig, "name", "") or "signature.png").name
        resolved_target.signature.save(sig_name, ContentFile(raw_sig_bytes), save=False)
        resolved_target.signature_updated_at = now
        update_fields.extend(["signature", "signature_updated_at"])

    if update_fields:
        if hasattr(resolved_target, "updated_at") and "updated_at" not in update_fields:
            update_fields.append("updated_at")
        resolved_target.save(update_fields=update_fields)

    party = None
    if isinstance(resolved_target, PartyMaster):
        party = resolved_target
        if propagate:
            for linked_owner in _resolve_linked_role_objects(resolved_target):
                owner_updates: list[str] = []
                if validated_photo is not None and _copy_field_bytes_to(
                    linked_owner, "profile_photo", resolved_target.profile_photo
                ):
                    owner_updates.append("profile_photo")
                if validated_sig is not None and _copy_field_bytes_to(
                    linked_owner, "signature", resolved_target.signature
                ):
                    linked_owner.signature_updated_at = resolved_target.signature_updated_at
                    owner_updates.extend(["signature", "signature_updated_at"])
                if owner_updates:
                    linked_owner.save(update_fields=owner_updates)
    else:
        party = _sync_role_to_party(
            resolved_target,
            update_photo=validated_photo is not None,
            update_signature=validated_sig is not None,
            performed_by=performed_by,
        )

    if validated_photo is not None:
        log_audit(
            action_type=AuditLog.ActionType.CUSTOMER_PHOTO_UPDATED,
            instance=resolved_target,
            performed_by=performed_by,
            metadata={
                "event": "PARTY_PHOTO_UPDATED",
                "target_model": resolved_target.__class__.__name__,
                "target_id": resolved_target.pk,
                "party_id": getattr(party, "pk", None),
            },
        )
    if validated_sig is not None:
        log_audit(
            action_type=AuditLog.ActionType.USER_UPDATED,
            instance=resolved_target,
            performed_by=performed_by,
            metadata={
                "event": "PARTY_SIGNATURE_UPDATED",
                "target_model": resolved_target.__class__.__name__,
                "target_id": resolved_target.pk,
                "party_id": getattr(party, "pk", None),
                "signature_updated_at": now.isoformat(),
            },
        )

    return {
        "target": resolved_target,
        "party": party,
        "updated_photo": validated_photo is not None,
        "updated_signature": validated_sig is not None,
    }


def _find_party_for_owner(owner) -> PartyMaster | None:
    if owner is None or not getattr(owner, "pk", None):
        return None
    if isinstance(owner, Customer):
        return find_party_for_source(
            role_type=PartyLinkRole.CUSTOMER, source_model="Customer", source_pk=owner.pk
        )
    if isinstance(owner, User) and owner.role == UserRole.PARTNER:
        return find_party_for_source(
            role_type=PartyLinkRole.PARTNER, source_model="User", source_pk=owner.pk
        )
    if isinstance(owner, PartnerProfile):
        identity = getattr(owner, "partner_identity", None) or (
            PartnerIdentity.objects.select_related("user").filter(partner=owner).first()
        )
        if identity and identity.user_id:
            return find_party_for_source(
                role_type=PartyLinkRole.PARTNER, source_model="User", source_pk=identity.user_id
            )
        return None
    if isinstance(owner, Vendor):
        return find_party_for_source(
            role_type=PartyLinkRole.VENDOR, source_model="Vendor", source_pk=owner.pk
        )
    if isinstance(owner, EmployeeProfile):
        return find_party_for_source(
            role_type=PartyLinkRole.STAFF, source_model="EmployeeProfile", source_pk=owner.pk
        )
    return None


def serialize_party_media(target, request=None) -> dict:
    resolved = target
    if isinstance(target, User) and target.role == UserRole.PARTNER:
        resolved = ensure_partner_profile(target)

    photo_field = getattr(resolved, "profile_photo", None)
    sig_field = getattr(resolved, "signature", None)
    sig_updated_at = getattr(resolved, "signature_updated_at", None)

    # Single-identity fallback across PartyMaster <-> linked role profiles
    if (not photo_field or not sig_field) and isinstance(resolved, PartyMaster):
        for owner in _resolve_linked_role_objects(resolved):
            if not photo_field and getattr(owner, "profile_photo", None):
                photo_field = owner.profile_photo
            if not sig_field and getattr(owner, "signature", None):
                sig_field = owner.signature
                sig_updated_at = getattr(owner, "signature_updated_at", None) or sig_updated_at
            if photo_field and sig_field:
                break
    elif (not photo_field or not sig_field) and resolved is not None and not isinstance(resolved, PartyMaster):
        party = _find_party_for_owner(resolved)
        if party is not None:
            if not photo_field and getattr(party, "profile_photo", None):
                photo_field = party.profile_photo
            if not sig_field and getattr(party, "signature", None):
                sig_field = party.signature
                sig_updated_at = getattr(party, "signature_updated_at", None) or sig_updated_at

    return {
        "profile_photo_url": build_media_url(photo_field, request),
        "signature_url": build_media_url(sig_field, request),
        "signature_updated_at": (
            sig_updated_at.isoformat() if sig_updated_at else None
        ),
    }


def save_party_media_from_request(
    request,
    target,
    *,
    require_photo: bool = False,
    require_signature: bool = False,
    performed_by=None,
) -> dict:
    photo_file = (
        request.FILES.get("photo")
        or request.FILES.get("profile_photo")
        or (request.FILES.get("file") if require_photo and not require_signature else None)
    )
    sig_file = (
        request.FILES.get("signature")
        or (request.FILES.get("file") if require_signature and not require_photo else None)
    )
    sig_data = request.data.get("signature_data") if hasattr(request, "data") else None
    has_sig = sig_file is not None or bool(sig_data and str(sig_data).strip())

    if require_photo and photo_file is None:
        raise DjangoValidationError("Photo file is required.")
    if require_signature and not has_sig:
        raise DjangoValidationError("Signature file or base64 signature_data is required.")
    if photo_file is None and not has_sig:
        raise DjangoValidationError("Provide a profile photo or signature.")

    result = save_party_media(
        target,
        photo_file=photo_file,
        signature_file=sig_file,
        signature_data=sig_data,
        performed_by=performed_by or getattr(request, "user", None),
    )
    resolved = result["target"]
    party = result["party"]
    media = serialize_party_media(resolved, request)
    return {
        **media,
        "photo_url": media["profile_photo_url"],
        "party_id": getattr(party, "id", None),
        "party_no": getattr(party, "party_no", None),
        "updated_photo": result["updated_photo"],
        "updated_signature": result["updated_signature"],
    }


def sync_kyc_photo_to_customer_profile(
    *,
    customer: Customer,
    kyc_doc,
    performed_by=None,
    overwrite: bool = True,
) -> bool:
    """Promote an approved/admin-uploaded customer KYC photo to Customer.profile_photo + PartyMaster."""
    if customer is None or kyc_doc is None or not getattr(kyc_doc, "file", None):
        return False
    category = (getattr(kyc_doc, "category", "") or "").strip().upper()
    doc_type = (getattr(kyc_doc, "document_type", "") or "").strip().upper()
    notes = (getattr(kyc_doc, "notes", "") or "").strip().lower()
    is_photo_doc = (
        category == "CUSTOMER_PHOTO"
        or ("photo" in doc_type.lower())
        or ("passport photo" in notes)
    )
    if not is_photo_doc:
        return False
    if not overwrite and getattr(customer, "profile_photo", None):
        return False
    loaded = _read_field_bytes(kyc_doc.file)
    if loaded is None:
        return False
    raw, name = loaded
    candidate = ContentFile(raw, name=name)
    try:
        validate_upload(candidate, allowed_kinds=IMAGE_KINDS, label="Customer photo")
    except UploadValidationError:
        return False
    candidate.seek(0)
    save_party_media(customer, photo_file=candidate, performed_by=performed_by)
    return True


def sync_subscription_media_to_customer(*, subscription, doc, performed_by=None) -> bool:
    """Persist contract-time/signing-link CUSTOMER_PHOTO or CUSTOMER_SIGNATURE onto Customer & Party profile."""
    customer = getattr(subscription, "customer", None)
    if customer is None or doc is None or not getattr(doc, "file", None):
        return False
    doc_type = (getattr(doc, "document_type", "") or "").strip().upper()
    if doc_type not in {"CUSTOMER_PHOTO", "CUSTOMER_SIGNATURE"}:
        return False
    loaded = _read_field_bytes(doc.file)
    if loaded is None:
        return False
    raw, name = loaded
    candidate = ContentFile(raw, name=name)
    try:
        validate_upload(candidate, allowed_kinds=IMAGE_KINDS, label=doc_type.replace("_", " ").title())
    except UploadValidationError:
        return False
    candidate.seek(0)
    if doc_type == "CUSTOMER_PHOTO":
        save_party_media(customer, photo_file=candidate, performed_by=performed_by)
        return True
    save_party_media(customer, signature_file=candidate, performed_by=performed_by)
    return True
