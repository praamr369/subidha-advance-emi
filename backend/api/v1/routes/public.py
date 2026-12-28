import hashlib

from django.urls import path
from django.shortcuts import get_object_or_404
from django.db.models import Q
from rest_framework import generics, serializers, status
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework.authentication import SessionAuthentication
from rest_framework_simplejwt.authentication import JWTAuthentication

from core.services.operational_visibility import subscription_dashboard_visible_q
from api.v1.serializers.media import serialize_media_url
from api.v1.serializers.public import PublicProductSerializer, PublicProductCategorySerializer
from api.v1.views.health import PublicLivenessView, PublicReadinessView
from api.v1.utils.pagination import StandardResultsSetPagination
from api.v1.views.public_policy_site import (
    PublicBusinessComplianceSummaryView,
    PublicPolicyPageDetailView,
    PublicPolicyPageListView,
)
from api.v1.views.public_site import PublicAnnouncementsView, PublicBusinessProfileView
from api.v1.views.public_online_payments import PhonePeWebhookView
from subscriptions.models import (
    AuditLog,
    Batch,
    DrawEligibilitySnapshot,
    LuckyDraw,
    Product,
    ProductCategoryMaster,
    PublicLeadIntent,
    Subscription,
)
from subscriptions.services.audit_service import log_audit
from api.v1.throttles.public import PublicAnalyticsThrottle, PublicLeadThrottle, PublicReactionThrottle
from api.v1.views.public_draw_verification import public_verify_seed_view
from crm.services.public_lead_service import create_public_lead
from lucky_plan.services.winner_state_service import winner_history_q


def _get_client_ip(request):
    x_forwarded_for = request.META.get("HTTP_X_FORWARDED_FOR")
    if x_forwarded_for:
        return x_forwarded_for.split(",")[0].strip()
    return request.META.get("REMOTE_ADDR", "")


def _mask_customer_name(name: str) -> str:
    parts = (name or "").strip().split()
    if not parts:
        return "Verified Customer"
    masked = []
    for p in parts[:3]:
        if len(p) <= 2:
            masked.append(p[0] + "*")
        else:
            masked.append(p[:2] + "*" * min(4, len(p) - 2))
    return " ".join(masked)


