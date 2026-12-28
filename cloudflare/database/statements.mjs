import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";
import { archiveSql } from "../../lib/d1-public.ts";

const shared = ["lib/archive.ts","lib/trader-archive.ts","lib/trader-collector.ts","lib/statement-archive.ts","lib/production-health.ts"];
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
// Keep the previously deployed minute selector authorized for rolling deploys and rollback.
const previousSelector = "6a3ce6e8be8631d7fb18bf94709abf9a9144582e2fc510f55aa3c994284a9453";
const expected = JSON.stringify({ archive, collector: [...new Set([...hashes(collector), previousSelector])].sort() },null,2)+"\n";
if (process.argv[2] === "--write") writeFileSync(file,expected);
else if (readFileSync(file,"utf8") !== expected) throw Error("D1 statement authorization is out of date");
