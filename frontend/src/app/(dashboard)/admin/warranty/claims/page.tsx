import { Suspense } from "react";
import ServiceWarrantyWorkbench from "@/components/admin/warranty/ServiceWarrantyWorkbench";

export default function WarrantyClaimsPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">Loading Warranty &amp; Service Center...</div>}>
      <ServiceWarrantyWorkbench />
    </Suspense>
  );
}
