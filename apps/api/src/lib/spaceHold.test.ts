import assert from "node:assert/strict";
import test from "node:test";

import { applySpaceHoldsToBusy, firstHoldBlock, holdBlockKind, spaceHoldConflictMessage } from "./spaceHold.js";

const hangar = "h1";
const layoutA = "la";
const layoutB = "lb";
const stand1 = "s1";
const stand2 = "s2";

test("whole hangar hold blocks every stand", () => {
  const kind = holdBlockKind({ hangarId: hangar, standId: null }, { hangarId: hangar, layoutId: layoutA, standId: stand2 });
  assert.equal(kind, "hangar");
  assert.match(spaceHoldConflictMessage({ title: "Ремонт" }, "hangar"), /целиком/);
});

test("stand hold blocks that stand and the other layout only", () => {
  const hold = { hangarId: hangar, layoutId: layoutA, standId: stand1, title: "Ремонт" };
  assert.equal(holdBlockKind(hold, { hangarId: hangar, layoutId: layoutA, standId: stand1 }), "stand");
  assert.equal(holdBlockKind(hold, { hangarId: hangar, layoutId: layoutA, standId: stand2 }), null);
  assert.equal(holdBlockKind(hold, { hangarId: hangar, layoutId: layoutB, standId: "other" }), "layout");
  assert.equal(holdBlockKind(hold, { hangarId: "other", layoutId: layoutA, standId: stand1 }), null);
});

test("hold outside the window does not block", () => {
  const hit = firstHoldBlock(
    [
      {
        hangarId: hangar,
        standId: null,
        title: "Ремонт",
        startAt: new Date("2026-07-01T00:00:00Z"),
        endAt: new Date("2026-07-02T00:00:00Z")
      }
    ],
    { hangarId: hangar, layoutId: layoutA, standId: stand1 },
    new Date("2026-07-03T00:00:00Z"),
    new Date("2026-07-04T00:00:00Z")
  );
  assert.equal(hit, null);
});

test("mass planning treats a hangar hold as busy on every stand", () => {
  const busyByStand = new Map<string, Array<{ start: number; end: number }>>();
  const layoutLocksByHangar = new Map<string, Array<{ layoutId: string; start: number; end: number }>>();
  applySpaceHoldsToBusy({
    holds: [
      {
        hangarId: hangar,
        standId: null,
        title: "Ремонт",
        startAt: new Date("2026-07-01T00:00:00Z"),
        endAt: new Date("2026-07-05T00:00:00Z")
      }
    ],
    stands: [
      { hangarId: hangar, layoutId: layoutA, standId: stand1 },
      { hangarId: hangar, layoutId: layoutA, standId: stand2 }
    ],
    busyByStand,
    layoutLocksByHangar
  });
  assert.equal(busyByStand.get(stand1)?.length, 1);
  assert.equal(busyByStand.get(stand2)?.length, 1);
  assert.equal(layoutLocksByHangar.get(hangar)?.length, 1);
});
