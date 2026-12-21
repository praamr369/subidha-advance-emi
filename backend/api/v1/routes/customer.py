from django.urls import path

from api.v1.routes.public import CustomerProductRecommendationsView
from api.v1.views.address import (
    CustomerAddressDetailView,
    CustomerAddressListView,
    PincodeDetailView,
    SetPrimaryAddressView,
)
from api.v1.views.catalog import (
    CustomerCatalogDetailView,
    CustomerCatalogFacetsView,
    CustomerCatalogListView,
)
from api.v1.views.customer_online_payments import (
    CustomerOnlinePaymentInitiateView,
    CustomerReportDirectUpiView,
)
from api.v1.views.customer import (
    CustomerDashboard,
    CustomerDeliveryDetailView,
    CustomerDeliveryListView,
    CustomerDeliveryPdfView,
    CustomerKycDocumentDownloadView,
    CustomerKycDocumentView,
    CustomerKycDocumentListView,
    CustomerKycUpdateRequestView,
    CustomerPaymentDetailView,
    CustomerPaymentListView,
    CustomerPhotoUploadView,
    CustomerProfileView,
    CustomerReferralCreateView,
    CustomerReferralListView,
    CustomerSignatureUploadView,
    CustomerSupportRequestDetailView,
    CustomerSupportRequestListCreateView,
    CustomerSubscriptionDetailView,
)
from api.v1.views.customer_finance import (
    CustomerAccountStatementView,
    CustomerArchiveView,
    CustomerDirectSaleDetailView,
    CustomerDirectSaleListView,
    CustomerDirectSaleSummaryView,
    CustomerDepositPdfView,
    CustomerDocumentListView,
    CustomerFinanceSummaryView,
    CustomerInvoiceListView,
    CustomerLeaseContractPdfView,
    CustomerInvoicePdfView,
    CustomerPaymentScheduleView,
    CustomerRentContractPdfView,
    CustomerReceiptDetailView,
    CustomerReceiptListView,
    CustomerReceiptPdfView,
    CustomerReturnInspectionPdfView,
    CustomerSubscriptionContractPdfView,
)
from api.v1.views.phase4_finance import CustomerRentLeaseReceiptPdfView
from api.v1.views.paginated_registers import PaginatedCustomerSubscriptionListView
from api.v1.views.subscription_requests import (
    CustomerSubscriptionRequestCancelView,
    CustomerSubscriptionRequestDetailView,
    CustomerSubscriptionRequestListCreateView,
    CustomerSubscriptionRequestOptionsView,
)
from api.v1.views.product_requests import (
    CustomerProductRequestCancelView,
    CustomerProductRequestListView,
    CustomerProductRequestOptionsView,
)
from api.v1.views.crm_workbench import (
    CustomerWorkbenchListView,
    CustomerWorkbenchDetailView,
)
from api.v1.views.customer_support_tickets import (
    CustomerSupportTicketAttachmentUploadView,
    CustomerSupportTicketCommentView,
    CustomerSupportTicketDetailView,
    CustomerSupportTicketListCreateView,
    CustomerSupportTicketReopenView,
)
from api.v1.views.notifications import (
    CustomerNotificationListView,
    CustomerNotificationSummaryView,
)
from api.v1.views.username_change import CustomerSelfUsernameChangeView
from api.v1.views.customer_lucky_draws import (
    CustomerLuckyDrawListView,
    CustomerLuckyDrawDetailView,
    CustomerLuckyDrawCertificateView,
)

