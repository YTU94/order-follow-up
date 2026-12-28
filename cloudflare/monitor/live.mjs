import { execFileSync } from "node:child_process";
import { verify } from "./worker.mjs";

const [, , check, sha, version] = process.argv;
if (!["archive", "collectors", "traders", "polls"].includes(check)) throw Error("Expected archive, collectors, traders or polls");
if (sha || version) {
  if (check !== "polls" || !/^[0-9a-f]{40}$/.test(sha) || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(version)) {
    throw Error("Expected a full commit and Worker version");
  }
  const deployment = execFileSync("./node_modules/.bin/wrangler", ["deployments", "status", "--json", "-c", "wrangler.jsonc"]);
  const { versions } = JSON.parse(deployment);
  if (versions.length !== 1 || versions[0].version_id !== version || versions[0].percentage !== 100) {
    throw Error("Expected Worker version does not serve 100% of production traffic");
  }
}
console.log(JSON.stringify(await verify(check, sha ? { sha, version } : undefined)));
