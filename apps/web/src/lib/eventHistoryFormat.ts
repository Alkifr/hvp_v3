import dayjs from "dayjs";

import { formatMskDate } from "./localDate";
import { STATUS_LABEL } from "./eventStatusCatalog";
import { LINE_BASE_LABEL } from "./lineBase";

export { STATUS_LABEL };

const LEGACY_STATUS_LABEL: Record<string, string> = {
  DRAFT: "Черновик",
  PROPOSED: "Предложено",
  APPROVED: "Согласовано"
};

export const LEVEL_LABEL: Record<string, string> = {
  STRATEGIC: "Стратегический",
  OPERATIONAL: "Оперативный"
};

export const ACTIVITY_ACTION_LABEL: Record<string, string> = {
  CREATE: "Событие создано",
  UPDATE: "Данные события изменены",
  RESERVE: "Место назначено",
  UNRESERVE: "Резерв места снят",
  SANDBOX_CREATE: "Песочница создана",
  SANDBOX_DELETE: "Песочница удалена",
  CLEANUP: "Выполнена очистка"
};

export const FIELD_LABEL: Record<string, string> = {
  title: "Название",
  level: "Уровень",
  status: "Статус",
  planningKind: "Вид планирования",
  aircraftId: "Борт",
  operatorId: "Оператор",
  label: "Обозначение борта",
  eventTypeId: "Тип события",
  normalizedFormDetail: "Нормализованная форма (подробно)",
  startAt: "Начало",
  endAt: "Окончание",
  startAtLocal: "Начало",
  endAtLocal: "Окончание",
  budgetStartAt: "Бюджетное начало",
  budgetEndAt: "Бюджетное окончание",
  budgetStartAtLocal: "Бюджетное начало",
  budgetEndAtLocal: "Бюджетное окончание",
  actualStartAt: "Фактическое начало",
  actualEndAt: "Фактическое окончание",
  actualStartAtLocal: "Фактическое начало",
  actualEndAtLocal: "Фактическое окончание",
  notes: "Примечание",
  comment: "Комментарий",
  towRegistryPosition: "Информация для буксировки ВС",
  towRegistryNotes: "Примечание реестра",
  towRegistryStartReason: "Причина изменения времени начала буксировки",
  hangarId: "Ангар",
  layoutId: "Вариант размещения",
  standId: "Место",
  placementLabel: "Этап размещения",
  workshopId: "Цех",
  lineBase: "L/B",
  deadlineAt: "DeadLine",
  deadlineAtLocal: "DeadLine",
  allowOverlap: "Разрешить нахлёст",
  multiPlacement: "Несколько размещений",
  virtualAircraft: "Виртуальный борт",
  placements: "Этапы размещения",
  reservation: "Резерв места",
  origin: "Источник этапа",
  placed: "Результат размещения",
  draft: "Черновик",
  scheduleMode: "Режим расписания",
  spacingHours: "Интервал между событиями, ч",
  cadenceHours: "Шаг запуска, ч",
  placementMode: "Режим размещения",
  strictHangars: "Только выбранные ангары",
  towBeforeMinutes: "Буксировка до события, мин",
  towAfterMinutes: "Буксировка после события, мин",
  towBlocksStand: "Буксировка занимает место",
  warnings: "Предупреждения",
  Operator: "Оператор",
  Aircraft: "Борт",
  AircraftType: "Тип ВС",
  Event_Title: "Название события",
  Event_name: "Тип события",
  Hangar: "Ангар",
  HangarStand: "Место",
  Status: "Статус",
  Reason: "Причина",
  Comment: "Комментарий",
  changeReasonNames: "Причина",
  changeReasonComment: "Комментарий",
  LineBase: "L/B",
  Workshop: "Цех",
  towStartAt: "Начало буксировки",
  towEndAt: "Окончание буксировки",
  fromLabel: "Откуда (с МС)",
  toLabel: "Куда (на МС)",
  positionComment: "Позиция",
  startChangeReason: "Причина изменения времени начала буксировки",
  sandbox: "Песочница",
  sandboxId: "Песочница",
  sandboxName: "Название песочницы",
  name: "Название",
  copyFrom: "Источник копирования",
  copied: "Скопировано",
  mergeFrom: "Объединены песочницы",
  totals: "Итого скопировано",
  events: "События",
  reservations: "Резервы мест",
  tows: "Буксировки",
  skippedDuplicates: "Пропущено дубликатов",
  eventCount: "Количество событий",
  updated: "Обработано событий",
  filters: "Условия отбора",
  from: "Период с",
  to: "Период по",
  cleanup: "Массовая очистка",
  mode: "Режим",
  batchSize: "Событий в группе",
  score: "Оценка размещения",
  scoreDetails: "Расчёт оценки",
  priorityRuleIds: "Применённые правила приоритета",
  sourceEventId: "Исходное событие",
  sourceSandboxId: "Исходная песочница",
  originEventId: "Корневое событие",
  laborMetrics: "Трудоёмкость"
};

