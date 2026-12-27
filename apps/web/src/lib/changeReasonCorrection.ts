/** Исправление причины уже сохранённой правки. Правило совпадает с apps/api/src/lib/changeReasonCorrection.ts. */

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
  createdAt?: string | null;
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
  return text(status.to) === "CANCELLED" && text(status.from) !== "CANCELLED";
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

function createdAtMs(value: string | null | undefined): number {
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

export function historyCorrectionRootId(audit: ChangeReasonAuditLike): string {
  return correctionRootAuditId(audit.changes) ?? audit.id;
}

export function formatEffectiveChangeReason(value: EffectiveChangeReason | null): string {
  if (!value) return "";
  if (value.changeReasonNames.length && value.changeReasonComment) {
    return `${value.changeReasonNames.join(", ")}. ${value.changeReasonComment}`;
  }
  return value.changeReasonNames.join(", ") || value.changeReasonComment || value.reason || "";
}
