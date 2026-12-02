from django.urls import path

from api.v1.views.cashier import (
    CashierCollectAdvance,
    CashierCollectDirectSalePayment,
    CashierCollectPayment,
    CashierFinanceAccountListView,
    CashierPendingDirectSales,
    CashierSearchDirectSaleView,
)
from api.v1.views.collection_control_center import CashierCollectionControlCenterView
from api.v1.views.contract_references import (
    CashierReceivablesSearchView,
    UnifiedReceivablePreviewView,
    UnifiedReceivableCollectView,
)
from api.v1.views.cashier_dashboard import (
    CashierDashboardView,
    CashierPaymentDetailView,
    CashierPaymentHistoryView,
    CashierPendingEmis,
    CashierSearchEmiView,
)
from api.v1.views.views.audit_views import CashierBusinessEventLogListView
from api.v1.views.notifications import (
    CashierNotificationListView,
    CashierNotificationMarkReadView,
    CashierUnreadNotificationCountView,
)
from api.v1.views.direct_sale_workspace import (
    CashierBillingProductSearchView,
    CashierDirectSalePreviewView,
    CashierProductCatalogView,
)
from api.v1.views.cashier_operations import (
    CashierContractListCreateView,
    CashierContractOptionsView,
    CashierCustomerListCreateView,
    CashierDirectSaleListCreateView,
)
from api.v1.views.customer_intelligence import CustomerOperationalSummaryView
from api.v1.views.cashier_day_close import (
    CashierDayClosePreviewView,
    CashierDayCloseCurrentView,
    CashierDayCloseListCreateView,
    CashierDayCloseDetailView,
    CashierDayCloseSubmitView,
)

urlpatterns = [
    path(
        "collections/control-center/",
        CashierCollectionControlCenterView.as_view(),
        name="cashier-collections-control-center",
    ),
    path(
        "customers/<int:pk>/operational-summary/",
        CustomerOperationalSummaryView.as_view(),
        name="cashier-customer-operational-summary",
    ),
    path("dashboard/", CashierDashboardView.as_view(), name="cashier-dashboard"),
    path("pending-emis/", CashierPendingEmis.as_view(), name="cashier-pending-emis"),
    path("pending-direct-sales/", CashierPendingDirectSales.as_view(), name="cashier-pending-direct-sales"),
    path("finance-accounts/", CashierFinanceAccountListView.as_view(), name="cashier-finance-accounts"),
    path("search-emis/", CashierSearchEmiView.as_view(), name="cashier-search-emis"),
    path("search-direct-sales/", CashierSearchDirectSaleView.as_view(), name="cashier-search-direct-sales"),
    path("receivables/search/", CashierReceivablesSearchView.as_view(), name="cashier-receivables-search"),
    path("receivables/preview/", UnifiedReceivablePreviewView.as_view(), name="cashier-receivables-preview"),
    path("receivables/collect/", UnifiedReceivableCollectView.as_view(), name="cashier-receivables-collect"),
    path("payments/", CashierPaymentHistoryView.as_view(), name="cashier-payment-history"),
    path("payments/<int:pk>/", CashierPaymentDetailView.as_view(), name="cashier-payment-detail"),
    path("audit/events/", CashierBusinessEventLogListView.as_view(), name="cashier-business-event-list"),
    path("notifications/", CashierNotificationListView.as_view(), name="cashier-notifications-list"),
    path("notifications/unread-count/", CashierUnreadNotificationCountView.as_view(), name="cashier-notifications-unread"),
    path("notifications/<int:pk>/read/", CashierNotificationMarkReadView.as_view(), name="cashier-notifications-read"),
    path("collect-payment/", CashierCollectPayment.as_view(), name="cashier-collect-payment"),
    path("collect-advance/", CashierCollectAdvance.as_view(), name="cashier-collect-advance"),
    path("collect-direct-sale/", CashierCollectDirectSalePayment.as_view(), name="cashier-collect-direct-sale"),
    path("billing/products/search/", CashierBillingProductSearchView.as_view(), name="cashier-billing-product-search"),
    path("products/", CashierProductCatalogView.as_view(), name="cashier-product-catalog"),
    path("customers/", CashierCustomerListCreateView.as_view(), name="cashier-customer-list-create"),
    path("direct-sales/preview/", CashierDirectSalePreviewView.as_view(), name="cashier-direct-sale-preview"),
    path("direct-sales/", CashierDirectSaleListCreateView.as_view(), name="cashier-direct-sale-list-create"),
    path("contracts/options/", CashierContractOptionsView.as_view(), name="cashier-contract-options"),
    path("contracts/", CashierContractListCreateView.as_view(), name="cashier-contract-list-create"),
    # Day close endpoints
    path("day-close/preview/", CashierDayClosePreviewView.as_view(), name="cashier-day-close-preview"),
    path("day-close/current/", CashierDayCloseCurrentView.as_view(), name="cashier-day-close-current"),
    path("day-close/", CashierDayCloseListCreateView.as_view(), name="cashier-day-close-list-create"),
    path("day-close/<int:pk>/", CashierDayCloseDetailView.as_view(), name="cashier-day-close-detail"),
    path("day-close/<int:pk>/submit/", CashierDayCloseSubmitView.as_view(), name="cashier-day-close-submit"),
]
