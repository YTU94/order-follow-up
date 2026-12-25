import type { NextConfig } from "next";
import { publicTelegramUrl, siteName, siteNameEn, siteUrl, tgChannelUrl } from "./lib/site-config.ts";

const config: NextConfig = {
  env: {
    SITE_URL: siteUrl,
    SITE_BUILD_TIME: new Date().toISOString(),
    SITE_NAME_ZH: siteName,
    SITE_NAME_EN: siteNameEn,
    TG_CHANNEL_URL: tgChannelUrl,
    NEXT_PUBLIC_TG_GROUP_URL: publicTelegramUrl(process.env.TG_GROUP_URL),
  },
  outputFileTracingIncludes: {
    "/api/cron/collect": ["./db/003-position-events.sql", "./db/004-trader-position-archive.sql", "./db/014-telegram-notification-modes.sql"],
    "/api/telegram/poll": ["./db/014-telegram-notification-modes.sql"],
    "/api/telegram/webhook": ["./db/014-telegram-notification-modes.sql"],
    "/api/notifications": ["./db/015-notification-subscriptions.sql"],
    "/api/trader-requests": ["./db/005-trader-requests.sql"],
    "/request-trader": ["./db/005-trader-requests.sql"],
    "/api/position-follows": ["./db/005-trader-requests.sql", "./db/008-position-follows.sql"],
  },
};
export default config;
