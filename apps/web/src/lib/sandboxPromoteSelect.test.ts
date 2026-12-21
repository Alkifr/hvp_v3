import assert from "node:assert/strict";
import test from "node:test";

import { defaultPromoteSelection, promoteEventSelectable, selectAllPromoteEvents } from "./sandboxPromoteSelect.ts";

const items = [
  { sandboxEventId: "new", category: "newOnly" as const },
  { sandboxEventId: "cancelled", category: "cancelled" as const },
  { sandboxEventId: "conflict", category: "conflictSameStand" as const }
];

test("select all includes cancelled events and skips stand conflicts", () => {
  assert.equal(promoteEventSelectable("cancelled"), true);
  assert.equal(promoteEventSelectable("conflictSameStand"), false);
  assert.deepEqual(selectAllPromoteEvents(items, true), {
    new: true,
    cancelled: true,
    conflict: false
  });
});

test("preview still preselects only new events", () => {
  assert.deepEqual(defaultPromoteSelection(items), {
    new: true,
    cancelled: false,
    conflict: false
  });
});
