import type { NextConfig } from "next";
import { publicTelegramUrl, siteName, siteNameEn, tgChannelUrl } from "./lib/site-config.ts";
import { siteUrl } from "./lib/canonical.ts";

const config: NextConfig = {
  env: {
    SITE_URL: siteUrl,
    GOOGLE_SITE_VERIFICATION: process.env.GOOGLE_SITE_VERIFICATION?.trim() || "",
    BING_SITE_VERIFICATION: process.env.BING_SITE_VERIFICATION?.trim() || "",
    SITE_BUILD_TIME: new Date().toISOString(),
    SITE_NAME_ZH: siteName,
    SITE_NAME_EN: siteNameEn,
    TG_CHANNEL_URL: tgChannelUrl,
    NEXT_PUBLIC_TG_GROUP_URL: publicTelegramUrl(process.env.TG_GROUP_URL?.trim()),
  },
};
export default config;
