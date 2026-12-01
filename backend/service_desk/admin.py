from unfold.admin import ModelAdmin as UnfoldModelAdmin, TabularInline as UnfoldTabularInline, StackedInline as UnfoldStackedInline
from django.contrib import admin

from service_desk.models import (
    ServiceDeskCase,
    ServiceDeskCaseLine,
    ServiceTechnician,
    ServiceWarrantyMaterialLine,
    ServiceWarrantyRequest,
    ServiceWarrantyServiceLine,
)


class ServiceDeskCaseLineInline(UnfoldTabularInline):
    model = ServiceDeskCaseLine
    extra = 0


@admin.register(ServiceDeskCase)
class ServiceDeskCaseAdmin(UnfoldModelAdmin):
    list_display = (
        "case_no",
        "case_type",
        "status",
        "priority",
        "party",
        "billing_invoice",
        "finance_status",
        "stock_status",
        "created_at",
    )
    list_filter = ("case_type", "status", "priority", "finance_status", "stock_status")
    search_fields = (
        "case_no",
        "issue_summary",
        "reporter_name_snapshot",
        "reporter_phone_snapshot",
    )
    inlines = [ServiceDeskCaseLineInline]


@admin.register(ServiceTechnician)
class ServiceTechnicianAdmin(UnfoldModelAdmin):
    list_display = ("name", "phone", "role", "engagement_type", "default_labour_rate", "is_active")
    list_filter = ("role", "engagement_type", "is_active")
    search_fields = ("name", "phone")


class ServiceWarrantyServiceLineInline(UnfoldTabularInline):
    model = ServiceWarrantyServiceLine
    extra = 0


class ServiceWarrantyMaterialLineInline(UnfoldTabularInline):
    model = ServiceWarrantyMaterialLine
    extra = 0


@admin.register(ServiceWarrantyRequest)
class ServiceWarrantyRequestAdmin(UnfoldModelAdmin):
    list_display = (
        "request_no",
        "service_mode",
        "status",
        "customer_name",
        "customer_phone",
        "assigned_person_name",
        "total_service_charge",
        "technician_labour_cost",
        "raw_material_cost",
        "net_service_profit",
        "ledger_posted",
    )
    list_filter = ("service_mode", "status", "warranty_verification_status", "ledger_posted")
    search_fields = ("request_no", "customer_name", "customer_phone", "assigned_person_name", "issue_title")
    inlines = [ServiceWarrantyServiceLineInline, ServiceWarrantyMaterialLineInline]

