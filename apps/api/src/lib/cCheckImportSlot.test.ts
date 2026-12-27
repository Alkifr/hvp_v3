import assert from "node:assert/strict";
import test from "node:test";

import { applyCCheckImportSlotTimes } from "./cCheckImportSlot.js";
import { parseImportDateTime } from "./localDate.js";

const cCheck = { code: "C-CHECK", name: "C-check" };
const aCheck = { code: "A-CHECK", name: "A-check" };

test("C-check date-only slot becomes 08:00–23:59 MSK", () => {
  const slot = applyCCheckImportSlotTimes(
    cCheck,
    parseImportDateTime("2026-07-15"),
    parseImportDateTime("2026-07-18")
  );
  assert.equal(slot.startAt.toISOString(), "2026-07-15T05:00:00.000Z");
  assert.equal(slot.endAt.toISOString(), "2026-07-18T20:59:00.000Z");
});

test("C-check keeps a time the user already set", () => {
  const slot = applyCCheckImportSlotTimes(
    cCheck,
    parseImportDateTime("2026-07-15 09:30"),
    parseImportDateTime("2026-07-18 18:00")
  );
  assert.equal(slot.startAt.toISOString(), "2026-07-15T06:30:00.000Z");
  assert.equal(slot.endAt.toISOString(), "2026-07-18T15:00:00.000Z");
});

test("C-check fills only the midnight bound", () => {
  const slot = applyCCheckImportSlotTimes(
    cCheck,
    parseImportDateTime("2026-07-15 10:00"),
    parseImportDateTime("2026-07-18")
  );
  assert.equal(slot.startAt.toISOString(), "2026-07-15T07:00:00.000Z");
  assert.equal(slot.endAt.toISOString(), "2026-07-18T20:59:00.000Z");
});

test("same-day C-check dates become a daytime slot", () => {
  const slot = applyCCheckImportSlotTimes(
    cCheck,
    parseImportDateTime("2026-07-15"),
    parseImportDateTime("2026-07-15")
  );
  assert.equal(slot.startAt.toISOString(), "2026-07-15T05:00:00.000Z");
  assert.equal(slot.endAt.toISOString(), "2026-07-15T20:59:00.000Z");
  assert.ok(slot.endAt > slot.startAt);
});

test("A-check midnight slot stays unchanged", () => {
  const startAt = parseImportDateTime("2026-07-15");
  const endAt = parseImportDateTime("2026-07-18");
  const slot = applyCCheckImportSlotTimes(aCheck, startAt, endAt);
  assert.equal(slot.startAt.toISOString(), startAt.toISOString());
  assert.equal(slot.endAt.toISOString(), endAt.toISOString());
});

test("ISO midnight from the client is treated as unspecified time", () => {
  const slot = applyCCheckImportSlotTimes(
    { name: "С-чек" },
    parseImportDateTime("2026-07-14T21:00:00.000Z"),
    parseImportDateTime("2026-07-17T21:00:00.000Z")
  );
  assert.equal(slot.startAt.toISOString(), "2026-07-15T05:00:00.000Z");
  assert.equal(slot.endAt.toISOString(), "2026-07-18T20:59:00.000Z");
});
