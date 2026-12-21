import assert from "node:assert/strict";
import test from "node:test";

import { countOverlappingLayoutPairs, fitStandAndSlotBudget, intervalsOverlap } from "./massLayoutOverlap.js";

test("intervalsOverlap is half-open on touching edges", () => {
  assert.equal(intervalsOverlap({ start: 0, end: 10 }, { start: 10, end: 20 }), false);
  assert.equal(intervalsOverlap({ start: 0, end: 10 }, { start: 9, end: 20 }), true);
});

test("countOverlappingLayoutPairs ignores intervals that never share time", () => {
  const hangar = {
    newByLayout: new Map<string, Array<{ start: number; end: number }>>([
      ["a", [{ start: 0, end: 5 }, { start: 20, end: 25 }]],
      ["b", [{ start: 4, end: 8 }, { start: 40, end: 45 }]]
    ]),
    existingByLayout: new Map<string, Array<{ start: number; end: number }>>([["a", [{ start: 100, end: 110 }]]])
  };
  assert.equal(countOverlappingLayoutPairs([hangar]), 1);
});

test("fitStandAndSlotBudget shrinks a 956-job model under the assignment cap", () => {
  const fitted = fitStandAndSlotBudget({
    jobCount: 956,
    maxAssignments: 12_000,
    preferredStands: 8,
    preferredSlots: 16,
    minStands: 1,
    minSlots: 1
  });
  assert.ok(956 * fitted.maxStandsPerJob * fitted.maxSlotsPerStand <= 12_000);
  assert.ok(fitted.maxStandsPerJob >= 1);
  assert.ok(fitted.maxSlotsPerStand >= 1);
});
