/** Причина изменения события. Правило совпадает с apps/api/src/lib/changeReason.ts. */

export const CANCELLED_EVENT_STATUS = "CANCELLED";

const DATE_FIELDS = new Set([
  "startAt",
  "endAt",
  "startAtLocal",
  "endAtLocal",
  "budgetStartAt",
  "budgetEndAt",
  "budgetStartAtLocal",
  "budgetEndAtLocal",
  "actualStartAt",
  "actualEndAt",
  "actualStartAtLocal",
  "actualEndAtLocal"
]);

const BOARD_FIELDS = new Set(["aircraftId", "virtualAircraft"]);

export type EventReasonDraft = {
  status?: unknown;
  aircraftId?: unknown;
  startAtLocal?: unknown;
  endAtLocal?: unknown;
  budgetStartAtLocal?: unknown;
  budgetEndAtLocal?: unknown;
  actualStartAtLocal?: unknown;
  actualEndAtLocal?: unknown;
  deadlineAtLocal?: unknown;
  hangarId?: unknown;
  placements?: unknown;
};

function clockMinute(value: unknown): number | null {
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

/** Факт совпадает с оперативным планом: обе пары дат есть и минуты на часах одинаковые. */
export function actualPeriodMatchesPlan(input: {
  startAtLocal?: unknown;
  endAtLocal?: unknown;
  actualStartAtLocal?: unknown;
  actualEndAtLocal?: unknown;
}): boolean {
  const start = clockMinute(input.startAtLocal);
  const end = clockMinute(input.endAtLocal);
  const actualStart = clockMinute(input.actualStartAtLocal);
  const actualEnd = clockMinute(input.actualEndAtLocal);
  return actualStart != null && actualEnd != null && actualStart === start && actualEnd === end;
}

export function eventDraftNeedsChangeReason(before: EventReasonDraft, after: EventReasonDraft): boolean {
  if (String(after.status ?? "") === CANCELLED_EVENT_STATUS && String(before.status ?? "") !== CANCELLED_EVENT_STATUS) {
    return true;
  }
  const fields: Array<keyof EventReasonDraft> = [
    "aircraftId",
    "startAtLocal",
    "endAtLocal",
    "budgetStartAtLocal",
    "budgetEndAtLocal",
    "actualStartAtLocal",
    "actualEndAtLocal"
  ];
  const factMatchesPlan = actualPeriodMatchesPlan(after);
  for (const field of fields) {
    if (String(before[field] ?? "") === String(after[field] ?? "")) continue;
    if ((field === "actualStartAtLocal" || field === "actualEndAtLocal") && factMatchesPlan) continue;
    return true;
  }
  return false;
}

type ReasonDiff = { field: string; from?: unknown; to?: unknown };

/** Причина по списку отличий карточки или строки таблицы. */
export function eventDiffNeedsChangeReason(diffs: Iterable<string | ReasonDiff>): boolean {
  for (const item of diffs) {
    const field = typeof item === "string" ? item : item.field;
    if (DATE_FIELDS.has(field) || BOARD_FIELDS.has(field)) return true;
    if (field === "status") {
      const to = typeof item === "string" ? "" : String(item.to ?? "");
      const from = typeof item === "string" ? "" : String(item.from ?? "");
      if (to === CANCELLED_EVENT_STATUS && from !== CANCELLED_EVENT_STATUS) return true;
    }
  }
  return false;
}

/** Перенос на диаграмме: даты или снятие другого события с места. Смена ангара причину не требует. */
export function moveNeedsChangeReason(input: {
  fromStart?: unknown;
  fromEnd?: unknown;
  toStart?: unknown;
  toEnd?: unknown;
  fromHangarId?: unknown;
  toHangarId?: unknown;
  displace?: boolean;
}): boolean {
  if (input.displace) return true;
  if (clockMinute(input.fromStart) !== clockMinute(input.toStart)) return true;
  if (clockMinute(input.fromEnd) !== clockMinute(input.toEnd)) return true;
  return false;
}

export const CHANGE_REASON_REQUIRED_MESSAGE = "Выберите причину изменения";

export function changeReasonRequest(ids: string[], comment: string): { changeReasonIds?: string[]; changeReason?: string } {
  const changeReasonIds = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  const changeReason = comment.trim();
  return {
    ...(changeReasonIds.length ? { changeReasonIds } : {}),
    ...(changeReason ? { changeReason } : {})
  };
}

/** Кнопка подтверждения недоступна, пока обязательный выбор из непустого справочника не сделан. */
export function changeReasonBlocksSave(input: {
  optional: boolean;
  loading: boolean;
  activeCount: number;
  selectedCount: number;
}): boolean {
  if (input.optional) return false;
  if (input.loading) return true;
  if (input.activeCount === 0) return false;
  return input.selectedCount === 0;
}

export function isChangeReasonError(message: string): boolean {
  return message.includes(CHANGE_REASON_REQUIRED_MESSAGE) || message.includes("Укажите причину изменения");
}
