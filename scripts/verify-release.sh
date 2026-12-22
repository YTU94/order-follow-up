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

deployment=$(./node_modules/.bin/wrangler deployments status --json -c wrangler.jsonc)
printf '%s\n' "$deployment" | jq -e --arg id "$version" \
  '.versions | length == 1 and .[0].version_id == $id and .[0].percentage == 100' >/dev/null || {
  echo "Expected Worker version does not serve 100% of production traffic" >&2
  exit 1
}
health=$(curl --fail-with-body --silent --show-error --max-time 15 "https://linyi798.xyz/api/health?check=polls&sha=$commit")
printf '%s\n' "$health" | jq -e --arg sha "$commit" --arg id "$version" \
  'if .ok == true and .commit == $sha and .versionId == $id then . else error(tostring) end'
