import { getPublicDictionary } from "@/lib/public-i18n";
import { getPublicLocale } from "@/lib/public-i18n.server";
import type { Metadata } from "next";
import type { ReactNode } from "react";


import { buildPublicMetadata } from "@/lib/public-seo";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getPublicLocale();
  const dict = getPublicDictionary(locale);

  return buildPublicMetadata({
  title: dict.public.layout_prop1,
  description:
    "Subidha Furniture Subidha EMI (SFEMI) — buy furniture on transparent Advance EMI installments with clear terms and customer support.",
  path: "/",
});
}

import PublicOperationalDisclosure from "@/components/public/PublicOperationalDisclosure";
import PublicStructuredData from "@/components/public/PublicStructuredData";
import PublicVisualShell from "@/components/public/PublicVisualShell";
import PublicFooter from "@/components/ui/public-footer";
import PublicNav from "@/components/ui/public-nav";
import PublicBottomNav from "@/components/ui/public-bottom-nav";
import { I18nProvider } from "@/components/i18n/I18nProvider";
import DocumentLang from "@/components/public/DocumentLang";
import PublicVisitorTracker from "@/components/public/PublicVisitorTracker";

export default async function PublicLayout({ children }: { children: ReactNode }) {
  const locale = await getPublicLocale();
  const dict = getPublicDictionary(locale);

  return (
    <I18nProvider locale={locale} dictionary={dict}>
      <DocumentLang locale={locale} />
      <PublicVisitorTracker />
      <div className="public-app flex min-h-screen flex-col pb-16 lg:pb-0 print:pb-0">
        <PublicStructuredData />
        <a
          href="#main-content"
          className="sr-only z-50 rounded-xl bg-foreground px-4 py-2 text-sm font-semibold text-background shadow-lg focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:outline-none focus:ring-2 focus:ring-[var(--ring)]/45 focus:ring-offset-2 print:hidden"
        >
          Skip to main content
        </a>
        <div className="print:hidden">
          <PublicNav />
        </div>
        <PublicVisualShell>{children}</PublicVisualShell>
        <div className="print:hidden">
          <PublicOperationalDisclosure />
          <PublicFooter />
          <PublicBottomNav />
        </div>
      </div>
    </I18nProvider>
  );
}
