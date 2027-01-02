import assert from "node:assert/strict";
import test from "node:test";

import { draftDisplayHangarFields, eventCardHangarFields, pickEventDisplayStage } from "./eventDisplayHangar.ts";

test("карточка берёт ангар постановки, если слот начался вне ангара", () => {
  const fields = eventCardHangarFields({
    hangar: { id: "h0", name: "SVO - Без ангара", isApron: true },
    layout: { id: "l0" },
    reservation: { stand: { id: "mc3" } },
    placements: [
      {
        origin: "MANUAL",
        hangarId: "h0",
        layoutId: "l0",
        standId: "",
        startAt: "2026-12-22T10:00:00.000Z",
        hangar: { id: "h0", name: "SVO - Без ангара", isApron: true }
      },
      {
        origin: "MANUAL",
        hangarId: "h5",
        layoutId: "base-a0",
        standId: "mc3",
        startAt: "2026-12-23T00:30:00.000Z",
        hangar: { id: "h5", name: "SVO - A5", isApron: false }
      },
      {
        origin: "MANUAL",
        hangarId: "h0",
        layoutId: "l0",
        standId: "",
        startAt: "2026-12-24T14:00:00.000Z",
        hangar: { id: "h0", name: "SVO - Без ангара", isApron: true }
      }
    ]
  });
  assert.deepEqual(fields, { hangarId: "h5", layoutId: "base-a0", standId: "mc3" });
});

test("черновик этапов показывает последнюю постановку в ангар", () => {
  const fields = draftDisplayHangarFields(
    [
      { origin: "MANUAL", hangarId: "h0", layoutId: "l0", standId: "", startAtLocal: "2026-12-22T13:00" },
      { origin: "MANUAL", hangarId: "h3", layoutId: "l3", standId: "a3", startAtLocal: "2026-12-23T08:00" },
      { origin: "AUTO_GAP", hangarId: "", layoutId: "", standId: "", startAtLocal: "2026-12-24T08:00" },
      { origin: "MANUAL", hangarId: "h1", layoutId: "l1", standId: "a1", startAtLocal: "2026-12-25T08:00" }
    ],
    [
      { id: "h0", name: "SVO - Без ангара", isApron: true },
      { id: "h3", name: "SVO - A3", isApron: false },
      { id: "h1", name: "SVO - A1", isApron: false }
    ]
  );
  assert.deepEqual(fields, { hangarId: "h1", layoutId: "l1", standId: "a1" });
  assert.equal(pickEventDisplayStage([{ hangarId: "h0", hangarName: "Без ангара", hangarIsApron: true }])?.hangarId, "h0");
});
