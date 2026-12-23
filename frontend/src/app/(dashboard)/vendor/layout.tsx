import type { Metadata } from "next";
import type { ReactNode } from "react";

import VendorShellRouter from "@/components/layout/VendorShellRouter";
import { buildPortalMetadata } from "@/lib/portal-metadata";

export const metadata: Metadata = buildPortalMetadata(
  "Vendor workspace",
  "Private vendor access to products, quotations, purchase orders, returns, and settlement records."
);

export default function VendorLayout({ children }: { children: ReactNode }) {
  return <VendorShellRouter>{children}</VendorShellRouter>;
}
