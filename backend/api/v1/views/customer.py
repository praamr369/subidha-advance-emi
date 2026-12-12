from django.core.exceptions import ValidationError as DjangoValidationError
from django.db.models import Count, Prefetch, Q, Sum
from django.http import FileResponse, Http404, HttpResponse
from rest_framework import status
from rest_framework.parsers import MultiPartParser, FormParser, JSONParser
from rest_framework.response import Response
from rest_framework.views import APIView

from core.upload_security import UploadValidationError, validate_upload
from crm.services.party_service import build_media_url, save_party_media
from api.v1.permissions import IsCustomer
from api.v1.serializers.customer_profile import CustomerProfileSerializer
from api.v1.serializers.customers import (
    CustomerKycDocumentReadSerializer,
    CustomerKycDocumentUploadSerializer,
    CustomerReferralCreateSerializer,
    CustomerReferralReadSerializer,
    CustomerSearchSerializer,
)
from api.v1.serializers.delivery import CustomerSubscriptionDeliveryReadSerializer
from api.v1.serializers.payment import PaymentSerializer
from api.v1.serializers.support_requests import (
    CustomerSupportRequestCreateSerializer,
    CustomerSupportRequestReadSerializer,
)
from api.v1.serializers.subscription import (
    CustomerDashboardSubscriptionSerializer,
    SubscriptionDetailSerializer,
    SubscriptionListSerializer,
)
from subscriptions.models import (
    AuditLog,
    Customer,
    CustomerKycDocument,
    CustomerReferral,
    CustomerSupportRequest,
    Emi,
    EmiStatus,
    MONEY_ZERO,
    Payment,
    SubscriptionDelivery,
    SubscriptionStatus,
)
from customers.services.customer_support_service import (
    create_customer_support_request,
)
from customers.services.customer_account_service import build_customer_profile_summary
from customers.services.customer_service import (
    approve_kyc,
    create_kyc_update_request,
    create_referral,
    reject_kyc,
)
from subscriptions.services.dashboard_canonical_financial_summary_service import (
    get_dashboard_summary,
)
from subscriptions.services.dashboard_scopes import CustomerScope
from deliveries.services.delivery_service import (
    build_delivery_report_summary,
    get_subscription_delivery_prefetch,
)
from contracts.services.document_pdf_service import render_delivery_handover_pdf
from core.services.operational_visibility import get_payment_collection_totals
from subscriptions.services.subscription_financial_service import (
    get_subscription_detail_queryset,
)


def _get_customer_or_404_response(request):
    customer = getattr(request.user, "customer_profile", None)
    if customer is None:
        return None, Response(
            {"error": "customer profile missing"},
            status=status.HTTP_404_NOT_FOUND,
        )
    return customer, None


def _customer_subscription_queryset(customer):
    emi_queryset = (
        Emi.objects.select_related("subscription")
        .prefetch_related("payments")
        .order_by("month_no", "due_date", "id")
    )

    return (
        customer.subscriptions.select_related(
            "batch",
            "product",
            "lucky_id",
            "partner",
            "rent_profile",
            "lease_profile",
        )
        .prefetch_related(
            Prefetch("emis", queryset=emi_queryset),
            get_subscription_delivery_prefetch(),
            "contract_items",
            "rent_lease_demands",
        )
        .order_by("-created_at", "-id")
    )


def _customer_subscription_detail_queryset(customer):
    return get_subscription_detail_queryset().filter(customer=customer)


def _customer_delivery_queryset(customer):
    return (
        SubscriptionDelivery.objects.select_related(
            "subscription",
            "subscription__customer",
            "subscription__product",
            "subscription__batch",
            "subscription__lucky_id",
        )
        .filter(subscription__customer=customer)
        .order_by("-created_at", "-id")
    )


