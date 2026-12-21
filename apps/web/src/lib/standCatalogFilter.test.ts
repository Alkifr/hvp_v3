import assert from "node:assert/strict";
import test from "node:test";

import { filterStandCatalog, standCatalogStand, type StandCatalogStand } from "./standCatalogFilter.ts";

const stands: StandCatalogStand[] = [
  { id: "s1", hangarId: "h1", layoutId: "l1", allowedAircraftTypeIds: ["a320"] },
  { id: "s2", hangarId: "h1", layoutId: "l2", allowedAircraftTypeIds: ["b737"] },
  { id: "s3", hangarId: "h2", layoutId: "l3", allowedAircraftTypeIds: [] },
  { id: "s4", hangarId: "h3", layoutId: "l4", allowedAircraftTypeIds: ["a320", "b737"] }
];

test("without a type the hangar list stays open and hangar narrows the stands", () => {
  const scope = filterStandCatalog({ stands, aircraftTypeId: "", hangarId: "h1", layoutId: "" });
  assert.equal(scope.restrictHangars, false);
  assert.deepEqual([...scope.standIds], ["s1", "s2"]);
});

test("a type keeps explicitly allowed stands and stands open to any aircraft", () => {
  const scope = filterStandCatalog({ stands, aircraftTypeId: "a320", hangarId: "", layoutId: "" });
  assert.equal(scope.restrictHangars, true);
  assert.deepEqual([...scope.hangarIds], ["h1", "h2", "h3"]);
  assert.deepEqual([...scope.layoutIds], ["l1", "l3", "l4"]);
  assert.deepEqual([...scope.standIds], ["s1", "s3", "s4"]);
});

test("hangar and layout narrow the type match", () => {
  const scope = filterStandCatalog({ stands, aircraftTypeId: "a320", hangarId: "h1", layoutId: "l1" });
  assert.deepEqual([...scope.hangarIds], ["h1", "h2", "h3"]);
  assert.deepEqual([...scope.layoutIds], ["l1"]);
  assert.deepEqual([...scope.standIds], ["s1"]);
});

test("standCatalogStand reads the type id from the link", () => {
  assert.deepEqual(
    standCatalogStand({
      id: "s",
      layout: { id: "l", hangar: { id: "h" } },
      allowedAircraftTypes: [{ aircraftType: { id: "a320" } }]
    }),
    { id: "s", hangarId: "h", layoutId: "l", allowedAircraftTypeIds: ["a320"] }
  );
});