class PublicVerifyReceiptView(APIView):
    """
    GET /api/v1/public/verify-receipt/?no=<receipt_or_sale_no>
    Privacy-safe public QR receipt verifier (stops fake receipt / partner cash fraud).
    NEVER exposes phone, email, address, or internal notes.
    """

    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [PublicLeadThrottle]

    def get(self, request):
        ref = (request.query_params.get("no") or "").strip()
        if not ref:
            return Response(
                {"verified": False, "detail": "Please provide a receipt or invoice number (?no=...)."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        from billing.models import DirectSale
        from payments.models import Payment

        # 1. Check Direct Sale invoice/sale number
        sale = DirectSale.objects.filter(sale_no__iexact=ref).first()
        if sale:
            return Response(
                {
                    "verified": True,
                    "doc_type": "DIRECT_SALE_INVOICE",
                    "reference_no": sale.sale_no,
                    "masked_customer": _mask_customer_name(sale.customer_name_snapshot),
                    "amount": f"{sale.grand_total:.2f}",
                    "received_amount": f"{sale.received_total:.2f}",
                    "date": sale.sale_date.isoformat() if sale.sale_date else None,
                    "status": sale.status,
                    "business_name": "Subidha Furniture (Asansol)",
                }
            )

        # 2. Check Payment by reference_no or RCP-<id>
        pmt = Payment.objects.select_related("customer").filter(reference_no__iexact=ref).first()
        if not pmt and ref.upper().startswith("RCP-"):
            raw_id = ref[4:].strip()
            if raw_id.isdigit():
                pmt = Payment.objects.select_related("customer").filter(pk=int(raw_id)).first()
        if pmt:
            pdate = pmt.payment_date.isoformat() if pmt.payment_date else None
            return Response(
                {
                    "verified": True,
                    "doc_type": "PAYMENT_RECEIPT",
                    "reference_no": pmt.reference_no or f"RCP-{pmt.id}",
                    "masked_customer": _mask_customer_name(pmt.customer.name if pmt.customer else ""),
                    "amount": f"{pmt.amount:.2f}",
                    "received_amount": f"{pmt.amount:.2f}",
                    "date": pdate,
                    "status": pmt.method or "VERIFIED",
                    "business_name": "Subidha Furniture (Asansol)",
                }
            )

        return Response(
            {
                "verified": False,
                "reference_no": ref,
                "detail": "No official Subidha Furniture payment or invoice matched this number. Please contact +91 94764 90946.",
            },
            status=status.HTTP_404_NOT_FOUND,
        )


class PublicLeadSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=100)
    phone = serializers.RegexField(regex=r"^\d{10}$")
    email = serializers.EmailField(required=False, allow_blank=True)
    city = serializers.CharField(max_length=100, required=False, allow_blank=True)
    product_id = serializers.IntegerField(required=False, allow_null=True)
    interested_product = serializers.CharField(max_length=255, required=False, allow_blank=True)
    preferred_emi_amount = serializers.DecimalField(max_digits=12, decimal_places=2, required=False)
    notes = serializers.CharField(required=False, allow_blank=True)
    intent = serializers.ChoiceField(choices=PublicLeadIntent.choices, required=False, default="GENERAL")
    create_procurement_enquiry = serializers.BooleanField(required=False, default=False)
    session_id = serializers.CharField(max_length=64, required=False, allow_blank=True, default="")
    source = serializers.CharField(max_length=50, required=False, allow_blank=True, default="")
    utm_source = serializers.CharField(max_length=50, required=False, allow_blank=True, default="")
    utm_medium = serializers.CharField(max_length=50, required=False, allow_blank=True, default="")
    utm_campaign = serializers.CharField(max_length=100, required=False, allow_blank=True, default="")
    referrer = serializers.CharField(max_length=255, required=False, allow_blank=True, default="")
    hp_field = serializers.CharField(required=False, allow_blank=True, default="")


def _mask_public_name(raw):
    """
    Reduce exposure of customer identity in public winner pages.
    Keeps a recognizable display label without publishing full names.
    """
    if not raw:
        return None

    normalized = " ".join(part for part in str(raw).strip().split(" ") if part)
    if not normalized:
        return None

    parts = normalized.split(" ")
    if len(parts) == 1:
        token = parts[0]
        if len(token) <= 2:
            return f"{token[0]}*" if token else None
        return f"{token[:2]}***"

    first = parts[0]
    last_initial = parts[-1][:1].upper()
    first_masked = (
        f"{first[:2]}***"
        if len(first) > 2
        else f"{first[:1]}*"
    )
    return f"{first_masked} {last_initial}."


def _public_commitment_published_at(draw: LuckyDraw):
    draw_commit = getattr(draw, "draw_commit", None)
    if draw_commit and getattr(draw_commit, "committed_at", None):
        return draw_commit.committed_at
    return getattr(draw, "created_at", None) or draw.draw_date


def _public_commitment_hash(draw: LuckyDraw):
    draw_commit = getattr(draw, "draw_commit", None)
    if draw_commit and getattr(draw_commit, "public_commit_hash", None):
        return draw_commit.public_commit_hash
    return draw.committed_hash


def _public_snapshot_count(draw: LuckyDraw) -> int:
    draw_commit = getattr(draw, "draw_commit", None)
    if not draw_commit:
        return 0
    return DrawEligibilitySnapshot.objects.filter(
        batch=draw.batch,
        snapshot_version=draw_commit.snapshot_version,
    ).count()


def _public_verification_status(draw: LuckyDraw) -> str:
    if draw.draw_commit_id:
        return "revealed_verified" if draw.is_revealed else "committed_unrevealed"
    return "legacy_revealed" if draw.is_revealed else "legacy_committed"


def _public_explanation_text() -> str:
    return (
        "The commitment hash is like a sealed envelope: it is published first, "
        "then the seed is revealed later so the promotional benefit selection can be verified against the original commitment."
    )


def _winner_benefit_note() -> str:
    return "Promotional benefit recipient receives future EMI waiver only. Already collected EMI remains recorded and valid."


def _serialize_public_winner(draw: LuckyDraw, request):
    subscription = draw.winner_subscription

    if not subscription and draw.winner_lucky_id_id:
        subscription = (
            draw.winner_lucky_id.subscriptions.select_related("customer", "product")
            .order_by("id")
            .first()
        )

    customer_name = None
    product_name = None
    product_image = None

    if subscription:
        customer = getattr(subscription, "customer", None)
        product = getattr(subscription, "product", None)
        customer_name = _mask_public_name(getattr(customer, "name", None))
        product_name = getattr(product, "name", None)
        product_image = serialize_media_url(request, getattr(product, "image", None))

    lucky_number = getattr(draw.winner_lucky_id, "lucky_number", None)
    draw_commit = getattr(draw, "draw_commit", None)
    public_commit_hash = _public_commitment_hash(draw)
    verification_status = "coordinated" if draw_commit else "legacy"

    return {
        "id": draw.id,
        "batch": draw.batch.batch_code,
        "batch_code": draw.batch.batch_code,
        "batch_name": draw.batch.batch_code,
        "month": draw.draw_month,
        "draw_month": draw.draw_month,
        "draw_date": draw.draw_date,
        "draw_datetime": draw.draw_date,
        "revealed_at": draw.revealed_at,
        "lucky_id": f"{lucky_number:02d}" if lucky_number is not None else None,
        "winner_lucky_number": lucky_number,
        "winner_name_masked": customer_name,
        "product_name": product_name,
        "product_image": product_image,
        "committed_hash": draw.committed_hash,
        "public_commit_hash": public_commit_hash,
        "verification_status": verification_status,
        "public_verification_status": _public_verification_status(draw),
        "commitment_published_at": _public_commitment_published_at(draw),
        "eligible_snapshot_count": _public_snapshot_count(draw),
        "public_explanation": _public_explanation_text(),
        "winner_benefit_note": _winner_benefit_note(),
        "waiver_scope": draw.waiver_scope,
        "waived_emi_count": draw.waived_emi_count or 0,
        "waived_amount": (
            str(draw.waived_amount) if draw.waived_amount is not None else None
        ),
    }


def _serialize_public_draw_certificate(draw: LuckyDraw, request):
    payload = _serialize_public_winner(draw, request)
    return {
        "id": payload["id"],
        "batch_code": payload["batch_code"],
        "draw_month": payload["draw_month"],
        "draw_date": payload["draw_date"],
        "commitment_published_at": payload["commitment_published_at"],
        "reveal_timestamp": payload["revealed_at"],
        "public_commit_hash": payload["public_commit_hash"],
        "eligible_snapshot_count": payload["eligible_snapshot_count"],
        "public_verification_status": payload["public_verification_status"],
        "public_explanation": payload["public_explanation"],
        "winner_benefit_note": payload["winner_benefit_note"],
        "waiver_scope": payload["waiver_scope"],
        "winner_name_masked": payload["winner_name_masked"],
        "winner_lucky_number": payload["winner_lucky_number"],
        "product_name": payload["product_name"],
        "product_image": payload["product_image"],
        "waived_emi_count": payload["waived_emi_count"],
        "waived_amount": payload["waived_amount"],
    }


def _serialize_public_draw_verification(draw: LuckyDraw):
    revealed_seed = draw.revealed_seed if draw.is_revealed else None
    hash_matches = None
    recalculated_hash = None
    if revealed_seed:
        recalculated_hash = hashlib.sha256(revealed_seed.strip().encode()).hexdigest()
        hash_matches = recalculated_hash == draw.committed_hash

    return {
        "id": draw.id,
        "batch_code": draw.batch.batch_code,
        "draw_month": draw.draw_month,
        "public_commit_hash": _public_commitment_hash(draw),
        "commitment_published_at": _public_commitment_published_at(draw),
        "reveal_timestamp": draw.revealed_at,
        "eligible_snapshot_count": _public_snapshot_count(draw),
        "public_verification_status": _public_verification_status(draw),
        "verification_status": "verified" if draw.is_revealed else "pending_reveal",
        "revealed_seed": revealed_seed,
        "hash_matches": hash_matches,
        "recalculated_hash": recalculated_hash,
        "verification_message": (
            "Reveal seed matches the published commitment." if hash_matches else
            "Draw is committed but not yet revealed." if not draw.is_revealed else
            "Reveal seed is available but does not match the published commitment."
        ),
        "public_explanation": _public_explanation_text(),
    }


def _latest_public_draw():
    return (
        LuckyDraw.objects.select_related(
            "batch",
            "draw_commit",
            "winner_lucky_id",
            "winner_subscription__customer",
            "winner_subscription__product",
        )
        .order_by("-draw_date", "-id")
        .first()
    )


class PublicLuckyDrawLatestTrustSummaryView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request):
        latest = _latest_public_draw()
        if not latest:
            return Response({"draw": None})
        return Response({"draw": _serialize_public_draw_certificate(latest, request)})


class PublicLuckyDrawTrustSummaryView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request, draw_id):
        draw = get_object_or_404(
            LuckyDraw.objects.select_related(
                "batch",
                "draw_commit",
                "winner_lucky_id",
                "winner_subscription__customer",
                "winner_subscription__product",
            ),
            pk=draw_id,
        )
        return Response({"draw": _serialize_public_draw_certificate(draw, request)})


