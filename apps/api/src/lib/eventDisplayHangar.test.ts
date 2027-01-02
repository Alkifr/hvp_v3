import assert from "node:assert/strict";
import test from "node:test";

import { pickEventDisplayStage, stageOutsideHangar } from "./eventDisplayHangar.js";

const apron = {
  origin: "MANUAL" as const,
  hangarId: "h0",
  layoutId: "l0",
  standId: "s0",
  hangarName: "SVO - Без ангара",
  hangarIsApron: true,
  startAt: new Date("2026-12-22T10:00:00.000Z"),
  sortOrder: 0
};

const hangar5 = {
  origin: "MANUAL" as const,
  hangarId: "h5",
  layoutId: "l5",
  standId: "mc3",
  hangarName: "SVO - A5",
  hangarIsApron: false,
  startAt: new Date("2026-12-23T00:30:00.000Z"),
  sortOrder: 1
};

const hangar1 = {
  origin: "MANUAL" as const,
  hangarId: "h1",
  layoutId: "l1",
  standId: "mc1",
  hangarName: "SVO - A1",
  hangarIsApron: false,
  startAt: new Date("2026-12-26T00:00:00.000Z"),
  sortOrder: 3
};

test("слот, который начинается вне ангара, показывает ангар постановки", () => {
  const picked = pickEventDisplayStage([
    apron,
    hangar5,
    { ...apron, startAt: new Date("2026-12-24T14:00:00.000Z"), sortOrder: 2 }
  ]);
  assert.equal(picked?.hangarId, "h5");
  assert.equal(picked?.standId, "mc3");
});

test("более поздняя постановка в другой ангар заменяет ангар карточки", () => {
  const picked = pickEventDisplayStage([
    apron,
    hangar5,
    { origin: "AUTO_GAP", hangarId: null, hangarName: null, hangarIsApron: false, startAt: new Date("2026-12-25T00:00:00.000Z"), sortOrder: 2 },
    hangar1,
    { ...apron, startAt: new Date("2026-12-27T00:00:00.000Z"), sortOrder: 4 }
  ]);
  assert.equal(picked?.hangarId, "h1");
  assert.equal(picked?.layoutId, "l1");
});

test("борт без постановки в ангар остаётся вне ангара", () => {
  const picked = pickEventDisplayStage([apron]);
  assert.equal(picked?.hangarId, "h0");
  assert.equal(stageOutsideHangar(apron), true);
});
