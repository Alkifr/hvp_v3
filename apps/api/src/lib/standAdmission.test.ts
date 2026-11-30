import assert from "node:assert/strict";
import test from "node:test";

import { standAllowsAircraftType } from "./standAdmission.js";

test("stand without type limits accepts any aircraft", () => {
  assert.equal(standAllowsAircraftType([], null), true);
  assert.equal(standAllowsAircraftType([], "t1"), true);
});

test("restricted stand rejects a missing or foreign type", () => {
  assert.equal(standAllowsAircraftType(["t1"], null), false);
  assert.equal(standAllowsAircraftType(["t1"], "t2"), false);
  assert.equal(standAllowsAircraftType(["t1", "t2"], "t2"), true);
});