const LABOR_HISTORY_BLOCK: Record<string, string> = {
  LABOR_BUDGET: "Бюджет / routine",
  ADD_BUDGET: "Бюджет / ADD",
  NRC_BUDGET: "Бюджет / NRC",
  WP_PLAN_MPS: "MPS / routine",
  ADD_PLAN: "MPS / ADD",
  NRC_PLAN: "MPS / NRC",
  WP_ACTUAL: "Факт / routine",
  ADD_ACTUAL: "Факт / ADD",
  NRC_ACTUAL: "Факт / NRC"
};

export type HistoryRefMaps = {
  hangars: Map<string, string>;
  layouts: Map<string, string>;
  stands: Map<string, string>;
  aircraft: Map<string, string>;
  aircraftTypes: Map<string, string>;
  operators?: Map<string, string>;
  eventTypes: Map<string, string>;
  workshops?: Map<string, string>;
  statuses?: Map<string, string>;
};

export type DiffEntry = {
  field: string;
  rawKey?: string;
  from?: unknown;
  to?: unknown;
  note?: string;
  /** Первое появление значения: импорт или создание карточки. */
  initial?: boolean;
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function looksLikeIsoDate(v: unknown): boolean {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v);
}

function isUuidLike(v: unknown): boolean {
  return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

export function formatHistoryValue(v: unknown): string {
  if (v == null || v === "") return "—";
  if (looksLikeIsoDate(v)) {
    const d = dayjs(v as string);
    if (d.isValid()) return d.format("DD.MM.YYYY HH:mm");
  }
  if (typeof v === "string") {
    if (v === "PLANNED") return "Плановое";
    if (v === "UNPLANNED") return "Внеплановое";
    if (STATUS_LABEL[v] || LEGACY_STATUS_LABEL[v]) return STATUS_LABEL[v] ?? LEGACY_STATUS_LABEL[v]!;
    if (LEVEL_LABEL[v]) return LEVEL_LABEL[v];
    if (LINE_BASE_LABEL[v as keyof typeof LINE_BASE_LABEL]) return LINE_BASE_LABEL[v as keyof typeof LINE_BASE_LABEL];
    if (isUuidLike(v)) return v.slice(0, 8) + "…";
    return v.length > 80 ? v.slice(0, 77) + "…" : v;
  }
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) {
    if (v.length === 0) return "—";
    return `[${v.length}]`;
  }
  if (isPlainObject(v)) return "{…}";
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function labelFor(key: string): string {
  return FIELD_LABEL[key] ?? key;
}

function pluralStages(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return "этап";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "этапа";
  return "этапов";
}

function formatPeriod(startAt: unknown, endAt: unknown): string {
  if (!startAt && !endAt) return "";
  const start = formatHistoryValue(startAt);
  const end = formatHistoryValue(endAt);
  return startAt && endAt ? `${start} — ${end}` : startAt ? `с ${start}` : `до ${end}`;
}

function resolveRef(rawKey: string, value: unknown, maps?: HistoryRefMaps): string {
  if (typeof value !== "string" || !maps) return formatHistoryValue(value);
  switch (rawKey) {
    case "aircraftId":
      return maps.aircraft.get(value) ?? formatHistoryValue(value);
    case "eventTypeId":
      return maps.eventTypes.get(value) ?? formatHistoryValue(value);
    case "hangarId":
      return maps.hangars.get(value) ?? formatHistoryValue(value);
    case "layoutId":
      return maps.layouts.get(value) ?? formatHistoryValue(value);
    case "standId":
      return maps.stands.get(value) ?? formatHistoryValue(value);
    case "workshopId":
      return maps.workshops?.get(value) ?? formatHistoryValue(value);
    case "typeId":
    case "aircraftTypeId":
      return maps.aircraftTypes.get(value) ?? formatHistoryValue(value);
    case "operatorId":
      return maps.operators?.get(value) ?? formatHistoryValue(value);
    default:
      return formatHistoryValue(value);
  }
}

function formatPlacement(placement: unknown, index: number, maps?: HistoryRefMaps): string {
  if (!isPlainObject(placement)) return formatHistoryValue(placement);
  const period = formatPeriod(placement.startAt ?? placement.startAtLocal, placement.endAt ?? placement.endAtLocal);
  const origin = placement.origin === "AUTO_GAP";
  const layout = placement.layoutId ? resolveRef("layoutId", placement.layoutId, maps) : "";
  const hangar = placement.hangarId ? resolveRef("hangarId", placement.hangarId, maps) : "";
  const stand = placement.standId ? resolveRef("standId", placement.standId, maps) : "";
  const location = origin
    ? "Без ангара (создано автоматически)"
    : layout
      ? `${layout}${stand ? `, место ${stand}` : ", без места"}`
      : hangar
        ? `${hangar}${stand ? `, место ${stand}` : ", без места"}`
        : "Без ангара";
  const budget = formatPeriod(placement.budgetStartAt, placement.budgetEndAt);
  const actual = formatPeriod(placement.actualStartAt, placement.actualEndAt);
  const extras = [budget ? `бюджет ${budget}` : "", actual ? `факт ${actual}` : ""].filter(Boolean);
  return `${index + 1}. ${period ? `${period} · ` : ""}${location}${extras.length ? ` · ${extras.join(" · ")}` : ""}`;
}

function formatPlacements(value: unknown, maps?: HistoryRefMaps): string {
  if (!Array.isArray(value) || value.length === 0) return "Этапов нет";
  return `${value.length} ${pluralStages(value.length)}: ${value.map((placement, index) => formatPlacement(placement, index, maps)).join("; ")}`;
}

function formatLaborMetrics(value: unknown): string {
  if (!Array.isArray(value) || value.length === 0) return "—";
  const groups = new Map<string, string[]>();
  for (const item of value) {
    if (!isPlainObject(item)) continue;
    const block = String(item.block ?? "");
    const department = String(item.department ?? "");
    if (!block && !department) continue;
    const label = LABOR_HISTORY_BLOCK[block] ?? (block || "Трудоёмкость");
    const dept = department === "CAB_REP" ? "CabRep" : department;
    const hours = item.manHours == null || item.manHours === "" ? "—" : String(item.manHours);
    const cells = groups.get(label) ?? [];
    cells.push(dept ? `${dept} ${hours}` : hours);
    groups.set(label, cells);
  }
  if (groups.size === 0) return "—";
  return [...groups.entries()].map(([label, cells]) => `${label}: ${cells.join(", ")}`).join("; ");
}

function isLaborMetricList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.some(
      (item) => isPlainObject(item) && typeof item.block === "string" && typeof item.department === "string"
    )
  );
}