class PublicLuckyDrawCertificateView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request, draw_id):
        draw = get_object_or_404(
            LuckyDraw.objects.select_related(
                "batch",
                "draw_commit",
                "winner_lucky_id",
                "winner_subscription__customer",
                "winner_subscription__product",
            ),
            pk=draw_id,
        )
        log_audit(
            action_type=AuditLog.ActionType.DRAW_CERTIFICATE_PUBLISHED,
            instance=draw,
            metadata={
                "batch_id": draw.batch_id,
                "batch_code": draw.batch.batch_code,
                "draw_month": draw.draw_month,
                "public_commit_hash": _public_commitment_hash(draw),
                "eligible_snapshot_count": _public_snapshot_count(draw),
                "public_verification_status": _public_verification_status(draw),
            },
        )
        return Response({"certificate": _serialize_public_draw_certificate(draw, request)})


class PublicLuckyDrawVerificationView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request, draw_id):
        draw = get_object_or_404(
            LuckyDraw.objects.select_related(
                "batch",
                "draw_commit",
                "winner_lucky_id",
                "winner_subscription__customer",
                "winner_subscription__product",
            ),
            pk=draw_id,
        )
        payload = _serialize_public_draw_verification(draw)
        log_audit(
            action_type=AuditLog.ActionType.DRAW_PUBLIC_VERIFIED,
            instance=draw,
            metadata={
                "batch_id": draw.batch_id,
                "batch_code": draw.batch.batch_code,
                "draw_month": draw.draw_month,
                "public_commit_hash": payload["public_commit_hash"],
                "hash_matches": payload["hash_matches"],
                "eligible_snapshot_count": payload["eligible_snapshot_count"],
                "public_verification_status": payload["public_verification_status"],
            },
        )
        return Response({"verification": payload})


class PublicLuckyDrawWinnerView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request, draw_id):
        draw = get_object_or_404(
            LuckyDraw.objects.select_related(
                "batch",
                "draw_commit",
                "winner_lucky_id",
                "winner_subscription__customer",
                "winner_subscription__product",
            ),
            pk=draw_id,
        )
        payload = _serialize_public_winner(draw, request)
        log_audit(
            action_type=AuditLog.ActionType.DRAW_PUBLIC_RESULT_PUBLISHED,
            instance=draw,
            metadata={
                "batch_id": draw.batch_id,
                "batch_code": draw.batch.batch_code,
                "draw_month": draw.draw_month,
                "public_commit_hash": payload["public_commit_hash"],
                "public_verification_status": payload["public_verification_status"],
                "winner_lucky_number": payload["winner_lucky_number"],
                "eligible_snapshot_count": payload["eligible_snapshot_count"],
            },
        )
        return Response({"winner": payload})


class PublicStatsView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request):
        from lucky_plan.models import LuckyId
        from django.db.models import Sum

        visible_subscriptions = Subscription.objects.filter(subscription_dashboard_visible_q())
        active_visible_subs = visible_subscriptions.filter(status="ACTIVE")

        batch_stats = Batch.objects.aggregate(total_capacity=Sum('total_slots'))
        total_capacity = batch_stats['total_capacity'] or 0

        available_ids = LuckyId.objects.filter(status="AVAILABLE").count()
        reserved_ids = LuckyId.objects.exclude(status="AVAILABLE").count()

        return Response(
            {
                "total_batches": Batch.objects.count(),
                "total_subscriptions": visible_subscriptions.count(),
                "active_subscriptions": active_visible_subs.filter(plan_type="EMI").count(),
                "active_rent_subscriptions": active_visible_subs.filter(plan_type="RENT").count(),
                "active_lease_subscriptions": active_visible_subs.filter(plan_type="LEASE").count(),
                "total_winners": visible_subscriptions.filter(
                    winner_history_q()
                ).distinct().count(),
                "batch_total_capacity": total_capacity,
                "batch_available_seats": available_ids,
                "batch_reserved_seats": reserved_ids,
            }
        )


class PublicProductsView(generics.ListAPIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    serializer_class = PublicProductSerializer
    pagination_class = StandardResultsSetPagination

    def get_queryset(self):
        # Public site shows sellable finished goods only — raw materials and
        # accessories (manufacturing inputs) are internal, admin-only items.
        # Products with a linked PimProduct must have it explicitly published.
        # Draft products (is_published=False) are never shown in the public catalogue.
        public_publish_filter = (
            Q(pim__isnull=True) |
            Q(pim__is_published=True)
        )
        queryset = (
            Product.objects.filter(is_active=True, item_type="FINISHED_GOOD")
            .filter(public_publish_filter)
            .distinct()
            .exclude(inventory_profile__stock_item_type__in=["RAW_MATERIAL", "ACCESSORY"])
            .select_related("category_master")
            .prefetch_related(
                "pim",
                "pim_variant",
                "pim__child_pim_products",
                "pim__attributes__attribute",
                "pim__variants__attribute_values__attribute",
            )
            .order_by("name", "id")
        )
        
        search_query = self.request.query_params.get("search", "").strip()
        category = self.request.query_params.get("category", "").strip()
        subcategory = self.request.query_params.get("subcategory", "").strip()
        min_price = self.request.query_params.get("min_price", "").strip()
        max_price = self.request.query_params.get("max_price", "").strip()
        ordering = self.request.query_params.get("ordering", "").strip().lower()

        if category:
            queryset = queryset.filter(category_master__name__iexact=category)

        if subcategory:
            queryset = queryset.filter(pim__subcategory__name__iexact=subcategory)

        if min_price and min_price.isdigit():
            queryset = queryset.filter(base_price__gte=int(min_price))

        if max_price and max_price.isdigit():
            queryset = queryset.filter(base_price__lte=int(max_price))

        self._search_meta = None
        if search_query:
            from products_core.services.multilingual_search_service import apply_hybrid_search

            preserve_relevance = ordering not in {"price_asc", "price_desc", "newest", "random", "name_asc", "name_desc"}
            queryset, self._search_meta = apply_hybrid_search(
                queryset,
                search_query,
                preserve_order=preserve_relevance,
            )

        if ordering == "price_asc":
            queryset = queryset.order_by("base_price", "id")
        elif ordering == "price_desc":
            queryset = queryset.order_by("-base_price", "id")
        elif ordering == "newest":
            queryset = queryset.order_by("-id")
        elif ordering == "random":
            queryset = queryset.order_by("?")
        elif ordering == "name_asc":
            queryset = queryset.order_by("name", "id")
        elif ordering == "name_desc":
            queryset = queryset.order_by("-name", "id")

        return queryset

    def list(self, request, *args, **kwargs):
        response = super().list(request, *args, **kwargs)
        search_meta = getattr(self, "_search_meta", None)
        if search_meta and isinstance(response.data, dict):
            response.data["search_meta"] = search_meta
        return response


class PublicProductSuggestionsView(APIView):
    """Fast multilingual autocomplete suggestions (EN/HI/BN/Hinglish/Banglish + typos)."""

    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request):
        from products_core.services.multilingual_search_service import build_product_suggestions

        query = (request.query_params.get("q") or request.query_params.get("search") or "").strip()
        raw_limit = request.query_params.get("limit") or "8"
        try:
            limit = max(1, min(int(raw_limit), 20))
        except (TypeError, ValueError):
            limit = 8

        public_publish_filter = Q(pim__isnull=True) | Q(pim__is_published=True)
        base_qs = (
            Product.objects.filter(is_active=True, item_type="FINISHED_GOOD")
            .filter(public_publish_filter)
            .distinct()
            .exclude(inventory_profile__stock_item_type__in=["RAW_MATERIAL", "ACCESSORY"])
            .select_related("category_master", "subcategory_master")
            .prefetch_related("pim")
        )
        payload = build_product_suggestions(base_qs, query, limit=limit, request=request)
        return Response(payload)


