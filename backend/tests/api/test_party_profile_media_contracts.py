from __future__ import annotations

import base64
import importlib.util
import io
import tempfile
from datetime import date
from decimal import Decimal

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from PIL import Image
from rest_framework import status
from rest_framework.test import APITestCase

from accounts.models import StaffIdentity, UserRole
from accounting.models import EmployeeProfile, PartnerProfile, Vendor
from contracts.models import SubscriptionDocument
from contracts.services.contract_pdf_service import (
    generate_advance_emi_contract_pdf,
    generate_contract_pdf_for_subscription,
    resolve_contract_identity_attachments,
)
from contracts.services.rent_lease_contract_service import (
    create_lease_contract,
    create_rent_contract,
)
from crm.models import PartyLink, PartyLinkRole, PartyMaster
from crm.services.party_service import (
    ensure_partner_profile,
    sync_party_for_customer,
    sync_party_for_employee,
    sync_party_for_partner,
    sync_party_for_vendor,
)
from customers.models import (
    CustomerKycDocument,
    CustomerKycDocumentType,
    KycDocumentCategory,
)
from customers.services.kyc_workflow_service import (
    admin_approve_customer_kyc_document,
    admin_upload_customer_kyc,
)
from subscriptions.enums import PlanType, SubscriptionDocumentType, SubscriptionStatus
from tests.helpers import (
    create_admin_user,
    create_batch,
    create_customer_profile,
    create_customer_user,
    create_lucky_id,
    create_partner_user,
    create_product,
    create_subscription,
    create_user,
    ensure_test_accounting_posting_prerequisites,
)


def _make_image_file(
    name: str = "photo.png",
    *,
    fmt: str = "PNG",
    mode: str = "RGB",
    size: tuple[int, int] = (120, 90),
    color: tuple[int, ...] = (25, 95, 165),
) -> SimpleUploadedFile:
    buf = io.BytesIO()
    Image.new(mode, size, color=color).save(buf, format=fmt)
    content_type = "image/jpeg" if fmt.upper() in {"JPG", "JPEG"} else "image/png"
    return SimpleUploadedFile(name, buf.getvalue(), content_type=content_type)


def _make_data_uri_png(
    *,
    mode: str = "RGBA",
    size: tuple[int, int] = (180, 60),
    color: tuple[int, ...] = (10, 25, 80, 255),
) -> str:
    buf = io.BytesIO()
    Image.new(mode, size, color=color).save(buf, format="PNG")
    encoded = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{encoded}"


