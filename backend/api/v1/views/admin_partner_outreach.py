"""
Partner Outreach Leads Admin API.

Additive CRM endpoints for recruiting local shopkeepers, influencers, and
freelancers as SFEMI referral partners.
Supports:
- List/search/filter with server-side KPI counts
- Create & PATCH updates (call logging, status changes, notes, follow-up)
- Safe CSV bulk import (compatible with Asansol Partner Network workbook exports)
- Optional official Google Places API (New) Text Search import when
  settings.GOOGLE_PLACES_API_KEY is configured (never scrapes Google Maps).
"""
from __future__ import annotations

import csv
import io
import re
import urllib.parse

import requests
from django.conf import settings
from django.db import transaction
from django.db.models import Count, Q
from django.utils import timezone
from rest_framework import status
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from api.v1.permissions import IsAdmin
from crm.models import (
    PartnerOutreachFit,
    PartnerOutreachLead,
    PartnerOutreachPriority,
    PartnerOutreachSource,
    PartnerOutreachStatus,
)


def _maps_search_url(name: str, zone: str = "", address: str = "") -> str:
    q = " ".join(part for part in [name, zone or address, "Asansol"] if part).strip()
    return f"https://www.google.com/maps/search/{urllib.parse.quote(q)}"


def _normalize_phone_10(raw: str) -> str:
    txt = (raw or "").strip()
    if not txt or txt.lower().startswith("verify"):
        return ""
    digits = re.sub(r"\D", "", txt)
    if len(digits) >= 10:
        return digits[-10:]
    return ""


def _normalize_name_key(raw: str) -> str:
    txt = (raw or "").strip().lower()
    txt = re.sub(r"[^a-z0-9\s]+", " ", txt)
    return re.sub(r"\s+", " ", txt).strip()


def _normalize_zone_key(raw: str) -> str:
    return _normalize_name_key(raw)


def _match_existing_lead(
    place_id: str | None,
    phone10: str,
    name_key: str,
    zone_key: str,
    by_place_id: dict[str, PartnerOutreachLead],
    by_phone10: dict[str, PartnerOutreachLead],
    by_name: dict[str, list[PartnerOutreachLead]],
) -> PartnerOutreachLead | None:
    """
    3-tier cross-source duplicate matching (Google Places API <-> CSV <-> manual):
      1. Exact Google Place ID
      2. Last-10-digit normalized phone number
      3. Normalized business name + matching zone (or either zone blank/substring)
    """
    if place_id and place_id in by_place_id:
        return by_place_id[place_id]
    if phone10 and phone10 in by_phone10:
        return by_phone10[phone10]
    if name_key and name_key in by_name:
        for cand in by_name[name_key]:
            cand_zone = _normalize_zone_key(cand.zone)
            if not zone_key or not cand_zone or zone_key == cand_zone or zone_key in cand_zone or cand_zone in zone_key:
                return cand
    return None


def _backfill_blank_fields(existing: PartnerOutreachLead, incoming: dict) -> bool:
    """
    Non-destructive enrichment: fills ONLY empty fields on an existing matched lead.
    Never overwrites populated phone numbers, notes, statuses, or names.
    """
    changed = False
    for field in ("google_place_id", "phone", "email", "address", "ward_or_gp", "category", "zone", "handle_or_url", "google_maps_url"):
        new_val = incoming.get(field)
        if not new_val:
            continue
        cur_val = getattr(existing, field, None)
        if not cur_val or (field == "google_maps_url" and "/maps/search/" in str(cur_val) and "/maps/search/" not in str(new_val)):
            setattr(existing, field, new_val)
            changed = True
    return changed


def _serialize_lead(lead: PartnerOutreachLead) -> dict:
    return {
        "id": lead.id,
        "name": lead.name,
        "category": lead.category,
        "zone": lead.zone,
        "ward_or_gp": lead.ward_or_gp,
        "address": lead.address,
        "phone": lead.phone,
        "email": lead.email,
        "source": lead.source,
        "sfemi_fit": lead.sfemi_fit,
        "priority": lead.priority,
        "status": lead.status,
        "handle_or_url": lead.handle_or_url,
        "google_maps_url": lead.google_maps_url or _maps_search_url(lead.name, lead.zone, lead.address),
        "google_place_id": lead.google_place_id,
        "last_called_at": lead.last_called_at.isoformat() if lead.last_called_at else None,
        "next_follow_up_date": lead.next_follow_up_date.isoformat() if lead.next_follow_up_date else None,
        "linked_partner_user_id": lead.linked_partner_user_id,
        "notes": lead.notes,
        "created_at": lead.created_at.isoformat() if lead.created_at else None,
        "updated_at": lead.updated_at.isoformat() if lead.updated_at else None,
    }