class PublicProductCategoriesView(APIView):
    """Read-only public category metadata for SEO/navigation. No auth. Returns
    only categories flagged public + active, and only public-safe fields."""

    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request):
        categories = (
            ProductCategoryMaster.objects.filter(is_active=True, is_public=True)
            .order_by("sort_order", "name", "id")
        )
        serializer = PublicProductCategorySerializer(categories, many=True, context={"request": request})
        return Response({"count": categories.count(), "results": serializer.data})


class PublicProductDetailView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request, slug=None, id=None):
        try:
            public_publish_filter = (
                Q(pim__isnull=True) |
                Q(pim__is_published=True) |
                Q(pim__child_pim_products__is_published=True)
            )
            base_qs = (
                Product.objects.filter(is_active=True)
                .filter(public_publish_filter)
                .distinct()
                .exclude(inventory_profile__stock_item_type__in=["RAW_MATERIAL", "ACCESSORY"])
                .prefetch_related(
                    "pim",
                    "pim_variant",
                    "pim__child_pim_products",
                    "pim__attributes__attribute",
                    "pim__variants__attribute_values__attribute",
                )
            )
            if id is not None:
                product = base_qs.get(id=id)
            elif slug is not None:
                # 1. Try integer id lookup first
                matched = None
                try:
                    matched = base_qs.get(id=int(slug))
                except (ValueError, Product.DoesNotExist):
                    pass

                # 2. Match product_code
                if not matched:
                    matched = base_qs.filter(product_code__iexact=slug).first()

                # 3. Match sku
                if not matched:
                    matched = base_qs.filter(sku__iexact=slug).first()

                # 4. Match pim_variant sku or barcode
                if not matched:
                    matched = base_qs.filter(
                        Q(pim_variant__sku__iexact=slug) | Q(pim_variant__barcode__iexact=slug)
                    ).first()

                # 5. Match inventory_profile barcode or qr_code
                if not matched:
                    matched = base_qs.filter(
                        Q(inventory_profile__barcode__iexact=slug) |
                        Q(inventory_profile__qr_code__iexact=slug)
                    ).first()

                # 6. Match variant under PIM base product
                if not matched:
                    from products_pim.models import ProductVariant, PimProduct
                    pv = ProductVariant.objects.filter(
                        Q(sku__iexact=slug) | Q(barcode__iexact=slug)
                    ).select_related("operational_product", "product__source_product").first()
                    if pv:
                        child_pim = PimProduct.objects.filter(code=pv.sku).first()
                        is_var_pub = child_pim.is_published if child_pim else (pv.product.is_published if pv.product else False)
                        if is_var_pub:
                            if pv.operational_product and base_qs.filter(id=pv.operational_product_id).exists():
                                matched = pv.operational_product
                            elif pv.product and pv.product.source_product and base_qs.filter(id=pv.product.source_product_id).exists():
                                matched = pv.product.source_product

                # 7. Match pim code
                if not matched:
                    matched = base_qs.filter(pim__code__iexact=slug).first()

                if matched:
                    product = matched
                else:
                    raise Product.DoesNotExist
            else:
                raise Product.DoesNotExist
        except Product.DoesNotExist:
            return Response({"error": "Product not found"}, status=status.HTTP_404_NOT_FOUND)

        serializer = PublicProductSerializer(product, context={"request": request})
        response = Response(serializer.data)
        response["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response["Pragma"] = "no-cache"
        return response


class PublicLeadView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    # The only public endpoint that writes. Without this it inherits the global
    # anon rate (120/minute), which is not a meaningful limit for something that
    # creates a CRM row a human then has to triage.
    throttle_classes = [PublicLeadThrottle]

    def post(self, request):
        serializer = PublicLeadSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        # Anti-bot honeypot protection: silently drop automated spam
        if serializer.validated_data.get("hp_field"):
            return Response(
                {"message": "Enquiry received successfully.", "lead_id": None},
                status=status.HTTP_201_CREATED,
            )

        validated = serializer.validated_data.copy()
        validated.pop("hp_field", None)
        session_id = validated.pop("session_id", "").strip()[:64]
        create_pe = validated.pop("create_procurement_enquiry", False)
        intent_val = validated.pop("intent", "GENERAL")
        product = None
        product_id = validated.pop("product_id", None)

        utm_source = validated.pop("utm_source", "").strip()[:50]
        utm_medium = validated.pop("utm_medium", "").strip()[:50]
        utm_campaign = validated.pop("utm_campaign", "").strip()[:100]
        referrer = validated.pop("referrer", "").strip()[:255]
        custom_source = validated.pop("source", "").strip()[:50]

        source_val = utm_source or custom_source or "PUBLIC_SITE"

        # If campaign tags exist, document in lead notes for sales context
        attribution_items = []
        if utm_source:
            attribution_items.append(f"Source: {utm_source}")
        if utm_medium:
            attribution_items.append(f"Medium: {utm_medium}")
        if utm_campaign:
            attribution_items.append(f"Campaign: {utm_campaign}")
        if referrer:
            attribution_items.append(f"Referrer: {referrer}")
        if attribution_items:
            existing_notes = validated.get("notes", "")
            attr_block = "[Attribution: " + " | ".join(attribution_items) + "]"
            validated["notes"] = f"{existing_notes}\n{attr_block}".strip()

        if product_id is not None:
            try:
                product = Product.objects.get(id=product_id, is_active=True)
            except Product.DoesNotExist:
                raise serializers.ValidationError(
                    {"product_id": "Selected product is not available."}
                )

        try:
            lead = create_public_lead(
                product=product,
                intent=intent_val,
                create_procurement_enquiry=create_pe,
                source=source_val,
                **validated,
            )
            if session_id:
                try:
                    from crm.models import WebappVisitorEvent
                    WebappVisitorEvent.objects.create(
                        session_id=session_id,
                        path=request.path,
                        event_type=WebappVisitorEvent.EventType.LEAD_SUBMITTED,
                        product=product,
                        ip_address=_get_client_ip(request),
                        user_agent=request.META.get("HTTP_USER_AGENT", "")[:500],
                    )
                except Exception:
                    pass
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc

        procurement_enquiry_id = None
        if create_pe:
            from accounting.models import CustomerPurchaseEnquiry

            row = CustomerPurchaseEnquiry.objects.filter(public_lead_id=lead.pk).order_by("-id").first()
            procurement_enquiry_id = row.id if row else None

        payload = {
            "message": "Lead submitted successfully",
            "lead_id": lead.id,
            "created_at": lead.created_at,
            "data": {
                "name": lead.name,
                "phone": lead.phone,
                "email": lead.email,
                "city": lead.city,
                "product_id": lead.product_id,
                "interested_product": lead.interested_product,
                "preferred_emi_amount": (
                    str(lead.preferred_emi_amount)
                    if lead.preferred_emi_amount is not None
                    else None
                ),
                "notes": lead.notes,
                "intent": lead.intent,
            },
        }
        if procurement_enquiry_id is not None:
            payload["procurement_enquiry_id"] = procurement_enquiry_id

        return Response(payload, status=status.HTTP_201_CREATED)


class LatestWinnerView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request):
        latest = (
            LuckyDraw.objects.filter(is_revealed=True)
            .select_related(
                "batch",
                "draw_commit",
                "winner_lucky_id",
                "winner_subscription__customer",
                "winner_subscription__product",
            )
            .order_by("-draw_date")
            .first()
        )

        if not latest or not latest.winner_lucky_id:
            return Response({"winner": None})

        return Response({"winner": _serialize_public_winner(latest, request)})


