import assert from "node:assert/strict";
import test from "node:test";

import {
  defaultDigestSelection,
  digestKindFullySelected,
  selectedDigestEventIds,
  setDigestSelectionAll,
  setDigestSelectionByKind
} from "./mailDigestSelect.ts";

const rows = [
  { eventId: "e1", kind: "added" as const },
  { eventId: "e2", kind: "moved" as const },
  { eventId: "e3", kind: "cancelled" as const }
];

test("defaultDigestSelection checks every preview row", () => {
  assert.deepEqual(defaultDigestSelection(rows), { e1: true, e2: true, e3: true });
});

test("selectedDigestEventIds keeps catalog order", () => {
  assert.deepEqual(selectedDigestEventIds(rows, { e1: true, e2: false, e3: true }), ["e1", "e3"]);
});

test("setDigestSelectionByKind toggles only that kind", () => {
  const next = setDigestSelectionByKind(rows, defaultDigestSelection(rows), "moved", false);
  assert.deepEqual(selectedDigestEventIds(rows, next), ["e1", "e3"]);
  assert.equal(digestKindFullySelected(rows, next, "moved"), false);
  assert.equal(digestKindFullySelected(rows, next, "added"), true);
});

test("setDigestSelectionAll can clear the mailing list", () => {
  assert.deepEqual(selectedDigestEventIds(rows, setDigestSelectionAll(rows, false)), []);
});
