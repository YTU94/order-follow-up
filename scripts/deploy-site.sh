#!/bin/sh
set -eu

# Workers Builds production command. Never deploy a preview or an unexpected checkout.
test "${WORKERS_CI_BRANCH:-}" = main
test "${WORKERS_CI_COMMIT_SHA:?}" = "$(git rev-parse HEAD)"
node -e 'if (require("./.open-next/release.json").sha !== process.env.WORKERS_CI_COMMIT_SHA) process.exit(1)'

log=$(mktemp)
trap 'rm -f "$log"' EXIT
origin=$(node --input-type=module -e 'import { siteUrl } from "./lib/site-config.ts"; console.log(siteUrl)')
if ! npx wrangler deploy --no-autoconfig --keep-vars --var "SITE_URL:$origin" -c wrangler.jsonc >"$log" 2>&1; then
  cat "$log" >&2
  exit 1
fi
cat "$log"
version=$(sed -n 's/^Current Version ID: //p' "$log")
test -n "$version"

# Allow propagation without redeploying the Worker.
for attempt in $(seq 1 18); do
  if node cloudflare/monitor/live.mjs polls "$WORKERS_CI_COMMIT_SHA" "$version"; then exit 0; fi
  sleep 15
done
exit 1
