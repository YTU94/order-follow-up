import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import type { Metadata } from "next";
import { siteDescription, siteName, siteUrl } from "../lib/site";
import { ReportProvider } from "./report-button";
import { LanguageProvider } from "./language";
import "./globals.css";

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
        <LanguageProvider><ReportProvider>{children}</ReportProvider></LanguageProvider>
        <Analytics />
        <SpeedInsights />
      </body>
    </html>
  );
}
