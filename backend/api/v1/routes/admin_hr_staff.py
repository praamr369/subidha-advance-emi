from django.urls import path

from api.v1.views.admin_hr import AdminHrStaffOptionsView, AdminHrStaffWorkSheetView

urlpatterns = [
    path("hr/staff/options/", AdminHrStaffOptionsView.as_view(), name="admin-hr-staff-options"),
    path("hr/staff/<int:employee_id>/work-sheet/", AdminHrStaffWorkSheetView.as_view(), name="admin-hr-staff-work-sheet"),
]
