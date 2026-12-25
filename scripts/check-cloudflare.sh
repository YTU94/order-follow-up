#!/bin/sh
set -eu

node cloudflare/database/statements.mjs
node --test cloudflare/site/check.mjs cloudflare/pages/check.mjs cloudflare/collector/check.mjs cloudflare/binance-shadow/check.mjs \
  cloudflare/database/check.mjs cloudflare/database/check-runtime.mjs cloudflare/monitor/check.mjs
node cloudflare/private/check.mjs
for service in private collector monitor binance-shadow; do
  ./node_modules/.bin/wrangler deploy --dry-run --no-autoconfig -c "cloudflare/$service/wrangler.jsonc"
done