function formatReservation(value: unknown, maps?: HistoryRefMaps): string {
  if (!isPlainObject(value)) return value == null ? "Резерв отсутствует" : formatHistoryValue(value);
  const layout = value.layoutId ? resolveRef("layoutId", value.layoutId, maps) : "";
  const stand = value.standId ? resolveRef("standId", value.standId, maps) : "";
  const period = formatPeriod(value.startAt, value.endAt);
  return [layout, stand ? `место ${stand}` : "", period].filter(Boolean).join(" · ") || "Резерв отсутствует";
}

function comparableHistoryValue(value: unknown): unknown {
  if (looksLikeIsoDate(value)) {
    const timestamp = new Date(value as string).getTime();
    // В карточке время до минуты: 23:59:43 и 23:59:00 — одна и та же запись.
    return Number.isFinite(timestamp) ? Math.floor(timestamp / 60_000) : value;
  }
  if (Array.isArray(value)) return value.map(comparableHistoryValue);
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, comparableHistoryValue(value[key])])
    );
  }
  return value;
}

function historyValuesEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(comparableHistoryValue(left)) === JSON.stringify(comparableHistoryValue(right));
}

function diffSnapshots(from: Record<string, unknown>, to: Record<string, unknown>, prefix = ""): DiffEntry[] {
  const out: DiffEntry[] = [];
  const keys = new Set<string>([...Object.keys(from ?? {}), ...Object.keys(to ?? {})]);
  for (const k of keys) {
    const fv = from?.[k];
    const tv = to?.[k];
    if (isPlainObject(fv) || isPlainObject(tv)) {
      const nestedFrom = isPlainObject(fv) ? fv : {};
      const nestedTo = isPlainObject(tv) ? tv : {};
      out.push(...diffSnapshots(nestedFrom, nestedTo, prefix ? `${prefix} › ${labelFor(k)}` : labelFor(k)));
      continue;
    }
    if (historyValuesEqual(fv, tv)) continue;
    out.push({
      field: prefix ? `${prefix} › ${labelFor(k)}` : labelFor(k),
      rawKey: k,
      from: fv,
      to: tv
    });
  }
  return out;
}

