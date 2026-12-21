import assert from "node:assert/strict";
import test from "node:test";

import { hangarAllowsStandPlacement, hangarIsMassPlacementCandidate } from "./hangarPlacement.js";

test("physical hangars can receive stand placement", () => {
  assert.equal(hangarAllowsStandPlacement({ isPhysical: true }), true);
  assert.equal(hangarAllowsStandPlacement({}), true);
});

test("virtual sites cannot receive stand placement", () => {
  assert.equal(hangarAllowsStandPlacement({ isPhysical: false }), false);
  assert.equal(hangarAllowsStandPlacement(null), false);
});

test("mass placement uses only active physical hangars", () => {
  assert.equal(hangarIsMassPlacementCandidate({ isActive: true, isPhysical: true }), true);
  assert.equal(hangarIsMassPlacementCandidate({ isActive: true, isPhysical: false }), false);
  assert.equal(hangarIsMassPlacementCandidate({ isActive: false, isPhysical: true }), false);
});
