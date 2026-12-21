import assert from "node:assert/strict";
import test from "node:test";

import { sameFileImportEventFilter, skippedImportPreviewErrors } from "./eventImportOccupancy.js";
import { standOccupancyWindow } from "./placementOverlap.js";

test("skipped preview rows become import errors instead of disappearing", () => {
  assert.deepEqual(
    skippedImportPreviewErrors([
      { ok: true, rowIndex: 2 },
      { ok: false, rowIndex: 701, error: "Место MC-3 уже занято: C+2C (RA-73702). Строка не импортируется." },
      { ok: false, rowIndex: 702 },
    ]),
    [
      { rowIndex: 701, message: "Место MC-3 уже занято: C+2C (RA-73702). Строка не импортируется." },
      { rowIndex: 702, message: "Строка не импортирована" },
    ],
  );
});

test("same-file import ids are excluded from foreign stand occupancy", () => {
  assert.deepEqual(sameFileImportEventFilter(undefined), {});
  assert.deepEqual(sameFileImportEventFilter([]), {});
  assert.deepEqual(sameFileImportEventFilter(["evt-1", "evt-2"]), { eventId: { notIn: ["evt-1", "evt-2"] } });
});

test("fact that closes after the slot keeps the stand occupied for later import rows", () => {
  const first = standOccupancyWindow({
    startAt: new Date("2024-07-28T05:00:00.000Z"),
    endAt: new Date("2025-03-11T20:59:00.000Z"),
    actualStartAt: new Date("2024-07-28T05:00:00.000Z"),
    actualEndAt: new Date("2026-09-06T20:59:00.000Z"),
  });
  const nextStart = new Date("2026-01-13T05:00:00.000Z");
  const nextEnd = new Date("2026-02-04T20:59:00.000Z");
  assert.equal(first.endAt.toISOString(), "2026-09-06T20:59:00.000Z");
  assert.equal(nextStart < first.endAt && nextEnd > first.startAt, true);
});
