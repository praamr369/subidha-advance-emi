from unfold.admin import ModelAdmin as UnfoldModelAdmin, TabularInline as UnfoldTabularInline, StackedInline as UnfoldStackedInline
from django.contrib import admin

from reminders.models import PaymentReminder, NotificationTemplate, PushSubscription


@admin.register(PaymentReminder)
class PaymentReminderAdmin(UnfoldModelAdmin):
    list_display = (
        "id",
        "channel",
        "reminder_type",
        "status",
        "due_date",
        "scheduled_for",
        "amount_due",
    )
    list_filter = ("channel", "reminder_type", "status", "due_date")
    search_fields = ("notes", "template_key", "last_error")


@admin.register(NotificationTemplate)
class NotificationTemplateAdmin(UnfoldModelAdmin):
    list_display = (
        "key",
        "name",
        "channel",
        "is_active",
        "created_at",
    )
    list_filter = ("channel", "is_active")
    search_fields = ("key", "name")
    readonly_fields = ("created_at", "updated_at")


@admin.register(PushSubscription)
class PushSubscriptionAdmin(UnfoldModelAdmin):
    list_display = (
        "id",
        "user",
        "role",
        "language",
        "is_active",
        "last_sent_at",
        "updated_at",
    )
    list_filter = ("is_active", "role", "language")
    search_fields = ("user__username", "user__email", "endpoint", "user_agent")
    readonly_fields = ("created_at", "updated_at", "last_sent_at", "last_error")

