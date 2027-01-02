import assert from "node:assert/strict";
import test from "node:test";

import {
  hangar3UsesNarrowLayout,
  hangarNameGoesLast,
  hangarNameIsWithoutHangar,
  hangarPadGoesLast,
  hangarNumberFromLabel,
  parseAircraftRowSort,
  pickPlacementForAircraftRowSort,
  sortAircraftEventsByHangarStand,
  standSortNumber,
  svoHangarNumber,
  type AircraftRowSortEvent,
  type AircraftRowSortPlacement
} from "./aircraftRowSort.ts";

function ev(
  id: string,
  hangarName: string,
  standCode: string,
  startAt: string,
  layoutCode = "UNI_1",
  station = "SVO"
): AircraftRowSortEvent {
  return { id, hangarName, standCode, startAt, layoutCode, tailNumber: id, station };
}

function order(events: AircraftRowSortEvent[]) {
  return sortAircraftEventsByHangarStand(events, (event) => event).map((event) => event.id);
}

test("svo hangar number reads both local and production names", () => {
  assert.equal(hangarNumberFromLabel("Ангар 5"), 5);
  assert.equal(hangarNumberFromLabel("SVO - А1"), 1);
  assert.equal(hangarNumberFromLabel("SVO-A2"), 2);
  assert.equal(hangarNumberFromLabel("SVO – А3"), 3);
  assert.equal(svoHangarNumber("Ангар 5", "SVO"), 5);
  assert.equal(svoHangarNumber("  Ангар 1 ", "svo"), 1);
  assert.equal(svoHangarNumber("SVO - А4"), 4);
  assert.equal(svoHangarNumber("SVO - А4", "SVO"), 4);
  assert.equal(svoHangarNumber("Ангар 1"), null);
  assert.equal(svoHangarNumber("Ангар 1", "REN"), null);
  assert.equal(svoHangarNumber("SVO - А1", "REN"), null);
  assert.equal(svoHangarNumber("REN - Ангар 1", "REN"), null);
  assert.equal(svoHangarNumber("KJA - Ангар 1", "KJA"), null);
  assert.equal(svoHangarNumber("SVO-Перрон", "SVO"), null);
});

test("stand number reads MC and plain codes", () => {
  assert.equal(standSortNumber("MC-5"), 5);
  assert.equal(standSortNumber("МС-2"), 2);
  assert.equal(standSortNumber("1"), 1);
  assert.equal(standSortNumber("MC-5A"), null);
});

test("hangar 5 then hangar 4 follow business stand order, then start time", () => {
  assert.deepEqual(
    order([
      ev("h5-late-5", "Ангар 5", "MC-5", "2026-12-24T10:00:00.000Z"),
      ev("h4-1", "Ангар 4", "MC-1", "2026-12-22T05:00:00.000Z"),
      ev("h5-2", "Ангар 5", "MC-2", "2026-12-23T05:00:00.000Z"),
      ev("h5-early-5", "Ангар 5", "MC-5", "2026-12-22T05:00:00.000Z"),
      ev("h4-3", "Ангар 4", "MC-3", "2026-12-25T05:00:00.000Z"),
      ev("h5-4", "Ангар 5", "MC-4", "2026-12-21T05:00:00.000Z")
    ]),
    ["h4-3", "h4-1", "h5-early-5", "h5-late-5", "h5-2", "h5-4"]
  );
});

test("hangar 1 uses stands 1-2-3", () => {
  assert.deepEqual(
    order([
      ev("s3", "Ангар 1", "MC-3", "2026-12-20T05:00:00.000Z"),
      ev("s1", "Ангар 1", "MC-1", "2026-12-22T05:00:00.000Z"),
      ev("s2", "Ангар 1", "MC-2", "2026-12-21T05:00:00.000Z")
    ]),
    ["s1", "s2", "s3"]
  );
});

test("hangar 2 keeps time order regardless of stand", () => {
  assert.deepEqual(
    order([
      ev("late", "Ангар 2", "MC-1", "2026-12-24T18:00:00.000Z"),
      ev("early", "Ангар 2", "MC-3", "2026-12-22T05:00:00.000Z"),
      ev("mid", "Ангар 2", "MC-2", "2026-12-23T06:00:00.000Z")
    ]),
    ["early", "mid", "late"]
  );
});

test("hangar 3 wide layout uses stands 3-5-1", () => {
  const events = [
    ev("s1", "Ангар 3", "MC-1", "2026-12-21T06:00:00.000Z"),
    ev("s5", "Ангар 3", "MC-5", "2026-12-16T06:00:00.000Z"),
    ev("s3", "Ангар 3", "MC-3", "2026-12-18T05:00:00.000Z")
  ];
  assert.equal(hangar3UsesNarrowLayout(events), false);
  assert.deepEqual(order(events), ["s3", "s5", "s1"]);
});

