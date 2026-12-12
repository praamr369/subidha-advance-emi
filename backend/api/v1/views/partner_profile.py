from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import serializers as drf_serializers
from rest_framework import status
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from api.v1.permissions import IsPartner
from crm.services.party_service import build_media_url, save_party_media


class _PasswordChangeSerializer(drf_serializers.Serializer):
    current_password = drf_serializers.CharField()
    new_password = drf_serializers.CharField(min_length=8)
    confirm_password = drf_serializers.CharField(min_length=8)

    def validate(self, attrs):
        if attrs["new_password"] != attrs["confirm_password"]:
            raise drf_serializers.ValidationError({"confirm_password": "Passwords do not match."})
        return attrs


class PartnerSelfPasswordChangeView(APIView):
    """
    Partner self-service password change.
    Requires current_password for verification. New password must be at least 8 chars.
    """
    permission_classes = [IsAuthenticated, IsPartner]

    def post(self, request):
        serializer = _PasswordChangeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        user = request.user
        if not user.check_password(data["current_password"]):
            return Response(
                {"detail": "Current password is incorrect."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        user.set_password(data["new_password"])
        user.save(update_fields=["password"])

        return Response(
            {
                "changed": True,
                "detail": "Password changed successfully. Please sign in again with your new password.",
                "requires_relogin": True,
            }
        )


class PartnerSelfPhotoUploadView(APIView):
    """Partner self-service profile photo upload, synced to PartnerProfile + PartyMaster."""

    permission_classes = [IsAuthenticated, IsPartner]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        photo = request.FILES.get("photo") or request.FILES.get("profile_photo") or request.FILES.get("file")
        if not photo:
            return Response({"detail": "Photo file is required."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            result = save_party_media(
                request.user,
                photo_file=photo,
                performed_by=request.user,
            )
        except DjangoValidationError as exc:
            msg = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": msg}, status=status.HTTP_400_BAD_REQUEST)
        profile = result["target"]
        party = result["party"]
        photo_url = build_media_url(getattr(profile, "profile_photo", None), request)
        return Response(
            {
                "detail": "Partner profile photo updated.",
                "photo_url": photo_url,
                "profile_photo_url": photo_url,
                "party_id": getattr(party, "id", None),
            }
        )


class PartnerSelfSignatureUploadView(APIView):
    """Partner self-service signature draw/upload, synced to PartnerProfile + PartyMaster."""

    permission_classes = [IsAuthenticated, IsPartner]
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def post(self, request):
        sig_file = request.FILES.get("signature") or request.FILES.get("file")
        sig_data = request.data.get("signature_data")
        if not sig_file and not (sig_data and str(sig_data).strip()):
            return Response(
                {"detail": "Signature file or base64 signature_data is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            result = save_party_media(
                request.user,
                signature_file=sig_file,
                signature_data=sig_data,
                performed_by=request.user,
            )
        except DjangoValidationError as exc:
            msg = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": msg}, status=status.HTTP_400_BAD_REQUEST)
        profile = result["target"]
        party = result["party"]
        return Response(
            {
                "detail": "Partner signature saved to party profile.",
                "signature_url": build_media_url(getattr(profile, "signature", None), request),
                "signature_updated_at": (
                    profile.signature_updated_at.isoformat()
                    if getattr(profile, "signature_updated_at", None)
                    else None
                ),
                "party_id": getattr(party, "id", None),
            }
        )
