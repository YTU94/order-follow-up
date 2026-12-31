import { AnalyticsPreferences } from "./analytics-preferences";
import type { Metadata } from "next";
import { siteUrl } from "../lib/site";
import { ReportProvider } from "./report-button";
import { LanguageProvider } from "./language";
import { AccountProvider } from "./account-context";
import "./globals.css";
import "./account.css";
import "./usage.css";
import "./mobile.css";
import "./select.css";

export const viewport = { viewportFit: "cover" };

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  referrer: "strict-origin",
  verification: {
    google: process.env.GOOGLE_SITE_VERIFICATION || undefined,
    other: process.env.BING_SITE_VERIFICATION ? { "msvalidate.01": process.env.BING_SITE_VERIFICATION } : undefined,
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body className={process.env.NEXT_PUBLIC_COMPACT_MOBILE === "off" ? undefined : "mobile-ui"}>
        <LanguageProvider>
          <AnalyticsPreferences enabled={process.env.NEXT_PUBLIC_CF_SITE==="1" && process.env.PRODUCT_ANALYTICS!=="off"}>
            <AccountProvider><ReportProvider>{children}</ReportProvider></AccountProvider>
          </AnalyticsPreferences>
        </LanguageProvider>
      </body>
    </html>
  );
}