class PublicWinnerHistoryView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request):
        limit_raw = (request.query_params.get("limit") or "").strip()

        try:
            limit = int(limit_raw) if limit_raw else 24
        except ValueError:
            limit = 24

        limit = max(1, min(limit, 100))

        queryset = (
            LuckyDraw.objects.filter(is_revealed=True, winner_lucky_id__isnull=False)
            .select_related(
                "batch",
                "draw_commit",
                "winner_lucky_id",
                "winner_subscription__customer",
                "winner_subscription__product",
            )
            .order_by("-draw_date", "-id")[:limit]
        )

        results = [_serialize_public_winner(draw, request) for draw in queryset]

        return Response(
            {
                "count": len(results),
                "limit": limit,
                "results": results,
            }
        )


class PublicWinnersView(PublicWinnerHistoryView):
    """
    Alias route for clients that expect `/public/winners/`.
    Uses the same safe serialization as `/public/winner-history/`.
    """


class PublicVisitorTrackSerializer(serializers.Serializer):
    session_id = serializers.CharField(max_length=64)
    path = serializers.CharField(max_length=255)
    event_type = serializers.ChoiceField(
        choices=[
            ("PAGE_VIEW", "Page View"),
            ("PRODUCT_VIEW", "Product View"),
            ("REGISTER_PAGE_VIEW", "Register Page View"),
            ("REGISTER_SUCCESS", "Registered Successfully"),
            ("LEAD_SUBMITTED", "Lead Submitted"),
        ],
        default="PAGE_VIEW",
    )
    product_id = serializers.IntegerField(required=False, allow_null=True)
    search_query = serializers.CharField(max_length=160, required=False, allow_blank=True, default="")
    referrer = serializers.CharField(max_length=255, required=False, allow_blank=True, default="")
    hp_field = serializers.CharField(required=False, allow_blank=True, default="")


KNOWN_BOT_TOKENS = (
    "bot", "crawler", "spider", "slurp", "headlesschrome",
    "googlebot", "bingbot", "yandex", "baiduspider", "duckduckbot",
    "facebookexternalhit", "whatsapp", "curl", "python-requests", "wget"
)


def _is_automated_bot(user_agent: str) -> bool:
    if not user_agent:
        return False
    ua = user_agent.lower()
    return any(token in ua for token in KNOWN_BOT_TOKENS)


def _resolve_authenticated_customer(user):
    """Safely resolve Customer for an authenticated user without blank-phone hijacking."""
    from customers.models import Customer

    if not user or not getattr(user, "is_authenticated", False):
        return None
    customer = Customer.objects.filter(user=user).first()
    if customer is not None:
        return customer
    phone = (getattr(user, "phone", None) or "").strip()
    if len(phone) >= 8:
        return Customer.objects.filter(phone=phone).first()
    return None


class PublicVisitorTrackView(APIView):
    authentication_classes = [JWTAuthentication, SessionAuthentication]
    permission_classes = [AllowAny]
    throttle_classes = [PublicAnalyticsThrottle]

    def post(self, request):
        serializer = PublicVisitorTrackSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        if data.get("hp_field"):
            return Response({"status": "ok"}, status=status.HTTP_200_OK)

        ua = request.META.get("HTTP_USER_AGENT", "")[:500]
        if _is_automated_bot(ua):
            return Response({"status": "ignored_bot"}, status=status.HTTP_200_OK)

        from urllib.parse import urlencode
        from crm.models import WebappVisitorEvent
        from customers.models import Customer

        session_id = data["session_id"].strip()
        path = data["path"].strip()[:255]
        event_type = data.get("event_type", "PAGE_VIEW")
        referrer = (data.get("referrer") or "").strip()[:255]
        product_id = data.get("product_id")
        search_query = (data.get("search_query") or "").strip()[:160]

        if search_query and "search=" not in path and "q=" not in path:
            sep = "&" if "?" in path else "?"
            path = f"{path}{sep}{urlencode({'search': search_query})}"[:255]

        product = None
        if product_id:
            product = Product.objects.filter(id=product_id).first()
        elif event_type == "PRODUCT_VIEW" and "/products/" in path:
            # Resolve product automatically from /products/<slug_or_id> when caller omits product_id
            raw_ident = path.split("/products/", 1)[1].split("?", 1)[0].split("/", 1)[0].strip()
            if raw_ident:
                if raw_ident.isdigit():
                    product = Product.objects.filter(id=int(raw_ident)).first()
                if not product:
                    product = (
                        Product.objects.filter(product_code__iexact=raw_ident).first()
                        or Product.objects.filter(name__iexact=raw_ident.replace("-", " ")).first()
                    )

        customer = None
        is_registered = False
        if request.user and request.user.is_authenticated:
            is_registered = True
            customer = _resolve_authenticated_customer(request.user)
        else:
            existing_reg = WebappVisitorEvent.objects.filter(session_id=session_id, is_registered=True).first()
            if existing_reg:
                is_registered = True
                customer = existing_reg.customer

        ip = _get_client_ip(request)
        ua = request.META.get("HTTP_USER_AGENT", "")[:500]

        WebappVisitorEvent.objects.create(
            session_id=session_id,
            path=path,
            event_type=event_type,
            referrer=referrer,
            ip_address=ip,
            user_agent=ua,
            product=product,
            customer=customer,
            is_registered=is_registered,
        )

        return Response(
            {"status": "tracked", "session_id": session_id, "product_id": product.id if product else None},
            status=status.HTTP_200_OK,
        )


