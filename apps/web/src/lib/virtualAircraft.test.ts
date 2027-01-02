import assert from "node:assert/strict";
import test from "node:test";

import {
  aircraftFilterId,
  isVirtualAircraftPlaceholder,
  statusAllowsVirtualAircraft,
  VIRTUAL_AIRCRAFT_LABEL,
  VIRTUAL_AIRCRAFT_OPTION_ID,
  virtualAircraftStatusError
} from "./virtualAircraft.ts";

test("virtual aircraft cannot leave pending or cancelled without a real tail", () => {
  assert.equal(statusAllowsVirtualAircraft("PENDING_EXECUTOR_APPROVAL"), true);
  assert.equal(statusAllowsVirtualAircraft("APPROVED_BY_EXECUTOR"), false);
  assert.equal(VIRTUAL_AIRCRAFT_LABEL, "VIRT");
  assert.match(
    virtualAircraftStatusError({
      status: "DONE",
      aircraftId: "",
      hasVirtualAircraft: true
    }) ?? "",
    /реальный борт/
  );
  assert.equal(
    virtualAircraftStatusError({
      status: "DONE",
      aircraftId: "real",
      hasVirtualAircraft: true
    }),
    null
  );
});

test("gantt aircraft filter treats VIRT as its own tail and leaves occupancy unmatched", () => {
  assert.equal(aircraftFilterId({ aircraft: { id: "ac-1" }, aircraftId: "ac-1" }), "ac-1");
  assert.equal(aircraftFilterId({ aircraftId: "ac-2" }), "ac-2");
  assert.equal(
    aircraftFilterId({ aircraftId: null, virtualAircraft: { operatorId: "op", aircraftTypeId: "t" } }),
    VIRTUAL_AIRCRAFT_OPTION_ID
  );
  assert.equal(aircraftFilterId({ aircraftId: null, virtualAircraft: null }), "");
  assert.equal(isVirtualAircraftPlaceholder({ aircraft: { id: "ac-1" }, virtualAircraft: { label: "VIRT" } }), false);
  assert.equal(isVirtualAircraftPlaceholder({ virtualAircraft: { label: "VIRT" } }), true);
});
