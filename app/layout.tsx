import { AnalyticsPreferences } from "./analytics-preferences";
import type { Metadata } from "next";
import { siteDescription, siteName, siteUrl } from "../lib/site";
import { DomainNotice } from "./domain-notice";
import { ReportProvider } from "./report-button";
import { LanguageProvider } from "./language";
import "./globals.css";
import "./usage.css";
import "./mobile.css";
import "./select.css";

export const viewport = { viewportFit: "cover" };

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL || siteUrl),
  description: siteDescription,
  openGraph: { type: "website", locale: "zh_CN", siteName, title: siteName, description: siteDescription },
  twitter: { card: "summary_large_image", title: siteName, description: siteDescription },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body className={process.env.NEXT_PUBLIC_COMPACT_MOBILE === "off" ? undefined : "mobile-ui"}>
        <LanguageProvider>
          <DomainNotice />
          <AnalyticsPreferences enabled={(process.env.NEXT_PUBLIC_CF_SITE==="1" || process.env.VERCEL_ENV==="production") && process.env.PRODUCT_ANALYTICS!=="off"}>
            <ReportProvider>{children}</ReportProvider>
          </AnalyticsPreferences>
        </LanguageProvider>
      </body>
    </html>
  );
}
