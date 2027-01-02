import assert from "node:assert/strict";
import test from "node:test";

import {
  OCCUPANCY_BAR_COLOR,
  isOccupancyEvent,
  occupancyEventBarColor,
  occupancyHoldBackground,
  occupancyTypeBarColor
} from "./ganttOccupancyBar.ts";

test("занятость узнаётся по виду типа", () => {
  assert.equal(isOccupancyEvent({ eventType: { kind: "OCCUPANCY" } }), true);
  assert.equal(isOccupancyEvent({ eventType: { kind: "EVENT" } }), false);
  assert.equal(isOccupancyEvent({ eventType: { name: "Занятость" } as any }), false);
});

test("цвет занятости берётся из справочника, иначе ярко-красный", () => {
  assert.equal(occupancyTypeBarColor("#b91c1c"), "#b91c1c");
  assert.equal(occupancyTypeBarColor("  #DC2626  "), "#DC2626");
  assert.equal(occupancyTypeBarColor(""), OCCUPANCY_BAR_COLOR);
  assert.equal(occupancyTypeBarColor("red"), OCCUPANCY_BAR_COLOR);
  assert.equal(occupancyTypeBarColor("#57534e"), OCCUPANCY_BAR_COLOR);
  assert.equal(occupancyTypeBarColor("#44403C"), OCCUPANCY_BAR_COLOR);
  assert.equal(occupancyEventBarColor({ eventType: { kind: "OCCUPANCY", color: "#ef4444" } }), "#ef4444");
  assert.equal(occupancyEventBarColor({ eventType: { kind: "EVENT", color: "#ef4444" } }), null);
});

test("полоса закрытия ангара штрихуется цветом занятости", () => {
  const background = occupancyHoldBackground("#ef4444");
  assert.match(background, /#ef4444/);
  assert.match(background, /repeating-linear-gradient/);
});
