from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from reminders.models import NotificationTemplate, PaymentReminder, PushSubscription
from reminders.services.gateway_service import gateway_status
from reminders.services.reminder_send_run_service import run_payment_reminders
from reminders.services.reminder_service import (
    cancel_payment_reminder,
    generate_whatsapp_link,
    retry_failed_reminder,
    schedule_payment_reminder,
    send_payment_reminder,
)
from reminders.services.web_push_service import (
    deactivate_push_subscription,
    get_vapid_status,
    save_push_subscription,
    send_push_to_user,
)
from api.v1.permissions import IsAdmin, IsCashierOrAdmin
from api.v1.serializers.reminders import (
    PaymentReminderSerializer,
    ReminderActionSerializer,
    ReminderRunSerializer,
)


class PaymentReminderViewSet(viewsets.ModelViewSet):
    queryset = PaymentReminder.objects.select_related(
        "target_customer",
        "target_subscription",
        "target_invoice",
        "target_payment",
        "target_direct_sale",
        "target_opening_outstanding",
        "sent_by",
    ).all()
    serializer_class = PaymentReminderSerializer
    http_method_names = ["get", "post", "patch", "head", "options"]
    search_fields = ["template_key", "notes", "last_error", "target_customer__name", "target_direct_sale__sale_no"]
    ordering_fields = ["due_date", "scheduled_for", "created_at", "is_strict"]
    ordering = ["-is_strict", "scheduled_for", "due_date", "-created_at", "-id"]

    def get_queryset(self):
        qs = super().get_queryset()
        reminder_type = self.request.query_params.get("reminder_type")
        status_val = self.request.query_params.get("status")
        is_strict = self.request.query_params.get("is_strict")
        if reminder_type:
            qs = qs.filter(reminder_type=reminder_type)
        if status_val:
            qs = qs.filter(status=status_val)
        if is_strict in {"true", "1", "yes"}:
            qs = qs.filter(is_strict=True)
        return qs

    def get_permissions(self):
        if self.action in {"list", "retrieve"}:
            return [permissions.IsAuthenticated(), IsCashierOrAdmin()]
        return [permissions.IsAuthenticated(), IsAdmin()]

    def get_serializer_class(self):
        if self.action in {"schedule", "send", "dispatch_reminder", "cancel", "retry"}:
            return ReminderActionSerializer
        return super().get_serializer_class()

    @action(detail=True, methods=["post"], url_path="schedule")
    def schedule(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        scheduled_for = serializer.validated_data.get("scheduled_for")
        if scheduled_for is None:
            raise ValidationError({"scheduled_for": "scheduled_for is required."})
        try:
            reminder, updated = schedule_payment_reminder(
                reminder_id=int(pk),
                scheduled_for=scheduled_for,
                performed_by=request.user,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = PaymentReminderSerializer(reminder, context=self.get_serializer_context())
        return Response({"updated": updated, "reminder": payload.data})

    @action(detail=True, methods=["post"], url_path="dispatch")
    def dispatch_reminder(self, request, pk=None):
        """Automated gateway dispatch for EMAIL, SMS, and WhatsApp where configured."""
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            reminder, updated = send_payment_reminder(
                reminder_id=int(pk),
                performed_by=request.user,
                notes=serializer.validated_data.get("notes", ""),
                manual_send=False,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = PaymentReminderSerializer(reminder, context=self.get_serializer_context())
        if reminder.status == "FAILED":
            raise ValidationError({"detail": reminder.last_error or f"{reminder.channel} delivery failed."})
        return Response({"updated": updated, "reminder": payload.data})

    @action(detail=True, methods=["post"], url_path="send")
    def send(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            reminder, updated = send_payment_reminder(
                reminder_id=int(pk),
                performed_by=request.user,
                notes=serializer.validated_data.get("notes", ""),
                manual_send=True,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = PaymentReminderSerializer(reminder, context=self.get_serializer_context())
        return Response({"updated": updated, "reminder": payload.data})

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            reminder, updated = cancel_payment_reminder(
                reminder_id=int(pk),
                performed_by=request.user,
                notes=serializer.validated_data.get("notes", ""),
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = PaymentReminderSerializer(reminder, context=self.get_serializer_context())
        return Response({"updated": updated, "reminder": payload.data})

    @action(detail=True, methods=["post"], url_path="retry")
    def retry(self, request, pk=None):
        """Retry a FAILED reminder (email only). Max 3 attempts."""
        try:
            reminder, retried = retry_failed_reminder(
                reminder_id=int(pk),
                performed_by=request.user,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = PaymentReminderSerializer(reminder, context=self.get_serializer_context())
        return Response({"updated": retried, "reminder": payload.data})

    @action(detail=True, methods=["get"], url_path="whatsapp-link")
    def whatsapp_link(self, request, pk=None):
        """
        Generate a wa.me deep-link for manual WhatsApp sending.
        Returns the link and pre-filled message text. Staff must click and send manually.
        After sending, call the 'send' action to record the manual send in the audit log.
        This endpoint does NOT send any message — it only generates the link.
        """
        try:
            result = generate_whatsapp_link(
                reminder_id=int(pk),
                performed_by=request.user,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        return Response(result)


class PaymentReminderRunView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        serializer = ReminderRunSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        payload = run_payment_reminders(
            due_date_on_or_before=serializer.validated_data.get("due_date_on_or_before"),
            send_now=serializer.validated_data.get("send_now", False),
            performed_by=request.user,
        )
        return Response(payload, status=status.HTTP_200_OK)


class PaymentReminderGatewayStatusView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        return Response(gateway_status())


# ---------------------------------------------------------------------------
# Notification Templates CRUD
# ---------------------------------------------------------------------------
from rest_framework import serializers as drf_serializers


class NotificationTemplateSerializer(drf_serializers.ModelSerializer):
    class Meta:
        model = NotificationTemplate
        fields = [
            "id", "key", "name", "channel", "subject", "body",
            "is_active", "description", "created_at", "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]


class NotificationTemplateViewSet(viewsets.ModelViewSet):
    queryset = NotificationTemplate.objects.all()
    serializer_class = NotificationTemplateSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdmin]
    search_fields = ["key", "name", "channel"]
    ordering_fields = ["key", "channel", "created_at"]
    ordering = ["channel", "key"]

    @action(detail=True, methods=["get"], url_path="preview")
    def preview(self, request, pk=None):
        template = self.get_object()
        context = {}
        for key in ("name", "amount", "due_date", "ref", "company"):
            val = request.query_params.get(key)
            if val:
                context[key] = val
        rendered = template.render_preview(**context)
        return Response({
            "template_id": template.id,
            "key": template.key,
            "channel": template.channel,
            **rendered,
        })


# ---------------------------------------------------------------------------
# Free Web Push (VAPID) PWA Notification Endpoints
# ---------------------------------------------------------------------------
class PushSubscribeSerializer(drf_serializers.Serializer):
    endpoint = drf_serializers.URLField(max_length=2000)
    keys = drf_serializers.DictField(child=drf_serializers.CharField(max_length=255), required=False)
    p256dh = drf_serializers.CharField(max_length=255, required=False, allow_blank=True)
    auth = drf_serializers.CharField(max_length=255, required=False, allow_blank=True)
    language = drf_serializers.ChoiceField(choices=["en", "hi", "bn"], required=False, default="en")

    def validate(self, attrs):
        keys = attrs.get("keys") or {}
        p256dh = (attrs.get("p256dh") or keys.get("p256dh") or "").strip()
        auth = (attrs.get("auth") or keys.get("auth") or "").strip()
        if not p256dh or not auth:
            raise drf_serializers.ValidationError("keys.p256dh and keys.auth are required.")
        attrs["p256dh"] = p256dh
        attrs["auth"] = auth
        return attrs


class PushUnsubscribeSerializer(drf_serializers.Serializer):
    endpoint = drf_serializers.CharField(max_length=2000)


class PushTestSerializer(drf_serializers.Serializer):
    language = drf_serializers.ChoiceField(choices=["en", "hi", "bn"], required=False, default="en")


_PUSH_TEST_MESSAGES = {
    "en": (
        "Subidha Furniture Alerts Active",
        "Lock-screen notifications are working! You will receive EMI, rent, delivery and SFEMI updates here.",
    ),
    "hi": (
        "सुविधा फर्नीचर अलर्ट चालू है",
        "लॉक-स्क्रीन नोटिफिकेशन काम कर रहा है! आपको EMI, रेंट, डिलीवरी और SFEMI अपडेट यहीं मिलेंगे।",
    ),
    "bn": (
        "সুবিধা ফার্নিচার অ্যালার্ট চালু আছে",
        "লক-স্ক্রিন নোটিফিকেশন কাজ করছে! EMI, রেন্ট, ডেলিভারি ও SFEMI আপডেট এখানেই পাবেন।",
    ),
}


class PushStatusView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        vapid = get_vapid_status()
        subscribed_count = PushSubscription.objects.filter(user=request.user, is_active=True).count()
        return Response({
            "configured": vapid["configured"],
            "has_keys": vapid["has_keys"],
            "has_pywebpush": vapid["has_pywebpush"],
            "public_key": vapid["public_key"],
            "subscribed_count": subscribed_count,
        })


class PushSubscribeView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        serializer = PushSubscribeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            sub, created = save_push_subscription(
                user=request.user,
                endpoint=serializer.validated_data["endpoint"],
                p256dh=serializer.validated_data["p256dh"],
                auth=serializer.validated_data["auth"],
                user_agent=request.META.get("HTTP_USER_AGENT", ""),
                language=serializer.validated_data.get("language", "en"),
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        return Response(
            {
                "id": sub.pk,
                "created": created,
                "is_active": sub.is_active,
                "language": sub.language,
            },
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )


class PushUnsubscribeView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        serializer = PushUnsubscribeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        removed = deactivate_push_subscription(
            user=request.user,
            endpoint=serializer.validated_data["endpoint"],
        )
        return Response({"deactivated": removed})


class PushTestView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        serializer = PushTestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        lang = serializer.validated_data.get("language", "en")
        title, body = _PUSH_TEST_MESSAGES.get(lang, _PUSH_TEST_MESSAGES["en"])
        result = send_push_to_user(
            user=request.user,
            title=title,
            body=body,
            url="/",
            tag="subidha-push-test",
        )
        return Response(result, status=status.HTTP_200_OK)
