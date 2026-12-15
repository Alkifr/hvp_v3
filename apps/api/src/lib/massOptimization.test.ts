import assert from "node:assert/strict";
import test from "node:test";

import {
  OPTIMIZATION_PROFILE_SEEDS,
  adjustmentPenalty,
  existingEventFlex,
  policyFromRules,
  relocateExistingEvents,
  type AdjustJob,
  type AdjustReservation,
  type AdjustStand,
  type MassAdjustPolicy
} from "./massOptimization.js";

const HOUR = 60 * 60 * 1000;
const t0 = Date.UTC(2026, 5, 1);

const h1l1s1: AdjustStand = { hangarId: "h1", layoutId: "l1", standId: "s1" };
const h1l1s2: AdjustStand = { hangarId: "h1", layoutId: "l1", standId: "s2" };
const h1l2s2: AdjustStand = { hangarId: "h1", layoutId: "l2", standId: "s2" };
const h1l2s3: AdjustStand = { hangarId: "h1", layoutId: "l2", standId: "s3" };
const h2l3s4: AdjustStand = { hangarId: "h2", layoutId: "l3", standId: "s4" };

function policy(patch: Partial<MassAdjustPolicy> = {}): MassAdjustPolicy {
  return {
    allowAdjust: true,
    layoutPenalty: 200,
    hangarPenalty: 1500,
    shiftBasePenalty: 5000,
    shiftPerHourPenalty: 40,
    maxShiftHoursPending: 168,
    maxShiftHoursApproved: 168,
    pendingMultiplier: 1,
    approvedMultiplier: 4,
    placeReward: 200000,
    ...patch
  };
}

function reservation(patch: Partial<AdjustReservation> & Pick<AdjustReservation, "status" | "stands">): AdjustReservation {
  const startMs = patch.startMs ?? t0;
  const endMs = patch.endMs ?? startMs + 48 * HOUR;
  return {
    id: "res-1",
    eventId: "event-1",
    placementId: "place-1",
    statusSortOrder: null,
    title: "Уже стоит",
    label: "RA-1",
    hangarId: h1l1s1.hangarId,
    layoutId: h1l1s1.layoutId,
    standId: h1l1s1.standId,
    startMs,
    endMs,
    blockStartMs: startMs,
    blockEndMs: endMs,
    coversEvent: true,
    ...patch
  };
}

function job(stands: AdjustStand[], patch: Partial<AdjustJob> = {}): AdjustJob {
  return {
    id: "0",
    index: 0,
    earliestMs: t0,
    latestStartMs: t0 + 14 * 24 * HOUR,
    fixedStart: false,
    tatMs: 48 * HOUR,
    towBeforeMs: 0,
    towAfterMs: 0,
    stands,
    ...patch
  };
}

function pinned(stands: AdjustStand[], patch: Partial<AdjustJob> = {}): AdjustJob {
  return job(stands, { fixedStart: true, latestStartMs: t0, ...patch });
}

test("status above approved is locked, approval states stay movable", () => {
  assert.equal(existingEventFlex("PENDING_EXECUTOR_APPROVAL"), "pending");
  assert.equal(existingEventFlex("PENDING_CUSTOMER_APPROVAL"), "pending");
  assert.equal(existingEventFlex("APPROVED_BY_EXECUTOR"), "approved");
  assert.equal(existingEventFlex("APPROVED_BY_CUSTOMER"), "approved");
  assert.equal(existingEventFlex("IN_PROGRESS"), "locked");
  assert.equal(existingEventFlex("DONE"), "locked");
  assert.equal(existingEventFlex("CUSTOM_EARLY", 15), "pending");
  assert.equal(existingEventFlex("CUSTOM_OK", 35), "approved");
  assert.equal(existingEventFlex("CUSTOM_LATE", 55), "locked");
  assert.equal(existingEventFlex("UNKNOWN"), "locked");
});

test("profile rules keep layout cheaper than hangar and hangar cheaper than a time shift", () => {
  const fill = policyFromRules(OPTIMIZATION_PROFILE_SEEDS.find((item) => item.code === "FILL")!.rules);
  const pendingShift = adjustmentPenalty({ hangarChanged: false, placeChanged: false, shiftHours: 24 }, "pending", fill);
  assert.ok(fill.layoutPenalty < fill.hangarPenalty);
  assert.ok(fill.hangarPenalty < pendingShift);
  assert.equal(fill.allowAdjust, true);
  assert.equal(fill.maxShiftHoursApproved, 168);
  assert.equal(fill.placeReward, 200000);
  const stable = policyFromRules(OPTIMIZATION_PROFILE_SEEDS.find((item) => item.code === "STABLE")!.rules);
  assert.equal(stable.allowAdjust, false);
  assert.equal(
    adjustmentPenalty({ hangarChanged: true, placeChanged: false, shiftHours: 0 }, "approved", fill),
    fill.hangarPenalty * fill.approvedMultiplier
  );
});