class PublicProductReactSerializer(serializers.Serializer):
    session_id = serializers.CharField(max_length=64)
    is_like = serializers.BooleanField(default=True)
    hp_field = serializers.CharField(required=False, allow_blank=True, default="")


class PublicProductReactView(APIView):
    authentication_classes = [JWTAuthentication, SessionAuthentication]
    permission_classes = [AllowAny]
    throttle_classes = [PublicReactionThrottle]

    def post(self, request, product_identifier):
        serializer = PublicProductReactSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        if data.get("hp_field"):
            return Response({"status": "ok"}, status=status.HTTP_200_OK)

        product = None
        ident_str = str(product_identifier).strip()
        if ident_str.isdigit():
            product = Product.objects.filter(id=int(ident_str)).first()
        if not product:
            product = (
                Product.objects.filter(product_code__iexact=ident_str).first()
                or Product.objects.filter(sku__iexact=ident_str).first()
            )

        if not product:
            return Response({"detail": "Product not found."}, status=status.HTTP_404_NOT_FOUND)

        from crm.models import ProductReaction
        session_id = data["session_id"].strip()[:64]
        is_like = data["is_like"]
        ip = _get_client_ip(request)
        user = request.user if (request.user and request.user.is_authenticated) else None

        if user:
            # If user is authenticated, ensure 1 vote per user even if session_id changes
            existing_user_reaction = ProductReaction.objects.filter(product=product, user=user).first()
            if existing_user_reaction:
                existing_user_reaction.is_like = is_like
                existing_user_reaction.session_id = session_id
                existing_user_reaction.ip_address = ip
                existing_user_reaction.save(update_fields=["is_like", "session_id", "ip_address", "updated_at"])
                reaction = existing_user_reaction
            else:
                reaction, _ = ProductReaction.objects.update_or_create(
                    product=product,
                    session_id=session_id,
                    defaults={
                        "is_like": is_like,
                        "user": user,
                        "ip_address": ip,
                    },
                )
        else:
            reaction, _ = ProductReaction.objects.update_or_create(
                product=product,
                session_id=session_id,
                defaults={
                    "is_like": is_like,
                    "user": None,
                    "ip_address": ip,
                },
            )

        likes = ProductReaction.objects.filter(product=product, is_like=True).count()
        dislikes = ProductReaction.objects.filter(product=product, is_like=False).count()
        total = likes + dislikes
        like_pct = round((likes / total * 100), 1) if total > 0 else 0

        return Response(
            {
                "product_id": product.id,
                "likes_count": likes,
                "dislikes_count": dislikes,
                "total_reactions": total,
                "like_percentage": like_pct,
                "user_reaction": "LIKE" if reaction.is_like else "DISLIKE",
                "message": "Feedback recorded. Thank you!",
            },
            status=status.HTTP_200_OK,
        )


class PublicProductReactionsView(APIView):
    authentication_classes = [JWTAuthentication, SessionAuthentication]
    permission_classes = [AllowAny]

    def get(self, request, product_identifier):
        product = None
        ident_str = str(product_identifier).strip()
        if ident_str.isdigit():
            product = Product.objects.filter(id=int(ident_str)).first()
        if not product:
            product = (
                Product.objects.filter(product_code__iexact=ident_str).first()
                or Product.objects.filter(sku__iexact=ident_str).first()
            )

        if not product:
            return Response({"detail": "Product not found."}, status=status.HTTP_404_NOT_FOUND)

        from crm.models import ProductReaction
        likes = ProductReaction.objects.filter(product=product, is_like=True).count()
        dislikes = ProductReaction.objects.filter(product=product, is_like=False).count()
        total = likes + dislikes
        like_pct = round((likes / total * 100), 1) if total > 0 else 0

        user_reaction = None
        if request.user and request.user.is_authenticated:
            reaction = ProductReaction.objects.filter(product=product, user=request.user).first()
            if reaction:
                user_reaction = "LIKE" if reaction.is_like else "DISLIKE"
        else:
            session_id = request.query_params.get("session_id")
            if session_id:
                reaction = ProductReaction.objects.filter(product=product, session_id=session_id.strip()).first()
                if reaction:
                    user_reaction = "LIKE" if reaction.is_like else "DISLIKE"

        return Response(
            {
                "product_id": product.id,
                "product_name": product.name,
                "likes_count": likes,
                "dislikes_count": dislikes,
                "total_reactions": total,
                "like_percentage": like_pct,
                "user_reaction": user_reaction,
            },
            status=status.HTTP_200_OK,
        )


from api.v1.views.whatsapp_catalog import WhatsAppCatalogFeedView  # noqa: E402
from api.v1.views.admin_pod import public_pod_handover_view  # noqa: E402
from api.v1.views.public_contract_sign import public_contract_sign_view  # noqa: E402
from api.v1.views.public_direct_sale_sign import public_direct_sale_sign_view  # noqa: E402
from api.v1.views.mobile_handover import (  # noqa: E402
    create_handover_session_view,
    get_handover_session_view,
    submit_handover_session_view,
)