def _customer_payment_queryset(customer):
    return (
        Payment.objects.select_related(
            "customer",
            "subscription",
            "subscription__product",
            "subscription__batch",
            "subscription__partner",
            "subscription__lucky_id",
            "emi",
            "collected_by",
            "verified_by",
        )
        .filter(customer=customer)
        .order_by("-payment_date", "-id")
    )


def _customer_support_request_queryset(customer):
    return (
        CustomerSupportRequest.objects.select_related(
            "customer",
            "payment",
            "subscription",
        )
        .filter(customer=customer)
        .order_by("-created_at", "-id")
    )


def _money_string(value) -> str:
    return f"{value or MONEY_ZERO:.2f}"


class CustomerDashboard(APIView):
    permission_classes = [IsCustomer]

    def get(self, request):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        from customers.services.customer_account_service import build_customer_product_posture

        dashboard = get_dashboard_summary(CustomerScope(), request.user)

        return Response(
            {
                **dashboard.identity,
                "summary": dashboard.summary,
                # EMI + rent/lease + direct sale in one shape (same helper as admin).
                "product_posture": build_customer_product_posture(customer),
                "subscriptions": CustomerDashboardSubscriptionSerializer(
                    dashboard.subscriptions,
                    many=True,
                    context={
                        "request": request,
                        "use_canonical_financial_summary": True,
                    },
                ).data,
            }
        )


class CustomerProfileView(APIView):
    permission_classes = [IsCustomer]

    def get(self, request):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        serializer = CustomerProfileSerializer(customer, context={"request": request})
        return Response(serializer.data)

    def patch(self, request):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        serializer = CustomerProfileSerializer(
            customer,
            data=request.data,
            partial=True,
            context={"request": request},
        )
        serializer.is_valid(raise_exception=True)
        customer = serializer.save()

        response_serializer = CustomerProfileSerializer(
            customer,
            context={"request": request},
        )
        payload = response_serializer.data
        payload["detail"] = "Customer profile updated successfully."
        payload["summary"] = build_customer_profile_summary(customer)
        return Response(payload, status=status.HTTP_200_OK)


class CustomerSubscriptionListView(APIView):
    permission_classes = [IsCustomer]

    def get(self, request):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        subscriptions = _customer_subscription_detail_queryset(customer).order_by(
            "-created_at", "-id"
        )

        status_filter = (request.query_params.get("status") or "").strip()
        if status_filter:
            subscriptions = subscriptions.filter(status=status_filter)

        return Response(
            {
                "count": subscriptions.count(),
                "results": SubscriptionListSerializer(
                    subscriptions,
                    many=True,
                    context={
                        "request": request,
                        "use_canonical_financial_summary": True,
                    },
                ).data,
            }
        )


class CustomerSubscriptionDetailView(APIView):
    permission_classes = [IsCustomer]

    def get(self, request, pk):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        subscription = _customer_subscription_detail_queryset(customer).filter(
            pk=pk
        ).first()

        if subscription is None:
            return Response(
                {"error": "subscription not found"},
                status=status.HTTP_404_NOT_FOUND,
            )

        return Response(
            SubscriptionDetailSerializer(
                subscription,
                context={"request": request},
            ).data
        )


class CustomerPaymentListView(APIView):
    permission_classes = [IsCustomer]

    def get(self, request):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        payments = _customer_payment_queryset(customer)

        subscription_id = (request.query_params.get("subscription") or "").strip()
        emi_id = (request.query_params.get("emi") or "").strip()
        method = (request.query_params.get("method") or "").strip()

        if subscription_id:
            if subscription_id.isdigit():
                payments = payments.filter(subscription_id=int(subscription_id))
            else:
                payments = payments.none()

        if emi_id:
            if emi_id.isdigit():
                payments = payments.filter(emi_id=int(emi_id))
            else:
                payments = payments.none()

        if method:
            payments = payments.filter(method=method)

        collection_totals = get_payment_collection_totals(payments)

        return Response(
            {
                "count": payments.count(),
                "total_paid_amount": _money_string(collection_totals["active_amount"]),
                "recorded_amount_total": _money_string(collection_totals["gross_amount"]),
                "reversed_amount_total": _money_string(collection_totals["reversed_amount"]),
                "active_payment_count": collection_totals["active_count"],
                "reversed_payment_count": collection_totals["reversed_count"],
                "results": PaymentSerializer(payments, many=True).data,
            }
        )


