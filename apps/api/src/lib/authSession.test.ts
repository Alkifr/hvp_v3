import assert from "node:assert/strict";
import test from "node:test";

import {
  AUTH_SESSION_MS,
  AUTH_SESSION_REFRESH_AFTER_MS,
  authSessionStartMs,
  shouldRefreshAuthToken
} from "./authSession.js";

test("auth session lasts about five hours", () => {
  assert.equal(AUTH_SESSION_MS, 5 * 60 * 60 * 1000);
  assert.ok(AUTH_SESSION_REFRESH_AFTER_MS < AUTH_SESSION_MS);
});

test("authSessionStartMs keeps the original login and falls back to iat", () => {
  const login = Date.parse("2026-12-13T08:00:00.000Z");
  assert.equal(authSessionStartMs({ sst: login, iat: 1_700_000_000 }), login);
  assert.equal(authSessionStartMs({ iat: 1_700_000_000 }), 1_700_000_000 * 1000);
});

test("shouldRefreshAuthToken waits out a fresh login and renews an old token", () => {
  const now = 1_800_000_000_000;
  const fresh = { sid: "s", sst: now - 60_000, iat: Math.floor((now - 60_000) / 1000) };
  assert.equal(shouldRefreshAuthToken(fresh, now), false);
  const stale = { sid: "s", sst: now - 6 * 60 * 60 * 1000, iat: Math.floor((now - 20 * 60 * 1000) / 1000) };
  assert.equal(shouldRefreshAuthToken(stale, now), true);
  assert.equal(shouldRefreshAuthToken({ iat: fresh.iat }, now), true);
});