urlpatterns = [
    path("dashboard/", CustomerDashboard.as_view()),
    path("dashboard/summary/", CustomerDashboard.as_view()),
    path("notifications/", CustomerNotificationListView.as_view()),
    path("notifications/summary/", CustomerNotificationSummaryView.as_view()),
    path("profile/", CustomerProfileView.as_view()),
    path("profile/username/", CustomerSelfUsernameChangeView.as_view()),
    path("profile/photo/", CustomerPhotoUploadView.as_view()),
    path("profile/signature/", CustomerSignatureUploadView.as_view()),
    path("addresses/", CustomerAddressListView.as_view(), name="customer-addresses"),
    path("addresses/<int:pk>/", CustomerAddressDetailView.as_view(), name="customer-address-detail"),
    path("addresses/<int:pk>/set-primary/", SetPrimaryAddressView.as_view(), name="customer-address-set-primary"),
    path("pincodes/<str:postal_code>/", PincodeDetailView.as_view(), name="customer-pincode-detail"),
    path("kyc/documents/", CustomerKycDocumentListView.as_view()),
    path("kyc/documents/<int:doc_id>/download/", CustomerKycDocumentDownloadView.as_view()),
    path("kyc/request-update/", CustomerKycUpdateRequestView.as_view()),
    path("kyc-documents/", CustomerKycDocumentView.as_view()),
    path("referrals/", CustomerReferralListView.as_view()),
    path("referrals/create/", CustomerReferralCreateView.as_view()),
    path("lucky-draws/", CustomerLuckyDrawListView.as_view()),
    path("lucky-draws/<int:pk>/", CustomerLuckyDrawDetailView.as_view()),
    path("lucky-draws/<int:pk>/certificate/", CustomerLuckyDrawCertificateView.as_view()),
    path("subscriptions/", PaginatedCustomerSubscriptionListView.as_view()),
    path("subscriptions/<int:pk>/", CustomerSubscriptionDetailView.as_view()),
    path("subscriptions/<int:pk>/contract-pdf/", CustomerSubscriptionContractPdfView.as_view()),
    path("subscription-request-options/", CustomerSubscriptionRequestOptionsView.as_view()),
    path("subscription-requests/", CustomerSubscriptionRequestListCreateView.as_view()),
    path("subscription-requests/<int:pk>/", CustomerSubscriptionRequestDetailView.as_view()),
    path("subscription-requests/<int:pk>/cancel/", CustomerSubscriptionRequestCancelView.as_view()),
    path("product-request-options/", CustomerProductRequestOptionsView.as_view()),
    path("product-requests/", CustomerProductRequestListView.as_view()),
    path("product-requests/<int:pk>/cancel/", CustomerProductRequestCancelView.as_view()),
    path("deliveries/", CustomerDeliveryListView.as_view()),
    path("deliveries/<int:pk>/", CustomerDeliveryDetailView.as_view()),
    path("deliveries/<int:pk>/pdf/", CustomerDeliveryPdfView.as_view()),
    path("payments/", CustomerPaymentListView.as_view()),
    path("payments/<int:pk>/", CustomerPaymentDetailView.as_view()),
    path("payments/report-direct-upi/", CustomerReportDirectUpiView.as_view(), name="customer-report-direct-upi"),
    path("payments/online/initiate/", CustomerOnlinePaymentInitiateView.as_view(), name="customer-online-payment-initiate"),
    path("direct-sales/", CustomerDirectSaleListView.as_view()),
    path("direct-sales/summary/", CustomerDirectSaleSummaryView.as_view()),
    path("direct-sales/<int:pk>/", CustomerDirectSaleDetailView.as_view()),
    # Phase 4: customer finance + documents
    path("finance/summary/", CustomerFinanceSummaryView.as_view()),
    path("invoices/", CustomerInvoiceListView.as_view()),
    path("invoices/<int:pk>/pdf/", CustomerInvoicePdfView.as_view()),
    path("rent-contracts/<int:pk>/pdf/", CustomerRentContractPdfView.as_view()),
    path("lease-contracts/<int:pk>/pdf/", CustomerLeaseContractPdfView.as_view()),
    path("deposits/<int:pk>/pdf/", CustomerDepositPdfView.as_view()),
    path("returns/<int:pk>/inspection-pdf/", CustomerReturnInspectionPdfView.as_view()),
    path("receipts/", CustomerReceiptListView.as_view()),
    path("receipts/<int:pk>/", CustomerReceiptDetailView.as_view()),
    path("receipts/<int:pk>/pdf/", CustomerReceiptPdfView.as_view()),
    path("rent-lease-receipts/<str:receipt_key>/pdf/", CustomerRentLeaseReceiptPdfView.as_view()),
    path("documents/", CustomerDocumentListView.as_view()),
    path("archive/", CustomerArchiveView.as_view()),
    path("payment-schedule/", CustomerPaymentScheduleView.as_view()),
    path("account-statement/", CustomerAccountStatementView.as_view()),
    path("support/tickets/", CustomerSupportTicketListCreateView.as_view()),
    path("support/tickets/<int:pk>/", CustomerSupportTicketDetailView.as_view()),
    path("support/tickets/<int:pk>/comment/", CustomerSupportTicketCommentView.as_view()),
    path("support/tickets/<int:pk>/reopen/", CustomerSupportTicketReopenView.as_view()),
    path("support/tickets/<int:pk>/attachments/", CustomerSupportTicketAttachmentUploadView.as_view()),
    path("support-requests/", CustomerSupportRequestListCreateView.as_view()),
    path("support-requests/<int:pk>/", CustomerSupportRequestDetailView.as_view()),
    # Approved product catalog (browse by purpose: EMI / rent / lease / sale)
    path("catalog/", CustomerCatalogListView.as_view()),
    path("catalog/<int:pk>/", CustomerCatalogDetailView.as_view()),
    path("catalog/facets/", CustomerCatalogFacetsView.as_view()),
    path("recommendations/", CustomerProductRecommendationsView.as_view(), name="customer-recommendations"),

    # Workbench
    path("crm/workbench/", CustomerWorkbenchListView.as_view(), name="customer-workbench-list"),
    path("crm/workbench/<int:pk>/", CustomerWorkbenchDetailView.as_view(), name="customer-workbench-detail"),
]
