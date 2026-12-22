from __future__ import annotations

from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from api.v1.permissions import IsAdmin
from api.v1.serializers.manufacturing import (
    ManufacturingBomSerializer,
    ManufacturingEmptyActionSerializer,
    ProductionCancelSerializer,
    ProductionJobSerializer,
    ProductionMaterialPostSerializer,
    ProductionOutputPostSerializer,
    run_bom_activate,
    run_bom_deactivate,
    run_job_complete,
    run_job_release,
)
from manufacturing.models import ManufacturingBom, ProductionJob
from manufacturing.services.production_service import build_manufacturing_overview


class AdminManufacturingModelViewSet(viewsets.ModelViewSet):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]
    http_method_names = ["get", "post", "patch", "head", "options"]


class ManufacturingOverviewView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        return Response(build_manufacturing_overview())


class ManufacturingBomViewSet(AdminManufacturingModelViewSet):
    queryset = ManufacturingBom.objects.select_related(
        "finished_good_inventory_item",
        "finished_good_inventory_item__product",
        "activated_by",
    ).prefetch_related(
        "lines",
        "lines__inventory_item",
        "lines__inventory_item__product",
        "service_lines",
        "service_lines__service",
    ).all()
    serializer_class = ManufacturingBomSerializer
    search_fields = ["bom_no", "finished_good_inventory_item__sku", "finished_good_inventory_item__product__name"]
    ordering_fields = ["bom_no", "revision_no", "updated_at"]
    ordering = ["finished_good_inventory_item__product__name", "-revision_no", "-id"]

    def get_queryset(self):
        queryset = super().get_queryset()
        status_value = (self.request.query_params.get("status") or "").strip().upper()
        finished_good = self.request.query_params.get("finished_good_inventory_item")
        is_default = self.request.query_params.get("is_default")
        if status_value:
            queryset = queryset.filter(status=status_value)
        if finished_good:
            queryset = queryset.filter(finished_good_inventory_item_id=finished_good)
        if is_default is not None:
            queryset = queryset.filter(is_default=is_default in {"1", "true", "TRUE", "yes", "YES"})
        return queryset

    def get_serializer_class(self):
        if self.action in {"activate", "deactivate"}:
            return ManufacturingEmptyActionSerializer
        return super().get_serializer_class()

    @action(detail=True, methods=["post"], url_path="activate")
    def activate(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            result = run_bom_activate(bom=self.get_object(), request=request)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ManufacturingBomSerializer(result["bom"], context=self.get_serializer_context())
        return Response({"updated": result["updated"], "bom": payload.data}, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path="deactivate")
    def deactivate(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            result = run_bom_deactivate(bom=self.get_object(), request=request)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ManufacturingBomSerializer(result["bom"], context=self.get_serializer_context())
        return Response({"updated": result["updated"], "bom": payload.data}, status=status.HTTP_200_OK)


class ProductionJobViewSet(AdminManufacturingModelViewSet):
    queryset = ProductionJob.objects.select_related(
        "bom",
        "finished_good_inventory_item",
        "finished_good_inventory_item__product",
        "stock_location",
        "created_by",
        "released_by",
        "completed_by",
        "cancelled_by",
    ).prefetch_related(
        "material_issue_lines",
        "material_issue_lines__inventory_item",
        "material_issue_lines__inventory_item__product",
        "receipt_lines",
        "receipt_lines__inventory_item",
        "receipt_lines__inventory_item__product",
        "scrap_lines",
        "scrap_lines__inventory_item",
        "scrap_lines__inventory_item__product",
        "labor_lines",
        "labor_lines__employee",
    ).all()
    serializer_class = ProductionJobSerializer
    search_fields = ["job_no", "finished_good_inventory_item__sku", "finished_good_inventory_item__product__name"]
    ordering_fields = ["job_date", "created_at", "job_no"]
    ordering = ["-job_date", "-created_at", "-id"]

    def get_queryset(self):
        queryset = super().get_queryset()
        status_value = (self.request.query_params.get("status") or "").strip().upper()
        finished_good = self.request.query_params.get("finished_good_inventory_item")
        bom_id = self.request.query_params.get("bom")
        accounting_status = (self.request.query_params.get("accounting_status") or "").strip().upper()
        costing_status = (self.request.query_params.get("costing_status") or "").strip().upper()
        if status_value:
            queryset = queryset.filter(status=status_value)
        if finished_good:
            queryset = queryset.filter(finished_good_inventory_item_id=finished_good)
        if bom_id:
            queryset = queryset.filter(bom_id=bom_id)
        if accounting_status:
            queryset = queryset.filter(accounting_status=accounting_status)
        if costing_status:
            queryset = queryset.filter(costing_status=costing_status)
        job_type = (self.request.query_params.get("job_type") or "").strip().upper()
        finishing_category = (self.request.query_params.get("finishing_category") or "").strip().upper()
        if job_type:
            queryset = queryset.filter(job_type=job_type)
        if finishing_category:
            queryset = queryset.filter(finishing_category=finishing_category)
        return queryset

    def get_serializer_class(self):
        if self.action in {"release", "complete"}:
            return ManufacturingEmptyActionSerializer
        if self.action == "post_materials":
            return ProductionMaterialPostSerializer
        if self.action == "post_output":
            return ProductionOutputPostSerializer
        if self.action == "post_labor":
            return ManufacturingEmptyActionSerializer
        if self.action == "cancel_job":
            return ProductionCancelSerializer
        return super().get_serializer_class()

    @action(detail=True, methods=["post"], url_path="release")
    def release(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            result = run_job_release(job=self.get_object(), request=request)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ProductionJobSerializer(result["job"], context=self.get_serializer_context())
        return Response({"updated": result["updated"], "job": payload.data}, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path="post-materials")
    def post_materials(self, request, pk=None):
        job = self.get_object()
        serializer = self.get_serializer(data=request.data, context={"job": job, "request": request})
        serializer.is_valid(raise_exception=True)
        try:
            updated_job = serializer.save()
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ProductionJobSerializer(updated_job, context=self.get_serializer_context())
        return Response({"updated": True, "job": payload.data}, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path=r"labor/(?P<labor_line_id>\d+)/pay")
    def pay_labor_line(self, request, pk=None, labor_line_id=None):
        from datetime import date as _date
        from manufacturing.services.production_service import pay_production_labor_line

        data = request.data
        try:
            pd_raw = data.get("payment_date")
            wc_raw = data.get("work_completed_date")
            updated_job, _line = pay_production_labor_line(
                job_id=self.get_object().id,
                labor_line_id=int(labor_line_id),
                finance_account_id=int(data["finance_account_id"]) if data.get("finance_account_id") else None,
                payment_mode=str(data.get("payment_mode") or ""),
                payment_date=_date.fromisoformat(str(pd_raw)[:10]) if pd_raw else None,
                reference_no=str(data.get("reference_no") or ""),
                advance_adjust_amount=data.get("advance_adjust_amount"),
                work_completed_date=_date.fromisoformat(str(wc_raw)[:10]) if wc_raw else None,
                performed_by=request.user,
            )
        except (ValueError, TypeError, Exception) as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ProductionJobSerializer(updated_job, context=self.get_serializer_context())
        return Response({"updated": True, "job": payload.data}, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"], url_path="document")
    def document_pdf(self, request, pk=None):
        from django.http import HttpResponse
        from manufacturing.services.production_pdf_service import render_production_document_pdf

        doc_type = (request.query_params.get("doc_type") or "COST_SHEET").strip().upper()
        try:
            pdf_bytes, filename = render_production_document_pdf(self.get_object(), doc_type=doc_type)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        resp = HttpResponse(pdf_bytes, content_type="application/pdf")
        resp["Content-Disposition"] = f'inline; filename="{filename}"'
        return resp

    @action(detail=True, methods=["post"], url_path="post-output")
    def post_output(self, request, pk=None):
        job = self.get_object()
        serializer = self.get_serializer(data=request.data, context={"job": job, "request": request})
        serializer.is_valid(raise_exception=True)
        try:
            updated_job = serializer.save()
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ProductionJobSerializer(updated_job, context=self.get_serializer_context())
        return Response({"updated": True, "job": payload.data}, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path=r"labor/(?P<labor_line_id>\d+)/pay")
    def pay_labor_line(self, request, pk=None, labor_line_id=None):
        from datetime import date as _date
        from manufacturing.services.production_service import pay_production_labor_line

        data = request.data
        try:
            pd_raw = data.get("payment_date")
            wc_raw = data.get("work_completed_date")
            updated_job, _line = pay_production_labor_line(
                job_id=self.get_object().id,
                labor_line_id=int(labor_line_id),
                finance_account_id=int(data["finance_account_id"]) if data.get("finance_account_id") else None,
                payment_mode=str(data.get("payment_mode") or ""),
                payment_date=_date.fromisoformat(str(pd_raw)[:10]) if pd_raw else None,
                reference_no=str(data.get("reference_no") or ""),
                advance_adjust_amount=data.get("advance_adjust_amount"),
                work_completed_date=_date.fromisoformat(str(wc_raw)[:10]) if wc_raw else None,
                performed_by=request.user,
            )
        except (ValueError, TypeError, Exception) as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ProductionJobSerializer(updated_job, context=self.get_serializer_context())
        return Response({"updated": True, "job": payload.data}, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path=r"labor/(?P<labor_line_id>\d+)/pay")
    def pay_labor_line(self, request, pk=None, labor_line_id=None):
        from datetime import date as _date
        from manufacturing.services.production_service import pay_production_labor_line

        data = request.data
        try:
            pd_raw = data.get("payment_date")
            wc_raw = data.get("work_completed_date")
            updated_job, _line = pay_production_labor_line(
                job_id=self.get_object().id,
                labor_line_id=int(labor_line_id),
                finance_account_id=int(data["finance_account_id"]) if data.get("finance_account_id") else None,
                payment_mode=str(data.get("payment_mode") or ""),
                payment_date=_date.fromisoformat(str(pd_raw)[:10]) if pd_raw else None,
                reference_no=str(data.get("reference_no") or ""),
                advance_adjust_amount=data.get("advance_adjust_amount"),
                work_completed_date=_date.fromisoformat(str(wc_raw)[:10]) if wc_raw else None,
                performed_by=request.user,
            )
        except (ValueError, TypeError, Exception) as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ProductionJobSerializer(updated_job, context=self.get_serializer_context())
        return Response({"updated": True, "job": payload.data}, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"], url_path="document")
    def document_pdf(self, request, pk=None):
        from django.http import HttpResponse
        from manufacturing.services.production_pdf_service import render_production_document_pdf

        doc_type = (request.query_params.get("doc_type") or "COST_SHEET").strip().upper()
        try:
            pdf_bytes, filename = render_production_document_pdf(self.get_object(), doc_type=doc_type)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        resp = HttpResponse(pdf_bytes, content_type="application/pdf")
        resp["Content-Disposition"] = f'inline; filename="{filename}"'
        return resp

    @action(detail=True, methods=["get"], url_path="document")
    def document_pdf(self, request, pk=None):
        from django.http import HttpResponse
        from manufacturing.services.production_pdf_service import render_production_document_pdf

        doc_type = (request.query_params.get("doc_type") or "COST_SHEET").strip().upper()
        try:
            pdf_bytes, filename = render_production_document_pdf(self.get_object(), doc_type=doc_type)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        resp = HttpResponse(pdf_bytes, content_type="application/pdf")
        resp["Content-Disposition"] = f'inline; filename="{filename}"'
        return resp

    @action(detail=True, methods=["post"], url_path="post-labor")
    def post_labor(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            from manufacturing.services.production_service import post_production_labor
            labor_lines = request.data.get("labor_lines")
            updated_job, updated = post_production_labor(
                job_id=self.get_object().id,
                labor_lines=labor_lines,
                performed_by=request.user,
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ProductionJobSerializer(updated_job, context=self.get_serializer_context())
        return Response({"updated": updated, "job": payload.data}, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path="complete")
    def complete(self, request, pk=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            result = run_job_complete(job=self.get_object(), request=request)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ProductionJobSerializer(result["job"], context=self.get_serializer_context())
        return Response({"updated": result["updated"], "job": payload.data}, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel_job(self, request, pk=None):
        job = self.get_object()
        serializer = self.get_serializer(data=request.data, context={"job": job, "request": request})
        serializer.is_valid(raise_exception=True)
        try:
            updated_job = serializer.save()
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ProductionJobSerializer(updated_job, context=self.get_serializer_context())
        return Response({"updated": True, "job": payload.data}, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path=r"labor/(?P<labor_line_id>\d+)/pay")
    def pay_labor_line(self, request, pk=None, labor_line_id=None):
        from datetime import date as _date
        from manufacturing.services.production_service import pay_production_labor_line

        data = request.data
        try:
            pd_raw = data.get("payment_date")
            wc_raw = data.get("work_completed_date")
            updated_job, _line = pay_production_labor_line(
                job_id=self.get_object().id,
                labor_line_id=int(labor_line_id),
                finance_account_id=int(data["finance_account_id"]) if data.get("finance_account_id") else None,
                payment_mode=str(data.get("payment_mode") or ""),
                payment_date=_date.fromisoformat(str(pd_raw)[:10]) if pd_raw else None,
                reference_no=str(data.get("reference_no") or ""),
                advance_adjust_amount=data.get("advance_adjust_amount"),
                work_completed_date=_date.fromisoformat(str(wc_raw)[:10]) if wc_raw else None,
                performed_by=request.user,
            )
        except (ValueError, TypeError, Exception) as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ProductionJobSerializer(updated_job, context=self.get_serializer_context())
        return Response({"updated": True, "job": payload.data}, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"], url_path="document")
    def document_pdf(self, request, pk=None):
        from django.http import HttpResponse
        from manufacturing.services.production_pdf_service import render_production_document_pdf

        doc_type = (request.query_params.get("doc_type") or "COST_SHEET").strip().upper()
        try:
            pdf_bytes, filename = render_production_document_pdf(self.get_object(), doc_type=doc_type)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        resp = HttpResponse(pdf_bytes, content_type="application/pdf")
        resp["Content-Disposition"] = f'inline; filename="{filename}"'
        return resp

    @action(detail=True, methods=["get"], url_path="cost-sheet")
    def cost_sheet(self, request, pk=None):
        from manufacturing.services.production_service import build_production_job_cost_sheet

        return Response(build_production_job_cost_sheet(self.get_object()), status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path="create-bom-revision")
    def create_bom_revision(self, request, pk=None):
        from manufacturing.services.production_service import create_bom_revision_from_job

        try:
            new_bom = create_bom_revision_from_job(
                job_id=self.get_object().id,
                performed_by=request.user,
                activate=bool(request.data.get("activate", False)),
                set_default=bool(request.data.get("set_default", True)),
                notes=str(request.data.get("notes") or ""),
            )
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ManufacturingBomSerializer(new_bom, context=self.get_serializer_context())
        return Response({"created": True, "bom": payload.data}, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="update-costing")
    def update_costing(self, request, pk=None):
        from manufacturing.services.production_service import update_production_job_costing

        data = request.data
        try:
            updated_job = update_production_job_costing(
                job_id=self.get_object().id,
                performed_by=request.user,
                execution_mode=data.get("execution_mode"),
                vendor_id=(int(data["vendor"]) if data.get("vendor") else (0 if "vendor" in data and not data.get("vendor") else None)),
                vendor_challan_no=data.get("vendor_challan_no"),
                vendor_bill_amount=data.get("vendor_bill_amount"),
                vendor_transport_cost=data.get("vendor_transport_cost"),
                vendor_purchase_bill_id=(
                    int(data["vendor_purchase_bill"])
                    if data.get("vendor_purchase_bill")
                    else (0 if "vendor_purchase_bill" in data and not data.get("vendor_purchase_bill") else None)
                ),
                overhead_cost=data.get("overhead_cost"),
                notes=data.get("notes"),
            )
        except (ValueError, TypeError, Exception) as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ProductionJobSerializer(updated_job, context=self.get_serializer_context())
        return Response({"updated": True, "job": payload.data}, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"], url_path=r"labor/(?P<labor_line_id>\d+)/pay")
    def pay_labor_line(self, request, pk=None, labor_line_id=None):
        from datetime import date as _date
        from manufacturing.services.production_service import pay_production_labor_line

        data = request.data
        try:
            pd_raw = data.get("payment_date")
            wc_raw = data.get("work_completed_date")
            updated_job, _line = pay_production_labor_line(
                job_id=self.get_object().id,
                labor_line_id=int(labor_line_id),
                finance_account_id=int(data["finance_account_id"]) if data.get("finance_account_id") else None,
                payment_mode=str(data.get("payment_mode") or ""),
                payment_date=_date.fromisoformat(str(pd_raw)[:10]) if pd_raw else None,
                reference_no=str(data.get("reference_no") or ""),
                advance_adjust_amount=data.get("advance_adjust_amount"),
                work_completed_date=_date.fromisoformat(str(wc_raw)[:10]) if wc_raw else None,
                performed_by=request.user,
            )
        except (ValueError, TypeError, Exception) as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        payload = ProductionJobSerializer(updated_job, context=self.get_serializer_context())
        return Response({"updated": True, "job": payload.data}, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"], url_path="document")
    def document_pdf(self, request, pk=None):
        from django.http import HttpResponse
        from manufacturing.services.production_pdf_service import render_production_document_pdf

        doc_type = (request.query_params.get("doc_type") or "COST_SHEET").strip().upper()
        try:
            pdf_bytes, filename = render_production_document_pdf(self.get_object(), doc_type=doc_type)
        except ValueError as exc:
            raise ValidationError({"detail": str(exc)}) from exc
        resp = HttpResponse(pdf_bytes, content_type="application/pdf")
        resp["Content-Disposition"] = f'inline; filename="{filename}"'
        return resp

