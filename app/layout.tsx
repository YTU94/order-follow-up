import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { ReportProvider } from "./report-button";
import { LanguageProvider } from "./language";
import "./globals.css";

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
