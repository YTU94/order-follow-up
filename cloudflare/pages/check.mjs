import assert from "node:assert/strict";
import { test } from "node:test";
import pages from "./public/_worker.js";

test("Pages sends clean redirects to production without calling the site binding", async () => {
  for (const host of ["aywatch.pages.dev", "preview.aywatch.pages.dev"]) {
    const base = "https://" + host;
    const result = pages.fetch(new Request(base + "/activity/x?a=1&b=2"));
    assert.equal(result.status, 301);
    assert.equal(result.headers.get("Location"), "https://linyi798.xyz/activity/x?a=1&b=2");
    assert.equal(result.headers.has("X-Robots-Tag"), false);
    const robots = pages.fetch(new Request(base + "/robots.txt"));
    assert.equal(await robots.text(), "User-agent: *\nDisallow: /\n");
  }
});
