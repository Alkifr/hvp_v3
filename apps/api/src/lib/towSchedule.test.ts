import assert from "node:assert/strict";
import test from "node:test";

import { towIntersectsPeriod, towStartsBeforeEvent } from "./towSchedule.js";

test("tow may start at event start and must not start earlier", () => {
  const eventStart = new Date("2026-11-17T05:00:00.000Z");
  assert.equal(towStartsBeforeEvent(eventStart, eventStart), false);
  assert.equal(towStartsBeforeEvent(new Date("2026-11-17T04:59:00.000Z"), eventStart), true);
  assert.equal(towStartsBeforeEvent(new Date("2026-11-17T19:00:00.000Z"), eventStart), false);
});

test("tow starting on the right edge of the window still belongs to the period", () => {
  const from = new Date("2026-11-17T05:00:00.000Z");
  const to = new Date("2026-11-18T05:00:00.000Z");
  assert.equal(
    towIntersectsPeriod(new Date("2026-11-18T05:00:00.000Z"), new Date("2026-11-18T05:30:00.000Z"), from, to),
    true
  );
  assert.equal(
    towIntersectsPeriod(new Date("2026-11-18T05:01:00.000Z"), new Date("2026-11-18T05:31:00.000Z"), from, to),
    false
  );
});