class CustomerPaymentDetailView(APIView):
    permission_classes = [IsCustomer]

    def get(self, request, pk):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        payment = _customer_payment_queryset(customer).filter(pk=pk).first()
        if payment is None:
            return Response(
                {"error": "payment not found"},
                status=status.HTTP_404_NOT_FOUND,
            )

        return Response(PaymentSerializer(payment).data)


class CustomerDeliveryListView(APIView):
    permission_classes = [IsCustomer]

    def get(self, request):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        queryset = _customer_delivery_queryset(customer)

        status_filter = (request.query_params.get("status") or "").strip().upper()
        subscription_filter = (request.query_params.get("subscription") or "").strip()

        if status_filter:
            queryset = queryset.filter(status=status_filter)

        if subscription_filter:
            if subscription_filter.isdigit():
                queryset = queryset.filter(subscription_id=int(subscription_filter))
            else:
                queryset = queryset.none()

        serializer = CustomerSubscriptionDeliveryReadSerializer(queryset[:100], many=True)
        results = list(serializer.data)
        summary = build_delivery_report_summary(queryset)

        if not subscription_filter:
            from billing.models import DirectSale
            ds_qs = (
                DirectSale.objects.filter(customer=customer, delivery_required=True)
                .prefetch_related("lines__product")
                .order_by("-sale_date", "-id")
            )
            for ds in ds_qs:
                ds_status = (
                    "DELIVERED"
                    if ds.status in ("DELIVERED", "INVOICED")
                    else ("CANCELLED" if "CANCELLED" in ds.status else "PENDING")
                )
                summary["total"] = (summary.get("total") or 0) + 1
                if ds_status == "DELIVERED":
                    summary["delivered"] = (summary.get("delivered") or 0) + 1
                elif ds_status == "PENDING":
                    summary["pending"] = (summary.get("pending") or 0) + 1
                elif ds_status == "CANCELLED":
                    summary["cancelled"] = (summary.get("cancelled") or 0) + 1

                if status_filter and status_filter != ds_status:
                    continue

                addr_parts = [
                    ds.delivery_snapshot_address_line1 or customer.address or "",
                    ds.delivery_snapshot_address_line2 or "",
                    ds.delivery_snapshot_city or customer.city or "",
                    ds.delivery_snapshot_state or customer.state or "",
                    ds.delivery_snapshot_pincode or customer.pincode or "",
                ]
                full_address = ", ".join(p for p in addr_parts if p)

                first_line = ds.lines.first()
                prod_name = (
                    first_line.product.name
                    if (first_line and first_line.product)
                    else (first_line.description if first_line else "Direct Sale Products")
                )
                if ds.lines.count() > 1:
                    prod_name += f" (+{ds.lines.count() - 1} more items)"

                results.append({
                    "id": 100000 + ds.id,
                    "subscription": None,
                    "subscription_id": None,
                    "subscription_number": ds.sale_no,
                    "customer_id": customer.id,
                    "customer_name": ds.customer_name_snapshot or customer.name,
                    "customer_phone": ds.customer_phone_snapshot or customer.phone,
                    "product_id": first_line.product_id if (first_line and first_line.product_id) else None,
                    "product_name": prod_name,
                    "product_code": first_line.product.sku if (first_line and first_line.product) else "",
                    "batch_id": None,
                    "batch_code": None,
                    "lucky_id": None,
                    "lucky_number": None,
                    "status": ds_status,
                    "delivery_reference": ds.delivery_reference or ds.sale_no,
                    "scheduled_date": ds.sale_date.isoformat() if ds.sale_date else None,
                    "dispatched_at": None,
                    "out_for_delivery_at": None,
                    "delivered_at": ds.delivered_at.isoformat() if ds.delivered_at else (ds.created_at.isoformat() if ds_status == "DELIVERED" else None),
                    "failed_at": None,
                    "cancelled_at": None,
                    "return_requested_at": None,
                    "returned_at": None,
                    "receiver_name": ds.customer_name_snapshot or customer.name,
                    "receiver_phone": ds.customer_phone_snapshot or customer.phone,
                    "delivery_address_snapshot": full_address,
                    "notes": f"Direct Sale #{ds.sale_no}",
                    "failure_reason": "",
                    "created_at": ds.created_at.isoformat(),
                    "updated_at": ds.updated_at.isoformat(),
                    "fulfillment_status": ds_status,
                    "is_terminal": ds_status in ("DELIVERED", "CANCELLED"),
                    "is_active_delivery": ds_status not in ("DELIVERED", "CANCELLED"),
                    "inventory_stock_status": "FULFILLED" if ds_status == "DELIVERED" else "PENDING",
                    "inventory_available_qty": None,
                    "is_direct_sale": True,
                    "direct_sale_id": ds.id,
                })

        return Response(
            {
                "count": len(results),
                "summary": summary,
                "results": results,
            }
        )


