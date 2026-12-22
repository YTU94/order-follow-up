import assert from "node:assert/strict";
import { test } from "node:test";
import { postgresRecovery, snapshot, verify } from "./snapshot.mjs";

const catalog = [{
  name: "example",
  columns: [{ name: "account_id", required: true }, { name: "event_id", required: true }, { name: "payload", required: false }],
  primary_key: ["account_id", "event_id"],
}];

test("preserves exact values, verifies all rows, and rejects table or content changes", () => {
  const rows = [["some'one", "9007199254740993", null], ["交易员", "2", '{"body":"\' );\n--","amount":0.000000000000012345}']];
  const { manifest, dump } = snapshot(catalog, [rows], {
    sequences: [{ sequencename: "example_id_seq", start_value: "1", last_value: "9007199254740995" }],
  });
  verify(manifest, dump);
  assert.throws(() => verify(manifest, dump.replace("9007199254740993", "9007199254740992")), /content mismatch/);
  assert.throws(() => verify(manifest, dump.replace(", NULL);", ", 'null');")), /content mismatch/);
  assert.throws(() => verify(manifest, dump.replace("9007199254740995", "9007199254740994")), /manifest differs/);
  assert.throws(() => verify(manifest, dump + "CREATE TABLE extra (id INT);"), /tables differ/);
  assert.throws(() => verify(manifest, dump + "ATTACH DATABASE ':memory:' AS other;"), /Could not load/);
  assert.throws(() => snapshot(catalog, [[["a", "2", "x".repeat(100_000)]]]), /statement length exceeded/);
  const recovery = postgresRecovery(manifest, dump);
  assert.match(recovery, /EXISTS \(SELECT FROM public\."example"\)/);
  assert.match(recovery, /'some''one', '9007199254740993', NULL/);
  assert.match(recovery, /setval\('public\."example_id_seq"', 9007199254740995, true\)/);
});
