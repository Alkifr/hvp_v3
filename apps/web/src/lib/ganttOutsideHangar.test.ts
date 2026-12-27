import assert from "node:assert/strict";
import test from "node:test";

import {
  OUTSIDE_HANGAR_BAR_COLOR,
  eventBarOutsideHangar,
  ganttAircraftBarColor,
  placementOutsideHangar,
  withApronHangarFlag
} from "./ganttOutsideHangar.ts";

test("авторазрыв и пустой ангар — вне ангара", () => {
  assert.equal(placementOutsideHangar({ origin: "AUTO_GAP", hangarId: "h1", hangar: { name: "Ангар 1" } }), true);
  assert.equal(placementOutsideHangar({ origin: "MANUAL" }), true);
  assert.equal(placementOutsideHangar({ origin: "MANUAL", hangar: { name: "  " } }), true);
  assert.equal(eventBarOutsideHangar({ placementOrigin: "AUTO_GAP", hangar: { id: "h1", name: "Ангар 1" } }), true);
  assert.equal(eventBarOutsideHangar({}), true);
});

test("ангар без места и виртуальная площадка остаются в ангаре", () => {
  assert.equal(placementOutsideHangar({ origin: "MANUAL", hangarId: "h1" }), false);
  assert.equal(placementOutsideHangar({ hangar: { id: "h1", name: "Ангар 1" } }), false);
  assert.equal(placementOutsideHangar({ layout: { hangarId: "virt" } }), false);
  assert.equal(eventBarOutsideHangar({ hangar: { id: "h1", name: "SVO-A5" } }), false);
  assert.equal(eventBarOutsideHangar({ layout: { hangarId: "virt" } }), false);
  assert.equal(eventBarOutsideHangar({ hangar: { name: "Площадка" } }), false);
});

test("перрон считается стоянкой вне ангара", () => {
  assert.equal(
    placementOutsideHangar({ origin: "MANUAL", hangarId: "h0", hangar: { id: "h0", name: "SVO-Перрон", isApron: true } }),
    true
  );
  assert.equal(eventBarOutsideHangar({ hangar: { id: "h14", name: "REN-Перрон", isApron: true } }), true);
  assert.equal(eventBarOutsideHangar({ hangar: { id: "h1", name: "Ангар 1", isApron: false } }), false);
  const marked = withApronHangarFlag({ hangar: { id: "h0", name: "SVO-Перрон" } }, new Set(["h0"]));
  assert.equal(eventBarOutsideHangar(marked), true);
  assert.equal(eventBarOutsideHangar(withApronHangarFlag({ hangar: { id: "h1", name: "Ангар 1" } }, new Set(["h0"]))), false);
});

test("жёлтый только у активного участка вне ангара", () => {
  assert.equal(ganttAircraftBarColor("IN_PROGRESS", true, "#e11d48"), OUTSIDE_HANGAR_BAR_COLOR);
  assert.equal(ganttAircraftBarColor("DONE", false, "#22c55e"), "#22c55e");
  assert.equal(ganttAircraftBarColor("CANCELLED", true, "#e11d48"), "#e11d48");
  assert.equal(ganttAircraftBarColor("DELETED", true, "#e11d48"), "#e11d48");
});