test("hangar 3 narrow layout uses stands 3-4-2-6-5-1", () => {
  const events = [
    ev("s1", "Ангар 3", "MC-1", "2026-12-21T06:00:00.000Z", "UNI_2"),
    ev("s6", "Ангар 3", "MC-6", "2026-12-21T06:00:00.000Z", "UNI_2"),
    ev("s4", "Ангар 3", "MC-4", "2026-12-21T06:00:00.000Z", "UNI_2"),
    ev("s3", "Ангар 3", "MC-3", "2026-12-21T06:00:00.000Z", "UNI_2"),
    ev("s2", "Ангар 3", "MC-2", "2026-12-21T06:00:00.000Z", "UNI_2"),
    ev("s5", "Ангар 3", "MC-5", "2026-12-21T06:00:00.000Z", "UNI_2")
  ];
  assert.equal(hangar3UsesNarrowLayout(events), true);
  assert.deepEqual(order(events), ["s3", "s4", "s2", "s6", "s5", "s1"]);
});

test("production SVO names use the same stand order", () => {
  assert.deepEqual(
    order([
      ev("a5-1", "SVO - А5", "MC-1", "2026-12-22T05:00:00.000Z"),
      ev("a1", "SVO - А1", "MC-2", "2026-12-20T05:00:00.000Z"),
      ev("a5-5", "SVO - А5", "MC-5", "2026-12-24T05:00:00.000Z"),
      ev("ren", "REN - Ангар 1", "MC-1", "2026-12-21T05:00:00.000Z", "UNI_1", "REN"),
      ev("a2", "SVO - А2", "MC-3", "2026-12-23T05:00:00.000Z")
    ]),
    ["a1", "a2", "a5-5", "a5-1", "ren"]
  );
});

test("without-hangar pad names include a station prefix", () => {
  assert.equal(hangarNameGoesLast("SVO - Без ангара"), true);
  assert.equal(hangarNameGoesLast("SVO-Без ангара"), true);
  assert.equal(hangarNameGoesLast("REN — Без ангара"), true);
  assert.equal(hangarNameGoesLast("Без ангара"), true);
  assert.equal(hangarNameGoesLast("SVO-Перрон"), false);
  assert.equal(hangarNameGoesLast(""), false);
  assert.equal(hangarNameIsWithoutHangar(""), true);
  assert.equal(hangarNameIsWithoutHangar("SVO - Без ангара"), true);
  assert.equal(hangarPadGoesLast("SVO-Перрон", true), true);
  assert.equal(hangarPadGoesLast("Ангар 1", false), false);
});

test("events without hangar go after named hangars and keep time order", () => {
  assert.deepEqual(
    order([
      ev("gap-late", "", "", "2026-12-24T05:00:00.000Z"),
      ev("h1", "Ангар 1", "MC-1", "2026-12-26T05:00:00.000Z"),
      ev("apron", "SVO-Перрон", "MC-0", "2026-12-22T05:00:00.000Z", "base", "SVO"),
      ev("named-gap", "Без ангара", "", "2026-12-21T05:00:00.000Z"),
      ev("svo-gap", "SVO - Без ангара", "MC-0", "2026-12-20T05:00:00.000Z"),
      ev("gap-early", "", "", "2026-12-22T05:00:00.000Z")
    ]),
    ["h1", "apron", "svo-gap", "named-gap", "gap-early", "gap-late"]
  );
});

test("slot that starts without hangar then stands on МС uses that hangar and stand", () => {
  const placements: AircraftRowSortPlacement[] = [
    { origin: "MANUAL", hangarId: "h0", hangar: { id: "h0", name: "SVO-Перрон", isApron: true }, stand: { code: "MC-0" } },
    { origin: "AUTO_GAP" },
    {
      origin: "MANUAL",
      hangarId: "h1",
      hangar: { id: "h1", name: "Ангар 1" },
      stand: { code: "MC-2" },
      layout: { name: "UNI_1" }
    }
  ];
  const placed = pickPlacementForAircraftRowSort(placements);
  assert.equal(placed?.hangar?.name, "Ангар 1");
  assert.equal(placed?.stand?.code, "MC-2");
});

test("slot that stays without hangar keeps the first assigned pad", () => {
  const placements: AircraftRowSortPlacement[] = [
    { origin: "MANUAL", hangar: { name: "Без ангара" } },
    { origin: "AUTO_GAP" }
  ];
  const placed = pickPlacementForAircraftRowSort(placements);
  assert.equal(placed?.hangar?.name, "Без ангара");
});

test("apron flag from hangar catalog skips the first pad", () => {
  const hangarById = new Map([["h0", { name: "SVO-Перрон", isApron: true }]]);
  const placements: AircraftRowSortPlacement[] = [
    { origin: "MANUAL", hangarId: "h0", hangar: { id: "h0", name: "SVO-Перрон" }, stand: { code: "MC-0" } },
    { origin: "MANUAL", hangarId: "h5", hangar: { id: "h5", name: "Ангар 5" }, stand: { code: "MC-5" } }
  ];
  const placed = pickPlacementForAircraftRowSort(placements, hangarById);
  assert.equal(placed?.hangar?.name, "Ангар 5");
  assert.equal(placed?.stand?.code, "MC-5");
});

test("unknown sort falls back to hangar-stand business order", () => {
  assert.equal(parseAircraftRowSort(undefined), "hangar-stand");
  assert.equal(parseAircraftRowSort("layout"), "hangar-stand");
  assert.equal(parseAircraftRowSort("time"), "time");
  assert.equal(parseAircraftRowSort("hangar-stand"), "hangar-stand");
});
