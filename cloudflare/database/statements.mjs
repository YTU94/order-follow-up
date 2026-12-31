import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";
import { archiveSql } from "../../lib/d1-public.ts";

const shared = ["lib/archive.ts","lib/trader-archive/store.ts","lib/trader-collector.ts","lib/statement-archive.ts","lib/production-health.ts"];
const collector = [...shared,"cloudflare/collector/consensus.mjs","cloudflare/collector/jobs.mjs","cloudflare/collector/worker.mjs"];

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
// Preserve the deployed selector and archive writes during the private-first rollout and rollback.
const previousCollector = [
  "6a3ce6e8be8631d7fb18bf94709abf9a9144582e2fc510f55aa3c994284a9453",
  "0027bbdadd8a4629757059a321d576c7c52d77fdc24f4c41f05e18ca2a33a03d",
  "115acc8f9bddec267bf961c8f45bb85382f279d431a3df28ce2ed4ba76bf18df",
  "30d3e82068e68d830a28e0fcb170541987ac4b5da4a71d3caa090a7896a74b6b",
  "6add782306ac4a265b0f22445fb440d139ea6e58360f465016c3072eb781a529",
  "6f50028c9efc6cb8966ccd4eb4725acf1db1cfa701f1eb9b3acab8f01664103d",
  "9d5a3b008fc6ad15ea90910c5b48b88336be39c35b1b0d18c93dbeebc32f9a37",
  "a4199b09b73966ee1480368a5f14ea68a3c2cb79e30702dae8c5c3de7d03f136",
  "b76ab5b565ba564388d98f4b0b293db773d30c7bc7a762ba010e289c653c663e",
  "d412dd441a2724e180038fb4ae74bc84de7f1d35bf676a574e424918dd51dc56",
];
const expected = JSON.stringify({ archive, collector: [...new Set([...hashes(collector), ...previousCollector])].sort() },null,2)+"\n";
if (process.argv[2] === "--write") writeFileSync(file,expected);
else if (readFileSync(file,"utf8") !== expected) throw Error("D1 statement authorization is out of date");
