from django.db.models import Q
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework import permissions, serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView

from api.v1.permissions import IsAdmin
from billing.services.direct_sale_delivery_queue import (
    DIRECT_SALE_SUCCESS_TERMINAL_STATUSES,
    apply_direct_sale_case_filters,
    direct_sale_delivery_cases_queryset,
    merge_delivery_summaries,
    serialize_direct_sale_delivery_case,
)
from service_desk.models import ServiceDeskCase, ServiceDeskCaseStatus, ServiceDeskCaseType
from api.v1.serializers.delivery import (
    AdminDeliveryDirectSaleSourceSerializer,
    AdminDeliveryDirectSaleSourcesQuerySerializer,
    AdminDeliverySourceSubscriptionsQuerySerializer,
    AdminDeliverySourceSubscriptionSerializer,
    AdminSubscriptionDeliveryCreateSerializer,
    AdminSubscriptionDeliveryMarkDeliveredSerializer,
    AdminSubscriptionDeliveryReadSerializer,
    AdminSubscriptionDeliveryReasonSerializer,
    AdminSubscriptionDeliveryTransitionSerializer,
    AdminSubscriptionDeliveryUpdateSerializer,
    AdminSubscriptionDeliverySplitSerializer,
)
from billing.models import DirectSale, DirectSaleStatus
from billing.services.direct_sale_delivery_bridge_service import sync_direct_sale_delivery_case
from billing.services.direct_sale_delivery_actions import (
    add_direct_sale_delivery_note,
    approve_direct_sale_delivery_payment_exception,
    cancel_direct_sale_delivery,
    dispatch_direct_sale_delivery,
    mark_direct_sale_delivered,
    schedule_direct_sale_delivery,
    update_direct_sale_delivery_metadata,
)
from subscriptions.models import DeliveryStatus, Subscription, SubscriptionDelivery
from deliveries.services.delivery_service import get_subscription_delivery_prefetch
from contracts.services.document_pdf_service import render_delivery_handover_pdf
from deliveries.services.delivery_service import (
    build_delivery_report_summary,
    cancel_subscription_delivery,
    check_delivery_eligibility,
    create_subscription_delivery,
    get_delivery_queryset,
    mark_subscription_delivery_delivered,
    mark_subscription_delivery_failed,
    mark_subscription_delivery_returned,
    request_subscription_delivery_return,
    transition_subscription_delivery_status,
    update_subscription_delivery_metadata,
    split_subscription_delivery,
)
from contracts.services.operational_cancellation_service import record_delivery_cancellation_audit


def _apply_delivery_filters(queryset, request):
    q = (request.query_params.get("q") or "").strip()
    status_filter = (request.query_params.get("status") or "").strip().upper()
    customer_filter = (request.query_params.get("customer") or "").strip()
    subscription_filter = (request.query_params.get("subscription") or "").strip()
    batch_filter = (request.query_params.get("batch") or "").strip()
    bucket = (request.query_params.get("bucket") or "").strip().upper()
    date_from = (request.query_params.get("date_from") or "").strip()
    date_to = (request.query_params.get("date_to") or "").strip()

    if status_filter and status_filter in DeliveryStatus.values:
        queryset = queryset.filter(status=status_filter)

    if customer_filter:
        if customer_filter.isdigit():
            queryset = queryset.filter(subscription__customer_id=int(customer_filter))
        else:
            queryset = queryset.none()

    if subscription_filter:
        if subscription_filter.isdigit():
            queryset = queryset.filter(subscription_id=int(subscription_filter))
        else:
            queryset = queryset.none()

    if batch_filter:
        if batch_filter.isdigit():
            queryset = queryset.filter(subscription__batch_id=int(batch_filter))
        else:
            queryset = queryset.none()

    if bucket == "DELIVERED":
        queryset = queryset.filter(status=DeliveryStatus.DELIVERED)
    elif bucket == "READY_DISPATCH":
        queryset = queryset.filter(status=DeliveryStatus.SCHEDULED)
    elif bucket == "PENDING":
        queryset = queryset.filter(
            status__in=[
                DeliveryStatus.PENDING,
                DeliveryStatus.SCHEDULED,
                DeliveryStatus.DISPATCHED,
                DeliveryStatus.OUT_FOR_DELIVERY,
                DeliveryStatus.RETURN_REQUESTED,
            ]
        )

    if date_from:
        queryset = queryset.filter(created_at__date__gte=date_from)

    if date_to:
        queryset = queryset.filter(created_at__date__lte=date_to)

    if q:
        filters = (
            Q(delivery_reference__icontains=q)
            | Q(receiver_name__icontains=q)
            | Q(receiver_phone__icontains=q)
            | Q(delivery_address_snapshot__icontains=q)
            | Q(notes__icontains=q)
            | Q(failure_reason__icontains=q)
            | Q(subscription__customer__name__icontains=q)
            | Q(subscription__customer__phone__icontains=q)
            | Q(subscription__product__name__icontains=q)
            | Q(subscription__batch__batch_code__icontains=q)
        )
        if q.isdigit():
            filters = filters | Q(id=int(q)) | Q(subscription_id=int(q)) | Q(subscription__customer_id=int(q))
        queryset = queryset.filter(filters)

    return queryset


