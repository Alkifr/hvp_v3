import assert from "node:assert/strict";
import test from "node:test";

import {
  hangarAllowsStandPlacement,
  hangarFilterLabel,
  hangarIsMassPlacementCandidate
} from "./hangarPlacement.ts";

test("virtual sites stay out of stand placement", () => {
  assert.equal(hangarAllowsStandPlacement({ isPhysical: true }), true);
  assert.equal(hangarAllowsStandPlacement({ isPhysical: false }), false);
  assert.equal(hangarIsMassPlacementCandidate({ isActive: true, isPhysical: false }), false);
  assert.equal(hangarIsMassPlacementCandidate({ isActive: true, isPhysical: true }), true);
});

test("filter labels mark virtual sites", () => {
  assert.equal(hangarFilterLabel({ name: "Ангар 1", isPhysical: true }), "Ангар 1");
  assert.equal(hangarFilterLabel({ name: "ULV", isPhysical: false }), "ULV (виртуальная площадка)");
});