def _make_pdf_file(name: str = "id_proof.pdf") -> SimpleUploadedFile:
    return SimpleUploadedFile(name, b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n", content_type="application/pdf")


class PartyProfileMediaAndContractsTests(APITestCase):
    def setUp(self):
        super().setUp()
        self._tmp_media = tempfile.TemporaryDirectory()
        self._media_override = override_settings(MEDIA_ROOT=self._tmp_media.name)
        self._media_override.enable()

        self.admin = create_admin_user(username="media_admin", phone="9000900001")
        ensure_test_accounting_posting_prerequisites(performed_by=self.admin)

        self.customer_user = create_customer_user(
            username="media_customer",
            phone="9000900002",
            email="media.customer@example.com",
        )
        self.customer = create_customer_profile(
            user=self.customer_user,
            name="Aarav Roy",
            phone="9000900002",
            email="media.customer@example.com",
        )
        self.other_customer_user = create_customer_user(
            username="media_other_cust",
            phone="9000900009",
            email="other.customer@example.com",
        )
        self.other_customer = create_customer_profile(
            user=self.other_customer_user,
            name="Other Customer",
            phone="9000900009",
            email="other.customer@example.com",
        )

        self.partner = create_partner_user(
            username="media_partner",
            phone="9000900003",
            email="media.partner@example.com",
        )
        self.partner.commission_rate = Decimal("4.50")
        self.partner.save(update_fields=["commission_rate"])

        self.vendor_user = create_user(
            username="media_vendor",
            role=UserRole.VENDOR,
            phone="9000900004",
            email="media.vendor@example.com",
        )
        self.vendor = Vendor.objects.create(
            name="Dhadka Woodcraft",
            display_name="Dhadka Woodcraft",
            linked_user=self.vendor_user,
            phone="9000900004",
            email="media.vendor@example.com",
            status="ACTIVE",
        )

        self.staff_user = create_user(
            username="media_staff",
            role=UserRole.STAFF,
            phone="9000900005",
            email="media.staff@example.com",
        )
        self.employee = EmployeeProfile.objects.create(
            name="Ramesh Verma",
            phone="9000900005",
            designation="Store Supervisor",
            department="Operations",
            joining_date=date(2025, 1, 1),
        )
        self.staff_identity = StaffIdentity.objects.create(
            user=self.staff_user,
            employee=self.employee,
            login_enabled=True,
        )

        self.product = create_product(
            name="Teak Double Bed",
            product_code="BED-TEAK-100",
            base_price=Decimal("24000.00"),
        )
        self.product.is_rent_enabled = True
        self.product.is_lease_enabled = True
        self.product.save(update_fields=["is_rent_enabled", "is_lease_enabled"])

        self.batch = create_batch(
            batch_code="MEDIA2026",
            duration_months=12,
            total_slots=100,
            draw_day=10,
            start_date=date(2026, 4, 1),
        )
        self.lucky_id = create_lucky_id(batch=self.batch, lucky_number=7)

    def tearDown(self):
        self._media_override.disable()
        self._tmp_media.cleanup()
        super().tearDown()

    # ------------------------------------------------------------------
    # Self-service profile update + photo + signature + PartyMaster sync
    # ------------------------------------------------------------------

    def test_customer_self_updates_details_photo_and_signature_syncing_party(self):
        self.client.force_authenticate(user=self.customer_user)

        patch_resp = self.client.patch(
            "/api/v1/customer/profile/",
            {
                "name": "Aarav Roy Updated",
                "city": "Asansol",
                "district": "Paschim Bardhaman",
                "state": "West Bengal",
                "pincode": "713302",
            },
            format="json",
        )
        self.assertEqual(patch_resp.status_code, status.HTTP_200_OK, patch_resp.data)
        self.assertEqual(patch_resp.data["name"], "Aarav Roy Updated")

        photo_resp = self.client.post(
            "/api/v1/customer/profile/photo/",
            {"photo": _make_image_file("cust_self.png", mode="RGBA")},
            format="multipart",
        )
        self.assertEqual(photo_resp.status_code, status.HTTP_200_OK, photo_resp.data)
        self.assertTrue(photo_resp.data.get("profile_photo_url"))

        sig_resp = self.client.post(
            "/api/v1/customer/profile/signature/",
            {"signature_data": _make_data_uri_png()},
            format="json",
        )
        self.assertEqual(sig_resp.status_code, status.HTTP_200_OK, sig_resp.data)
        self.assertTrue(sig_resp.data.get("signature_url"))
        self.assertTrue(sig_resp.data.get("signature_updated_at"))

        self.customer.refresh_from_db()
        self.assertTrue(bool(self.customer.profile_photo.name))
        self.assertTrue(bool(self.customer.signature.name))
        self.assertIsNotNone(self.customer.signature_updated_at)

        party = sync_party_for_customer(self.customer)
        self.assertEqual(party.display_name, "Aarav Roy Updated")
        self.assertTrue(bool(party.profile_photo.name))
        self.assertTrue(bool(party.signature.name))
        self.assertIsNotNone(party.signature_updated_at)

        profile_resp = self.client.get("/api/v1/customer/profile/")
        self.assertEqual(profile_resp.status_code, status.HTTP_200_OK)
        self.assertTrue(profile_resp.data.get("profile_photo_url"))
        self.assertTrue(profile_resp.data.get("signature_url"))
        self.assertEqual(profile_resp.data.get("party_id"), party.id)

    def test_partner_self_updates_non_commercial_profile_photo_and_signature(self):
        self.client.force_authenticate(user=self.partner)

        # Commercial commission_rate must remain strictly read-only on partner PATCH
        resp = self.client.patch(
            "/api/v1/partner/profile-info/",
            {
                "name": "Partner Biswas",
                "address": "Court Road, Asansol",
                "gstin": "19ABCDE1234F1Z5",
                "pan": "ABCDE1234F",
                "commission_rate": "99.00",
            },
            format="json",
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        self.assertEqual(resp.data["name"], "Partner Biswas")
        self.assertEqual(resp.data["address"], "Court Road, Asansol")
        self.partner.refresh_from_db()
        self.assertEqual(self.partner.commission_rate, Decimal("4.50"))

        photo_resp = self.client.post(
            "/api/v1/partner/profile/photo/",
            {"photo": _make_image_file("partner_face.jpg", fmt="JPEG")},
            format="multipart",
        )
        self.assertEqual(photo_resp.status_code, status.HTTP_200_OK, photo_resp.data)

        sig_resp = self.client.post(
            "/api/v1/partner/profile/signature/",
            {"signature_data": _make_data_uri_png()},
            format="json",
        )
        self.assertEqual(sig_resp.status_code, status.HTTP_200_OK, sig_resp.data)

        partner_profile = ensure_partner_profile(self.partner)
        self.assertTrue(bool(partner_profile.profile_photo.name))
        self.assertTrue(bool(partner_profile.signature.name))

        party = sync_party_for_partner(self.partner)
        self.assertTrue(bool(party.profile_photo.name))
        self.assertTrue(bool(party.signature.name))

    def test_vendor_self_updates_profile_photo_signature_and_party(self):
        self.client.force_authenticate(user=self.vendor_user)

        resp = self.client.patch(
            "/api/v1/vendor/profile/",
            {"contact_person": "Sujit Kar", "address": "GT Road, Durgapur"},
            format="json",
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        self.assertEqual(resp.data["contact_person"], "Sujit Kar")

        photo_resp = self.client.post(
            "/api/v1/vendor/profile/photo/",
            {"photo": _make_image_file("vendor_logo.png")},
            format="multipart",
        )
        self.assertEqual(photo_resp.status_code, status.HTTP_200_OK, photo_resp.data)

        sig_resp = self.client.post(
            "/api/v1/vendor/profile/signature/",
            {"signature": _make_image_file("vendor_sig.png", mode="RGBA")},
            format="multipart",
        )
        self.assertEqual(sig_resp.status_code, status.HTTP_200_OK, sig_resp.data)

        self.vendor.refresh_from_db()
        self.assertTrue(bool(self.vendor.profile_photo.name))
        self.assertTrue(bool(self.vendor.signature.name))
        party = sync_party_for_vendor(self.vendor)
        self.assertTrue(bool(party.profile_photo.name))
        self.assertTrue(bool(party.signature.name))

    def test_staff_self_updates_profile_photo_signature_and_admin_hr_route_works(self):
        self.client.force_authenticate(user=self.staff_user)

        patch_resp = self.client.patch(
            "/api/v1/staff/profile/",
            {"address": "Burnpur Road, Asansol"},
            format="json",
        )
        self.assertEqual(patch_resp.status_code, status.HTTP_200_OK, patch_resp.data)
        self.assertEqual(patch_resp.data["profile"]["address"], "Burnpur Road, Asansol")

        photo_resp = self.client.post(
            "/api/v1/staff/profile/photo/",
            {"photo": _make_image_file("staff_photo.png")},
            format="multipart",
        )
        self.assertEqual(photo_resp.status_code, status.HTTP_200_OK, photo_resp.data)

        sig_resp = self.client.post(
            "/api/v1/staff/profile/signature/",
            {"signature_data": _make_data_uri_png()},
            format="json",
        )
        self.assertEqual(sig_resp.status_code, status.HTTP_200_OK, sig_resp.data)

        self.employee.refresh_from_db()
        self.assertTrue(bool(self.employee.profile_photo.name))
        self.assertTrue(bool(self.employee.signature.name))
        party = sync_party_for_employee(self.employee)
        self.assertTrue(bool(party.profile_photo.name))
        self.assertTrue(bool(party.signature.name))

        # Admin HR detail + media upload route
        self.client.force_authenticate(user=self.admin)
        hr_get = self.client.get(f"/api/v1/admin/hr/staff/{self.employee.id}/")
        self.assertEqual(hr_get.status_code, status.HTTP_200_OK)
        self.assertTrue(hr_get.data.get("profile_photo_url"))
        self.assertTrue(hr_get.data.get("signature_url"))

        hr_media = self.client.post(
            f"/api/v1/admin/hr/staff/{self.employee.id}/media/",
            {"photo": _make_image_file("staff_admin_override.png")},
            format="multipart",
        )
        self.assertEqual(hr_media.status_code, status.HTTP_200_OK, hr_media.data)

    # ------------------------------------------------------------------
    # Customer creation, KYC promotion, post-activation upload, mobile sign
    # ------------------------------------------------------------------

    def test_admin_customer_media_and_kyc_photo_promotion(self):
        self.client.force_authenticate(user=self.admin)

        media_resp = self.client.post(
            f"/api/v1/admin/customers/{self.customer.id}/media/",
            {
                "photo": _make_image_file("passport_face.png", mode="RGBA"),
                "signature_data": _make_data_uri_png(),
            },
            format="multipart",
        )
        self.assertEqual(media_resp.status_code, status.HTTP_200_OK, media_resp.data)
        self.assertTrue(media_resp.data.get("profile_photo_url"))
        self.assertTrue(media_resp.data.get("signature_url"))

        # Upload CUSTOMER_PHOTO KYC doc with force_review=True, then approve to verify promotion onto profile
        doc = admin_upload_customer_kyc(
            customer=self.other_customer,
            document_type=CustomerKycDocumentType.OTHER,
            category=KycDocumentCategory.CUSTOMER_PHOTO,
            file=_make_image_file("kyc_passport.jpg", fmt="JPEG"),
            performed_by=self.admin,
            force_review=True,
        )
        self.other_customer.refresh_from_db()
        self.assertFalse(bool(self.other_customer.profile_photo.name))

        admin_approve_customer_kyc_document(
            customer=self.other_customer,
            document=doc,
            performed_by=self.admin,
        )
        self.other_customer.refresh_from_db()
        self.assertTrue(bool(self.other_customer.profile_photo.name))
        party = PartyLink.objects.select_related("party").get(
            role_type=PartyLinkRole.CUSTOMER,
            source_pk=self.other_customer.id,
        ).party
        self.assertTrue(bool(party.profile_photo.name))

    def test_post_activation_photo_and_id_proof_upload_plus_mobile_sign_sync(self):
        sub = create_subscription(
            customer=self.customer,
            product=self.product,
            batch=self.batch,
            lucky_id=self.lucky_id,
            tenure_months=12,
            monthly_amount=Decimal("2000.00"),
            total_amount=Decimal("24000.00"),
            status=SubscriptionStatus.ACTIVE,
        )

        self.client.force_authenticate(user=self.admin)

        # Upload CUSTOMER_PHOTO directly onto ACTIVE EMI subscription
        photo_doc_resp = self.client.post(
            f"/api/v1/admin/subscriptions/{sub.id}/documents/",
            {
                "document_type": SubscriptionDocumentType.CUSTOMER_PHOTO,
                "file": _make_image_file("post_active_photo.png"),
                "notes": "Captured after contract activation",
            },
            format="multipart",
        )
        self.assertEqual(photo_doc_resp.status_code, status.HTTP_201_CREATED, photo_doc_resp.data)

        self.customer.refresh_from_db()
        self.assertTrue(bool(self.customer.profile_photo.name))

        # Upload VOTER_ID proof via subscription documents preserving kyc_document_type
        id_doc_resp = self.client.post(
            f"/api/v1/admin/subscriptions/{sub.id}/documents/",
            {
                "document_type": SubscriptionDocumentType.CUSTOMER_KYC_ID,
                "kyc_document_type": "VOTER_ID",
                "document_no": "WB/12/345/678901",
                "file": _make_image_file("voter_id.jpg", fmt="JPEG"),
            },
            format="multipart",
        )
        self.assertEqual(id_doc_resp.status_code, status.HTTP_201_CREATED, id_doc_resp.data)
        self.assertTrue(
            CustomerKycDocument.objects.filter(
                customer=self.customer,
                document_type=CustomerKycDocumentType.VOTER_ID,
            ).exists()
        )

        # Mobile signing link persists signature onto Customer & PartyMaster
        link_resp = self.client.get(f"/api/v1/admin/subscriptions/{sub.id}/signing-link/")
        self.assertEqual(link_resp.status_code, status.HTTP_200_OK)
        token = link_resp.data["token"]

        self.client.logout()
        sign_resp = self.client.post(
            f"/api/v1/public/contracts/sign/{token}/",
            {
                "signature_data": _make_data_uri_png(),
                "customer_name_confirmation": "Aarav Roy",
            },
            format="json",
        )
        self.assertEqual(sign_resp.status_code, status.HTTP_201_CREATED, sign_resp.data)

        self.customer.refresh_from_db()
        self.assertTrue(bool(self.customer.signature.name))
        self.assertIsNotNone(self.customer.signature_updated_at)

        party = PartyLink.objects.select_related("party").get(
            role_type=PartyLinkRole.CUSTOMER,
            source_pk=self.customer.id,
        ).party
        self.assertTrue(bool(party.signature.name))

        # Admin subscription detail serializer reflects all attachments
        self.client.force_authenticate(user=self.admin)
        detail = self.client.get(f"/api/v1/admin/subscriptions/{sub.id}/")
        self.assertEqual(detail.status_code, status.HTTP_200_OK)
        self.assertTrue(detail.data.get("customer_profile_photo_url"))
        self.assertTrue(detail.data.get("customer_signature_url"))
        self.assertTrue(detail.data.get("has_customer_signature"))
        self.assertEqual(detail.data["customer_photo_id_proof"]["document_type"], "VOTER_ID")

    # ------------------------------------------------------------------
    # CRM Party KYC & Media
    # ------------------------------------------------------------------

    def test_crm_party_media_and_kyc_upload_endpoints(self):
        party = sync_party_for_customer(self.customer)
        self.client.force_authenticate(user=self.admin)

        media_resp = self.client.post(
            f"/api/v1/crm/parties/{party.id}/media/",
            {
                "photo": _make_image_file("party_photo.png"),
                "signature": _make_image_file("party_sig.png", mode="RGBA"),
            },
            format="multipart",
        )
        self.assertEqual(media_resp.status_code, status.HTTP_200_OK, media_resp.data)

        kyc_resp = self.client.post(
            f"/api/v1/admin/crm/parties/{party.id}/kyc/",
            {
                "document_type": "PAN",
                "document_number": "ABCDE1234F",
                "file": _make_image_file("pan_card.jpg", fmt="JPEG"),
            },
            format="multipart",
        )
        self.assertEqual(kyc_resp.status_code, status.HTTP_201_CREATED, kyc_resp.data)

        party_detail = self.client.get(f"/api/v1/crm/parties/{party.id}/")
        self.assertEqual(party_detail.status_code, status.HTTP_200_OK, party_detail.data)
        self.assertTrue(party_detail.data["party"].get("profile_photo_url"))
        self.assertTrue(party_detail.data["party"].get("signature_url"))
        self.assertIn("party_kyc", party_detail.data)

    # ------------------------------------------------------------------
    # Official Contract PDF & KYC Annexure across EMI, RENT, LEASE
    # ------------------------------------------------------------------

    def test_contract_pdfs_attach_photo_signature_and_id_proof_across_all_plans(self):
        if importlib.util.find_spec("reportlab") is None:
            self.skipTest("reportlab is not installed in this environment.")

        # Attach RGBA customer photo, signature, and image Photo ID proof (Aadhaar)
        self.customer.profile_photo = _make_image_file("passport_rgba.png", mode="RGBA")
        self.customer.signature = _make_image_file("sig_rgba.png", mode="RGBA")
        self.customer.save()
        sync_party_for_customer(self.customer)

        id_doc = admin_upload_customer_kyc(
            customer=self.customer,
            document_type=CustomerKycDocumentType.AADHAAR,
            notes="ID No: XXXX-XXXX-4321",
            file=_make_image_file("aadhaar.jpg", fmt="JPEG"),
            performed_by=self.admin,
            force_review=True,
        )
        admin_approve_customer_kyc_document(
            customer=self.customer,
            document=id_doc,
            performed_by=self.admin,
        )

        emi_sub = create_subscription(
            customer=self.customer,
            product=self.product,
            batch=self.batch,
            lucky_id=self.lucky_id,
            tenure_months=12,
            monthly_amount=Decimal("2000.00"),
            total_amount=Decimal("24000.00"),
            status=SubscriptionStatus.ACTIVE,
        )
        rent_sub = create_rent_contract(
            customer=self.customer,
            product=self.product,
            tenure_months=6,
            start_date=date(2026, 4, 1),
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
        )
        lease_sub = create_lease_contract(
            customer=self.customer,
            product=self.product,
            tenure_months=12,
            start_date=date(2026, 4, 1),
            security_deposit_percent=Decimal("25.00"),
            performed_by=self.admin,
        )

        att = resolve_contract_identity_attachments(emi_sub)
        self.assertTrue(bool(getattr(att.get("photo_field"), "name", "")))
        self.assertTrue(bool(getattr(att.get("sig_field"), "name", "")))
        self.assertIsNotNone(att.get("id_proof_doc"))
        self.assertEqual(att["id_proof_doc"].document_type, "AADHAAR")

        emi_doc = generate_advance_emi_contract_pdf(subscription=emi_sub, performed_by=self.admin)
        self.assertTrue(emi_doc.file.name)
        rent_doc = generate_contract_pdf_for_subscription(subscription=rent_sub, performed_by=self.admin)
        self.assertTrue(rent_doc.file.name)
        lease_doc = generate_contract_pdf_for_subscription(subscription=lease_sub, performed_by=self.admin)
        self.assertTrue(lease_doc.file.name)

        # Admin PDF endpoint returns valid PDF bytes & SFEMI-compliant wording
        self.client.force_authenticate(user=self.admin)
        admin_pdf = self.client.get(f"/api/v1/admin/subscriptions/{emi_sub.id}/contract-pdf/")
        self.assertEqual(admin_pdf.status_code, status.HTTP_200_OK)
        self.assertTrue(admin_pdf.content.startswith(b"%PDF"))
        self.assertIn(b"SFEMI", admin_pdf.content)
        self.assertNotIn(b"Lucky Plan", admin_pdf.content)
        self.assertNotIn(b"Lucky Draw", admin_pdf.content)
        self.assertNotIn(b"Lucky ID", admin_pdf.content)

        # Customer own contract-pdf download works; another customer gets 404/403
        self.client.force_authenticate(user=self.customer_user)
        cust_pdf = self.client.get(f"/api/v1/customer/subscriptions/{emi_sub.id}/contract-pdf/")
        self.assertEqual(cust_pdf.status_code, status.HTTP_200_OK)
        self.assertTrue(cust_pdf.content.startswith(b"%PDF"))

        self.client.force_authenticate(user=self.customer_user)
        kyc_dl = self.client.get(f"/api/v1/customer/kyc/documents/{id_doc.id}/download/?inline=1")
        self.assertEqual(kyc_dl.status_code, status.HTTP_200_OK)

        self.client.force_authenticate(user=self.other_customer_user)
        forbidden_pdf = self.client.get(f"/api/v1/customer/subscriptions/{emi_sub.id}/contract-pdf/")
        self.assertIn(forbidden_pdf.status_code, (status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND))

        # Verify PDF Photo ID proof fallback box also generates cleanly without crashing
        pdf_cust = create_customer_profile(
            name="PDF ID Customer",
            phone="9000900088",
            email="pdf.id@example.com",
        )
        pdf_cust.profile_photo = _make_image_file("face.jpg", fmt="JPEG")
        pdf_cust.save()
        admin_upload_customer_kyc(
            customer=pdf_cust,
            document_type=CustomerKycDocumentType.PAN,
            notes="ID No: ZXCVB1234K",
            file=_make_pdf_file("pan_scan.pdf"),
            performed_by=self.admin,
        )
        rent_sub_2 = create_rent_contract(
            customer=pdf_cust,
            product=self.product,
            tenure_months=6,
            start_date=date(2026, 4, 1),
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
        )
        rent_doc_2 = generate_contract_pdf_for_subscription(subscription=rent_sub_2, performed_by=self.admin)
        self.assertTrue(rent_doc_2.file.name)


class RemoteHandoverAndAuthorityKycApprovalTests(APITestCase):
    def setUp(self):
        super().setUp()
        self._tmp_media = tempfile.TemporaryDirectory()
        self._media_override = override_settings(MEDIA_ROOT=self._tmp_media.name)
        self._media_override.enable()

        self.admin = create_admin_user(username="kyc_auth_admin", phone="9111100001")
        self.partner = create_partner_user(username="kyc_partner", phone="9111100002")
        self.cust_user = create_customer_user(
            username="remote_kyc_cust",
            phone="9111100003",
            email="remotekyc@example.com",
        )
        self.customer = create_customer_profile(
            user=self.cust_user,
            name="MD Zishan Hussain",
            phone="9111100003",
            email="remotekyc@example.com",
        )

    def tearDown(self):
        self._media_override.disable()
        self._tmp_media.cleanup()
        super().tearDown()

    def test_remote_passport_photo_and_kyc_bundle_handover_sessions(self):
        # 1. Create PASSPORT_PHOTO session
        create_res = self.client.post(
            "/api/v1/public/mobile-handover/sessions/",
            {
                "session_type": "PASSPORT_PHOTO",
                "customer_id": self.customer.id,
                "customer_name": self.customer.name,
                "customer_phone": self.customer.phone,
            },
            format="json",
        )
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED)
        sid = create_res.data["session_id"]
        self.assertEqual(create_res.data["session_type"], "PASSPORT_PHOTO")
        self.assertIn(f"/mobile-handover/{sid}", create_res.data["handover_url"])

        # Reject invalid disguised non-image upload
        bad_file = SimpleUploadedFile("bad.jpg", b"not-an-image-script", content_type="image/jpeg")
        bad_sub = self.client.post(
            f"/api/v1/public/mobile-handover/sessions/{sid}/submit/",
            {"photo_file": bad_file},
            format="multipart",
        )
        self.assertEqual(bad_sub.status_code, status.HTTP_400_BAD_REQUEST)

        # Submit valid passport JPEG
        good_photo = _make_image_file("passport_420x540.jpg", fmt="JPEG", size=(420, 540))
        ok_sub = self.client.post(
            f"/api/v1/public/mobile-handover/sessions/{sid}/submit/",
            {"photo_file": good_photo},
            format="multipart",
        )
        self.assertEqual(ok_sub.status_code, status.HTTP_200_OK)

        poll_res = self.client.get(f"/api/v1/public/mobile-handover/sessions/{sid}/")
        self.assertEqual(poll_res.status_code, status.HTTP_200_OK)
        self.assertEqual(poll_res.data["status"], "COMPLETED")
        self.assertTrue(poll_res.data["data"]["photo_data"].startswith("data:image/jpeg;base64,"))
        self.assertIn("no-store", poll_res.headers.get("Cache-Control", ""))

        # Re-submitting to an already completed session must be blocked (409)
        overwrite_res = self.client.post(
            f"/api/v1/public/mobile-handover/sessions/{sid}/submit/",
            {"photo_file": _make_image_file("override.jpg", fmt="JPEG", size=(420, 540))},
            format="multipart",
        )
        self.assertEqual(overwrite_res.status_code, status.HTTP_409_CONFLICT)

        # Malformed session IDs return 404 cleanly
        bad_id_res = self.client.get("/api/v1/public/mobile-handover/sessions/not-a-valid-hex-id/")
        self.assertEqual(bad_id_res.status_code, status.HTTP_404_NOT_FOUND)

        # 2. Create KYC_BUNDLE session (photo + signature + ID + supporting tenancy doc)
        bundle_res = self.client.post(
            "/api/v1/public/mobile-handover/sessions/",
            {
                "session_type": "KYC_BUNDLE",
                "customer_id": self.customer.id,
                "customer_name": self.customer.name,
                "customer_phone": self.customer.phone,
                "id_doc_type_hint": "AADHAAR",
                "require_supporting_doc": True,
            },
            format="json",
        )
        self.assertEqual(bundle_res.status_code, status.HTTP_201_CREATED)
        bsid = bundle_res.data["session_id"]

        b_submit = self.client.post(
            f"/api/v1/public/mobile-handover/sessions/{bsid}/submit/",
            {
                "photo_file": _make_image_file("portrait.jpg", fmt="JPEG", size=(420, 540)),
                "signature_data": _make_data_uri_png(),
                "id_doc_file": _make_pdf_file("aadhaar_scan.pdf"),
                "id_doc_name": "aadhaar_scan.pdf",
                "id_doc_type": "AADHAAR",
                "supporting_doc_file": _make_pdf_file("rent_agreement.pdf"),
                "supporting_doc_name": "rent_agreement.pdf",
            },
            format="multipart",
        )
        self.assertEqual(b_submit.status_code, status.HTTP_200_OK)

        bpoll = self.client.get(f"/api/v1/public/mobile-handover/sessions/{bsid}/")
        self.assertEqual(bpoll.status_code, status.HTTP_200_OK)
        self.assertEqual(bpoll.data["status"], "COMPLETED")
        self.assertTrue(bpoll.data["data"]["photo_data"].startswith("data:image/jpeg;base64,"))
        self.assertTrue(bpoll.data["data"]["signature_data"].startswith("data:image/png;base64,"))
        self.assertTrue(bpoll.data["data"]["id_doc_data"].startswith("data:application/pdf;base64,"))
        self.assertTrue(bpoll.data["data"]["supporting_doc_data"].startswith("data:application/pdf;base64,"))

        # Critical invariant: remote upload NEVER auto-approves KYC
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.kyc_status, "PENDING")

    def test_authority_kyc_profile_approval_enforces_checks_and_persists_full_profile(self):
        from customers.models import CustomerKycDocument, KycOwnerType, KycReviewAction
        from subscriptions.models import AuditLog

        approve_url = f"/api/v1/admin/customers/{self.customer.id}/approve-kyc-profile/"

        # Partner is refused (403)
        self.client.force_authenticate(user=self.partner)
        forbidden = self.client.post(approve_url, {}, format="multipart")
        self.assertEqual(forbidden.status_code, status.HTTP_403_FORBIDDEN)

        # Admin without personal comparison checkboxes is refused (400)
        self.client.force_authenticate(user=self.admin)
        unchecked = self.client.post(
            approve_url,
            {
                "photo_matches_document": "true",
                "signature_matches_document": "false",
                "documents_checked": "true",
            },
            format="multipart",
        )
        self.assertEqual(unchecked.status_code, status.HTTP_400_BAD_REQUEST)

        # Admin without ID doc / photo / signature is refused (400)
        missing_media = self.client.post(
            approve_url,
            {
                "photo_matches_document": "true",
                "signature_matches_document": "true",
                "documents_checked": "true",
            },
            format="multipart",
        )
        self.assertEqual(missing_media.status_code, status.HTTP_400_BAD_REQUEST)

        # Full successful Authority Approval with ID proof + Supporting Doc + Passport Photo + Signature
        res = self.client.post(
            approve_url,
            {
                "photo_matches_document": "true",
                "signature_matches_document": "true",
                "documents_checked": "true",
                "verification_notes": "Aadhaar photo and signature checked against passport upload.",
                "id_document_type": "AADHAAR",
                "id_document_reference": "XXXX-XXXX-4321",
                "id_document": _make_pdf_file("aadhaar_masked.pdf"),
                "supporting_document": _make_pdf_file("tenancy_agreement.pdf"),
                "passport_photo": _make_image_file("passport_portrait.jpg", fmt="JPEG", size=(420, 540)),
                "signature_data": _make_data_uri_png(),
            },
            format="multipart",
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
        self.assertTrue(res.data["updated"])
        self.assertEqual(res.data["kyc_status"], "VERIFIED")
        self.assertTrue(res.data["kyc_photo_verified"])
        self.assertTrue(res.data["kyc_signature_verified"])
        self.assertTrue(res.data["kyc_documents_verified"])
        self.assertTrue(res.data["is_kyc_approved_profile"])
        self.assertTrue(res.data["profile_photo_url"])
        self.assertTrue(res.data["signature_url"])
        self.assertGreaterEqual(len(res.data["kyc_documents"]), 2)
        self.assertTrue(all(d["status"] == "APPROVED" and d["download_url"] for d in res.data["kyc_documents"]))

        # Database + PartyMaster + Audit checks
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.kyc_status, "VERIFIED")
        self.assertTrue(self.customer.kyc_photo_verified)
        self.assertTrue(self.customer.kyc_signature_verified)
        self.assertTrue(self.customer.kyc_documents_verified)
        self.assertTrue(bool(self.customer.profile_photo))
        self.assertTrue(bool(self.customer.signature))

        self.assertTrue(
            KycReviewAction.objects.filter(
                owner_type=KycOwnerType.CUSTOMER,
                owner_id=self.customer.id,
                action="APPROVE",
            ).exists()
        )
        self.assertTrue(
            AuditLog.objects.filter(
                model_name="Customer",
                object_id=self.customer.id,
                action_type=AuditLog.ActionType.CUSTOMER_KYC_APPROVED,
            ).exists()
        )

        # Contract readiness now passes RENT activation checks
        readiness_res = self.client.get(
            f"/api/v1/admin/customers/{self.customer.id}/contract-readiness/?plan_type=RENT"
        )
        self.assertEqual(readiness_res.status_code, status.HTTP_200_OK)
        self.assertTrue(readiness_res.data["kyc_verified"])
        self.assertTrue(readiness_res.data["can_activate"])

        # Protected inline download serves approved KYC document bytes cleanly
        doc_id = res.data["kyc_documents"][0]["id"]
        dl_res = self.client.get(f"/api/v1/admin/customers/{self.customer.id}/kyc-documents/{doc_id}/download/?inline=1")
        self.assertEqual(dl_res.status_code, status.HTTP_200_OK)

        # Customer search serializer exposes photo, signature, and KYC verification posture
        search_res = self.client.get(f"/api/v1/customers/search/?phone={self.customer.phone}")
        self.assertEqual(search_res.status_code, status.HTTP_200_OK)
        self.assertEqual(search_res.data["count"], 1)
        row = search_res.data["results"][0]
        self.assertTrue(row["profile_photo_url"])
        self.assertTrue(row["signature_url"])
        self.assertTrue(row["kyc_photo_verified"])
        self.assertTrue(row["kyc_signature_verified"])
        self.assertTrue(row["kyc_documents_verified"])
        self.assertTrue(row["is_kyc_approved_profile"])

        # Rejecting clears verification booleans
        rej_res = self.client.post(
            f"/api/v1/admin/customers/{self.customer.id}/kyc-decision/",
            {"status": "REJECTED", "reason": "Document expired upon audit"},
            format="json",
        )
        self.assertEqual(rej_res.status_code, status.HTTP_200_OK)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.kyc_status, "REJECTED")
        self.assertFalse(self.customer.kyc_photo_verified)
        self.assertFalse(self.customer.kyc_signature_verified)
        self.assertFalse(self.customer.kyc_documents_verified)

    def test_single_identity_party_media_sync_all_kyc_and_contract_docs(self):
        import io
        import zipfile
        from accounting.models import Vendor
        from contracts.models import Subscription, SubscriptionDocument
        from crm.models import PartyLink, PartyLinkRole
        from crm.services.party_service import sync_party_for_customer, sync_party_for_vendor
        from customers.services.kyc_workflow_service import admin_upload_vendor_kyc
        from subscriptions.enums import PlanType, SubscriptionDocumentType, SubscriptionStatus
        from tests.helpers import create_batch, create_lucky_id, create_product, create_subscription

        party = sync_party_for_customer(self.customer)
        vendor = Vendor.objects.create(
            name=self.customer.name,
            display_name=self.customer.name,
            phone=self.customer.phone,
            email=self.cust_user.email,
            status="ACTIVE",
        )
        sync_party_for_vendor(vendor, party=party)

        product = create_product()
        batch = create_batch(
            batch_code="SINGLE2026",
            duration_months=12,
            total_slots=100,
            draw_day=10,
            start_date=date(2026, 4, 1),
        )
        lucky_id = create_lucky_id(batch=batch, lucky_number=8)
        sub = create_subscription(
            customer=self.customer,
            product=product,
            batch=batch,
            lucky_id=lucky_id,
            tenure_months=12,
            status=SubscriptionStatus.ACTIVE,
        )
        sub_doc = SubscriptionDocument.objects.create(
            subscription=sub,
            document_type=SubscriptionDocumentType.RENT_CONTRACT_PDF,
            file=_make_pdf_file("signed_rent_agreement.pdf"),
            notes="Rent agreement attached to contract",
        )
        admin_upload_vendor_kyc(
            vendor=vendor,
            document_type="GST_CERTIFICATE",
            file=_make_pdf_file("vendor_gst.pdf"),
            performed_by=self.admin,
        )

        self.client.force_authenticate(user=self.admin)

        # 1. Uploading from Party updates Customer AND sibling Vendor
        party_media_res = self.client.post(
            f"/api/v1/crm/parties/{party.id}/media/",
            {
                "photo": _make_image_file("single_passport.jpg", fmt="JPEG", size=(420, 540)),
                "signature": _make_image_file("single_sig.png", mode="RGBA"),
            },
            format="multipart",
        )
        self.assertEqual(party_media_res.status_code, status.HTTP_200_OK, party_media_res.data)
        self.customer.refresh_from_db()
        vendor.refresh_from_db()
        self.assertTrue(bool(self.customer.profile_photo.name))
        self.assertTrue(bool(self.customer.signature.name))
        self.assertTrue(bool(vendor.profile_photo.name))
        self.assertTrue(bool(vendor.signature.name))

        # 2. Approving Customer KYC profile with updated signature syncs to Party AND sibling Vendor
        approve_res = self.client.post(
            f"/api/v1/admin/customers/{self.customer.id}/approve-kyc-profile/",
            {
                "photo_matches_document": "true",
                "signature_matches_document": "true",
                "documents_checked": "true",
                "verification_notes": "Checked via Party 360 single identity flow",
                "id_document_type": "AADHAAR",
                "id_document": _make_image_file("aadhaar_id.jpg", fmt="JPEG"),
                "signature_data": _make_data_uri_png(),
            },
            format="multipart",
        )
        self.assertEqual(approve_res.status_code, status.HTTP_200_OK, approve_res.data)
        vendor.refresh_from_db()
        party.refresh_from_db()
        self.assertTrue(bool(party.signature.name))
        self.assertTrue(bool(vendor.signature.name))

        # 3. Party KYC endpoint returns unified media, customer_profile, all_kyc_documents, and contract other_documents
        kyc_res = self.client.get(f"/api/v1/admin/crm/parties/{party.id}/kyc/")
        self.assertEqual(kyc_res.status_code, status.HTTP_200_OK, kyc_res.data)
        self.assertTrue(kyc_res.data["kyc_available"])
        self.assertTrue(kyc_res.data["media"]["profile_photo_url"])
        self.assertTrue(kyc_res.data["media"]["signature_url"])
        self.assertTrue(kyc_res.data["customer_profile"]["is_kyc_approved_profile"])
        owner_types_in_kyc = {row["owner_type"] for row in kyc_res.data["all_kyc_documents"]}
        self.assertIn("CUSTOMER", owner_types_in_kyc)
        self.assertIn("VENDOR", owner_types_in_kyc)
        self.assertTrue(
            any(row["source"] == "subscription" and row["id"] == sub_doc.id for row in kyc_res.data["other_documents"])
        )

        # 4. Source-disambiguated inline download for subscription doc works cleanly
        dl = self.client.get(f"/api/v1/admin/documents/{sub_doc.id}/download/?source=subscription&inline=1")
        self.assertEqual(dl.status_code, status.HTTP_200_OK)
        self.assertIn("inline", dl.get("Content-Disposition", ""))

        # 5. Party ZIP archive bundles media + all role KYC docs + contract docs
        arc = self.client.get(f"/api/v1/crm/parties/{party.id}/archive/")
        self.assertEqual(arc.status_code, status.HTTP_200_OK)
        with zipfile.ZipFile(io.BytesIO(arc.content), "r") as zf:
            names = set(zf.namelist())
        self.assertTrue(any(n.startswith("media/profile_photo") for n in names))
        self.assertTrue(any(n.startswith("media/signature") for n in names))
        self.assertTrue(any(n.startswith("documents/customer/") for n in names))
        self.assertTrue(any(n.startswith("documents/vendor/") for n in names))
        self.assertTrue(any(n.startswith("documents/contracts/") for n in names))
