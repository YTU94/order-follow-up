import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";
import { archiveSql } from "../../lib/d1-public.ts";

const shared = ["lib/archive.ts","lib/trader-archive.ts","lib/trader-collector.ts","lib/statement-archive.ts","lib/production-health.ts"];
const collector = [...shared,"cloudflare/collector/jobs.mjs","cloudflare/collector/worker.mjs"];
const legacy = [...shared,"app/api/cron/collect/route.ts","app/api/health/route.ts","app/api/notifications/route.ts",
  "lib/analytics/server.ts","lib/follows/identity.ts","lib/follows/store.ts","lib/job-owner.ts","lib/notifications/auth.ts",
  "lib/position-follow-store.ts","lib/telegram/schedule.ts","lib/trader-request-store.ts"];

function hashes(files) {
  const result = new Set();
  for (const file of files) {
    const source = readFileSync(new URL("../../"+file,import.meta.url),"utf8");
    const ast = ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true);
    function visit(node) {
      if (ts.isTaggedTemplateExpression(node) && ts.isIdentifier(node.tag) && node.tag.text === "st") {
        const template = node.template;
        const sql = ts.isTemplateExpression(template) ? [template.head.text,...template.templateSpans.map(part=>part.literal.text)].join("?") : template.text;
        result.add(createHash("sha256").update(sql).digest("hex"));
      }
      ts.forEachChild(node,visit);
    }
    visit(ast);
  }
  return [...result].sort();
}

const file = new URL("./statement-hashes.json",import.meta.url);
const archive = archiveSql.map(sql => createHash("sha256").update(sql).digest("hex")).sort();
// Keep the previously deployed minute selector authorized for rolling deploys and rollback.
const previousSelector = "64a900432cc69fcbc154cfd630be4d9abeb4f8abda9399ba4fadfc9c7c4075c0";
const expected = JSON.stringify({ archive, collector: [...new Set([...hashes(collector), previousSelector])].sort(), legacy: hashes(legacy) },null,2)+"\n";
if (process.argv[2] === "--write") writeFileSync(file,expected);
else if (readFileSync(file,"utf8") !== expected) throw Error("D1 statement authorization is out of date");
