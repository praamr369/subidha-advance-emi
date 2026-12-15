import base64
import logging
import mimetypes
import re
import uuid
from io import BytesIO

from django.core.cache import cache
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.files.base import ContentFile
from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import api_view, parser_classes, permission_classes
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from core.upload_security import IMAGE_KINDS, IMAGE_PDF_KINDS, UploadValidationError, validate_upload

logger = logging.getLogger(__name__)

HANDOVER_CACHE_TIMEOUT = 3600  # 60 minutes (supports both counter QR and remote link)

ALLOWED_HANDOVER_TYPES = {"SIGNATURE", "PASSPORT_PHOTO", "KYC_BUNDLE", "CUSTOMER_ID"}


def _default_handover_title(session_type: str) -> str:
    if session_type == "SIGNATURE":
        return "Customer Digital Signature"
    if session_type == "PASSPORT_PHOTO":
        return "Customer Passport Photo Upload"
    if session_type == "KYC_BUNDLE":
        return "Remote KYC Photo, Signature & ID Onboarding"
    return "Scan Customer ID / Card"


def _file_or_data_uri_to_validated_payload(
    *,
    file=None,
    data_uri: str | None = None,
    allowed_kinds=IMAGE_KINDS,
    label: str = "file",
    default_name: str = "upload.jpg",
    apply_exif_transpose: bool = False,
) -> dict | None:
    """Validate an uploaded file or base64 data URI via magic-byte inspection and
    return normalized {data_url, name, mime_type} or None if nothing provided.
    """
    raw_bytes: bytes | None = None
    filename = default_name
    candidate = file

    if candidate is None and data_uri and str(data_uri).strip():
        raw_uri = str(data_uri).strip()
        mime_hint = ""
        if raw_uri.startswith("data:") and ";" in raw_uri:
            mime_hint = raw_uri[5 : raw_uri.index(";")].lower()
        encoded = raw_uri.split("base64,", 1)[1] if "base64," in raw_uri else raw_uri
        try:
            decoded_bytes = base64.b64decode(encoded, validate=True)
        except Exception as exc:
            raise DjangoValidationError(f"Invalid {label} payload.") from exc
        if not decoded_bytes:
            raise DjangoValidationError(f"Uploaded {label} is empty.")
        ext = ".pdf" if "pdf" in mime_hint or decoded_bytes.startswith(b"%PDF") else ".jpg"
        if "png" in mime_hint or decoded_bytes.startswith(b"\x89PNG"):
            ext = ".png"
        elif "webp" in mime_hint or decoded_bytes[:4] == b"RIFF":
            ext = ".webp"
        filename = default_name if "." in default_name else f"{default_name}{ext}"
        candidate = ContentFile(decoded_bytes, name=filename)

    if candidate is None:
        return None

    try:
        kind = validate_upload(
            candidate,
            allowed_kinds=allowed_kinds,
            max_bytes=5 * 1024 * 1024,
            label=label,
        )
    except UploadValidationError as exc:
        raise DjangoValidationError(str(exc)) from exc

    if hasattr(candidate, "seek"):
        candidate.seek(0)
    raw_bytes = candidate.read()
    filename = getattr(candidate, "name", None) or filename

    if apply_exif_transpose and kind in IMAGE_KINDS:
        try:
            from PIL import Image, ImageOps

            with Image.open(BytesIO(raw_bytes)) as img:
                transposed = ImageOps.exif_transpose(img)
                out = BytesIO()
                save_fmt = "PNG" if kind == "png" else "JPEG"
                if save_fmt == "JPEG" and transposed.mode not in ("RGB", "L"):
                    transposed = transposed.convert("RGB")
                transposed.save(out, format=save_fmt, quality=92)
                raw_bytes = out.getvalue()
                mime_type = "image/png" if save_fmt == "PNG" else "image/jpeg"
        except Exception:
            mime_type = mimetypes.types_map.get(f".{kind}", "image/jpeg")
    else:
        if kind == "pdf":
            mime_type = "application/pdf"
        elif kind == "png":
            mime_type = "image/png"
        elif kind == "webp":
            mime_type = "image/webp"
        else:
            mime_type = "image/jpeg"

    b64 = base64.b64encode(raw_bytes).decode("ascii")
    return {
        "data_url": f"data:{mime_type};base64,{b64}",
        "name": str(filename).split("/")[-1],
        "mime_type": mime_type,
    }