class AdminDeliveryListCreateView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        source_type = (request.query_params.get("source_type") or "ALL").strip().upper()
        include_sub = source_type in ("ALL", "SUBSCRIPTION")
        include_ds = source_type in ("ALL", "DIRECT_SALE")

        bucket_upper = (request.query_params.get("bucket") or "").strip().upper()
        ds_active_only = bucket_upper != "DELIVERED"

        subscription_rows: list[dict] = []
        sub_count = 0
        sub_summary = build_delivery_report_summary(SubscriptionDelivery.objects.none())

        if include_sub:
            queryset = _apply_delivery_filters(get_delivery_queryset(), request)
            serializer = AdminSubscriptionDeliveryReadSerializer(queryset[:200], many=True)
            subscription_rows = list(serializer.data)
            sub_summary = build_delivery_report_summary(queryset)
            sub_count = queryset.count()

        include_direct_sale_cases_flag = (
            request.query_params.get("include_direct_sale_cases") or "true"
        ).strip().lower() not in {
            "false",
            "0",
            "no",
        }
        include_ds_merge = include_ds and include_direct_sale_cases_flag

        ds_payloads: list[dict] = []
        if include_ds_merge:
            ds_qs = apply_direct_sale_case_filters(
                direct_sale_delivery_cases_queryset(active_only=ds_active_only),
                request,
            )
            ds_cases = list(ds_qs[:400])
            ds_payloads = [serialize_direct_sale_delivery_case(c) for c in ds_cases]
            pending_ds = sum(
                1
                for c in ds_cases
                if c.status in (ServiceDeskCaseStatus.OPEN, ServiceDeskCaseStatus.UNDER_REVIEW)
            )
            scheduled_ds = sum(1 for c in ds_cases if c.status == ServiceDeskCaseStatus.AUTHORIZED)
            ofd_ds = sum(1 for c in ds_cases if c.status == ServiceDeskCaseStatus.IN_SERVICE)
            delivered_ds = sum(1 for c in ds_cases if c.status in DIRECT_SALE_SUCCESS_TERMINAL_STATUSES)
            sub_summary = merge_delivery_summaries(
                subscription_summary=sub_summary,
                direct_sale_cases_count=len(ds_cases),
                pending_ds=pending_ds,
                scheduled_ds=scheduled_ds,
                ofd_ds=ofd_ds,
                delivered_ds=delivered_ds,
            )

        if not include_sub and not include_ds_merge:
            return Response(
                {
                    "count": 0,
                    "subscription_delivery_count": 0,
                    "direct_sale_delivery_count": 0,
                    "summary": sub_summary,
                    "results": [],
                }
            )

        if include_sub and not include_ds_merge:
            return Response(
                {
                    "count": sub_count,
                    "subscription_delivery_count": sub_count,
                    "direct_sale_delivery_count": 0,
                    "summary": sub_summary,
                    "results": subscription_rows,
                }
            )

        if include_ds_merge and not include_sub:
            total_count = len(ds_payloads)
            return Response(
                {
                    "count": total_count,
                    "subscription_delivery_count": 0,
                    "direct_sale_delivery_count": len(ds_payloads),
                    "summary": sub_summary,
                    "results": ds_payloads[:200],
                }
            )

        merged: list[dict] = []
        i_sub = 0
        i_ds = 0
        while len(merged) < 200 and (i_sub < len(subscription_rows) or i_ds < len(ds_payloads)):
            ts_sub = subscription_rows[i_sub].get("created_at") if i_sub < len(subscription_rows) else None
            ts_ds = ds_payloads[i_ds].get("created_at") if i_ds < len(ds_payloads) else None
            pick_sub = False
            if ts_sub and ts_ds:
                pick_sub = ts_sub >= ts_ds
            elif ts_sub:
                pick_sub = True
            elif ts_ds:
                pick_sub = False
            else:
                pick_sub = i_sub < len(subscription_rows)

            if pick_sub and i_sub < len(subscription_rows):
                row = dict(subscription_rows[i_sub])
                row.setdefault("record_kind", "SUBSCRIPTION_DELIVERY")
                row.setdefault("source_type", "SUBSCRIPTION")
                merged.append(row)
                i_sub += 1
            elif i_ds < len(ds_payloads):
                merged.append(ds_payloads[i_ds])
                i_ds += 1
            elif i_sub < len(subscription_rows):
                row = dict(subscription_rows[i_sub])
                row.setdefault("record_kind", "SUBSCRIPTION_DELIVERY")
                row.setdefault("source_type", "SUBSCRIPTION")
                merged.append(row)
                i_sub += 1
            else:
                break

        total_count = sub_count + len(ds_payloads)

        return Response(
            {
                "count": total_count,
                "subscription_delivery_count": sub_count,
                "direct_sale_delivery_count": len(ds_payloads),
                "summary": sub_summary,
                "results": merged,
            }
        )

    def post(self, request):
        serializer = AdminSubscriptionDeliveryCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        validated = serializer.validated_data
        direct_sale = validated.get("direct_sale")

        if direct_sale is not None:
            case = sync_direct_sale_delivery_case(sale=direct_sale, actor=request.user)
            if case is None:
                raise serializers.ValidationError(
                    {"detail": "Unable to open delivery tracking for this sale (delivery may be disabled)."}
                )
            return Response(
                serialize_direct_sale_delivery_case(case),
                status=status.HTTP_201_CREATED,
            )

        try:
            delivery = create_subscription_delivery(
                subscription=validated["subscription"],
                performed_by=request.user,
                status=validated.get("status", DeliveryStatus.PENDING),
                delivery_reference=validated.get("delivery_reference"),
                scheduled_date=validated.get("scheduled_date"),
                receiver_name=validated.get("receiver_name", ""),
                receiver_phone=validated.get("receiver_phone", ""),
                delivery_address_snapshot=validated.get(
                    "delivery_address_snapshot",
                    "",
                ),
                notes=validated.get("notes", ""),
                admin_override=validated.get("admin_override", False),
                admin_override_reason=validated.get("admin_override_reason", ""),
                batch_number=validated.get("batch_number"),
                items=validated.get("items"),
                van_number=validated.get("van_number"),
                transport_boy_name=validated.get("transport_boy_name"),
                transport_boy_phone=validated.get("transport_boy_phone"),
                van_fare=validated.get("van_fare"),
                transport_notes=validated.get("transport_notes"),
            )
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc

        return Response(
            AdminSubscriptionDeliveryReadSerializer(delivery).data,
            status=status.HTTP_201_CREATED,
        )