def _normalize_fit(raw: str) -> str:
    txt = (raw or "").strip().upper()
    if "SKIP" in txt or "BIG SHOWROOM" in txt or "DIRECT CASH" in txt:
        return PartnerOutreachFit.SKIP
    if "MED" in txt:
        return PartnerOutreachFit.MEDIUM
    return PartnerOutreachFit.HIGH


def _normalize_priority(raw: str) -> str:
    txt = (raw or "").strip().upper()
    if "P3" in txt or "LOW" in txt or "EXPANSION" in txt:
        return PartnerOutreachPriority.P3
    if "P2" in txt or "WARM" in txt:
        return PartnerOutreachPriority.P2
    return PartnerOutreachPriority.P1


def _normalize_status(raw: str) -> str:
    txt = (raw or "").strip().upper().replace(" ", "_")
    if txt in PartnerOutreachStatus.values:
        return txt
    if "ACTIVE" in txt or "PARTNER" in txt:
        return PartnerOutreachStatus.ACTIVE_PARTNER
    if "WHATSAPP" in txt:
        return PartnerOutreachStatus.WHATSAPP_SENT
    if "VISIT" in txt:
        return PartnerOutreachStatus.VISIT_DONE
    if "CALL" in txt:
        return PartnerOutreachStatus.CALLED
    if "NOT" in txt:
        return PartnerOutreachStatus.NOT_INTERESTED
    return PartnerOutreachStatus.NEW


