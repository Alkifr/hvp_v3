import { UserMsg } from "./userErrors.js";

/** Причина изменения события. Правило совпадает с apps/web/src/lib/eventChangeReason.ts. */

export const CANCELLED_EVENT_STATUS = "CANCELLED";

const DATE_FIELDS = [
  "startAt",
  "endAt",
  "budgetStartAt",
  "budgetEndAt",
  "actualStartAt",
  "actualEndAt"
] as const;

/** Минута на часах. Секунды не считаются изменением даты. */
export function clockMinute(value: unknown): number | null {
  if (value == null || value === "") return null;
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? Math.floor(time / 60_000) : null;
  }
  const text = String(value).trim();
  if (!text) return null;
  const time = Date.parse(text);
  return Number.isFinite(time) ? Math.floor(time / 60_000) : null;
}

function provided(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key) && (record as Record<string, unknown>)[key] !== undefined;
}

function resulting(before: Record<string, unknown>, after: Record<string, unknown>, key: string): unknown {
  return provided(after, key) ? after[key] : before[key];
}

/** Факт совпадает с оперативным планом: обе пары дат есть и минуты на часах одинаковые. */
export function actualPeriodMatchesPlan(input: {
  startAt?: unknown;
  endAt?: unknown;
  actualStartAt?: unknown;
  actualEndAt?: unknown;
}): boolean {
  const start = clockMinute(input.startAt);
  const end = clockMinute(input.endAt);
  const actualStart = clockMinute(input.actualStartAt);
  const actualEnd = clockMinute(input.actualEndAt);
  return actualStart != null && actualEnd != null && actualStart === start && actualEnd === end;
}

/**
 * Причина нужна, если в запросе меняются даты слота или борт
 * либо событие переводится в «Отменено». DeadLine, ангар и этапы причину не требуют.
 * Фактический период, совпадающий с оперативным планом, причину не требует.
 * Статус кроме отмены, место, схема, цех и прочие технические поля — без причины.
 * Автозаполнение факта при завершении сюда не входит: смотрим запрошенные значения, не итог сверки статуса.
 */
export function requestedEventChangeNeedsReason(input: {
  before: object;
  after: object;
}): boolean {
  const before = input.before as Record<string, unknown>;
  const after = input.after as Record<string, unknown>;
  if (provided(after, "status") && after.status === CANCELLED_EVENT_STATUS && before.status !== CANCELLED_EVENT_STATUS) {
    return true;
  }
  if (provided(after, "aircraftId") && (after.aircraftId ?? null) !== (before.aircraftId ?? null)) return true;
  if (
    provided(after, "virtualAircraft") &&
    JSON.stringify(after.virtualAircraft ?? null) !== JSON.stringify(before.virtualAircraft ?? null)
  ) {
    return true;
  }
  const factMatchesPlan = actualPeriodMatchesPlan({
    startAt: resulting(before, after, "startAt"),
    endAt: resulting(before, after, "endAt"),
    actualStartAt: resulting(before, after, "actualStartAt"),
    actualEndAt: resulting(before, after, "actualEndAt")
  });
  for (const key of DATE_FIELDS) {
    if (!provided(after, key)) continue;
    if (clockMinute(before[key]) === clockMinute(after[key])) continue;
    if ((key === "actualStartAt" || key === "actualEndAt") && factMatchesPlan) continue;
    return true;
  }
  return false;
}

/** Перенос: причина при сдвиге дат или снятии другого события с места. Смена ангара причину не требует. */
export function scheduleMoveNeedsReason(input: {
  fromStart?: unknown;
  fromEnd?: unknown;
  toStart?: unknown;
  toEnd?: unknown;
  fromHangarId?: unknown;
  toHangarId?: unknown;
  clearsHangar?: boolean;
}): boolean {
  if (input.clearsHangar) return true;
  if (clockMinute(input.fromStart) !== clockMinute(input.toStart)) return true;
  if (clockMinute(input.fromEnd) !== clockMinute(input.toEnd)) return true;
  return false;
}

export type ChangeReasonRow = {
  id: string;
  name: string;
  isActive: boolean;
  sortOrder: number;
};

export type ResolvedChangeReason = {
  reason: string | null;
  changeReasonIds: string[];
  changeReasonNames: string[];
  changeReasonComment: string | null;
};

function httpError(message: string, statusCode: number): Error {
  const error = new Error(message) as Error & { statusCode: number };
  error.statusCode = statusCode;
  return error;
}

function composeChangeReason(names: string[], comment: string | null): string | null {
  if (names.length && comment) return `${names.join(", ")}. ${comment}`;
  return names.join(", ") || comment || null;
}

/** Выбор из справочника обязателен. Текст комментария можно не заполнять. Пустой справочник сохранение не блокирует. */
export function resolveChangeReasonSelection(
  rows: ChangeReasonRow[],
  input: { required: boolean; ids?: string[] | null; comment?: string | null }
): ResolvedChangeReason {
  const comment = String(input.comment ?? "").trim() || null;
  const requested = [...new Set((input.ids ?? []).map((id) => String(id).trim()).filter(Boolean))];
  const active = rows.filter((row) => row.isActive);
  if (requested.length === 0) {
    if (input.required && active.length > 0) throw httpError(UserMsg.CHANGE_REASON_REQUIRED, 400);
    return { reason: comment, changeReasonIds: [], changeReasonNames: [], changeReasonComment: comment };
  }
  const byId = new Map(active.map((row) => [row.id, row]));
  const picked = requested.map((id) => byId.get(id));
  if (picked.some((row) => !row)) throw httpError("Выберите причину из справочника", 400);
  const selected = picked.filter((row): row is ChangeReasonRow => Boolean(row));
  selected.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "ru"));
  const names = selected.map((row) => row.name);
  return {
    reason: composeChangeReason(names, comment),
    changeReasonIds: selected.map((row) => row.id),
    changeReasonNames: names,
    changeReasonComment: comment
  };
}

export async function resolveStoredChangeReason(
  findRows: () => Promise<ChangeReasonRow[]>,
  input: { required: boolean; ids?: string[] | null; comment?: string | null }
): Promise<ResolvedChangeReason> {
  const ids = input.ids ?? [];
  if (!input.required && ids.length === 0) {
    const comment = String(input.comment ?? "").trim() || null;
    return { reason: comment, changeReasonIds: [], changeReasonNames: [], changeReasonComment: comment };
  }
  return resolveChangeReasonSelection(await findRows(), input);
}

export function changeReasonAuditFields(stored: ResolvedChangeReason) {
  return {
    reason: stored.reason,
    changeReasonIds: stored.changeReasonIds,
    changeReasonNames: stored.changeReasonNames,
    changeReasonComment: stored.changeReasonComment
  };
}