class AdminDeliverySourceSubscriptionsView(APIView):
    """
    Source-driven delivery creation helper.

    Provides a searchable list of subscriptions and their current delivery summary so the
    admin UI can create deliveries without manual/raw subscription id entry.
    """

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        query_serializer = AdminDeliverySourceSubscriptionsQuerySerializer(data=request.query_params)
        query_serializer.is_valid(raise_exception=True)

        q = (query_serializer.validated_data.get("q") or "").strip()
        plan_type = query_serializer.validated_data.get("plan_type")
        limit = query_serializer.validated_data.get("limit") or 20

        queryset = Subscription.objects.select_related(
            "customer",
            "product",
            "batch",
            "lucky_id",
        ).prefetch_related(get_subscription_delivery_prefetch()).order_by("-created_at", "-id")

        if plan_type:
            queryset = queryset.filter(plan_type=plan_type)

        if q:
            filters = (
                Q(customer__name__icontains=q)
                | Q(customer__phone__icontains=q)
                | Q(product__name__icontains=q)
                | Q(product__product_code__icontains=q)
                | Q(contract_reference__icontains=q)
                | Q(batch__batch_code__icontains=q)
            )
            if q.isdigit():
                filters = filters | Q(id=int(q)) | Q(lucky_id__lucky_number=int(q))
            queryset = queryset.filter(filters)

        serializer = AdminDeliverySourceSubscriptionSerializer(queryset[:limit], many=True)
        return Response(
            {
                "count": queryset.count(),
                "results": serializer.data,
            }
        )


class AdminDeliverySourceSubscriptionPrefillView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, subscription_id: int):
        subscription = get_object_or_404(
            Subscription.objects.select_related(
                "customer",
                "product",
                "batch",
                "lucky_id",
            ).prefetch_related(
                get_subscription_delivery_prefetch(),
                "contract_items",
                "contract_items__product",
            ),
            pk=subscription_id,
        )

        customer = subscription.customer
        address_parts = [
            (getattr(customer, "address", "") or "").strip(),
            (getattr(customer, "city", "") or "").strip(),
        ]
        address_snapshot = ", ".join([part for part in address_parts if part])

        from deliveries.services.delivery_service import get_subscription_item_delivery_progress
        progress = get_subscription_item_delivery_progress(subscription)

        return Response(
            {
                "source": AdminDeliverySourceSubscriptionSerializer(subscription).data,
                "progress": progress,
                "defaults": {
                    "receiver_name": (getattr(customer, "name", "") or "").strip(),
                    "receiver_phone": (getattr(customer, "phone", "") or "").strip(),
                    "delivery_address_snapshot": address_snapshot,
                    "notes": "",
                    "batch_number": progress["next_batch_number"],
                    "van_number": (getattr(subscription, "van_number", "") or "").strip(),
                    "transport_boy_name": (getattr(subscription, "transport_boy_name", "") or "").strip(),
                    "transport_boy_phone": (getattr(subscription, "transport_boy_phone", "") or "").strip(),
                    "van_fare": str(getattr(subscription, "van_fare", None) or "0.00"),
                    "transport_notes": (getattr(subscription, "transport_notes", "") or "").strip(),
                },
            }
        )


class AdminDeliverySummaryView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        queryset = _apply_delivery_filters(get_delivery_queryset(), request)
        return Response(build_delivery_report_summary(queryset))


class AdminDeliveryDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get_object(self, pk):
        return get_object_or_404(get_delivery_queryset(), pk=pk)

    def get(self, request, pk):
        source_type = (request.query_params.get("source_type") or "").strip().upper()
        if source_type in {"DIRECT_SALE", "DIRECT-SALE", "DIRECT_SALE_DELIVERY"}:
            case = get_object_or_404(
                ServiceDeskCase.objects.select_related(
                    "direct_sale",
                    "direct_sale__customer",
                    "billing_invoice",
                    "product",
                ),
                pk=pk,
                case_type=ServiceDeskCaseType.DIRECT_SALE_DELIVERY,
            )
            return Response(serialize_direct_sale_delivery_case(case))
        delivery = self.get_object(pk)
        return Response(AdminSubscriptionDeliveryReadSerializer(delivery).data)


class AdminDeliveryPdfView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, pk: int):
        delivery = get_delivery_queryset().filter(pk=pk).first()
        if delivery is None:
            return Response({"detail": "Delivery not found."}, status=status.HTTP_404_NOT_FOUND)
        pdf_bytes = render_delivery_handover_pdf(delivery=delivery)
        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        response["Content-Disposition"] = (
            f'attachment; filename="delivery-{delivery.delivery_reference or delivery.id}.pdf"'
        )
        return response

    def patch(self, request, pk):
        delivery = self.get_object(pk)
        serializer = AdminSubscriptionDeliveryUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        delivery = update_subscription_delivery_metadata(
            delivery=delivery,
            performed_by=request.user,
            scheduled_date=serializer.validated_data.get("scheduled_date"),
            receiver_name=serializer.validated_data.get("receiver_name"),
            receiver_phone=serializer.validated_data.get("receiver_phone"),
            delivery_address_snapshot=serializer.validated_data.get("delivery_address_snapshot"),
            notes=serializer.validated_data.get("notes"),
            failure_reason=serializer.validated_data.get("failure_reason"),
            van_number=serializer.validated_data.get("van_number"),
            transport_boy_name=serializer.validated_data.get("transport_boy_name"),
            transport_boy_phone=serializer.validated_data.get("transport_boy_phone"),
            van_fare=serializer.validated_data.get("van_fare"),
            transport_notes=serializer.validated_data.get("transport_notes"),
        )
        return Response(AdminSubscriptionDeliveryReadSerializer(delivery).data)


