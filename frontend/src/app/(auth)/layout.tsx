import type { Metadata } from "next";
import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { Suspense } from "react";

import { getDictionary } from "@/i18n/get-dictionary";
import { cookieName, fallbackLng, type Locale } from "@/i18n/settings";
import { I18nProvider } from "@/components/i18n/I18nProvider";
import { LanguageSwitcher } from "@/components/i18n/LanguageSwitcher";

import ThemeToggle from "@/components/ui/ThemeToggle";
import { buildPortalMetadata } from "@/lib/portal-metadata";

export const metadata: Metadata = buildPortalMetadata(
  "Secure sign in",
  "Secure access to SUBIDHA CORE role-based workspaces."
);

export default async function AuthLayout({ children }: { children: ReactNode }) {
  const cookieStore = await cookies();
  const locale = (cookieStore.get(cookieName)?.value as Locale) || fallbackLng;
  const dictionary = await getDictionary(locale);

  return (
    <I18nProvider locale={locale} dictionary={dictionary}>
      <div className="public-app relative min-h-screen w-full overflow-x-hidden text-foreground">
        <div className="flex w-full items-center justify-end px-3 pt-3 sm:pointer-events-none sm:absolute sm:right-6 sm:top-5 sm:z-30 sm:w-auto sm:p-0">
          <div className="pointer-events-auto flex items-center gap-2 sm:gap-3">
            <Suspense fallback={<div className="h-8 w-20" aria-hidden="true" />}>
              <LanguageSwitcher />
            </Suspense>
            <ThemeToggle variant="public" />
          </div>
        </div>
        <main id="main-content" tabIndex={-1}>
          <div className="mx-auto flex min-h-[calc(100vh-3.5rem)] w-full max-w-7xl items-stretch justify-center px-2 py-2 sm:min-h-screen sm:px-6 sm:py-8 lg:px-8">
            {children}
          </div>
        </main>
      </div>
    </I18nProvider>
  );
}
