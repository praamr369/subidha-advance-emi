import type { Metadata } from "next";
import type { ReactNode } from "react";

import { I18nProvider } from "@/components/i18n/I18nProvider";
import CustomerShellRouter from "@/components/layout/CustomerShellRouter";
import PublicFooter from "@/components/ui/public-footer";
import PublicNav from "@/components/ui/public-nav";
import { buildPortalMetadata } from "@/lib/portal-metadata";
import { getPublicDictionary } from "@/lib/public-i18n";
import { getPublicLocale } from "@/lib/public-i18n.server";

export const metadata: Metadata = buildPortalMetadata(
  "Customer portal",
  "Private access to contracts, EMI schedules, payments, deliveries, and support alongside the Subidha storefront."
);

export default async function CustomerLayout({ children }: { children: ReactNode }) {
  const locale = await getPublicLocale();
  const dict = getPublicDictionary(locale);

  return (
    <I18nProvider locale={locale} dictionary={dict}>
      <CustomerShellRouter publicNav={<PublicNav />} publicFooter={<PublicFooter />}>
        {children}
      </CustomerShellRouter>
    </I18nProvider>
  );
}