class AdminDeliveryTransitionView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, pk):
        delivery = get_object_or_404(get_delivery_queryset(), pk=pk)
        serializer = AdminSubscriptionDeliveryTransitionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            delivery = transition_subscription_delivery_status(
                delivery=delivery,
                next_status=serializer.validated_data["status"],
                performed_by=request.user,
                scheduled_date=serializer.validated_data.get("scheduled_date"),
                receiver_name=serializer.validated_data.get("receiver_name"),
                receiver_phone=serializer.validated_data.get("receiver_phone"),
                notes=serializer.validated_data.get("notes"),
                failure_reason=serializer.validated_data.get("failure_reason"),
                van_number=serializer.validated_data.get("van_number"),
                transport_boy_name=serializer.validated_data.get("transport_boy_name"),
                transport_boy_phone=serializer.validated_data.get("transport_boy_phone"),
                van_fare=serializer.validated_data.get("van_fare"),
                transport_notes=serializer.validated_data.get("transport_notes"),
            )
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc

        return Response(AdminSubscriptionDeliveryReadSerializer(delivery).data)


class AdminDeliveryMarkDeliveredView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, pk):
        delivery = get_object_or_404(get_delivery_queryset(), pk=pk)
        serializer = AdminSubscriptionDeliveryMarkDeliveredSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            delivery = mark_subscription_delivery_delivered(
                delivery=delivery,
                performed_by=request.user,
                receiver_name=serializer.validated_data.get("receiver_name"),
                receiver_phone=serializer.validated_data.get("receiver_phone"),
                notes=serializer.validated_data.get("notes"),
                van_number=serializer.validated_data.get("van_number"),
                transport_boy_name=serializer.validated_data.get("transport_boy_name"),
                transport_boy_phone=serializer.validated_data.get("transport_boy_phone"),
                van_fare=serializer.validated_data.get("van_fare"),
                transport_notes=serializer.validated_data.get("transport_notes"),
            )
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc

        return Response(AdminSubscriptionDeliveryReadSerializer(delivery).data)


class AdminDeliveryResyncInventoryView(APIView):
    """Resync stock ledger entries for a delivered or returned delivery (idempotent)."""
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, pk):
        delivery = get_object_or_404(get_delivery_queryset(), pk=pk)
        from inventory.services.delivery_bridge_service import sync_delivery_inventory_bridge
        result = sync_delivery_inventory_bridge(delivery=delivery, performed_by=request.user)
        return Response(result)


class AdminDeliverySplitView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, pk):
        delivery = get_object_or_404(get_delivery_queryset(), pk=pk)
        serializer = AdminSubscriptionDeliverySplitSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            _, delivered, remaining = split_subscription_delivery(
                delivery=delivery, performed_by=request.user,
                delivered_items=serializer.validated_data["delivered_items"],
                remaining_scheduled_date=serializer.validated_data.get("remaining_scheduled_date"),
                notes=serializer.validated_data.get("notes", ""),
            )
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc
        return Response({
            "source_delivery_id": delivery.id,
            "delivered_batch": AdminSubscriptionDeliveryReadSerializer(delivered).data,
            "remaining_batch": AdminSubscriptionDeliveryReadSerializer(remaining).data,
        }, status=status.HTTP_201_CREATED)


class AdminDeliveryMarkFailedView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, pk):
        delivery = get_object_or_404(get_delivery_queryset(), pk=pk)
        serializer = AdminSubscriptionDeliveryReasonSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            delivery = mark_subscription_delivery_failed(
                delivery=delivery,
                performed_by=request.user,
                failure_reason=serializer.validated_data["reason"],
                notes=serializer.validated_data.get("notes"),
            )
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc

        return Response(AdminSubscriptionDeliveryReadSerializer(delivery).data)


class AdminDeliveryCancelView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, pk):
        delivery = get_object_or_404(get_delivery_queryset(), pk=pk)
        serializer = AdminSubscriptionDeliveryReasonSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            delivery = cancel_subscription_delivery(
                delivery=delivery,
                performed_by=request.user,
                reason=serializer.validated_data["reason"],
                notes=serializer.validated_data.get("notes"),
            )
            record_delivery_cancellation_audit(
                delivery=delivery,
                actor=request.user,
                reason=serializer.validated_data["reason"],
            )
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc
        except PermissionError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_403_FORBIDDEN)
        except Exception as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc

        return Response(AdminSubscriptionDeliveryReadSerializer(delivery).data)


class AdminDeliveryRequestReturnView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, pk):
        delivery = get_object_or_404(get_delivery_queryset(), pk=pk)
        serializer = AdminSubscriptionDeliveryMarkDeliveredSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            delivery = request_subscription_delivery_return(
                delivery=delivery,
                performed_by=request.user,
                notes=serializer.validated_data.get("notes"),
            )
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc

        return Response(AdminSubscriptionDeliveryReadSerializer(delivery).data)


