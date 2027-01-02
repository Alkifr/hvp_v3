import assert from "node:assert/strict";
import test from "node:test";

import { groupTowPlanRows, sortTowPlanRows, type TowPlanSortRow } from "./towPlanSort.ts";

function row(
  id: string,
  hangarNumber: string,
  parkedStand: string,
  eventStartAt: string,
  towStartAt = "",
  layoutName = "UNI_1"
): TowPlanSortRow {
  return { id, hangarId: hangarNumber, hangarNumber, parkedStand, eventStartAt, towStartAt, layoutName, tailNumber: id };
}

function ids(rows: TowPlanSortRow[]) {
  return sortTowPlanRows(rows).map((item) => item.id);
}

test("ангары идут с 5 к 1, места ангара 5 в порядке 5-2-3-1-4", () => {
  assert.deepEqual(
    ids([
      row("h1", "Ангар 1", "MC-1", "2026-12-20T05:00:00.000Z"),
      row("h5-4", "Ангар 5", "MC-4", "2026-12-21T05:00:00.000Z"),
      row("h5-2", "Ангар 5", "MC-2", "2026-12-23T05:00:00.000Z"),
      row("h5-5", "Ангар 5", "MC-5", "2026-12-22T05:00:00.000Z"),
      row("h4", "Ангар 4", "MC-3", "2026-12-24T05:00:00.000Z")
    ]),
    ["h5-5", "h5-2", "h5-4", "h4", "h1"]
  );
});

test("на одном месте сначала начало ТО, затем начало буксировки", () => {
  assert.deepEqual(
    ids([
      row("late-tow", "Ангар 1", "MC-1", "2026-12-20T05:00:00.000Z", "2026-12-20T08:00:00.000Z"),
      row("early-tow", "Ангар 1", "MC-1", "2026-12-20T05:00:00.000Z", "2026-12-20T06:00:00.000Z"),
      row("later-slot", "Ангар 1", "MC-1", "2026-12-21T05:00:00.000Z", "2026-12-21T05:30:00.000Z")
    ]),
    ["early-tow", "late-tow", "later-slot"]
  );
});

test("ангар 2 держит порядок по началу ТО", () => {
  assert.deepEqual(
    ids([
      row("late", "Ангар 2", "MC-1", "2026-12-24T18:00:00.000Z"),
      row("early", "Ангар 2", "MC-3", "2026-12-22T05:00:00.000Z"),
      row("mid", "Ангар 2", "MC-2", "2026-12-23T06:00:00.000Z")
    ]),
    ["early", "mid", "late"]
  );
});

test("ангар 3 узкого фюзеляжа идёт 3-4-2-6-5-1", () => {
  assert.deepEqual(
    ids([
      row("s1", "Ангар 3", "MC-1", "2026-12-21T06:00:00.000Z", "", "UNI_2"),
      row("s5", "Ангар 3", "MC-5", "2026-12-21T06:00:00.000Z", "", "UNI_2"),
      row("s4", "Ангар 3", "MC-4", "2026-12-21T06:00:00.000Z", "", "UNI_2"),
      row("s3", "Ангар 3", "MC-3", "2026-12-21T06:00:00.000Z", "", "UNI_2")
    ]),
    ["s3", "s4", "s5", "s1"]
  );
});

test("жёлтые группы плана идут с ангара 5", () => {
  const groups = groupTowPlanRows([
    row("a", "Ангар 1", "MC-2", "2026-12-20T05:00:00.000Z"),
    row("b", "Ангар 5", "MC-5", "2026-12-20T05:00:00.000Z"),
    row("c", "Без ангара", "", "2026-12-20T05:00:00.000Z")
  ]);
  assert.deepEqual(groups.map((group) => group.label), ["Ангар 5", "Ангар 1", "Без ангара"]);
});

test("площадка станции «без ангара» тоже стоит в конце плана", () => {
  const groups = groupTowPlanRows([
    row("a", "Ангар 1", "MC-2", "2026-12-20T05:00:00.000Z"),
    row("b", "SVO - Без ангара", "MC-0", "2026-12-20T05:00:00.000Z"),
    row("c", "Ангар 5", "MC-5", "2026-12-20T05:00:00.000Z")
  ]);
  assert.deepEqual(groups.map((group) => group.label), ["Ангар 5", "Ангар 1", "SVO - Без ангара"]);
});
