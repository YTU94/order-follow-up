import type { NextConfig } from "next";

const publicTelegramUrl = (url = "") => /^https:\/\/t\.me\/[a-z][a-z0-9_]{4,31}\/?$/i.test(url) ? url : "";

const config: NextConfig = {
  env: {
    NEXT_PUBLIC_TG_CHANNEL_URL: publicTelegramUrl(process.env.TG_CHANNEL_URL),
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
