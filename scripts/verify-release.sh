#!/bin/sh
set -eu

# Use the version printed by the successful Workers Build for this commit.
version=${1:?Supply the Current Version ID from the production build log}
commit=$(git rev-parse HEAD)
remote=$(git ls-remote --exit-code origin refs/heads/main)
if [ "${remote%%[[:space:]]*}" != "$commit" ]; then
  echo "Checked-out commit differs from origin/main" >&2
  exit 1
fi

exec node cloudflare/monitor/live.mjs polls "$commit" "$version"