def build_product_recommendations(*, request, customer=None, user=None, session_id="", limit=8):
    """Rank live finished-good products using real behavior signals (zero mock data)."""
    from collections import Counter
    from datetime import timedelta
    from urllib.parse import parse_qs, urlparse

    from django.db.models import Count
    from django.utils import timezone

    from api.v1.permissions import IsCustomer  # noqa: F401
    from billing.models import DirectSaleLine
    from crm.models import ProductReaction, ProductRequest, SubscriptionRequest, WebappVisitorEvent

    try:
        limit = max(1, min(int(limit), 24))
    except (TypeError, ValueError):
        limit = 8

    public_publish_filter = Q(pim__isnull=True) | Q(pim__is_published=True)
    candidates = list(
        Product.objects.filter(is_active=True, item_type="FINISHED_GOOD")
        .filter(public_publish_filter)
        .distinct()
        .exclude(inventory_profile__stock_item_type__in=["RAW_MATERIAL", "ACCESSORY"])
        .select_related("category_master")[:250]
    )
    if not candidates:
        return {"results": [], "personalized": False, "signals_used": []}

    since_90d = timezone.now() - timedelta(days=90)
    viewed_product_counts: Counter[int] = Counter()
    viewed_category_counts: Counter[int] = Counter()
    requested_product_ids: set[int] = set()
    requested_category_ids: Counter[int] = Counter()
    purchased_product_ids: set[int] = set()
    purchased_category_ids: Counter[int] = Counter()
    liked_product_ids: set[int] = set()
    disliked_product_ids: set[int] = set()
    liked_category_ids: Counter[int] = Counter()
    search_terms: list[str] = []
    signals_used: list[str] = []

    # 1. Visitor / Customer browsing & search history
    event_q = Q()
    if customer is not None:
        event_q |= Q(customer=customer)
    if session_id:
        event_q |= Q(session_id=session_id)

    if event_q:
        events = list(
            WebappVisitorEvent.objects.filter(event_q, created_at__gte=since_90d)
            .select_related("product")
            .order_by("-created_at")[:120]
        )
        for ev in events:
            if ev.event_type == "PRODUCT_VIEW" and ev.product_id:
                viewed_product_counts[ev.product_id] += 1
                if ev.product and ev.product.category_master_id:
                    viewed_category_counts[ev.product.category_master_id] += 1
            if ev.path and ("search=" in ev.path or "?q=" in ev.path or "&q=" in ev.path):
                parsed_qs = parse_qs(urlparse(ev.path).query)
                for key in ("search", "q"):
                    for val in parsed_qs.get(key, []):
                        cleaned = val.strip().lower()
                        if len(cleaned) >= 2 and cleaned not in search_terms:
                            search_terms.append(cleaned)
        if viewed_product_counts:
            signals_used.append("product_views")
        if search_terms:
            signals_used.append("search_history")

    # 2. Customer orders, subscriptions, and product/subscription requests
    if customer is not None:
        sub_rows = list(
            Subscription.objects.filter(customer=customer)
            .select_related("product")
            .values_list("product_id", "product__category_master_id")[:50]
        )
        ds_rows = list(
            DirectSaleLine.objects.filter(direct_sale__customer=customer)
            .select_related("product")
            .values_list("product_id", "product__category_master_id")[:50]
        )
        for pid, cid in sub_rows + ds_rows:
            if pid:
                purchased_product_ids.add(pid)
            if cid:
                purchased_category_ids[cid] += 1
        if purchased_product_ids:
            signals_used.append("orders")

        pr_rows = list(
            ProductRequest.objects.filter(customer=customer)
            .values_list("product_id", "product__category_master_id")[:50]
        )
        sr_rows = list(
            SubscriptionRequest.objects.filter(customer=customer)
            .values_list("product_id", "product__category_master_id")[:50]
        )
        for pid, cid in pr_rows + sr_rows:
            if pid:
                requested_product_ids.add(pid)
            if cid:
                requested_category_ids[cid] += 1
        if requested_product_ids:
            signals_used.append("requests")

    # 3. Likes / dislikes
    react_q = Q()
    if user is not None and getattr(user, "is_authenticated", False):
        react_q |= Q(user=user)
    if session_id:
        react_q |= Q(session_id=session_id)
    if react_q:
        reactions = list(
            ProductReaction.objects.filter(react_q)
            .values_list("product_id", "product__category_master_id", "is_like")[:100]
        )
        for pid, cid, is_like in reactions:
            if is_like:
                liked_product_ids.add(pid)
                if cid:
                    liked_category_ids[cid] += 1
            else:
                disliked_product_ids.add(pid)
        if liked_product_ids:
            signals_used.append("reactions")

    # 4. Global showroom popularity baseline (used for cold start + tie-breaking)
    pop_views = dict(
        WebappVisitorEvent.objects.filter(
            event_type="PRODUCT_VIEW",
            product_id__isnull=False,
            created_at__gte=since_90d,
        )
        .values("product_id")
        .annotate(c=Count("id"))
        .values_list("product_id", "c")[:200]
    )
    pop_likes = dict(
        ProductReaction.objects.filter(is_like=True)
        .values("product_id")
        .annotate(c=Count("id"))
        .values_list("product_id", "c")[:200]
    )

    personalized = bool(signals_used)
    if not personalized:
        signals_used.append("popular")

    scored = []
    for p in candidates:
        if p.id in disliked_product_ids:
            continue
        score = 0.0
        reason = "Popular in showroom"
        best_signal = 0.0

        cat_id = p.category_master_id
        cat_name = p.category_master.name if p.category_master else ""
        haystack = f"{p.name} {p.product_code or ''} {cat_name}".lower()

        if p.id in liked_product_ids:
            score += 6.0
            if 6.0 > best_signal:
                best_signal = 6.0
                reason = "You liked this product"

        if p.id in requested_product_ids and p.id not in purchased_product_ids:
            score += 5.5
            if 5.5 > best_signal:
                best_signal = 5.5
                reason = "Matches your recent request"

        stop_words = {
            "for", "the", "and", "with", "new", "buy", "price", "best", "online",
            "near", "subidha", "furniture", "in", "of", "to", "emi", "rent", "lease",
        }
        for term in search_terms[:8]:
            if not term:
                continue
            if term in haystack:
                score += 5.0
                if 5.0 > best_signal:
                    best_signal = 5.0
                    reason = f"Based on your search: {term}"
                break
            tokens = [t for t in term.replace("-", " ").split() if len(t) >= 3 and t not in stop_words]
            matched_token = next((t for t in tokens if t in haystack), None)
            if matched_token:
                score += 3.5
                if 3.5 > best_signal:
                    best_signal = 3.5
                    reason = f"Based on your search: {term}"
                break

        view_hits = viewed_product_counts.get(p.id, 0)
        if view_hits:
            pts = min(4.5, 2.5 + view_hits * 0.5)
            score += pts
            if pts > best_signal:
                best_signal = pts
                reason = "Recently viewed by you"

        if cat_id:
            if requested_category_ids.get(cat_id):
                pts = min(4.0, 2.5 + requested_category_ids[cat_id] * 0.5)
                score += pts
                if pts > best_signal:
                    best_signal = pts
                    reason = f"More in {cat_name or 'your requested category'}"
            if liked_category_ids.get(cat_id):
                pts = min(3.5, 2.0 + liked_category_ids[cat_id] * 0.5)
                score += pts
                if pts > best_signal:
                    best_signal = pts
                    reason = f"Similar to {cat_name or 'items'} you liked"
            if viewed_category_counts.get(cat_id):
                pts = min(3.0, 1.5 + viewed_category_counts[cat_id] * 0.3)
                score += pts
                if pts > best_signal:
                    best_signal = pts
                    reason = f"Because you browsed {cat_name or 'this category'}"
            if purchased_category_ids.get(cat_id) and p.id not in purchased_product_ids:
                pts = 2.0
                score += pts
                if pts > best_signal:
                    best_signal = pts
                    reason = f"Goes well with your {cat_name or 'previous order'}"

        # Slightly de-prioritize already-purchased products so fresh picks lead
        if p.id in purchased_product_ids:
            score -= 1.5

        # Popularity tie-breaker
        pop_score = min(2.0, pop_views.get(p.id, 0) * 0.1 + pop_likes.get(p.id, 0) * 0.25)
        score += pop_score

        scored.append((score, pop_score, p.id, p, reason))

    scored.sort(key=lambda row: (row[0], row[1], row[2]), reverse=True)
    top_rows = scored[:limit]
    top_products = [row[3] for row in top_rows]
    serialized = PublicProductSerializer(top_products, many=True, context={"request": request}).data
    by_id = {item["id"]: item for item in serialized}

    results = []
    for score, _pop, _pid, p, reason in top_rows:
        item = by_id.get(p.id, {})
        results.append(
            {
                "id": p.id,
                "product_code": p.product_code,
                "slug": p.product_code or str(p.id),
                "name": item.get("seo_name") or p.name,
                "category": item.get("category") or (p.category_master.name if p.category_master else ""),
                "base_price": item.get("base_price") if item.get("base_price") is not None else str(p.base_price),
                "image": item.get("image"),
                "reason": reason,
                "score": round(score, 2),
                "emi_available": bool(p.is_emi_enabled),
                "direct_sale_enabled": bool(p.is_direct_sale_enabled),
                "rent_enabled": bool(p.is_rent_enabled),
                "lease_enabled": bool(p.is_lease_enabled),
            }
        )

    return {
        "results": results,
        "personalized": personalized,
        "signals_used": signals_used,
    }


