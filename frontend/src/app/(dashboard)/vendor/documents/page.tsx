"use client";

import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import KycDocumentPanel from "@/components/kyc/KycDocumentPanel";
import { ROUTES } from "@/lib/routes";

export default function VendorDocumentsPage() {
  return (
    <ERPPageShell
      title="Documents & KYC"
      subtitle="Upload and track your vendor KYC, GST, PAN, bank, and business verification documents."
      breadcrumbs={[{ label: "Vendor", href: ROUTES.vendor.dashboard }, { label: "Documents & KYC" }]}
    >
      <ERPSectionShell
        title="Vendor verification documents"
        description="All uploaded documents are stored securely and audited before approval."
      >
        <KycDocumentPanel mode="self" portal="vendor" />
      </ERPSectionShell>
    </ERPPageShell>
  );
}
