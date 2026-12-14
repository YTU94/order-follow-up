import type { NextConfig } from "next";

// Route metadata is local. Send the complete head to readers that do not run JavaScript.
const config: NextConfig = {
  htmlLimitedBots: /.*/,
  outputFileTracingIncludes: {
    "/api/cron/collect": ["./db/003-position-events.sql", "./db/004-trader-position-archive.sql"],
    "/api/trader-requests": ["./db/005-trader-requests.sql"],
    "/api/position-follows": ["./db/005-trader-requests.sql", "./db/008-position-follows.sql"],
  },
};
export default config;
