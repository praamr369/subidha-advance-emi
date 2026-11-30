"use client";

import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";

import ERPPageShell from "@/components/erp/ERPPageShell";
import ProductTimelineSheet from "@/components/admin/products/ProductTimelineSheet";
import { getProduct } from "@/services/products";

export default function ProductTimelineSheetPage() {
  const params = useParams<{ id: string }>();
  const productId = params?.id;

  const { data: product } = useQuery({
    queryKey: ["product-detail-mini", productId],
    queryFn: () => getProduct(productId!),
    enabled: Boolean(productId),
    staleTime: 30_000,
  });

  return (
    <ERPPageShell
      eyebrow="Product Intelligence & P&L Sheet"
      title={product ? `${product.name} — Timeline Sheet` : `Product #${productId ?? "—"} — Timeline Sheet`}
      subtitle="Full lifecycle ledger: pricing & cost posture, vendor sourcing, manufacturing BOM/jobs, sales, contracts, price up/down history, and profit & loss."
      breadcrumbs={[
        { label: "Admin", href: "/admin" },
        { label: "Products", href: "/admin/products" },
        { label: "Timeline & P&L Index", href: "/admin/products/timeline" },
        { label: product?.name || `Product #${productId ?? "—"}` },
      ]}
      actions={[
        { href: "/admin/products/timeline", label: "All Products Matrix", variant: "secondary" },
        { href: productId ? `/admin/products/${productId}` : "/admin/products", label: "← Product Blueprint", variant: "secondary" },
        { href: productId ? `/admin/products/${productId}/edit` : "/admin/products", label: "Edit Setup", variant: "primary" },
      ]}
    >
      {productId ? <ProductTimelineSheet productId={productId} /> : null}
    </ERPPageShell>
  );
}