class AdminPartnerOutreachListCreateView(APIView):
    permission_classes = [IsAdmin]

    def get(self, request):
        try:
            page = max(1, int(request.query_params.get("page", 1)))
            page_size = min(200, max(1, int(request.query_params.get("page_size", 50))))
        except (ValueError, TypeError):
            page, page_size = 1, 50

        search = (request.query_params.get("search") or "").strip()
        category = (request.query_params.get("category") or "").strip()
        zone = (request.query_params.get("zone") or "").strip()
        sfemi_fit = (request.query_params.get("sfemi_fit") or "").strip().upper()
        status_filter = (request.query_params.get("status") or "").strip().upper()
        priority = (request.query_params.get("priority") or "").strip().upper()

        qs = PartnerOutreachLead.objects.all()
        if search:
            qs = qs.filter(
                Q(name__icontains=search)
                | Q(phone__icontains=search)
                | Q(address__icontains=search)
                | Q(ward_or_gp__icontains=search)
                | Q(category__icontains=search)
            )
        if category:
            qs = qs.filter(category__iexact=category)
        if zone:
            qs = qs.filter(zone__iexact=zone)
        if sfemi_fit in PartnerOutreachFit.values:
            qs = qs.filter(sfemi_fit=sfemi_fit)
        if status_filter in PartnerOutreachStatus.values:
            qs = qs.filter(status=status_filter)
        if priority in PartnerOutreachPriority.values:
            qs = qs.filter(priority=priority)

        filtered_count = qs.count()
        num_pages = (filtered_count + page_size - 1) // page_size if filtered_count > 0 else 1
        start = (page - 1) * page_size
        rows = qs.order_by("priority", "-created_at", "-id")[start : start + page_size]

        # Global KPI summary (not truncated by pagination)
        all_qs = PartnerOutreachLead.objects.all()
        agg = all_qs.aggregate(
            total=Count("id"),
            high_fit=Count("id", filter=Q(sfemi_fit=PartnerOutreachFit.HIGH)),
            active_partners=Count("id", filter=Q(status=PartnerOutreachStatus.ACTIVE_PARTNER)),
            contacted=Count(
                "id",
                filter=Q(
                    status__in=[
                        PartnerOutreachStatus.CALLED,
                        PartnerOutreachStatus.WHATSAPP_SENT,
                        PartnerOutreachStatus.VISIT_DONE,
                    ]
                ),
            ),
            skip_count=Count("id", filter=Q(sfemi_fit=PartnerOutreachFit.SKIP)),
        )
        categories = sorted(
            set(all_qs.exclude(category="").values_list("category", flat=True).distinct())
        )
        zones = sorted(set(all_qs.exclude(zone="").values_list("zone", flat=True).distinct()))

        return Response(
            {
                "count": filtered_count,
                "page": page,
                "page_size": page_size,
                "num_pages": num_pages,
                "google_places_configured": bool(getattr(settings, "GOOGLE_PLACES_API_KEY", "")),
                "summary": {
                    "total": agg["total"] or 0,
                    "high_fit": agg["high_fit"] or 0,
                    "contacted": agg["contacted"] or 0,
                    "active_partners": agg["active_partners"] or 0,
                    "skip_count": agg["skip_count"] or 0,
                },
                "facets": {
                    "categories": categories,
                    "zones": zones,
                },
                "results": [_serialize_lead(r) for r in rows],
            }
        )

    def post(self, request):
        data = request.data or {}
        name = str(data.get("name") or "").strip()
        if not name:
            return Response({"detail": "Business or creator name is required."}, status=status.HTTP_400_BAD_REQUEST)

        zone = str(data.get("zone") or "").strip()
        address = str(data.get("address") or "").strip()
        phone = str(data.get("phone") or "").strip()
        maps_url = str(data.get("google_maps_url") or "").strip() or _maps_search_url(name, zone, address)

        lead = PartnerOutreachLead.objects.create(
            name=name[:200],
            category=str(data.get("category") or "").strip()[:100],
            zone=zone[:100],
            ward_or_gp=str(data.get("ward_or_gp") or "").strip()[:100],
            address=address[:300],
            phone=phone[:60],
            email=str(data.get("email") or "").strip()[:120],
            source=PartnerOutreachSource.MANUAL,
            sfemi_fit=_normalize_fit(str(data.get("sfemi_fit") or "")),
            priority=_normalize_priority(str(data.get("priority") or "")),
            status=_normalize_status(str(data.get("status") or "NEW")),
            handle_or_url=str(data.get("handle_or_url") or "").strip()[:255],
            google_maps_url=maps_url[:500],
            notes=str(data.get("notes") or "").strip(),
            created_by=request.user if request.user.is_authenticated else None,
        )
        return Response(_serialize_lead(lead), status=status.HTTP_201_CREATED)


class AdminPartnerOutreachDetailView(APIView):
    permission_classes = [IsAdmin]

    def patch(self, request, pk: int):
        try:
            lead = PartnerOutreachLead.objects.get(pk=pk)
        except PartnerOutreachLead.DoesNotExist:
            return Response({"detail": "Outreach lead not found."}, status=status.HTTP_404_NOT_FOUND)

        data = request.data or {}
        if "name" in data and str(data["name"]).strip():
            lead.name = str(data["name"]).strip()[:200]
        for field, max_len in [
            ("category", 100),
            ("zone", 100),
            ("ward_or_gp", 100),
            ("address", 300),
            ("phone", 60),
            ("email", 120),
            ("handle_or_url", 255),
            ("google_maps_url", 500),
        ]:
            if field in data:
                setattr(lead, field, str(data.get(field) or "").strip()[:max_len])
        if "notes" in data:
            lead.notes = str(data.get("notes") or "").strip()
        if "sfemi_fit" in data:
            lead.sfemi_fit = _normalize_fit(str(data.get("sfemi_fit") or ""))
        if "priority" in data:
            lead.priority = _normalize_priority(str(data.get("priority") or ""))
        if "status" in data:
            new_status = _normalize_status(str(data.get("status") or ""))
            lead.status = new_status
            if new_status in (PartnerOutreachStatus.CALLED, PartnerOutreachStatus.WHATSAPP_SENT) and not lead.last_called_at:
                lead.last_called_at = timezone.now()
        if data.get("log_call_now"):
            lead.last_called_at = timezone.now()
            if lead.status == PartnerOutreachStatus.NEW:
                lead.status = PartnerOutreachStatus.CALLED
        if "next_follow_up_date" in data:
            raw_date = str(data.get("next_follow_up_date") or "").strip()
            if not raw_date:
                lead.next_follow_up_date = None
            else:
                from datetime import date

                try:
                    lead.next_follow_up_date = date.fromisoformat(raw_date)
                except ValueError:
                    return Response({"detail": "Invalid next_follow_up_date (use YYYY-MM-DD)."}, status=status.HTTP_400_BAD_REQUEST)

        lead.save()
        return Response(_serialize_lead(lead))