function towIntervalNote(value: Record<string, unknown>, empty = "Период не указан"): string {
  const period = formatPeriod(value.startAt, value.endAt);
  const route = [value.fromLabel, value.toLabel]
    .filter((part) => part != null && String(part).trim() !== "")
    .join(" → ");
  return [period, route].filter(Boolean).join(" · ") || empty;
}

function pushTowField(out: DiffEntry[], key: string, value: unknown) {
  if (value == null || value === "") return;
  if (isPlainObject(value) && ("from" in value || "to" in value)) {
    if (historyValuesEqual(value.from, value.to)) return;
    out.push({ field: labelFor(key), rawKey: key, from: value.from, to: value.to });
    return;
  }
  out.push({ field: labelFor(key), rawKey: key, to: value });
}

export function extractDiffEntries(changes: unknown): DiffEntry[] {
  if (!changes || typeof changes !== "object") return [];
  const out: DiffEntry[] = [];
  const ch = changes as Record<string, unknown>;
  const topFrom = isPlainObject(ch.from) ? (ch.from as Record<string, unknown>) : null;
  const topTo = isPlainObject(ch.to) ? (ch.to as Record<string, unknown>) : null;

  if (topFrom && topTo) {
    out.push(...diffSnapshots(topFrom, topTo));
  }

  for (const [k, v] of Object.entries(ch)) {
    if (k === "from" || k === "to" || k === "kind" || k === "rootAuditId" || k === "targetAuditId") continue;
    if (isPlainObject(v) && "from" in v && "to" in v) {
      const vv = v as { from?: unknown; to?: unknown };
      if (historyValuesEqual(vv.from, vv.to)) continue;
      if (isPlainObject(vv.from) || isPlainObject(vv.to)) {
        out.push(
          ...diffSnapshots(
            (isPlainObject(vv.from) ? vv.from : {}) as Record<string, unknown>,
            (isPlainObject(vv.to) ? vv.to : {}) as Record<string, unknown>,
            labelFor(k)
          )
        );
      } else {
        out.push({ field: labelFor(k), rawKey: k, from: vv.from, to: vv.to });
      }
      continue;
    }
    if (k === "created" && isPlainObject(v)) {
      for (const [ck, cv] of Object.entries(v)) {
        if (cv == null || cv === "") continue;
        out.push({ field: labelFor(ck), rawKey: ck, to: cv, initial: true });
      }
      continue;
    }
    if (k === "tow" && isPlainObject(v)) {
      const added = (v as { add?: unknown }).add;
      const addedRows = Array.isArray(added) ? added : isPlainObject(added) ? [added] : [];
      for (const row of addedRows) {
        if (!isPlainObject(row)) continue;
        out.push({
          field: "Интервал буксировки добавлен",
          note: towIntervalNote(row)
        });
      }
      const deleted = (v as { delete?: unknown }).delete;
      if (isPlainObject(deleted)) {
        out.push({ field: "Интервал буксировки удалён", note: towIntervalNote(deleted, "Удалён из события") });
      } else if (deleted) {
        out.push({ field: "Интервал буксировки удалён", note: "Удалён из события" });
      }
      const startAt = (v as { startAt?: { from?: unknown; to?: unknown } }).startAt;
      if (startAt && typeof startAt === "object") {
        out.push({ field: "Начало буксировки", from: startAt.from, to: startAt.to });
      }
      const endAt = (v as { endAt?: { from?: unknown; to?: unknown } }).endAt;
      if (endAt && typeof endAt === "object") {
        out.push({ field: "Окончание буксировки", from: endAt.from, to: endAt.to });
      }
      for (const key of ["fromLabel", "toLabel", "placementLabel", "notes", "positionComment", "startChangeReason"] as const) {
        pushTowField(out, key, (v as Record<string, unknown>)[key]);
      }
      continue;
    }
    if (k === "imported" && isPlainObject(v)) {
      for (const [ik, iv] of Object.entries(v)) {
        if (iv == null || iv === "") continue;
        if (ik === "laborMetrics" && Array.isArray(iv)) {
          const filled = iv.filter(
            (item) => isPlainObject(item) && Number(item.manHours) > 0 && Number.isFinite(Number(item.manHours))
          );
          if (filled.length === 0) continue;
          out.push({ field: labelFor(ik), rawKey: ik, to: filled, initial: true });
          continue;
        }
        out.push({ field: labelFor(ik), rawKey: ik, to: iv, initial: true });
      }
      continue;
    }
    if (k === "dnd" && isPlainObject(v)) {
      const parts: string[] = [];
      const mode = (v as { mode?: unknown }).mode;
      if (mode === "hangar-auto-placement") parts.push("автоматически подобраны схема и место");
      if (mode === "hangar-auto-placement-batch") parts.push("автоматически размещено в составе группы");
      if ("bumpOnConflict" in v && (v as { bumpOnConflict?: unknown }).bumpOnConflict) {
        parts.push("разрешено вытеснение при конфликте");
      }
      const bumped = (v as { bumpedEventIds?: unknown }).bumpedEventIds;
      if (Array.isArray(bumped) && bumped.length > 0) parts.push(`освобождено конфликтующих событий: ${bumped.length}`);
      if ((v as { bumpedByEventId?: unknown }).bumpedByEventId) {
        parts.push("событие вытеснено другим событием, ангар и место сняты");
      }
      const statusTo = (v as { statusTo?: unknown }).statusTo;
      if (statusTo) parts.push(`новый статус: ${formatHistoryValue(statusTo)}`);
      if (parts.length > 0) out.push({ field: "Перемещение на диаграмме", note: parts.join("; ") });
      continue;
    }
    if (k === "massPlan" && isPlainObject(v)) {
      const placed = (v as { placed?: unknown }).placed;
      out.push({
        field: "Результат массового планирования",
        note: placed ? "Событие создано и размещено" : "Создан черновик без назначенного места"
      });
      for (const key of [
        "hangarId",
        "layoutId",
        "standId",
        "scheduleMode",
        "spacingHours",
        "cadenceHours",
        "placementMode",
        "strictHangars",
        "towBeforeMinutes",
        "towAfterMinutes",
        "towBlocksStand",
        "budgetStartAt",
        "budgetEndAt",
        "actualStartAt",
        "actualEndAt",
        "score",
        "scoreDetails",
        "warnings"
      ]) {
        const value = v[key];
        if (value == null || value === "" || (Array.isArray(value) && value.length === 0)) continue;
        out.push({ field: labelFor(key), rawKey: key, to: value });
      }
      continue;
    }
    if (k === "copiedFrom" && isPlainObject(v)) {
      out.push({
        field: "Источник события",
        note: v.sourceSandboxId ? "Скопировано из другой песочницы" : "Скопировано из рабочего контура"
      });
      continue;
    }
    if (k === "promotedFrom" && isPlainObject(v)) {
      out.push({ field: "Источник события", note: "Перенесено из песочницы в рабочий контур" });
      continue;
    }
    if (k === "cleanup" && isPlainObject(v)) {
      out.push({ field: "Массовая очистка", note: "Событие логически удалено при очистке контура" });
      continue;
    }
    if (k === "sandbox" && isPlainObject(v)) {
      out.push({ field: "Песочница", note: v.name ? `«${String(v.name)}»` : "Операция с песочницей" });
      continue;
    }
    if (k === "mergeFrom" && Array.isArray(v)) {
      out.push({ field: "Слияние песочниц", note: `Объединено источников: ${v.length}` });
      continue;
    }
    if (k === "copyFrom") {
      const note =
        v === "empty"
          ? "Создана пустая песочница"
          : isPlainObject(v)
            ? `Скопирован план за период ${formatPeriod(v.from, v.to)}`
            : "Скопирован текущий план";
      out.push({ field: "Источник данных", note });
      continue;
    }
    if (!isPlainObject(v) && !Array.isArray(v)) {
      out.push({ field: labelFor(k), rawKey: k, note: formatHistoryValue(v) });
    } else if (Array.isArray(v)) {
      out.push({ field: labelFor(k), rawKey: k, to: v });
    } else if (isPlainObject(v)) {
      for (const [nk, nv] of Object.entries(v)) {
        if (nv == null || nv === "") continue;
        out.push({ field: `${labelFor(k)} › ${labelFor(nk)}`, rawKey: nk, to: nv });
      }
    }
  }

  return out;
}

