import assert from "node:assert/strict";
import { archiveReport, pollReadiness } from "../lib/production-health.ts";

const day = "2026-12-09";
const fresh = { state: "fresh", snapshot: {} };
const stale = { state: "stale", snapshot: {} };
assert.deepEqual(archiveReport(day, [fresh, stale], 2), {
  day, feeds: 2, fresh: 1, stale: 1, unavailable: 0, archived: 2, ok: true,
});
assert.equal(archiveReport(day, [stale, stale], 2).ok, false);
assert.equal(archiveReport(day, [{ ...fresh, state: "quiet" }, stale], 2).ok, true);
assert.equal(archiveReport(day, [fresh, undefined], 2).ok, false);
assert.equal(archiveReport(day, [fresh, fresh], 1).ok, false);

const latest = { batchId: "tick-2", state: "fresh" };
const previous = { batchId: "tick-1", state: "stale" };
assert.equal(pollReadiness([null, latest, previous]), "fresh");
assert.equal(pollReadiness([latest, latest, null]), "pending");
assert.equal(pollReadiness([latest, null, previous]), "pending");
assert.equal(pollReadiness([{ ...latest, state: "unavailable" }, previous, null]), "pending");
assert.equal(pollReadiness([{ ...latest, state: "active" }, { ...previous, state: "idle" }]), "pending");
console.log("Daily archive completeness and consecutive queue checks passed.");
