import type { NextConfig } from "next";

// Route metadata is local. Send the complete head to readers that do not run JavaScript.
const config: NextConfig = {
  htmlLimitedBots: /.*/,
  outputFileTracingIncludes: { "/api/cron/collect": ["./db/003-position-events.sql"] },
};
export default config;
