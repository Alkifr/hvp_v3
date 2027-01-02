import assert from "node:assert/strict";
import test from "node:test";

import { groupTowRegistryRows, hangarBandLabel } from "./towRegistryHangar.ts";

test("подпись ангара берёт название, а не цифру из кода", () => {
  assert.equal(hangarBandLabel("Оренбург"), "Оренбург");
  assert.equal(hangarBandLabel("Без ангара"), "Без ангара");
  assert.equal(hangarBandLabel("0"), "Без ангара");
  assert.equal(hangarBandLabel("H6"), "H6");
  assert.equal(hangarBandLabel("Ангар 1"), "Ангар 1");
  assert.equal(hangarBandLabel("2"), "Ангар 2");
  assert.equal(hangarBandLabel(""), "Без ангара");
});

test("внутри ангара сначала строки без буксировки, затем буксировки по времени", () => {
  const groups = groupTowRegistryRows([
    { id: "tow-late", hangarId: "h1", hangarNumber: "Ангар 1", plannedStartAt: "2026-12-22T15:00:00.000Z", seq: 1, tailNumber: "RA-73136" },
    { id: "plan:parked", hangarId: "h1", hangarNumber: "Ангар 1", plannedStartAt: "", seq: 2, tailNumber: "RA-73275" },
    { id: "tow-early", hangarId: "h1", hangarNumber: "Ангар 1", plannedStartAt: "2026-12-22T06:30:00.000Z", seq: 3, tailNumber: "RA-73733" },
    { id: "tow-mid", hangarId: "h1", hangarNumber: "Ангар 1", plannedStartAt: "2026-12-22T14:30:00.000Z", seq: 4, tailNumber: "RA-89113" },
    { id: "plan:blank", hangarId: "h1", hangarNumber: "", plannedStartAt: "", seq: 5, tailNumber: "RA-70001" },
    { id: "plan:oren", hangarId: "h6", hangarNumber: "Оренбург", plannedStartAt: "", seq: 6, tailNumber: "RA-73109" }
  ]);
  assert.deepEqual(groups.map((group) => group.label), ["Ангар 1", "Оренбург"]);
  assert.deepEqual(groups[0]?.rows.map((row) => row.tailNumber), ["RA-73275", "RA-70001", "RA-73733", "RA-89113", "RA-73136"]);
  assert.deepEqual(groups[0]?.rows.map((row) => row.seq), [1, 2, 3, 4, 5]);
});

test("площадка станции «без ангара» стоит после остальных ангаров", () => {
  const groups = groupTowRegistryRows([
    { id: "plan:svo-gap", hangarId: "h0", hangarNumber: "SVO - Без ангара", plannedStartAt: "", seq: 1, tailNumber: "RA-70000" },
    { id: "plan:h1", hangarId: "h1", hangarNumber: "Ангар 1", plannedStartAt: "", seq: 2, tailNumber: "RA-73136" },
    { id: "plan:oren", hangarId: "h6", hangarNumber: "Оренбург", plannedStartAt: "", seq: 3, tailNumber: "RA-73109" }
  ]);
  assert.deepEqual(groups.map((group) => group.label), ["Ангар 1", "Оренбург", "SVO - Без ангара"]);
});