class AdminPartnerOutreachImportCsvView(APIView):
    """
    POST /api/v1/admin/partner-outreach/import-csv/
    Accepts multipart 'file' CSV exported from Excel/Sheets/Google Maps.
    3-tier cross-source deduplication:
      1) google_place_id (if present in CSV)
      2) last-10-digit normalized phone
      3) normalized name + zone (or either zone blank/substring)
    Non-destructively enriches blank fields on existing matched leads.
    """

    permission_classes = [IsAdmin]
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def post(self, request):
        upload = request.FILES.get("file")
        if not upload:
            return Response({"detail": "Please attach a CSV file under field 'file'."}, status=status.HTTP_400_BAD_REQUEST)

        raw = upload.read()
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = raw.decode("cp1252", errors="replace")

        reader = csv.DictReader(io.StringIO(text))
        if not reader.fieldnames:
            return Response({"detail": "CSV file has no header row."}, status=status.HTTP_400_BAD_REQUEST)

        def pick(row: dict, *keys: str) -> str:
            lower_map = {str(k).strip().lower(): (v or "") for k, v in row.items() if k}
            for k in keys:
                if k.lower() in lower_map and str(lower_map[k.lower()]).strip():
                    return str(lower_map[k.lower()]).strip()
            return ""

        existing_leads = list(PartnerOutreachLead.objects.all())
        by_place_id: dict[str, PartnerOutreachLead] = {}
        by_phone10: dict[str, PartnerOutreachLead] = {}
        by_name: dict[str, list[PartnerOutreachLead]] = {}
        for lead in existing_leads:
            if lead.google_place_id:
                by_place_id[lead.google_place_id] = lead
            p10 = _normalize_phone_10(lead.phone)
            if p10:
                by_phone10.setdefault(p10, lead)
            nk = _normalize_name_key(lead.name)
            if nk:
                by_name.setdefault(nk, []).append(lead)

        seen_in_file_places: set[str] = set()
        seen_in_file_phones: set[str] = set()
        seen_in_file_name_zones: set[tuple[str, str]] = set()

        created_count = 0
        merged_updated = 0
        skipped_count = 0
        to_create: list[PartnerOutreachLead] = []
        to_update_map: dict[int, PartnerOutreachLead] = {}
        user = request.user if request.user.is_authenticated else None

        for row in reader:
            name = pick(row, "name", "Business / Shop Name", "Creator / Page / Freelancer Name", "title")
            if not name:
                skipped_count += 1
                continue
            zone = pick(row, "zone", "Zone / Micro-Area", "area", "city")
            phone_raw = pick(row, "phone", "Phone / WhatsApp", "Public Contact / Email", "mobile")
            if phone_raw.lower().startswith("verify"):
                phone_raw = ""
            place_id = pick(row, "google_place_id", "place_id", "Place ID")[:160] or None
            phone10 = _normalize_phone_10(phone_raw)
            name_key = _normalize_name_key(name)
            zone_key = _normalize_zone_key(zone)

            address = pick(row, "address", "Address / Landmark", "location")
            maps_url = pick(row, "google_maps_url", "Google Maps Link", "url")
            if not maps_url.startswith("http"):
                maps_url = _maps_search_url(name, zone, address)

            incoming_fields = {
                "google_place_id": place_id,
                "phone": phone_raw[:60],
                "email": pick(row, "email", "Email")[:120],
                "address": address[:300],
                "ward_or_gp": pick(row, "ward_or_gp", "AMC Ward / GP", "ward")[:100],
                "category": pick(row, "category", "Category", "Type")[:100],
                "zone": zone[:100],
                "handle_or_url": pick(row, "handle_or_url", "Handle / Website / Area")[:255],
                "google_maps_url": maps_url[:500],
            }

            existing = _match_existing_lead(place_id, phone10, name_key, zone_key, by_place_id, by_phone10, by_name)
            if existing is not None:
                if existing.id is not None and _backfill_blank_fields(existing, incoming_fields):
                    to_update_map[existing.id] = existing
                    merged_updated += 1
                    if existing.google_place_id:
                        by_place_id[existing.google_place_id] = existing
                    if phone10:
                        by_phone10.setdefault(phone10, existing)
                else:
                    skipped_count += 1
                continue

            if (
                (place_id and place_id in seen_in_file_places)
                or (phone10 and phone10 in seen_in_file_phones)
                or ((name_key, zone_key) in seen_in_file_name_zones)
            ):
                skipped_count += 1
                continue

            if place_id:
                seen_in_file_places.add(place_id)
            if phone10:
                seen_in_file_phones.add(phone10)
            seen_in_file_name_zones.add((name_key, zone_key))

            new_lead = PartnerOutreachLead(
                name=name[:200],
                category=incoming_fields["category"],
                zone=incoming_fields["zone"],
                ward_or_gp=incoming_fields["ward_or_gp"],
                address=incoming_fields["address"],
                phone=incoming_fields["phone"],
                email=incoming_fields["email"],
                source=PartnerOutreachSource.CSV_IMPORT,
                sfemi_fit=_normalize_fit(pick(row, "sfemi_fit", "SFEMI Target Fit (Tier 2/3)", "SFEMI Fit")),
                priority=_normalize_priority(pick(row, "priority", "Priority")),
                status=_normalize_status(pick(row, "status", "Status")),
                handle_or_url=incoming_fields["handle_or_url"],
                google_maps_url=incoming_fields["google_maps_url"],
                google_place_id=place_id,
                notes=pick(row, "notes", "Notes", "Notes / Verification"),
                created_by=user,
            )
            to_create.append(new_lead)
            created_count += 1

        with transaction.atomic():
            if to_update_map:
                PartnerOutreachLead.objects.bulk_update(
                    list(to_update_map.values()),
                    ["google_place_id", "phone", "email", "address", "ward_or_gp", "category", "zone", "handle_or_url", "google_maps_url", "updated_at"],
                    batch_size=200,
                )
            if to_create:
                PartnerOutreachLead.objects.bulk_create(to_create, batch_size=200)

        return Response(
            {
                "created": created_count,
                "merged_updated": merged_updated,
                "skipped_duplicates_or_blank": skipped_count,
            },
            status=status.HTTP_201_CREATED,
        )