class CustomerDeliveryDetailView(APIView):
    permission_classes = [IsCustomer]

    def get(self, request, pk):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        if pk >= 100000:
            from billing.models import DirectSale
            ds = (
                DirectSale.objects.filter(customer=customer, id=pk - 100000)
                .prefetch_related("lines__product")
                .first()
            )
            if ds is None:
                return Response(
                    {"error": "delivery not found"},
                    status=status.HTTP_404_NOT_FOUND,
                )
            ds_status = (
                "DELIVERED"
                if ds.status in ("DELIVERED", "INVOICED")
                else ("CANCELLED" if "CANCELLED" in ds.status else "PENDING")
            )
            addr_parts = [
                ds.delivery_snapshot_address_line1 or customer.address or "",
                ds.delivery_snapshot_address_line2 or "",
                ds.delivery_snapshot_city or customer.city or "",
                ds.delivery_snapshot_state or customer.state or "",
                ds.delivery_snapshot_pincode or customer.pincode or "",
            ]
            full_address = ", ".join(p for p in addr_parts if p)
            first_line = ds.lines.first()
            prod_name = (
                first_line.product.name
                if (first_line and first_line.product)
                else (first_line.description if first_line else "Direct Sale Products")
            )
            if ds.lines.count() > 1:
                prod_name += f" (+{ds.lines.count() - 1} more items)"

            return Response({
                "id": pk,
                "subscription": None,
                "subscription_id": None,
                "subscription_number": ds.sale_no,
                "customer_id": customer.id,
                "customer_name": ds.customer_name_snapshot or customer.name,
                "customer_phone": ds.customer_phone_snapshot or customer.phone,
                "product_id": first_line.product_id if (first_line and first_line.product_id) else None,
                "product_name": prod_name,
                "product_code": first_line.product.sku if (first_line and first_line.product) else "",
                "batch_id": None,
                "batch_code": None,
                "lucky_id": None,
                "lucky_number": None,
                "status": ds_status,
                "delivery_reference": ds.delivery_reference or ds.sale_no,
                "scheduled_date": ds.sale_date.isoformat() if ds.sale_date else None,
                "dispatched_at": None,
                "out_for_delivery_at": None,
                "delivered_at": ds.delivered_at.isoformat() if ds.delivered_at else (ds.created_at.isoformat() if ds_status == "DELIVERED" else None),
                "failed_at": None,
                "cancelled_at": None,
                "return_requested_at": None,
                "returned_at": None,
                "receiver_name": ds.customer_name_snapshot or customer.name,
                "receiver_phone": ds.customer_phone_snapshot or customer.phone,
                "delivery_address_snapshot": full_address,
                "notes": f"Direct Sale #{ds.sale_no}",
                "failure_reason": "",
                "created_at": ds.created_at.isoformat(),
                "updated_at": ds.updated_at.isoformat(),
                "fulfillment_status": ds_status,
                "is_terminal": ds_status in ("DELIVERED", "CANCELLED"),
                "is_active_delivery": ds_status not in ("DELIVERED", "CANCELLED"),
                "inventory_stock_status": "FULFILLED" if ds_status == "DELIVERED" else "PENDING",
                "inventory_available_qty": None,
                "is_direct_sale": True,
                "direct_sale_id": ds.id,
            })

        delivery = _customer_delivery_queryset(customer).filter(pk=pk).first()
        if delivery is None:
            return Response(
                {"error": "delivery not found"},
                status=status.HTTP_404_NOT_FOUND,
            )

        return Response(CustomerSubscriptionDeliveryReadSerializer(delivery).data)