export function resolveHistoryValue(rawKey: string | undefined, v: unknown, maps?: HistoryRefMaps): string {
  if (v == null || v === "") return "—";

  if (rawKey === "placements") return formatPlacements(v, maps);
  if (rawKey === "reservation") return formatReservation(v, maps);
  if (rawKey === "laborMetrics" || isLaborMetricList(v)) return formatLaborMetrics(v);
  if (rawKey === "changeReasonNames" && Array.isArray(v)) {
    const names = v.map((item) => String(item ?? "").trim()).filter(Boolean);
    return names.length ? names.join(", ") : "—";
  }
  if (Array.isArray(v)) {
    if (v.length === 0) return "—";
    return v.map((item) => (isPlainObject(item) ? formatReservation(item, maps) : formatHistoryValue(item))).join("; ");
  }
  if (isPlainObject(v)) {
    return Object.entries(v)
      .filter(([, value]) => value != null && value !== "")
      .map(([key, value]) => `${labelFor(key)}: ${resolveHistoryValue(key, value, maps)}`)
      .join("; ");
  }

  if (typeof v === "boolean") {
    return v ? "да" : "нет";
  }

  if (typeof v === "string") {
    if (rawKey === "deadlineAt" || rawKey === "deadlineAtLocal") {
      if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
        const [year, month, day] = v.split("-");
        return `${day}.${month}.${year}`;
      }
      return formatMskDate(v) || "—";
    }
    if (rawKey && /AtLocal$/.test(rawKey) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) {
      const d = dayjs(v);
      if (d.isValid()) return d.format("DD.MM.YYYY HH:mm");
    }
    if (rawKey === "status") return maps?.statuses?.get(v) ?? STATUS_LABEL[v] ?? LEGACY_STATUS_LABEL[v] ?? formatHistoryValue(v);
    if (rawKey === "level") return LEVEL_LABEL[v] ?? formatHistoryValue(v);
    if (rawKey === "lineBase") return LINE_BASE_LABEL[v as keyof typeof LINE_BASE_LABEL] ?? formatHistoryValue(v);
    if (rawKey === "planningKind") {
      return v === "PLANNED" ? "Плановое" : v === "UNPLANNED" ? "Внеплановое" : formatHistoryValue(v);
    }
    if (rawKey === "origin") return v === "AUTO_GAP" ? "Создан системой для заполнения разрыва" : "Добавлен пользователем";
    if (rawKey === "placementMode") {
      return v === "auto"
        ? "Автоматический подбор"
        : v === "preferredHangars"
          ? "По выбранным ангарам"
          : v === "draftOnConflict"
            ? "Черновик при конфликте"
            : v;
    }
    if (rawKey === "scheduleMode") {
      return v === "compact"
        ? "Компактно"
        : v === "sequential"
          ? "Последовательно"
          : v === "fixedCadence"
            ? "С фиксированным шагом"
            : formatHistoryValue(v);
    }
    if (rawKey) return resolveRef(rawKey, v, maps);
  }

  return formatHistoryValue(v);
}

