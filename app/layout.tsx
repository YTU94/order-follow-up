import { Suspense } from "react";
import { AnalyticsPreferences } from "./analytics-preferences";
import type { Metadata } from "next";
import { siteDescription, siteName, siteUrl } from "../lib/site";
import { ReportProvider } from "./report-button";
import { LanguageProvider } from "./language";
import "./globals.css";
import "./usage.css";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL || siteUrl),
  description: siteDescription,
  openGraph: { type: "website", locale: "zh_CN", siteName, title: siteName, description: siteDescription },
  twitter: { card: "summary_large_image", title: siteName, description: siteDescription },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>
        <LanguageProvider><ReportProvider>{children}</ReportProvider>
          <Suspense fallback={null}><AnalyticsPreferences enabled={process.env.VERCEL_ENV==="production" && process.env.PRODUCT_ANALYTICS!=="off"} /></Suspense>
        </LanguageProvider>
      </body>
    </html>
  );
}
