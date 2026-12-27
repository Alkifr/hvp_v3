import { CANCELLED_EVENT_STATUS } from "./changeReason.js";

/** Исправление причины уже сохранённой правки. Слот при этом не меняется. */
export const CHANGE_REASON_CORRECTION_KIND = "changeReasonCorrection";

const SYSTEM_CHANGE_REASONS = new Set([
  "Буксировка",
  "Норматив края",
  "Снятие буксировки",
  "Реестр",
  "Создание события",
  "Импорт из Excel",
  "Импорт из песочницы",
  "Копия плана",
  "Буксировка не требуется",
  "Край снова ожидает буксировку",
  "Первичное назначение места",
  "Место снято",
  "Автостатус",
  "Перенос из песочницы",
  "Создание песочницы слиянием",
  "Удаление песочницы",
  "Удаление песочницы из админки"
]);

const DATE_CHANGE_KEYS = [
  "startAt",
  "endAt",
  "budgetStartAt",
  "budgetEndAt",
  "actualStartAt",
  "actualEndAt"
] as const;

export type ChangeReasonAuditLike = {
  id: string;
  action?: string | null;
  reason?: string | null;
  changeReasonIds?: string[] | null;
  changeReasonNames?: string[] | null;
  changeReasonComment?: string | null;
  changes?: unknown;
  createdAt?: Date | string | null;
};

export type EffectiveChangeReason = {
  reason: string | null;
  changeReasonIds: string[];
  changeReasonNames: string[];
  changeReasonComment: string | null;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => text(item)).filter(Boolean);
}

export function isChangeReasonCorrection(changes: unknown): boolean {
  return isPlainObject(changes) && changes.kind === CHANGE_REASON_CORRECTION_KIND;
}

export function correctionRootAuditId(changes: unknown): string | null {
  if (!isChangeReasonCorrection(changes) || !isPlainObject(changes)) return null;
  const root = text(changes.rootAuditId);
  return root || null;
}

export function isSystemChangeReason(reason: string | null | undefined): boolean {
  const value = text(reason);
  if (!value) return false;
  if (SYSTEM_CHANGE_REASONS.has(value)) return true;
  return value.startsWith("Массовое планирование");
}

function hasStructuredChangeReason(audit: ChangeReasonAuditLike): boolean {
  return (
    stringList(audit.changeReasonIds).length > 0 ||
    stringList(audit.changeReasonNames).length > 0 ||
    Boolean(text(audit.changeReasonComment))
  );
}

function statusBecameCancelled(changes: Record<string, unknown>): boolean {
  const status = changes.status;
  if (!isPlainObject(status)) return false;
  return text(status.to) === CANCELLED_EVENT_STATUS && text(status.from) !== CANCELLED_EVENT_STATUS;
}

function looksLikeUserScheduleChange(audit: ChangeReasonAuditLike): boolean {
  if (audit.action === "CREATE") return true;
  if (!isPlainObject(audit.changes)) return Boolean(text(audit.reason));
  const changes = audit.changes;
  if (isPlainObject(changes.dnd)) return true;
  if (DATE_CHANGE_KEYS.some((key) => key in changes)) return true;
  if ("aircraftId" in changes || "virtualAircraft" in changes) return true;
  if (statusBecameCancelled(changes)) return true;
  return false;
}

/** Запись, у которой пользователь указал причину изменения и её можно исправить. */
export function isCorrectableReasonAudit(audit: ChangeReasonAuditLike): boolean {
  if (isChangeReasonCorrection(audit.changes)) return Boolean(correctionRootAuditId(audit.changes));
  if (hasStructuredChangeReason(audit)) return true;
  const reason = text(audit.reason);
  if (!reason || isSystemChangeReason(reason)) return false;
  return looksLikeUserScheduleChange(audit);
}

export function storedChangeReason(audit: ChangeReasonAuditLike): EffectiveChangeReason {
  const names = stringList(audit.changeReasonNames);
  const comment = text(audit.changeReasonComment) || null;
  const ids = stringList(audit.changeReasonIds);
  const reason = text(audit.reason) || null;
  if (names.length || comment || ids.length) {
    return {
      reason,
      changeReasonIds: ids,
      changeReasonNames: names,
      changeReasonComment: comment
    };
  }
  return {
    reason,
    changeReasonIds: [],
    changeReasonNames: [],
    changeReasonComment: reason
  };
}

function createdAtMs(value: Date | string | null | undefined): number {
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function latestCorrectionForRoot(
  audits: ChangeReasonAuditLike[],
  rootAuditId: string
): ChangeReasonAuditLike | null {
  let latest: ChangeReasonAuditLike | null = null;
  for (const audit of audits) {
    if (correctionRootAuditId(audit.changes) !== rootAuditId) continue;
    if (!latest || createdAtMs(audit.createdAt) >= createdAtMs(latest.createdAt)) latest = audit;
  }
  return latest;
}

export function effectiveChangeReason(
  audits: ChangeReasonAuditLike[],
  rootAuditId: string
): EffectiveChangeReason | null {
  const root = audits.find((audit) => audit.id === rootAuditId);
  if (!root) return null;
  const correction = latestCorrectionForRoot(audits, rootAuditId);
  return storedChangeReason(correction ?? root);
}

export function sameEffectiveChangeReason(a: EffectiveChangeReason, b: EffectiveChangeReason): boolean {
  const idsA = [...a.changeReasonIds].sort().join("\0");
  const idsB = [...b.changeReasonIds].sort().join("\0");
  return (
    idsA === idsB &&
    a.changeReasonNames.join("\0") === b.changeReasonNames.join("\0") &&
    text(a.changeReasonComment) === text(b.changeReasonComment) &&
    text(a.reason) === text(b.reason)
  );
}

function auditHasDateChange(changes: unknown): boolean {
  if (!isPlainObject(changes)) return false;
  return DATE_CHANGE_KEYS.some((key) => key in changes);
}

/** Актуальная причина для TAT: последняя правка дат, с учётом исправлений. */
export function pickTatChangeReason(audits: ChangeReasonAuditLike[]): {
  reason: string | null;
  createdAt: Date | string | null;
} | null {
  const sorted = [...audits].sort((a, b) => createdAtMs(b.createdAt) - createdAtMs(a.createdAt));
  const dateAudit = sorted.find((audit) => {
    if (isChangeReasonCorrection(audit.changes)) return false;
    if (!isPlainObject(audit.changes)) return Boolean(text(audit.reason));
    return auditHasDateChange(audit.changes) || Boolean(text(audit.reason));
  });
  if (!dateAudit) return null;
  const correction = latestCorrectionForRoot(sorted, dateAudit.id);
  const source = correction ?? dateAudit;
  return {
    reason: text(source.reason) || null,
    createdAt: source.createdAt ?? dateAudit.createdAt ?? null
  };
}

export function changeReasonCorrectionChanges(input: {
  rootAuditId: string;
  targetAuditId: string;
  previous: EffectiveChangeReason;
  next: EffectiveChangeReason;
}) {
  return {
    kind: CHANGE_REASON_CORRECTION_KIND,
    rootAuditId: input.rootAuditId,
    targetAuditId: input.targetAuditId,
    changeReasonNames: {
      from: input.previous.changeReasonNames.join(", "),
      to: input.next.changeReasonNames.join(", ")
    },
    changeReasonComment: {
      from: input.previous.changeReasonComment ?? "",
      to: input.next.changeReasonComment ?? ""
    }
  };
}