export type HistoryTableRow = {
  field: string;
  previous: string;
  current: string;
};

/** Одна строка журнала: реквизит, предыдущая версия и текущая. У первичной записи предыдущая версия пустая. */
export function historyTableRows(entry: DiffEntry, maps?: HistoryRefMaps): HistoryTableRow[] {
  const hasFrom = "from" in entry;
  const hasTo = "to" in entry;
  if (!hasFrom && !hasTo) {
    return [{ field: entry.field, previous: "", current: entry.note?.trim() || "" }];
  }
  return [
    {
      field: entry.field,
      previous: hasFrom ? resolveHistoryValue(entry.rawKey, entry.from, maps) : "",
      current: hasTo ? resolveHistoryValue(entry.rawKey, entry.to, maps) : ""
    }
  ];
}

export function historyCommentRow(reason: string): HistoryTableRow {
  return { field: "Комментарий", previous: "", current: reason.trim() };
}

export function historyReasonRows(entry: {
  reason?: string | null;
  changeReasonNames?: string[] | null;
  changeReasonComment?: string | null;
}): HistoryTableRow[] {
  const names = (entry.changeReasonNames ?? []).map((name) => name.trim()).filter(Boolean);
  const comment = String(entry.changeReasonComment ?? "").trim();
  if (names.length || comment) {
    const rows: HistoryTableRow[] = [];
    if (names.length) rows.push({ field: "Причина", previous: "", current: names.join(", ") });
    if (comment) rows.push(historyCommentRow(comment));
    return rows;
  }
  const legacy = String(entry.reason ?? "").trim();
  return legacy ? [historyCommentRow(legacy)] : [];
}