class CustomerDeliveryPdfView(APIView):
    permission_classes = [IsCustomer]

    def get(self, request, pk):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        if pk >= 100000:
            from billing.models import DirectSale, BillingInvoice
            from contracts.services.document_pdf_service import render_invoice_pdf
            ds = DirectSale.objects.filter(customer=customer, id=pk - 100000).first()
            if ds is None:
                return Response({"detail": "Delivery not found."}, status=status.HTTP_404_NOT_FOUND)
            inv = BillingInvoice.objects.filter(direct_sale=ds).order_by("-id").first()
            if inv:
                pdf_bytes = render_invoice_pdf(invoice=inv)
                response = HttpResponse(pdf_bytes, content_type="application/pdf")
                response["Content-Disposition"] = f'attachment; filename="delivery-invoice-{ds.sale_no}.pdf"'
                return response
            return Response({"detail": "Delivery invoice not ready."}, status=status.HTTP_400_BAD_REQUEST)

        delivery = _customer_delivery_queryset(customer).filter(pk=pk).first()
        if delivery is None:
            return Response({"detail": "Delivery not found."}, status=status.HTTP_404_NOT_FOUND)
        pdf_bytes = render_delivery_handover_pdf(delivery=delivery)
        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        response["Content-Disposition"] = (
            f'attachment; filename="delivery-{delivery.delivery_reference or delivery.id}.pdf"'
        )
        return response


