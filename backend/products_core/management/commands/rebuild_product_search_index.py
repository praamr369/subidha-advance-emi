from django.core.management.base import BaseCommand

from products_core.models import Product
from products_core.services.multilingual_search_service import (
    embedding_model_name,
    index_single_product,
    seed_default_aliases,
)


class Command(BaseCommand):
    help = (
        "Seed multilingual product search aliases (EN/HI/BN + Hinglish/Banglish) and "
        "build ProductSearchIndex documents (plus free local fastembed vectors when available)."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--reset-aliases",
            action="store_true",
            help="Overwrite existing default concept alias rows with built-in seed values (never deletes rows).",
        )
        parser.add_argument(
            "--skip-vectors",
            action="store_true",
            help="Only build multilingual text & concept index without computing ONNX vectors.",
        )
        parser.add_argument(
            "--force",
            action="store_true",
            help="Recompute vectors even when content hash is unchanged.",
        )
        parser.add_argument(
            "--include-inactive",
            action="store_true",
            help="Include inactive products in the search index.",
        )

    def handle(self, *args, **options):
        reset_aliases = bool(options["reset_aliases"])
        compute_vectors = not bool(options["skip_vectors"])
        force = bool(options["force"])
        include_inactive = bool(options["include_inactive"])

        alias_stats = seed_default_aliases(reset_existing=reset_aliases)
        self.stdout.write(
            self.style.SUCCESS(
                f"Aliases seeded: created={alias_stats['created']} "
                f"updated={alias_stats['updated']} skipped={alias_stats['skipped']}"
            )
        )

        qs = Product.objects.select_related("category_master", "subcategory_master").prefetch_related(
            "pim__attributes__attribute",
            "pim__subcategory",
            "pim_variant__attribute_values__attribute",
        )
        if not include_inactive:
            qs = qs.filter(is_active=True)

        total = 0
        vector_updated = 0
        with_vectors = 0
        for product in qs.order_by("id").iterator(chunk_size=100):
            res = index_single_product(product, compute_vector=compute_vectors, force=force)
            total += 1
            if res["vector_updated"]:
                vector_updated += 1
            if res["has_vector"]:
                with_vectors += 1

        self.stdout.write(
            self.style.SUCCESS(
                f"Indexed {total} products (vectors_updated={vector_updated}, "
                f"products_with_vectors={with_vectors}, model={embedding_model_name()})"
            )
        )