class PublicProductRecommendationsView(APIView):
    authentication_classes = [JWTAuthentication, SessionAuthentication]
    permission_classes = [AllowAny]

    def get(self, request):
        from customers.models import Customer

        session_id = (request.query_params.get("session_id") or "").strip()[:64]
        limit = request.query_params.get("limit", 8)
        customer = _resolve_authenticated_customer(request.user) if request.user and request.user.is_authenticated else None
        payload = build_product_recommendations(
            request=request,
            customer=customer,
            user=request.user,
            session_id=session_id,
            limit=limit,
        )
        return Response(payload, status=status.HTTP_200_OK)


from api.v1.permissions import IsCustomer  # noqa: E402
from rest_framework.permissions import IsAuthenticated  # noqa: E402


class CustomerProductRecommendationsView(APIView):
    permission_classes = [IsAuthenticated, IsCustomer]

    def get(self, request):
        session_id = (request.query_params.get("session_id") or "").strip()[:64]
        limit = request.query_params.get("limit", 8)
        customer = _resolve_authenticated_customer(request.user)
        payload = build_product_recommendations(
            request=request,
            customer=customer,
            user=request.user,
            session_id=session_id,
            limit=limit,
        )
        return Response(payload, status=status.HTTP_200_OK)


urlpatterns = [
    path("stats/", PublicStatsView.as_view(), name="public-stats"),
    path("recommendations/", PublicProductRecommendationsView.as_view(), name="public-recommendations"),
    path("business-profile/", PublicBusinessProfileView.as_view(), name="public-business-profile"),
    path("announcements/", PublicAnnouncementsView.as_view(), name="public-announcements"),
    path("policies/", PublicPolicyPageListView.as_view(), name="public-policy-list"),
    path("policies/<slug:slug>/", PublicPolicyPageDetailView.as_view(), name="public-policy-detail"),
    path("business-compliance/summary/", PublicBusinessComplianceSummaryView.as_view(), name="public-business-compliance-summary"),
    path("products/", PublicProductsView.as_view(), name="public-products"),
    path("products/suggestions/", PublicProductSuggestionsView.as_view(), name="public-product-suggestions"),
    path(
        "catalog/whatsapp-feed.csv",
        WhatsAppCatalogFeedView.as_view(),
        name="public-whatsapp-catalog-feed",
    ),
    path(
        "brand/meta-catalog.csv",
        WhatsAppCatalogFeedView.as_view(),
        name="public-brand-meta-catalog-feed",
    ),
    path("product-categories/", PublicProductCategoriesView.as_view(), name="public-product-categories"),
    path("categories/", PublicProductCategoriesView.as_view(), name="public-categories"),
    path("products/<str:slug>/", PublicProductDetailView.as_view(), name="public-product-detail"),
    path("products/by-id/<int:id>/", PublicProductDetailView.as_view(), name="public-product-detail-by-id"),
    path("products/<str:product_identifier>/react/", PublicProductReactView.as_view(), name="public-product-react"),
    path("products/<str:product_identifier>/reactions/", PublicProductReactionsView.as_view(), name="public-product-reactions"),
    path("analytics/track/", PublicVisitorTrackView.as_view(), name="public-analytics-track"),
    path("leads/", PublicLeadView.as_view(), name="public-leads"),
    # Public commit-reveal check. Unauthenticated on purpose: a verification
    # only staff can run proves nothing to the person who needs convincing.
    path(
        "lucky-plan/verify-seed/",
        public_verify_seed_view,
        name="public-lucky-plan-verify-seed",
    ),
    path(
        "verify-receipt/",
        PublicVerifyReceiptView.as_view(),
        name="public-verify-receipt",
    ),
    path("latest-winner/", LatestWinnerView.as_view(), name="latest-winner"),
    path("winners/", PublicWinnersView.as_view(), name="public-winners"),
    path("winner-history/", PublicWinnerHistoryView.as_view(), name="public-winner-history"),
    path("lucky-draws/latest/", PublicLuckyDrawLatestTrustSummaryView.as_view(), name="public-lucky-draw-latest"),
    path("lucky-draws/<int:draw_id>/trust-summary/", PublicLuckyDrawTrustSummaryView.as_view(), name="public-lucky-draw-trust-summary"),
    path("lucky-draws/<int:draw_id>/certificate/", PublicLuckyDrawCertificateView.as_view(), name="public-lucky-draw-certificate"),
    path("lucky-draws/<int:draw_id>/verification/", PublicLuckyDrawVerificationView.as_view(), name="public-lucky-draw-verification"),
    path("lucky-draws/<int:draw_id>/winner/", PublicLuckyDrawWinnerView.as_view(), name="public-lucky-draw-winner"),
    path("delivery/handover/<str:token>/", public_pod_handover_view, name="public-delivery-handover"),
    path("contracts/sign/<str:token>/", public_contract_sign_view, name="public-contract-sign"),
    path("direct-sales/sign/<str:token>/", public_direct_sale_sign_view, name="public-direct-sale-sign"),
    path("mobile-handover/sessions/", create_handover_session_view, name="public-handover-session-create"),
    path("mobile-handover/sessions/<str:session_id>/", get_handover_session_view, name="public-handover-session-detail"),
    path("mobile-handover/sessions/<str:session_id>/submit/", submit_handover_session_view, name="public-handover-session-submit"),
    path("payments/phonepe/webhook/", PhonePeWebhookView.as_view(), name="public-phonepe-webhook"),
    path("health/", PublicLivenessView.as_view(), name="public-health"),
    path("readiness/", PublicReadinessView.as_view(), name="public-readiness"),
]
