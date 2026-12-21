import assert from "node:assert/strict";
import test from "node:test";

import { dndStandIsDropZone, parseDndCatalogMode, standAllowedAircraftTypeIds } from "./dndCatalogMode.ts";

test("режим каталога читается только из известных значений", () => {
  assert.equal(parseDndCatalogMode("current"), "current");
  assert.equal(parseDndCatalogMode("aircraft"), "aircraft");
  assert.equal(parseDndCatalogMode("all"), "all");
  assert.equal(parseDndCatalogMode("other"), "all");
  assert.equal(parseDndCatalogMode(undefined), "all");
});

test("идентификаторы типов места собираются из связей", () => {
  assert.deepEqual(
    standAllowedAircraftTypeIds([{ aircraftTypeId: "A320" }, { aircraftTypeId: "" }, null, { aircraftTypeId: "B777" }]),
    ["A320", "B777"]
  );
  assert.deepEqual(standAllowedAircraftTypeIds(undefined), []);
});

test("текущие схемы не добавляют пустые стоянки", () => {
  assert.equal(
    dndStandIsDropZone({ mode: "current", aircraftTypeId: "A320", allowedAircraftTypeIds: [] }),
    false
  );
});

test("все схемы оставляют любую стоянку зоной сброса", () => {
  assert.equal(
    dndStandIsDropZone({ mode: "all", aircraftTypeId: "", allowedAircraftTypeIds: ["B777"] }),
    true
  );
});

test("под тип ВС видны совместимые и универсальные места", () => {
  assert.equal(
    dndStandIsDropZone({ mode: "aircraft", aircraftTypeId: "A320", allowedAircraftTypeIds: [] }),
    true
  );
  assert.equal(
    dndStandIsDropZone({ mode: "aircraft", aircraftTypeId: "A320", allowedAircraftTypeIds: ["A320", "A321"] }),
    true
  );
  assert.equal(
    dndStandIsDropZone({ mode: "aircraft", aircraftTypeId: "A320", allowedAircraftTypeIds: ["B777"] }),
    false
  );
});

test("под тип ВС без выбранного типа пустые стоянки не появляются", () => {
  assert.equal(
    dndStandIsDropZone({ mode: "aircraft", aircraftTypeId: "  ", allowedAircraftTypeIds: [] }),
    false
  );
});