export function formatHistoryActor(actor: string | null | undefined): string {
  const a = String(actor ?? "").trim();
  if (!a || a === "system" || a === "browser") return a === "system" ? "Система" : a || "—";
  return a;
}

export function formatActionLabel(action: string, changes?: unknown): string {
  if (action === "CREATE" && isPlainObject(changes)) {
    if (isPlainObject(changes.imported)) return "Событие импортировано";
    if (isPlainObject(changes.massPlan)) return "Событие создано массовым планированием";
  }
  if (action === "UPDATE" && isPlainObject(changes)) {
    if (changes.kind === "changeReasonCorrection") return "Исправлена причина изменения";
    if (changes.kind === "personnelAvailability") return "Изменён доступный ресурс";
    if (isPlainObject(changes.tow)) {
      if ((changes.tow as { add?: unknown }).add) return "Добавлена буксировка";
      if ((changes.tow as { delete?: unknown }).delete) return "Удалена буксировка";
      return "Изменена буксировка";
    }
    if (isPlainObject(changes.dnd)) {
      return (changes.dnd as { bumpedByEventId?: unknown }).bumpedByEventId
        ? "Событие вытеснено с места"
        : "Событие перемещено";
    }
    const keys = extractDiffEntries(changes)
      .map((entry) => entry.rawKey)
      .filter((key): key is string => Boolean(key));
    if (keys.length > 0 && keys.every((key) => key === "laborMetrics")) return "Изменена трудоёмкость";
    if (keys.length === 1 && keys[0] === "allowOverlap") return "Изменено пересечение";
    if (keys.includes("placements")) return "Изменены этапы размещения";
    if (keys.length === 1 && keys[0] === "status") return "Изменён статус события";
    if (keys.length === 1 && keys[0] === "title") return "Изменено название события";
    if (keys.some((key) => ["startAt", "endAt", "budgetStartAt", "budgetEndAt", "actualStartAt", "actualEndAt"].includes(key))) {
      return "Изменены сроки события";
    }
  }
  return ACTIVITY_ACTION_LABEL[action] ?? action;
}
