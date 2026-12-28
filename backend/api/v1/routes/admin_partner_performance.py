from django.urls import path

from api.v1.views.admin_ops_enhancements import (
    BatchCashStressView,
    DeliveryTripsSummaryView,
    DeliveryTripUpdateView,
    ExchangeBuybackDetailView,
    ExchangeBuybackListCreateView,
    FreeAccessoriesTrackerView,
    FreeAccessoryLineUpdateView,
    MarketReferenceRateView,
    SfemiEarlyWarningView,
    WarrantyVendorRecoveryView,
)
from api.v1.views.admin_partner_outreach import (
    AdminPartnerOutreachDetailView,
    AdminPartnerOutreachGooglePlacesImportView,
    AdminPartnerOutreachImportCsvView,
    AdminPartnerOutreachListCreateView,
)
from api.v1.views.admin_partner_performance import (
    AdminPartnerPerformanceDetailView,
    AdminPartnerPerformanceListView,
)

urlpatterns = [
    path("growth/partner-performance/", AdminPartnerPerformanceListView.as_view()),
    path("growth/partner-performance/<int:partner_id>/", AdminPartnerPerformanceDetailView.as_view()),
    path("partner-outreach/", AdminPartnerOutreachListCreateView.as_view()),
    path("partner-outreach/import-csv/", AdminPartnerOutreachImportCsvView.as_view()),
    path("partner-outreach/google-places-import/", AdminPartnerOutreachGooglePlacesImportView.as_view()),
    path("partner-outreach/<int:pk>/", AdminPartnerOutreachDetailView.as_view()),
    # P1 + P2 + Free Accessory Short-Receipt Tracker endpoints
    path("ops/free-accessories/", FreeAccessoriesTrackerView.as_view()),
    path("ops/free-accessories/<str:source_type>/<int:line_id>/", FreeAccessoryLineUpdateView.as_view()),
    path("ops/exchange-buybacks/", ExchangeBuybackListCreateView.as_view()),
    path("ops/exchange-buybacks/<int:pk>/", ExchangeBuybackDetailView.as_view()),
    path("ops/delivery-trips/", DeliveryTripsSummaryView.as_view()),
    path("ops/delivery-trips/<int:pk>/", DeliveryTripUpdateView.as_view()),
    path("ops/warranty-vendor-recovery/", WarrantyVendorRecoveryView.as_view()),
    path("ops/warranty-vendor-recovery/<int:pk>/", WarrantyVendorRecoveryView.as_view()),
    path("ops/sfemi-early-warning/", SfemiEarlyWarningView.as_view()),
    path("ops/batch-cash-stress/", BatchCashStressView.as_view()),
    path("ops/market-reference/", MarketReferenceRateView.as_view()),
    path("ops/market-reference/<int:pk>/", MarketReferenceRateView.as_view()),
]
