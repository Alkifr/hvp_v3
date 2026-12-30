import assert from "node:assert/strict";
import test from "node:test";

import { fillsStandOccupancy } from "./towStandOccupancy.ts";

test("стоянка без буксировки не заполняет занятие МС", () => {
  assert.equal(fillsStandOccupancy({ hasTow: false, toStand: "A1" }), false);
  assert.equal(fillsStandOccupancy({ hasTow: false, toStand: "МС" }), false);
});

test("закатка на место в ангаре не заполняет занятие МС", () => {
  assert.equal(fillsStandOccupancy({ hasTow: true, direction: "IN", toStand: "A1" }), false);
  assert.equal(fillsStandOccupancy({ hasTow: true, directionLabel: "Закатка", toStand: "B2" }), false);
  assert.equal(fillsStandOccupancy({ hasTow: true, toStand: "MC-1" }), false);
});

test("выкатка на перрон заполняет занятие МС", () => {
  assert.equal(fillsStandOccupancy({ hasTow: true, direction: "OUT", toStand: "МС" }), true);
  assert.equal(fillsStandOccupancy({ hasTow: true, directionLabel: "Выкатка", toStand: "МС" }), true);
  assert.equal(fillsStandOccupancy({ hasTow: true, toStand: "МС" }), true);
});