class AdminDeliveryMarkReturnedView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, pk):
        delivery = get_object_or_404(get_delivery_queryset(), pk=pk)
        serializer = AdminSubscriptionDeliveryMarkDeliveredSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            delivery = mark_subscription_delivery_returned(
                delivery=delivery,
                performed_by=request.user,
                notes=serializer.validated_data.get("notes"),
            )
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc

        return Response(AdminSubscriptionDeliveryReadSerializer(delivery).data)


class AdminDeliverySourceDirectSalesView(APIView):
    """Search direct-sale sources eligible for delivery desk tracking."""

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        query_serializer = AdminDeliveryDirectSaleSourcesQuerySerializer(data=request.query_params)
        query_serializer.is_valid(raise_exception=True)

        q = (query_serializer.validated_data.get("q") or "").strip()
        limit = query_serializer.validated_data.get("limit") or 20

        queryset = (
            DirectSale.objects.select_related("customer")
            .prefetch_related("billing_invoices")
            .filter(delivery_required=True)
            .exclude(status=DirectSaleStatus.CANCELLED)
            .order_by("-created_at", "-id")
        )

        if q:
            filters = (
                Q(sale_no__icontains=q)
                | Q(customer_name_snapshot__icontains=q)
                | Q(customer_phone_snapshot__icontains=q)
                | Q(billing_invoices__document_no__icontains=q)
            )
            if q.isdigit():
                filters = filters | Q(id=int(q)) | Q(billing_invoices__id=int(q))
            queryset = queryset.filter(filters).distinct()

        total = queryset.count()
        serializer = AdminDeliveryDirectSaleSourceSerializer(queryset[:limit], many=True)
        return Response({"count": total, "results": serializer.data})


class AdminDeliverySourceDirectSalePrefillView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, direct_sale_id: int):
        sale = get_object_or_404(
            DirectSale.objects.select_related("customer").prefetch_related("billing_invoices"),
            pk=direct_sale_id,
        )
        snapshot_lines = "\n".join(
            [
                line
                for line in [
                    (sale.delivery_snapshot_address_line1 or "").strip(),
                    (sale.delivery_snapshot_address_line2 or "").strip(),
                    " ".join(
                        [
                            (sale.delivery_snapshot_city or "").strip(),
                            (sale.delivery_snapshot_state or "").strip(),
                            (sale.delivery_snapshot_pincode or "").strip(),
                        ]
                    ).strip(),
                ]
                if line
            ]
        )
        cust = sale.customer
        receiver_name = (sale.customer_name_snapshot or "").strip() or (
            getattr(cust, "name", "") if cust else ""
        ).strip()
        receiver_phone = (sale.customer_phone_snapshot or "").strip() or (
            getattr(cust, "phone", "") if cust else ""
        ).strip()
        payload = AdminDeliveryDirectSaleSourceSerializer(sale).data
        return Response(
            {
                "source": payload,
                "defaults": {
                    "receiver_name": receiver_name,
                    "receiver_phone": receiver_phone,
                    "delivery_address_snapshot": snapshot_lines,
                    "notes": "",
                    "van_number": (getattr(sale, "van_number", "") or "").strip(),
                    "transport_boy_name": (getattr(sale, "transport_boy_name", "") or "").strip(),
                    "transport_boy_phone": (getattr(sale, "transport_boy_phone", "") or "").strip(),
                    "van_fare": str(getattr(sale, "van_fare", None) or "0.00"),
                    "transport_notes": (getattr(sale, "transport_notes", "") or "").strip(),
                },
            }
        )


class _DirectSaleScheduleSerializer(serializers.Serializer):
    scheduled_date = serializers.DateField(required=False, allow_null=True)
    receiver_name = serializers.CharField(required=False, allow_blank=True, max_length=160)
    receiver_phone = serializers.CharField(required=False, allow_blank=True, max_length=20)
    delivery_address_snapshot = serializers.CharField(required=False, allow_blank=True)
    notes = serializers.CharField(required=False, allow_blank=True)
    van_number = serializers.CharField(required=False, allow_blank=True, max_length=64)
    transport_boy_name = serializers.CharField(required=False, allow_blank=True, max_length=120)
    transport_boy_phone = serializers.CharField(required=False, allow_blank=True, max_length=30)
    van_fare = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    transport_notes = serializers.CharField(required=False, allow_blank=True)


class _DirectSaleDispatchSerializer(serializers.Serializer):
    notes = serializers.CharField(required=False, allow_blank=True)
    van_number = serializers.CharField(required=False, allow_blank=True, max_length=64)
    transport_boy_name = serializers.CharField(required=False, allow_blank=True, max_length=120)
    transport_boy_phone = serializers.CharField(required=False, allow_blank=True, max_length=30)
    van_fare = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    transport_notes = serializers.CharField(required=False, allow_blank=True)


class _DirectSaleDeliveredSerializer(serializers.Serializer):
    receiver_name = serializers.CharField(required=False, allow_blank=True, max_length=160)
    receiver_phone = serializers.CharField(required=False, allow_blank=True, max_length=20)
    delivery_note = serializers.CharField(required=False, allow_blank=True)
    delivered_at = serializers.DateTimeField(required=False, allow_null=True)
    van_number = serializers.CharField(required=False, allow_blank=True, max_length=64)
    transport_boy_name = serializers.CharField(required=False, allow_blank=True, max_length=120)
    transport_boy_phone = serializers.CharField(required=False, allow_blank=True, max_length=30)
    van_fare = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    transport_notes = serializers.CharField(required=False, allow_blank=True)