@api_view(["POST"])
@permission_classes([AllowAny])
def create_handover_session_view(request):
    """
    Creates an ephemeral handover session for digital signature, passport-style photo,
    remote KYC bundle capture, or customer ID scanning between admin desktop and mobile phone.
    """
    session_type = (request.data.get("session_type") or "SIGNATURE").strip().upper()
    if session_type not in ALLOWED_HANDOVER_TYPES:
        return Response(
            {"error": f"Unsupported session_type '{session_type}'."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    title = (request.data.get("title") or "").strip()
    customer_name = (request.data.get("customer_name") or "").strip()
    customer_phone = (request.data.get("customer_phone") or "").strip()
    customer_id = request.data.get("customer_id")
    plan_type = (request.data.get("plan_type") or "").strip().upper()
    id_doc_type_hint = (request.data.get("id_doc_type_hint") or "AADHAAR").strip().upper()
    require_supporting_doc = bool(request.data.get("require_supporting_doc"))

    session_id = uuid.uuid4().hex

    session_data = {
        "session_id": session_id,
        "session_type": session_type,
        "title": title or _default_handover_title(session_type),
        "customer_id": int(customer_id) if customer_id and str(customer_id).strip().isdigit() else None,
        "customer_name": customer_name,
        "customer_phone": customer_phone,
        "plan_type": plan_type,
        "id_doc_type_hint": id_doc_type_hint,
        "require_supporting_doc": require_supporting_doc,
        "status": "WAITING",
        "created_at": timezone.now().isoformat(),
        "submitted_at": None,
        "expires_in_seconds": HANDOVER_CACHE_TIMEOUT,
        "data": {},
    }

    cache.set(f"mho_{session_id}", session_data, timeout=HANDOVER_CACHE_TIMEOUT)

    return Response(
        {
            "session_id": session_id,
            "session_type": session_type,
            "title": session_data["title"],
            "customer_id": session_data["customer_id"],
            "customer_name": customer_name,
            "customer_phone": customer_phone,
            "plan_type": plan_type,
            "id_doc_type_hint": id_doc_type_hint,
            "require_supporting_doc": require_supporting_doc,
            "status": "WAITING",
            "expires_in_seconds": HANDOVER_CACHE_TIMEOUT,
            "handover_url": f"/mobile-handover/{session_id}",
        },
        status=status.HTTP_201_CREATED,
    )


_SESSION_ID_RE = re.compile(r"^[0-9a-f]{32}$")


def _validate_handover_session_id(session_id: str) -> str | None:
    cleaned = (session_id or "").strip().lower()
    if not _SESSION_ID_RE.fullmatch(cleaned):
        return None
    return cleaned


@api_view(["GET"])
@permission_classes([AllowAny])
def get_handover_session_view(request, session_id: str):
    """
    Reads the current state of a handover session. Polled by laptop and loaded by mobile.
    """
    valid_id = _validate_handover_session_id(session_id)
    if not valid_id:
        return Response({"error": "Invalid handover session ID."}, status=status.HTTP_404_NOT_FOUND)
    data = cache.get(f"mho_{valid_id}")
    if not data:
        return Response(
            {"error": "Handover session expired or not found. Please generate a fresh link or QR code."},
            status=status.HTTP_404_NOT_FOUND,
        )
    resp = Response(data)
    resp["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    return resp


@api_view(["POST"])
@permission_classes([AllowAny])
@parser_classes([MultiPartParser, FormParser, JSONParser])
def submit_handover_session_view(request, session_id: str):
    """
    Called by customer/staff phone to submit captured signature, passport photo,
    ID/tenancy documents (for remote onboarding), or customer ID scan data.
    Never auto-approves KYC: captured files remain staged for admin visual review.
    """
    valid_id = _validate_handover_session_id(session_id)
    if not valid_id:
        return Response({"error": "Invalid handover session ID."}, status=status.HTTP_404_NOT_FOUND)
    data = cache.get(f"mho_{valid_id}")
    if not data:
        return Response(
            {"error": "Handover session expired or not found."},
            status=status.HTTP_404_NOT_FOUND,
        )
    if data.get("status") == "COMPLETED":
        return Response(
            {"error": "This handover session has already been completed. Please generate a fresh link or QR code."},
            status=status.HTTP_409_CONFLICT,
        )

    session_type = (data.get("session_type") or "SIGNATURE").strip().upper()
    raw = request.data or {}
    cleaned_payload: dict = {}

    try:
        if session_type == "CUSTOMER_ID":
            phone = (raw.get("phone") or "").strip()
            customer_code = (raw.get("customer_code") or "").strip()
            name = (raw.get("name") or "").strip()
            if not phone and not customer_code:
                return Response(
                    {"error": "Customer phone number or customer code is required."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if phone:
                cleaned_payload["phone"] = phone
            if customer_code:
                cleaned_payload["customer_code"] = customer_code
            if name:
                cleaned_payload["name"] = name
        else:
            sig_result = _file_or_data_uri_to_validated_payload(
                file=request.FILES.get("signature_file") or request.FILES.get("signature"),
                data_uri=raw.get("signature_data"),
                allowed_kinds=IMAGE_KINDS,
                label="signature",
                default_name="customer_signature.png",
                apply_exif_transpose=True,
            )
            photo_result = _file_or_data_uri_to_validated_payload(
                file=request.FILES.get("photo_file") or request.FILES.get("photo") or request.FILES.get("passport_photo"),
                data_uri=raw.get("photo_data") or raw.get("passport_photo_data"),
                allowed_kinds=IMAGE_KINDS,
                label="passport photo",
                default_name="passport_photo.jpg",
                apply_exif_transpose=True,
            )
            id_doc_result = _file_or_data_uri_to_validated_payload(
                file=request.FILES.get("id_doc_file") or request.FILES.get("id_document"),
                data_uri=raw.get("id_doc_data"),
                allowed_kinds=IMAGE_PDF_KINDS,
                label="Photo ID proof",
                default_name=(raw.get("id_doc_name") or "id_proof.jpg"),
                apply_exif_transpose=True,
            )
            supp_doc_result = _file_or_data_uri_to_validated_payload(
                file=request.FILES.get("supporting_doc_file") or request.FILES.get("supporting_document"),
                data_uri=raw.get("supporting_doc_data"),
                allowed_kinds=IMAGE_PDF_KINDS,
                label="Supporting document",
                default_name=(raw.get("supporting_doc_name") or "supporting_doc.pdf"),
                apply_exif_transpose=True,
            )

            if session_type == "SIGNATURE" and not sig_result:
                return Response(
                    {"error": "Digital signature image or drawing is required."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if session_type == "PASSPORT_PHOTO" and not photo_result:
                return Response(
                    {"error": "Passport-style photo upload is required."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if session_type == "KYC_BUNDLE" and not (sig_result or photo_result or id_doc_result or supp_doc_result):
                return Response(
                    {"error": "Please upload at least your passport photo, signature, or ID document."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            if sig_result:
                cleaned_payload["signature_data"] = sig_result["data_url"]
                cleaned_payload["signature_name"] = sig_result["name"]
            if photo_result:
                cleaned_payload["photo_data"] = photo_result["data_url"]
                cleaned_payload["photo_name"] = photo_result["name"]
            if id_doc_result:
                cleaned_payload["id_doc_data"] = id_doc_result["data_url"]
                cleaned_payload["id_doc_name"] = (raw.get("id_doc_name") or id_doc_result["name"]).strip()[:255]
                cleaned_payload["id_doc_mime"] = id_doc_result["mime_type"]
                cleaned_payload["id_doc_type"] = (raw.get("id_doc_type") or data.get("id_doc_type_hint") or "AADHAAR").strip().upper()
            if supp_doc_result:
                cleaned_payload["supporting_doc_data"] = supp_doc_result["data_url"]
                cleaned_payload["supporting_doc_name"] = (raw.get("supporting_doc_name") or supp_doc_result["name"]).strip()[:255]
                cleaned_payload["supporting_doc_mime"] = supp_doc_result["mime_type"]
    except DjangoValidationError as exc:
        msg = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
        return Response({"error": msg}, status=status.HTTP_400_BAD_REQUEST)

    data["status"] = "COMPLETED"
    data["submitted_at"] = timezone.now().isoformat()
    data["data"] = cleaned_payload

    cache.set(f"mho_{valid_id}", data, timeout=HANDOVER_CACHE_TIMEOUT)

    return Response(
        {
            "status": "COMPLETED",
            "message": "Successfully transmitted for admin verification.",
            "submitted_at": data["submitted_at"],
        },
        status=status.HTTP_200_OK,
    )