class CustomerSupportRequestListCreateView(APIView):
    permission_classes = [IsCustomer]

    def get(self, request):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        queryset = _customer_support_request_queryset(customer)

        status_filter = (request.query_params.get("status") or "").strip().upper()
        category_filter = (request.query_params.get("category") or "").strip().upper()

        if status_filter:
            queryset = queryset.filter(status=status_filter)

        if category_filter:
            queryset = queryset.filter(category=category_filter)

        serializer = CustomerSupportRequestReadSerializer(queryset[:50], many=True)

        return Response(
            {
                "count": queryset.count(),
                "results": serializer.data,
            }
        )

    def post(self, request):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        serializer = CustomerSupportRequestCreateSerializer(
            data=request.data,
            context={"customer": customer},
        )
        serializer.is_valid(raise_exception=True)

        try:
            support_request = create_customer_support_request(
                customer=customer,
                category=serializer.validated_data["category"],
                message=serializer.validated_data["message"],
                payment=serializer.validated_data.get("payment"),
                subscription=serializer.validated_data.get("subscription"),
                performed_by=request.user,
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return Response(
            {
                "detail": "Support request submitted successfully.",
                "request": CustomerSupportRequestReadSerializer(support_request).data,
            },
            status=status.HTTP_201_CREATED,
        )


class CustomerSupportRequestDetailView(APIView):
    permission_classes = [IsCustomer]

    def get(self, request, pk):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        support_request = _customer_support_request_queryset(customer).filter(pk=pk).first()
        if support_request is None:
            return Response(
                {"error": "support request not found"},
                status=status.HTTP_404_NOT_FOUND,
            )

        return Response(CustomerSupportRequestReadSerializer(support_request).data)


# ---------------------------------------------------------------------------
# Phase 1 – Customer Self-Service: Photo, KYC, Referrals
# ---------------------------------------------------------------------------

class CustomerPhotoUploadView(APIView):
    """
    POST /api/v1/customer/profile/photo/

    Customer uploads or replaces their profile photo.
    Audited. Does not touch financial records.
    """

    permission_classes = [IsCustomer]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        photo = request.FILES.get("photo") or request.FILES.get("profile_photo") or request.FILES.get("file")
        if not photo:
            return Response(
                {"detail": "Photo file is required. Send as 'photo' in multipart/form-data."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        old_photo = customer.profile_photo
        try:
            save_party_media(
                customer,
                photo_file=photo,
                performed_by=request.user,
            )
        except DjangoValidationError as exc:
            msg = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": msg}, status=status.HTTP_400_BAD_REQUEST)

        if old_photo and old_photo.name != getattr(customer.profile_photo, "name", None):
            try:
                old_photo.delete(save=False)
            except Exception:
                pass  # Non-fatal – orphaned files can be cleaned up later

        photo_url = build_media_url(customer.profile_photo, request)

        return Response(
            {
                "detail": "Profile photo updated.",
                "photo_url": photo_url,
                "profile_photo_url": photo_url,
            },
            status=status.HTTP_200_OK,
        )


class CustomerSignatureUploadView(APIView):
    """
    POST /api/v1/customer/profile/signature/

    Customer draws or uploads their signature and persists it to both the Customer
    profile and linked CRM PartyMaster for contract use.
    """

    permission_classes = [IsCustomer]
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def post(self, request):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        sig_file = request.FILES.get("signature") or request.FILES.get("file")
        sig_data = request.data.get("signature_data")
        if not sig_file and not (sig_data and str(sig_data).strip()):
            return Response(
                {"detail": "Signature file or base64 signature_data is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        old_sig = customer.signature
        try:
            result = save_party_media(
                customer,
                signature_file=sig_file,
                signature_data=sig_data,
                performed_by=request.user,
            )
        except DjangoValidationError as exc:
            msg = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": msg}, status=status.HTTP_400_BAD_REQUEST)

        if old_sig and old_sig.name != getattr(customer.signature, "name", None):
            try:
                old_sig.delete(save=False)
            except Exception:
                pass

        signature_url = build_media_url(customer.signature, request)
        party = result.get("party")
        return Response(
            {
                "detail": "Signature saved to your profile.",
                "signature_url": signature_url,
                "signature_updated_at": (
                    customer.signature_updated_at.isoformat()
                    if customer.signature_updated_at
                    else None
                ),
                "party_id": getattr(party, "id", None),
            },
            status=status.HTTP_200_OK,
        )


class CustomerKycDocumentDownloadView(APIView):
    """
    GET /api/v1/customer/kyc/documents/<doc_id>/download/

    Authenticated customer download strictly scoped to the requesting customer.
    """

    permission_classes = [IsCustomer]

    def get(self, request, doc_id: int):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        doc = CustomerKycDocument.objects.filter(pk=doc_id, customer=customer).first()
        if doc is None or not doc.file:
            raise Http404("KYC document not found.")

        filename = (
            getattr(doc, "original_filename", None)
            or (doc.file.name.split("/")[-1] if doc.file.name else None)
            or f"kyc-{doc.id}"
        ).strip()
        inline = str(request.query_params.get("inline") or "").strip().lower() in ("1", "true", "yes")
        return FileResponse(doc.file.open("rb"), as_attachment=not inline, filename=filename)


class CustomerKycDocumentListView(APIView):
    """
    GET /api/v1/customer/kyc/documents/

    Customer views own KYC documents.
    """

    permission_classes = [IsCustomer]

    def get(self, request):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        docs = (
            CustomerKycDocument.objects.filter(customer=customer)
            .select_related("reviewed_by")
            .order_by("-created_at")
        )
        return Response(
            {
                "count": docs.count(),
                "kyc_status": customer.kyc_status,
                "results": CustomerKycDocumentReadSerializer(
                    docs, many=True, context={"request": request}
                ).data,
            }
        )


class CustomerKycDocumentView(APIView):
    """
    GET/POST /api/v1/customer/kyc-documents/
    """

    permission_classes = [IsCustomer]
    parser_classes = [MultiPartParser, FormParser]

    def get(self, request):
        return CustomerKycDocumentListView().get(request)

    def post(self, request):
        return CustomerKycUpdateRequestView().post(request)


class CustomerKycUpdateRequestView(APIView):
    """
    POST /api/v1/customer/kyc/request-update/

    Customer submits a KYC document for review.
    Status is set to SUBMITTED – never auto-approved.
    """

    permission_classes = [IsCustomer]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        serializer = CustomerKycDocumentUploadSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            doc = create_kyc_update_request(
                customer,
                document_type=serializer.validated_data["document_type"],
                file=serializer.validated_data["file"],
                notes=serializer.validated_data.get("notes", ""),
                uploaded_by=request.user,
                category=serializer.validated_data.get("category", ""),
            )
        except Exception as exc:
            return Response(
                {"detail": str(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )

        customer.refresh_from_db(fields=["kyc_status"])
        return Response(
            {
                "detail": "KYC document submitted for review. Admin approval required.",
                "kyc_status": customer.kyc_status,
                "document": CustomerKycDocumentReadSerializer(
                    doc, context={"request": request}
                ).data,
            },
            status=status.HTTP_201_CREATED,
        )


class CustomerReferralListView(APIView):
    """
    GET /api/v1/customer/referrals/

    Customer views own referrals (customers they referred).
    Commission is shown only if commission is enabled on the referral record.
    """

    permission_classes = [IsCustomer]

    def get(self, request):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        referrals = (
            CustomerReferral.objects.filter(referrer=customer)
            .select_related("referred", "referred__user")
            .order_by("-created_at")
        )

        total_commission_approved = sum(
            r.commission_amount
            for r in referrals
            if r.commission_approved
        )

        return Response(
            {
                "count": referrals.count(),
                "commission_summary": {
                    "total_referrals": referrals.count(),
                    "approved_commissions": referrals.filter(commission_approved=True).count(),
                    "total_approved_commission_amount": str(total_commission_approved),
                },
                "results": CustomerReferralReadSerializer(referrals, many=True).data,
            }
        )


class CustomerReferralCreateView(APIView):
    """
    POST /api/v1/customer/referrals/

    Customer creates a referral.  Commission is NOT auto-enabled.
    """

    permission_classes = [IsCustomer]
    parser_classes = [JSONParser]

    def post(self, request):
        customer, error_response = _get_customer_or_404_response(request)
        if error_response is not None:
            return error_response

        serializer = CustomerReferralCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        referred_id = serializer.validated_data["referred_customer_id"]
        try:
            referred = Customer.objects.get(pk=referred_id)
        except Customer.DoesNotExist:
            return Response(
                {"detail": "Referred customer not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        try:
            referral = create_referral(
                customer,
                referred,
                created_by=request.user,
                notes=serializer.validated_data.get("notes", ""),
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return Response(
            {
                "detail": "Referral recorded. Commission requires admin approval.",
                "referral": CustomerReferralReadSerializer(referral).data,
            },
            status=status.HTTP_201_CREATED,
        )
