import assert from "node:assert/strict";
import { archiveReport } from "../lib/production-health.ts";

const day = "2026-12-09";
const fresh = { state: "fresh", snapshot: {} };
const stale = { state: "stale", snapshot: {} };
assert.deepEqual(archiveReport(day, [fresh, stale], 2), {
  day, feeds: 2, fresh: 1, stale: 1, unavailable: 0, archived: 2, ok: true,
});
assert.deepEqual(archiveReport(day, [fresh, { state: "unsupported", snapshot: null }], 1), {
  day, feeds: 1, fresh: 1, stale: 0, unavailable: 0, archived: 1, ok: true,
});
assert.equal(archiveReport(day, [stale, stale], 2).ok, false);
assert.equal(archiveReport(day, [fresh, undefined], 2).ok, false);
assert.equal(archiveReport(day, [fresh, fresh], 1).ok, false);

console.log("Daily archive completeness checks passed.");