test("a blocking event on approval moves to another stand before it changes hangar", () => {
  const result = relocateExistingEvents({
    policy: policy(),
    reservations: [reservation({ status: "PENDING_EXECUTOR_APPROVAL", stands: [h1l1s1, h1l1s2, h2l3s4] })],
    fixed: [],
    jobs: [pinned([h1l1s1])]
  });
  assert.equal(result.placed.length, 1);
  assert.equal(result.placed[0]?.standId, "s1");
  assert.equal(result.placed[0]?.viaAdjustment, true);
  assert.equal(result.adjustments.length, 1);
  assert.equal(result.adjustments[0]?.kind, "stand");
  assert.equal(result.adjustments[0]?.toStandId, "s2");
  assert.equal(result.adjustments[0]?.penalty, 200);
  assert.equal(result.adjustments[0]!.toEndMs - result.adjustments[0]!.toStartMs, 48 * HOUR);
});

test("changing layout is cheaper than leaving the hangar when the other scheme frees the slot", () => {
  const result = relocateExistingEvents({
    policy: policy(),
    reservations: [reservation({ status: "PENDING_CUSTOMER_APPROVAL", stands: [h1l1s1, h1l2s3, h2l3s4] })],
    fixed: [],
    jobs: [pinned([h1l2s2])]
  });
  assert.equal(result.adjustments[0]?.kind, "layout");
  assert.equal(result.adjustments[0]?.toStandId, "s3");
  assert.equal(result.adjustments[0]?.toHangarId, "h1");
  assert.equal(result.placed[0]?.standId, "s2");
});

test("an approved event can move, but the penalty is higher", () => {
  const pending = relocateExistingEvents({
    policy: policy(),
    reservations: [reservation({ status: "PENDING_EXECUTOR_APPROVAL", stands: [h1l1s1, h1l1s2] })],
    fixed: [],
    jobs: [pinned([h1l1s1])]
  });
  const approved = relocateExistingEvents({
    policy: policy(),
    reservations: [reservation({ status: "APPROVED_BY_CUSTOMER", stands: [h1l1s1, h1l1s2] })],
    fixed: [],
    jobs: [pinned([h1l1s1])]
  });
  assert.equal(approved.adjustments[0]?.flex, "approved");
  assert.equal(approved.adjustments[0]!.penalty, pending.adjustments[0]!.penalty * 4);
});

test("events in progress stay fixed and the new event remains unplaced", () => {
  const result = relocateExistingEvents({
    policy: policy(),
    reservations: [reservation({ status: "IN_PROGRESS", stands: [h1l1s1, h1l1s2, h2l3s4] })],
    fixed: [],
    jobs: [pinned([h1l1s1])]
  });
  assert.equal(result.adjustments.length, 0);
  assert.equal(result.placed.length, 0);
});

test("a time shift keeps TAT and stays inside the allowed window", () => {
  const result = relocateExistingEvents({
    policy: policy(),
    reservations: [reservation({ status: "APPROVED_BY_EXECUTOR", stands: [h1l1s1] })],
    fixed: [],
    jobs: [job([h1l1s1], { fixedStart: true, latestStartMs: t0 })]
  });
  const move = result.adjustments[0];
  assert.ok(move);
  assert.equal(move.kind, "shift");
  assert.equal(move.toEndMs - move.toStartMs, move.fromEndMs - move.fromStartMs);
  assert.equal(move.shiftHours, 48);
  assert.ok(move.shiftHours <= 168);
  assert.equal(result.placed[0]?.startMs, t0);
});

test("a shift past the profile limit is refused", () => {
  const result = relocateExistingEvents({
    policy: policy({ maxShiftHoursPending: 4, maxShiftHoursApproved: 4 }),
    reservations: [reservation({ status: "PENDING_EXECUTOR_APPROVAL", stands: [h1l1s1] })],
    fixed: [],
    jobs: [job([h1l1s1], { fixedStart: true, tatMs: 48 * HOUR })]
  });
  assert.equal(result.adjustments.length, 0);
  assert.equal(result.placed.length, 0);
});

test("the stable profile does not move events that are already placed", () => {
  const stable = policyFromRules(OPTIMIZATION_PROFILE_SEEDS.find((item) => item.code === "STABLE")!.rules);
  const result = relocateExistingEvents({
    policy: stable,
    reservations: [reservation({ status: "PENDING_EXECUTOR_APPROVAL", stands: [h1l1s1, h1l1s2] })],
    fixed: [],
    jobs: [pinned([h1l1s1])]
  });
  assert.equal(result.adjustments.length, 0);
  assert.equal(result.placed.length, 0);
});