class AdminPartnerOutreachGooglePlacesImportView(APIView):
    """
    POST /api/v1/admin/partner-outreach/google-places-import/
    Official Google Places API (New) Text Search integration.
    Requires GOOGLE_PLACES_API_KEY in backend env. Never scrapes Google Maps.
    """

    permission_classes = [IsAdmin]

    def post(self, request):
        api_key = (getattr(settings, "GOOGLE_PLACES_API_KEY", "") or "").strip()
        if not api_key:
            return Response(
                {
                    "detail": (
                        "GOOGLE_PLACES_API_KEY is not configured on the server yet. "
                        "Add GOOGLE_PLACES_API_KEY to /etc/subidha/backend.env and restart backend, "
                        "OR use the free CSV Import button to upload your Asansol Partner sheet right now."
                    ),
                    "configured": False,
                },
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        data = request.data or {}
        query = str(data.get("query") or "").strip()
        if not query:
            return Response({"detail": "Search query is required (e.g., 'beauty parlour South Dhadka Asansol')."}, status=status.HTTP_400_BAD_REQUEST)

        category = str(data.get("category") or "").strip()[:100]
        zone = str(data.get("zone") or "").strip()[:100]
        ward_or_gp = str(data.get("ward_or_gp") or "").strip()[:100]
        sfemi_fit = _normalize_fit(str(data.get("sfemi_fit") or "HIGH"))
        try:
            max_results = min(20, max(1, int(data.get("max_results", 15))))
        except (ValueError, TypeError):
            max_results = 15

        try:
            resp = requests.post(
                "https://places.googleapis.com/v1/places:searchText",
                headers={
                    "Content-Type": "application/json",
                    "X-Goog-Api-Key": api_key,
                    "X-Goog-FieldMask": (
                        "places.id,places.displayName,places.formattedAddress,"
                        "places.nationalPhoneNumber,places.internationalPhoneNumber,"
                        "places.googleMapsUri,places.websiteUri"
                    ),
                },
                json={"textQuery": query, "maxResultCount": max_results},
                timeout=15,
            )
        except requests.RequestException as exc:
            return Response({"detail": f"Google Places request failed: {exc}"}, status=status.HTTP_502_BAD_GATEWAY)

        if resp.status_code >= 400:
            return Response(
                {"detail": f"Google Places API returned HTTP {resp.status_code}. Check API key billing & Places API (New) enablement."},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        places = (resp.json() or {}).get("places") or []
        existing_leads = list(PartnerOutreachLead.objects.all())
        by_place_id: dict[str, PartnerOutreachLead] = {}
        by_phone10: dict[str, PartnerOutreachLead] = {}
        by_name: dict[str, list[PartnerOutreachLead]] = {}
        for lead in existing_leads:
            if lead.google_place_id:
                by_place_id[lead.google_place_id] = lead
            p10 = _normalize_phone_10(lead.phone)
            if p10:
                by_phone10.setdefault(p10, lead)
            nk = _normalize_name_key(lead.name)
            if nk:
                by_name.setdefault(nk, []).append(lead)

        created = 0
        merged_updated = 0
        skipped = 0
        user = request.user if request.user.is_authenticated else None

        for place in places:
            place_id = str(place.get("id") or "").strip()[:160] or None
            display_name = ((place.get("displayName") or {}).get("text") or "").strip()
            if not display_name:
                skipped += 1
                continue

            addr = str(place.get("formattedAddress") or "").strip()
            phone = str(place.get("nationalPhoneNumber") or place.get("internationalPhoneNumber") or "").strip()
            maps_uri = str(place.get("googleMapsUri") or "").strip() or _maps_search_url(display_name, zone, addr)
            website = str(place.get("websiteUri") or "").strip()
            phone10 = _normalize_phone_10(phone)
            name_key = _normalize_name_key(display_name)
            zone_key = _normalize_zone_key(zone)

            existing = _match_existing_lead(place_id, phone10, name_key, zone_key, by_place_id, by_phone10, by_name)
            if existing is not None:
                incoming_fields = {
                    "google_place_id": place_id,
                    "phone": phone[:60],
                    "address": addr[:300],
                    "ward_or_gp": ward_or_gp,
                    "category": category,
                    "zone": zone,
                    "handle_or_url": website[:255],
                    "google_maps_url": maps_uri[:500],
                }
                if _backfill_blank_fields(existing, incoming_fields):
                    existing.save(update_fields=[
                        "google_place_id", "phone", "address", "ward_or_gp",
                        "category", "zone", "handle_or_url", "google_maps_url", "updated_at",
                    ])
                    merged_updated += 1
                    if existing.google_place_id:
                        by_place_id[existing.google_place_id] = existing
                    if phone10:
                        by_phone10.setdefault(phone10, existing)
                else:
                    skipped += 1
                continue

            new_lead = PartnerOutreachLead.objects.create(
                name=display_name[:200],
                category=category,
                zone=zone,
                ward_or_gp=ward_or_gp,
                address=addr[:300],
                phone=phone[:60],
                source=PartnerOutreachSource.GOOGLE_PLACES,
                sfemi_fit=sfemi_fit,
                priority=PartnerOutreachPriority.P1 if sfemi_fit == PartnerOutreachFit.HIGH else PartnerOutreachPriority.P2,
                status=PartnerOutreachStatus.NEW,
                handle_or_url=website[:255],
                google_maps_url=maps_uri[:500],
                google_place_id=place_id,
                notes=f"Imported via Google Places API query: {query}",
                created_by=user,
            )
            if place_id:
                by_place_id[place_id] = new_lead
            if phone10:
                by_phone10.setdefault(phone10, new_lead)
            if name_key:
                by_name.setdefault(name_key, []).append(new_lead)
            created += 1

        return Response(
            {
                "configured": True,
                "fetched": len(places),
                "created": created,
                "merged_updated": merged_updated,
                "skipped_existing": skipped,
            },
            status=status.HTTP_201_CREATED,
        )
