import assert from "node:assert/strict";
import test from "node:test";

import {
  effectiveChangeReason,
  formatEffectiveChangeReason,
  historyCorrectionRootId,
  isCorrectableReasonAudit
} from "./changeReasonCorrection.ts";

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

test("history correction button is shown for a user slot reason", () => {
  assert.equal(isCorrectableReasonAudit(slotChange), true);
  assert.equal(
    isCorrectableReasonAudit({
      id: "sys-1",
      action: "CREATE",
      reason: "Создание события",
      changes: { created: { title: "C-check" } }
    }),
    false
  );
});

test("effective history reason uses the latest correction", () => {
  const correction = {
    id: "fix-1",
    action: "UPDATE",
    reason: "Нет слота. комментарий",
    changeReasonIds: ["r2"],
    changeReasonNames: ["Нет слота"],
    changeReasonComment: "комментарий",
    changes: { kind: "changeReasonCorrection", rootAuditId: "audit-1", targetAuditId: "audit-1" },
    createdAt: "2026-12-28T11:00:00.000Z"
  };
  assert.equal(historyCorrectionRootId(correction), "audit-1");
  const current = effectiveChangeReason([correction, slotChange], "audit-1");
  assert.equal(formatEffectiveChangeReason(current), "Нет слота. комментарий");
});