class _DirectSaleMetadataSerializer(serializers.Serializer):
    scheduled_date = serializers.DateField(required=False, allow_null=True)
    receiver_name = serializers.CharField(required=False, allow_blank=True, max_length=160)
    receiver_phone = serializers.CharField(required=False, allow_blank=True, max_length=20)
    delivery_address_snapshot = serializers.CharField(required=False, allow_blank=True)
    failure_or_cancellation_reason = serializers.CharField(required=False, allow_blank=True)
    operational_notes = serializers.CharField(required=False, allow_blank=True)
    van_number = serializers.CharField(required=False, allow_blank=True, max_length=64)
    transport_boy_name = serializers.CharField(required=False, allow_blank=True, max_length=120)
    transport_boy_phone = serializers.CharField(required=False, allow_blank=True, max_length=30)
    van_fare = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    transport_notes = serializers.CharField(required=False, allow_blank=True)


class _DirectSalePaymentExceptionApprovalSerializer(serializers.Serializer):
    reason = serializers.CharField(max_length=2000)
    acknowledgement = serializers.BooleanField(required=False, default=False)

    def validate(self, attrs):
        if not attrs.get("acknowledgement"):
            raise serializers.ValidationError(
                {"acknowledgement": "Acknowledgement is required before approving payment exception."}
            )
        return attrs


class AdminDirectSaleDeliveryScheduleView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, case_id: int):
        serializer = _DirectSaleScheduleSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            case = schedule_direct_sale_delivery(case_id=case_id, actor=request.user, **serializer.validated_data)
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc
        return Response({"updated": True, "delivery": serialize_direct_sale_delivery_case(case)})


class AdminDirectSaleDeliveryDispatchView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, case_id: int):
        serializer = _DirectSaleDispatchSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            case = dispatch_direct_sale_delivery(case_id=case_id, actor=request.user, **serializer.validated_data)
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc
        return Response({"updated": True, "delivery": serialize_direct_sale_delivery_case(case)})


class AdminDirectSaleDeliveryMarkDeliveredView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, case_id: int):
        serializer = _DirectSaleDeliveredSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            case = mark_direct_sale_delivered(case_id=case_id, actor=request.user, **serializer.validated_data)
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc
        return Response({"updated": True, "delivery": serialize_direct_sale_delivery_case(case)})


class AdminDirectSaleDeliveryCancelView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, case_id: int):
        serializer = AdminSubscriptionDeliveryReasonSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            case = cancel_direct_sale_delivery(
                case_id=case_id,
                actor=request.user,
                reason=serializer.validated_data["reason"],
                notes=serializer.validated_data.get("notes", ""),
            )
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc
        return Response({"updated": True, "delivery": serialize_direct_sale_delivery_case(case)})


class AdminDirectSaleDeliveryNoteView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, case_id: int):
        note = (request.data.get("note") or "").strip()
        try:
            case = add_direct_sale_delivery_note(case_id=case_id, actor=request.user, note=note)
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc
        return Response({"updated": True, "delivery": serialize_direct_sale_delivery_case(case)})


class AdminDirectSaleDeliveryApprovePaymentExceptionView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, case_id: int):
        serializer = _DirectSalePaymentExceptionApprovalSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            case = approve_direct_sale_delivery_payment_exception(
                case_id=case_id,
                actor=request.user,
                reason=serializer.validated_data["reason"],
            )
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc
        return Response({"updated": True, "delivery": serialize_direct_sale_delivery_case(case)})


class AdminDirectSaleDeliveryDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, case_id: int):
        case = get_object_or_404(
            ServiceDeskCase.objects.select_related(
                "direct_sale",
                "direct_sale__customer",
                "billing_invoice",
                "product",
                "payment_exception_approved_by",
            ),
            pk=case_id,
            case_type=ServiceDeskCaseType.DIRECT_SALE_DELIVERY,
        )
        return Response(serialize_direct_sale_delivery_case(case))


class AdminDirectSaleDeliveryMetadataView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def patch(self, request, case_id: int):
        serializer = _DirectSaleMetadataSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            case = update_direct_sale_delivery_metadata(
                case_id=case_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc
        return Response({"updated": True, "delivery": serialize_direct_sale_delivery_case(case)})


class AdminDeliveryEligibilityCheckView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request, subscription_id):
        subscription = get_object_or_404(
            Subscription.objects.select_related("customer", "product", "batch"),
            pk=subscription_id,
        )
        eligibility = check_delivery_eligibility(subscription)
        return Response({
            "eligible": eligibility.eligible,
            "reason": eligibility.reason,
            "paid_emi_count": eligibility.paid_emi_count,
            "total_emi_count": eligibility.total_emi_count,
            "paid_ratio": str(eligibility.paid_ratio),
            "is_winner": eligibility.is_winner,
            "is_completed": eligibility.is_completed,
            "gate": eligibility.gate,
            "plan_type": subscription.plan_type,
            "deposit_due": str(eligibility.deposit_due),
            "deposit_collected": str(eligibility.deposit_collected),
            "subscription_id": subscription.id,
            "customer_name": subscription.customer.name,
            "product_name": subscription.product.name,
        })


