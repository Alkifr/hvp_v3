import assert from "node:assert/strict";
import test from "node:test";

import {
  changeReasonCorrectionChanges,
  effectiveChangeReason,
  isChangeReasonCorrection,
  isCorrectableReasonAudit,
  pickTatChangeReason,
  sameEffectiveChangeReason,
  storedChangeReason
} from "./changeReasonCorrection.js";

const slotChange = {
  id: "audit-1",
  action: "UPDATE",
  reason: "Дефект, AOG или ожидание запчастей и схемы ремонта",
  changeReasonIds: ["r1"],
  changeReasonNames: ["Дефект, AOG или ожидание запчастей и схемы ремонта"],
  changeReasonComment: null,
  changes: { endAt: { from: "2027-01-06T20:59:00.000Z", to: "2027-01-14T20:59:00.000Z" } },
  createdAt: "2026-12-28T10:00:00.000Z"
};

test("slot change with a catalog reason can be corrected", () => {
  assert.equal(isCorrectableReasonAudit(slotChange), true);
  assert.equal(
    isCorrectableReasonAudit({
      id: "tow-1",
      action: "UPDATE",
      reason: "Буксировка",
      changes: { tow: { add: {} } }
    }),
    false
  );
  assert.equal(
    isCorrectableReasonAudit({
      id: "import-1",
      action: "CREATE",
      reason: "Импорт из Excel",
      changes: { imported: { Status: "DONE" } }
    }),
    false
  );
});

test("legacy free-text slot reason stays correctable", () => {
  assert.equal(
    isCorrectableReasonAudit({
      id: "legacy-1",
      action: "UPDATE",
      reason: "Запрос оператора",
      changes: { startAt: { from: "a", to: "b" } }
    }),
    true
  );
  assert.deepEqual(
    storedChangeReason({
      id: "legacy-1",
      reason: "Запрос оператора"
    }),
    {
      reason: "Запрос оператора",
      changeReasonIds: [],
      changeReasonNames: [],
      changeReasonComment: "Запрос оператора"
    }
  );
});

test("effective reason follows the latest correction and leaves the original intact", () => {
  const correction = {
    id: "fix-1",
    action: "UPDATE",
    reason: "Нет слота. борт задерживается",
    changeReasonIds: ["r2"],
    changeReasonNames: ["Нет слота"],
    changeReasonComment: "борт задерживается",
    changes: changeReasonCorrectionChanges({
      rootAuditId: "audit-1",
      targetAuditId: "audit-1",
      previous: storedChangeReason(slotChange),
      next: {
        reason: "Нет слота. борт задерживается",
        changeReasonIds: ["r2"],
        changeReasonNames: ["Нет слота"],
        changeReasonComment: "борт задерживается"
      }
    }),
    createdAt: "2026-12-28T11:00:00.000Z"
  };
  assert.equal(isChangeReasonCorrection(correction.changes), true);
  assert.equal(isCorrectableReasonAudit(correction), true);
  const audits = [correction, slotChange];
  assert.equal(slotChange.changeReasonNames[0], "Дефект, AOG или ожидание запчастей и схемы ремонта");
  assert.deepEqual(effectiveChangeReason(audits, "audit-1")?.changeReasonNames, ["Нет слота"]);
  assert.equal(effectiveChangeReason(audits, "audit-1")?.changeReasonComment, "борт задерживается");
});

test("TAT uses the corrected reason of the latest date change", () => {
  const laterNote = {
    id: "note-1",
    action: "UPDATE",
    reason: null,
    changes: { notes: { from: "", to: "текст" } },
    createdAt: "2026-12-28T12:00:00.000Z"
  };
  const correction = {
    id: "fix-1",
    action: "UPDATE",
    reason: "Нет слота. уточнение",
    changeReasonIds: ["r2"],
    changeReasonNames: ["Нет слота"],
    changeReasonComment: "уточнение",
    changes: {
      kind: "changeReasonCorrection",
      rootAuditId: "audit-1",
      targetAuditId: "audit-1"
    },
    createdAt: "2026-12-28T11:00:00.000Z"
  };
  const picked = pickTatChangeReason([laterNote, correction, slotChange]);
  assert.equal(picked?.reason, "Нет слота. уточнение");
});

test("identical correction is detected", () => {
  const current = storedChangeReason(slotChange);
  assert.equal(sameEffectiveChangeReason(current, storedChangeReason(slotChange)), true);
  assert.equal(
    sameEffectiveChangeReason(current, {
      ...current,
      changeReasonComment: "доп"
    }),
    false
  );
});
