from django.urls import path

from api.v1.views.staff_portal import (
    StaffAttendanceView,
    StaffDashboardView,
    StaffLeaveBalanceView,
    StaffLeaveRequestCancelView,
    StaffLeaveRequestsView,
    StaffLeaveTypeListView,
    StaffPayslipDetailView,
    StaffPayslipListView,
    StaffPayslipPdfView,
    StaffProfileView,
    StaffReportsView,
    StaffSalarySummaryView,
    StaffSelfPhotoUploadView,
    StaffSelfSignatureUploadView,
    StaffTasksView,
    StaffWorkSheetView,
)
from api.v1.views.staff_kyc import (
    StaffSelfKycAuditTrailView,
    StaffSelfKycDocumentDownloadView,
    StaffSelfKycDocumentListUploadView,
)
from api.v1.views.staff_tasks import (
    StaffTaskCompleteView,
    StaffTaskListView,
)
from api.v1.views.service_warranty_views import (
    staff_assigned_service_jobs_view,
    staff_service_job_status_view,
)
from api.v1.views.notifications import (
    StaffNotificationListView,
    StaffNotificationSummaryView,
)
from api.v1.views.portal_enhancements import (
    StaffDailyChecklistSaveView,
    StaffDashboardExtrasView,
)

urlpatterns = [
    path("dashboard/", StaffDashboardView.as_view(), name="staff-dashboard"),
    path("dashboard-extras/", StaffDashboardExtrasView.as_view(), name="staff-dashboard-extras"),
    path("daily-checklist/", StaffDailyChecklistSaveView.as_view(), name="staff-daily-checklist"),
    path("profile/", StaffProfileView.as_view(), name="staff-profile"),
    path("profile/photo/", StaffSelfPhotoUploadView.as_view(), name="staff-profile-photo"),
    path("profile/signature/", StaffSelfSignatureUploadView.as_view(), name="staff-profile-signature"),
    path("attendance/", StaffAttendanceView.as_view(), name="staff-attendance"),
    path("payslips/", StaffPayslipListView.as_view(), name="staff-payslips"),
    path("payslips/<int:pk>/", StaffPayslipDetailView.as_view(), name="staff-payslip-detail"),
    path("payslips/<int:pk>/pdf/", StaffPayslipPdfView.as_view(), name="staff-payslip-pdf"),
    path("salary-summary/", StaffSalarySummaryView.as_view(), name="staff-salary-summary"),
    path("work-sheet/", StaffWorkSheetView.as_view(), name="staff-work-sheet"),
    path("reports/", StaffReportsView.as_view(), name="staff-reports"),
    path("tasks/", StaffTaskListView.as_view(), name="staff-tasks"),
    path("tasks/<int:pk>/complete/", StaffTaskCompleteView.as_view(), name="staff-task-complete"),
    path("service-jobs/", staff_assigned_service_jobs_view, name="staff-service-jobs"),
    path("service-jobs/<int:request_id>/status/", staff_service_job_status_view, name="staff-service-job-status"),
    # Self-service leave
    path("leave-types/", StaffLeaveTypeListView.as_view(), name="staff-leave-types"),
    path("leave-requests/", StaffLeaveRequestsView.as_view(), name="staff-leave-requests"),
    path("leave-requests/<int:pk>/cancel/", StaffLeaveRequestCancelView.as_view(), name="staff-leave-request-cancel"),
    path("leave-balance/", StaffLeaveBalanceView.as_view(), name="staff-leave-balance"),
    # KYC self-service (Phase KYC)
    path("kyc/documents/", StaffSelfKycDocumentListUploadView.as_view(), name="staff-kyc-documents"),
    path("kyc/documents/upload/", StaffSelfKycDocumentListUploadView.as_view(), name="staff-kyc-upload"),
    path("kyc/documents/<int:doc_id>/download/", StaffSelfKycDocumentDownloadView.as_view(), name="staff-kyc-download"),
    path("kyc/audit-trail/", StaffSelfKycAuditTrailView.as_view(), name="staff-kyc-audit-trail"),
    # Notifications
    path("notifications/", StaffNotificationListView.as_view(), name="staff-notifications"),
    path("notifications/summary/", StaffNotificationSummaryView.as_view(), name="staff-notifications-summary"),
]