class AdminPhasedReleaseQueueView(APIView):
    """Read-only Admin queue for SFEMI Month 10-12 phased operational release.

    Does NOT alter any EMI calculation, eligibility gate, payment ledger, or
    promotional benefit logic. Separates SFEMI Beneficiaries (WON), Tenure
    Completed (COMPLETED), and regular non-selected accounts inside the phased
    release window filtered by payment posture and zero-arrears criteria.
    """

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        from django.db.models import Count
        from django.utils import timezone
        from lucky_plan.models import Batch
        from subscriptions.enums import EmiStatus, PlanType, SubscriptionStatus

        today = timezone.localdate()

        raw_batch_id = (request.query_params.get("batch_id") or "").strip()
        batch_id = int(raw_batch_id) if raw_batch_id.isdigit() else None

        try:
            min_paid_months = max(0, int(request.query_params.get("min_paid_months", 10)))
        except (TypeError, ValueError):
            min_paid_months = 10

        raw_max = (request.query_params.get("max_paid_months") or "12").strip().lower()
        if raw_max in {"", "all", "any", "none"}:
            max_paid_months = None
        else:
            try:
                max_paid_months = max(min_paid_months, int(raw_max))
            except (TypeError, ValueError):
                max_paid_months = 12

        zero_arrears_only = (
            str(request.query_params.get("zero_arrears_only", "true")).strip().lower()
            not in {"false", "0", "no", "off"}
        )
        include_released = (
            str(request.query_params.get("include_released", "false")).strip().lower()
            in {"true", "1", "yes", "on"}
        )
        query = (request.query_params.get("q") or "").strip()
        try:
            limit = min(300, max(1, int(request.query_params.get("limit", 100))))
        except (TypeError, ValueError):
            limit = 100

        excluded_statuses = [
            SubscriptionStatus.DRAFT,
            SubscriptionStatus.REQUESTED,
            SubscriptionStatus.PENDING_APPROVAL,
            SubscriptionStatus.CANCELLED,
            SubscriptionStatus.RETURNED,
            SubscriptionStatus.DEFAULTED,
            SubscriptionStatus.CLOSED,
        ]

        qs = (
            Subscription.objects.filter(plan_type=PlanType.EMI)
            .exclude(status__in=excluded_statuses)
            .select_related("customer", "product", "batch", "lucky_id")
            .prefetch_related("deliveries")
            .annotate(
                total_emi_count=Count("emis", distinct=True),
                paid_emi_count=Count(
                    "emis",
                    filter=Q(emis__status=EmiStatus.PAID),
                    distinct=True,
                ),
                waived_emi_count=Count(
                    "emis",
                    filter=Q(emis__status=EmiStatus.WAIVED),
                    distinct=True,
                ),
                overdue_emi_count=Count(
                    "emis",
                    filter=(
                        Q(emis__status=EmiStatus.OVERDUE)
                        | Q(emis__status=EmiStatus.PENDING, emis__due_date__lt=today)
                    ),
                    distinct=True,
                ),
                pending_future_count=Count(
                    "emis",
                    filter=Q(emis__status=EmiStatus.PENDING, emis__due_date__gte=today),
                    distinct=True,
                ),
            )
        )

        if batch_id is not None:
            qs = qs.filter(batch_id=batch_id)

        if query:
            q_filter = (
                Q(customer__name__icontains=query)
                | Q(customer__phone__icontains=query)
                | Q(subscription_number__icontains=query)
                | Q(contract_reference__icontains=query)
                | Q(product__name__icontains=query)
                | Q(batch__batch_code__icontains=query)
            )
            if query.isdigit():
                q_filter |= Q(lucky_id__lucky_number=int(query)) | Q(id=int(query))
            qs = qs.filter(q_filter)

        open_delivery_statuses = {
            DeliveryStatus.PENDING,
            DeliveryStatus.SCHEDULED,
            DeliveryStatus.BLOCKED_STOCK_UNAVAILABLE,
            DeliveryStatus.DISPATCHED,
            DeliveryStatus.OUT_FOR_DELIVERY,
        }

        summary = {
            "total_active_sfemi": 0,
            "beneficiary_ready_count": 0,
            "completed_ready_count": 0,
            "phased_candidate_count": 0,
            "arrears_held_count": 0,
            "already_delivered_count": 0,
        }

        lane_rank = {
            "SFEMI_BENEFICIARY": 0,
            "TENURE_COMPLETED": 1,
            "PHASED_RELEASE_WINDOW": 2,
            "ARREARS_HOLD": 3,
            "TOO_EARLY": 4,
            "ALREADY_RELEASED": 5,
        }

        rows = []
        for sub in qs:
            deliveries = sorted(sub.deliveries.all(), key=lambda d: d.id, reverse=True)
            latest_delivery = deliveries[0] if deliveries else None
            has_delivered = any(d.status == DeliveryStatus.DELIVERED for d in deliveries)
            has_open_delivery = any(d.status in open_delivery_statuses for d in deliveries)
            already_released = has_delivered or has_open_delivery

            if has_delivered:
                summary["already_delivered_count"] += 1
            else:
                summary["total_active_sfemi"] += 1

            total_cnt = sub.total_emi_count or sub.tenure_months or 0
            paid_cnt = sub.paid_emi_count or 0
            waived_cnt = sub.waived_emi_count or 0
            overdue_cnt = sub.overdue_emi_count or 0
            settled_cnt = paid_cnt + waived_cnt
            paid_ratio_pct = int(round((settled_cnt / total_cnt) * 100)) if total_cnt > 0 else 0

            is_beneficiary = sub.status == SubscriptionStatus.WON
            is_completed = sub.status == SubscriptionStatus.COMPLETED

            if overdue_cnt == 0:
                payment_posture = "CLEAN_ON_TIME"
            elif overdue_cnt == 1:
                payment_posture = "MINOR_DELAY"
            else:
                payment_posture = "ARREARS_HOLD"

            in_window = paid_cnt >= min_paid_months and (
                max_paid_months is None or paid_cnt <= max_paid_months
            )

            if not already_released:
                if is_beneficiary:
                    summary["beneficiary_ready_count"] += 1
                    release_lane = "SFEMI_BENEFICIARY"
                elif is_completed:
                    summary["completed_ready_count"] += 1
                    release_lane = "TENURE_COMPLETED"
                elif in_window and overdue_cnt == 0:
                    summary["phased_candidate_count"] += 1
                    release_lane = "PHASED_RELEASE_WINDOW"
                elif paid_cnt >= min_paid_months and overdue_cnt > 0:
                    summary["arrears_held_count"] += 1
                    release_lane = "ARREARS_HOLD"
                else:
                    release_lane = "TOO_EARLY"
            else:
                release_lane = "ALREADY_RELEASED"

            if already_released and not include_released:
                continue

            if not is_beneficiary and not is_completed:
                if paid_cnt < min_paid_months:
                    continue
                if max_paid_months is not None and paid_cnt > max_paid_months:
                    continue
                if zero_arrears_only and overdue_cnt > 0:
                    continue

            lucky_num = getattr(sub.lucky_id, "lucky_number", None)
            sfemi_id_label = f"{int(lucky_num):02d}" if lucky_num is not None else None
            customer = sub.customer
            kyc_verified = bool(getattr(customer, "is_kyc_approved_profile", False)) if customer else False

            rows.append({
                "subscription_id": sub.id,
                "subscription_number": sub.subscription_number,
                "contract_reference": sub.contract_reference,
                "status": sub.status,
                "batch_id": sub.batch_id,
                "batch_code": getattr(sub.batch, "batch_code", None),
                "sfemi_id_number": sfemi_id_label,
                "customer_id": sub.customer_id,
                "customer_name": getattr(customer, "name", "") if customer else "",
                "customer_phone": getattr(customer, "phone", "") if customer else "",
                "kyc_verified": kyc_verified,
                "product_id": sub.product_id,
                "product_name": getattr(sub.product, "name", "") if sub.product else "",
                "tenure_months": sub.tenure_months,
                "total_emi_count": total_cnt,
                "paid_emi_count": paid_cnt,
                "waived_emi_count": waived_cnt,
                "overdue_emi_count": overdue_cnt,
                "pending_future_count": sub.pending_future_count or 0,
                "paid_ratio_pct": paid_ratio_pct,
                "payment_posture": payment_posture,
                "release_lane": release_lane,
                "has_delivered": has_delivered,
                "has_open_delivery": has_open_delivery,
                "latest_delivery_id": latest_delivery.id if latest_delivery else None,
                "latest_delivery_status": latest_delivery.status if latest_delivery else None,
            })

        rows.sort(
            key=lambda r: (
                lane_rank.get(r["release_lane"], 9),
                r["overdue_emi_count"],
                -r["paid_emi_count"],
                (r["customer_name"] or "").lower(),
            )
        )

        batches = list(
            Batch.objects.filter(
                subscriptions__plan_type=PlanType.EMI,
            )
            .distinct()
            .order_by("-id")
            .values("id", "batch_code", "duration_months", "status")[:50]
        )

        return Response({
            "filters": {
                "batch_id": batch_id,
                "min_paid_months": min_paid_months,
                "max_paid_months": max_paid_months,
                "zero_arrears_only": zero_arrears_only,
                "include_released": include_released,
                "q": query,
                "limit": limit,
            },
            "summary": summary,
            "batches": batches,
            "total_matched": len(rows),
            "results": rows[:limit],
            "safety_contract": (
                "Read-only phased release queue. No EMI math, payment, waiver, "
                "or delivery records were mutated. Release requires explicit Admin approval."
            ),
        })


