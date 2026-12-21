import assert from "node:assert/strict";
import test from "node:test";

import { runMassBatchComputeInSolverProcess, stopMassSolverProcess } from "./massSolverProcess.js";
import type { MassBatchComputeInput } from "./massBatchCompute.js";

function emptyInput(): MassBatchComputeInput {
  return {
    solverMode: "heuristic",
    placementMode: "auto",
    spreadEvenly: false,
    towBlocksStand: false,
    jobs: [
      {
        flatIndex: 0,
        rowIndex: 0,
        itemIndex: 0,
        operatorId: "op",
        aircraftTypeId: "type",
        eventTypeId: "event",
        title: "Job",
        label: "Виртуальный борт",
        startFromMs: Date.parse("2026-01-01T00:00:00.000Z"),
        endToMs: Date.parse("2026-01-10T00:00:00.000Z"),
        tatMs: 24 * 60 * 60 * 1000,
        spacingMs: 0,
        cadenceMs: null,
        scheduleMode: "compact",
        spreadEvenly: false,
        nominalStartAt: Date.parse("2026-01-01T00:00:00.000Z"),
        bodyType: "NARROW_BODY",
        compatibleEntries: [{ hangarId: "h1", layoutId: "l1", standId: "s1", priorityScore: 10 }],
        placementBlockReason: null,
        candidateCount: 1,
        maxPriorityScore: 10,
        windowSlackMs: 9 * 24 * 60 * 60 * 1000
      }
    ],
    busyByStand: new Map(),
    layoutLocksByHangar: new Map(),
    blockBefore: 0,
    blockAfter: 0,
    towBeforeMs: 0,
    towAfterMs: 0,
    minStartMs: Date.parse("2026-01-01T00:00:00.000Z"),
    preferredHangarIds: new Set(),
    strictHangarSearch: false,
    hangarNameById: new Map([["h1", "Ангар 1"]]),
    layoutNameById: new Map([["l1", "Схема 1"]]),
    standCodeById: new Map([["s1", "A1"]]),
    aircraftTypeNameById: new Map([["type", "Тип"]]),
    eventTypeNameById: new Map([["event", "ТО"]]),
    reservationSnapshots: [],
    layoutsWithStands: [
      {
        id: "l1",
        hangarId: "h1",
        name: "Схема 1",
        stands: [{ id: "s1", code: "A1", allowedAircraftTypes: [] }]
      }
    ],
    layoutSwitchSuggestions: [],
    policy: {
      allowAdjust: false,
      layoutPenalty: 0,
      hangarPenalty: 0,
      shiftBasePenalty: 0,
      shiftPerHourPenalty: 0,
      maxShiftHoursPending: 0,
      maxShiftHoursApproved: 0,
      pendingMultiplier: 1,
      approvedMultiplier: 1,
      placeReward: 0
    },
    adjustReservations: []
  };
}

test("mass solver process keeps the API event loop free", async () => {
  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
  }, 50);
  try {
    const result = await runMassBatchComputeInSolverProcess(emptyInput());
    assert.equal(result.placementsPreview.length, 1);
    assert.ok(ticks >= 1, `event loop stayed blocked during solver process, ticks=${ticks}`);
  } finally {
    clearInterval(timer);
    await stopMassSolverProcess();
  }
});
