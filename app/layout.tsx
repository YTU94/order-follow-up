import type { Metadata } from "next";
import { Analytics } from "@vercel/analytics/next";
import { LanguageProvider } from "./language";
import "./globals.css";

export const metadata: Metadata = {
  title: "熬鹰仓位观察",
  description: "查看熬鹰及关注账户的公开仓位、平仓历史、收益和交易员动态。",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>
        <LanguageProvider>{children}</LanguageProvider>
        <Analytics />
      </body>
    </html>
  );
}
