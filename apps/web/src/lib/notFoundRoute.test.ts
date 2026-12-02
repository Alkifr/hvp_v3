import assert from "node:assert/strict";
import test from "node:test";

import { APP_PAGES, isAppPage, isLostLocation } from "./notFoundRoute.ts";

test("known screens stay in the app, unknown hash and path are a 404", () => {
  assert.equal(isLostLocation("/", ""), false);
  assert.equal(isLostLocation("/", "#"), false);
  assert.equal(isLostLocation("/", "#gantt?from=2026-01-01"), false);
  assert.equal(isLostLocation("/", "#admin/users"), false);
  assert.equal(isLostLocation("/index.html", "#help"), false);

  for (const page of APP_PAGES) {
    assert.equal(isAppPage(page), true);
    assert.equal(isLostLocation("/", `#${page}`), false);
  }

  assert.equal(isLostLocation("/", "#no-such-page"), true);
  assert.equal(isLostLocation("/", "#Gantt"), true);
  assert.equal(isLostLocation("/hangar", ""), true);
  assert.equal(isLostLocation("/missing", "#gantt"), true);
});