class AdminDeliveryVerifyKittingView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, pk: int):
        delivery = get_object_or_404(get_delivery_queryset(), pk=pk)
        from deliveries.services.delivery_service import verify_delivery_kitting
        items = request.data.get("items") or []
        notes = (request.data.get("notes") or "").strip()
        delivery = verify_delivery_kitting(
            delivery=delivery,
            verified_items=items,
            performed_by=request.user,
            notes=notes,
        )
        return Response({
            "verified": True,
            "kitting_checklist_verified": True,
            "delivery": AdminSubscriptionDeliveryReadSerializer(delivery).data,
        }, status=status.HTTP_200_OK)


class AdminDirectSaleDeliveryVerifyKittingView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, case_id: int):
        case = get_object_or_404(
            ServiceDeskCase.objects.select_related("direct_sale"),
            pk=case_id,
            case_type=ServiceDeskCaseType.DIRECT_SALE_DELIVERY,
        )
        sale = case.direct_sale
        sale.kitting_checklist_verified = True
        sale.kitting_verified_at = timezone.now()
        sale.kitting_verified_by = request.user
        notes = (request.data.get("notes") or "").strip()
        if notes:
            sale.kitting_notes = notes
        sale.save(update_fields=["kitting_checklist_verified", "kitting_verified_at", "kitting_verified_by", "kitting_notes", "updated_at"])

        items = request.data.get("items") or []
        for it in items:
            l_id = it.get("line_id")
            sn = (it.get("serial_number") or "").strip()
            wn = int(it.get("warranty_months") or 0)
            wc = (it.get("warranty_card_number") or "").strip()
            if l_id:
                sale.lines.filter(pk=l_id).update(serial_number=sn, warranty_months=wn, warranty_card_number=wc)

        return Response({
            "verified": True,
            "kitting_checklist_verified": True,
            "delivery": serialize_direct_sale_delivery_case(case),
        }, status=status.HTTP_200_OK)
