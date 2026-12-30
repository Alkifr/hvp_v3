import { PRIMARY_TABLE_COLUMN_BY_KEY, PRIMARY_TABLE_COLUMNS } from "./primaryTable/columnCatalog.generated.js";

export const DIGEST_COLUMN_CATALOG = [
  { key: "kind", label: "Тип изменения", hint: "Добавлено, перенос или отменено" },
  { key: "operator", label: "Оператор", hint: "Колонка; блоки письма по-прежнему группируются по оператору" },
  { key: "aircraftType", label: "Тип ВС", hint: "Название типа, не код ICAO" },
  { key: "aircraftTypeCode", label: "Код типа ВС", hint: "ICAO" },
  { key: "aircraft", label: "Борт", hint: "Название — бортовой номер" },
  { key: "aircraftCode", label: "Код борта", hint: "Серийный номер" },
  { key: "title", label: "Работы", hint: "Название события" },
  { key: "detail", label: "Изменение", hint: "Что изменилось в периоде" },
  { key: "period", label: "Период", hint: "Даты события" },
  { key: "previous", label: "Ранее", hint: "Предыдущие даты" }
] as const;

export const DIGEST_EXTRA_COLUMNS = [
  { key: "level", label: "Уровень", hint: "Уровень планирования" },
  { key: "lineBase", label: "L/B", hint: "Контур ТО" },
  { key: "layoutId", label: "Вариант", hint: "Вариант расстановки" },
  { key: "allowOverlap", label: "Нахлёст", hint: "Разрешён ли нахлёст" },
  { key: "comment", label: "Комментарий", hint: "Комментарий события" }
] as const;

export type DigestColumnKey = string;

export const DIGEST_COLUMN_KEYS = DIGEST_COLUMN_CATALOG.map((c) => c.key) as [
  DigestColumnKey,
  ...DigestColumnKey[]
];

export const DEFAULT_DIGEST_COLUMNS: DigestColumnKey[] = [
  "kind",
  "aircraftType",
  "aircraft",
  "title",
  "detail",
  "previous"
];

const KEY_SET = new Set<string>([
  ...DIGEST_COLUMN_KEYS,
  ...DIGEST_EXTRA_COLUMNS.map((c) => c.key),
  "digest.kind",
  "digest.detail",
  "digest.previous",
  "digest.period"
]);
const LABEL_BY_KEY = new Map<string, string>([
  ...DIGEST_COLUMN_CATALOG.map((c) => [c.key, c.label] as const),
  ...DIGEST_EXTRA_COLUMNS.map((c) => [c.key, c.label] as const),
  ["digest.kind", "Тип изменения"],
  ["digest.detail", "Изменение"],
  ["digest.previous", "Ранее"],
  ["digest.period", "Период"]
]);

export const DIGEST_KIND_LABEL = {
  added: "Добавлено",
  cancelled: "Отменено",
  moved: "Перенос"
} as const;

const DIGEST_KEY_ALIAS: Record<string, string> = {
  "digest.kind": "kind",
  "digest.detail": "detail",
  "digest.previous": "previous",
  "digest.period": "period"
};

export function isDigestColumnKey(key: string): boolean {
  return KEY_SET.has(key) || PRIMARY_TABLE_COLUMN_BY_KEY.has(key);
}

export function canonicalDigestColumn(key: string): string {
  return DIGEST_KEY_ALIAS[key] ?? key;
}

export function digestLetterColumnCatalog() {
  return [
    ...DIGEST_COLUMN_CATALOG,
    ...DIGEST_EXTRA_COLUMNS,
    ...PRIMARY_TABLE_COLUMNS.map((column) => ({
      key: column.key,
      label: column.label,
      hint: column.path
    }))
  ];
}

export function parseDigestColumns(raw: unknown): DigestColumnKey[] {
  if (!Array.isArray(raw)) return [...DEFAULT_DIGEST_COLUMNS];
  const out: DigestColumnKey[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const key = String(item ?? "").trim();
    if (!isDigestColumnKey(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out.length ? out : [...DEFAULT_DIGEST_COLUMNS];
}

export function digestColumnLabel(key: string): string {
  return LABEL_BY_KEY.get(key) ?? PRIMARY_TABLE_COLUMN_BY_KEY.get(key)?.label ?? key;
}

/** Бортовой номер как название. Серийный номер — это код, его сюда не подставляем. */
export function aircraftDisplayName(opts: {
  tailNumber?: string | null;
  virtualLabel?: string | null;
  serialNumber?: string | null;
}): string {
  const tail = opts.tailNumber?.trim();
  if (tail) return tail;
  const label = opts.virtualLabel?.trim();
  if (label) return label;
  return opts.serialNumber?.trim() || "?";
}

export function aircraftDisplayCode(opts: { serialNumber?: string | null }): string {
  return opts.serialNumber?.trim() || "";
}

/** Название типа ВС. Код ICAO — отдельное поле. */
export function aircraftTypeDisplayName(type: { name?: string | null; icaoType?: string | null } | null | undefined): string {
  if (!type) return "";
  return (type.name?.trim() || type.icaoType?.trim() || "").trim();
}

export function aircraftTypeDisplayCode(type: { icaoType?: string | null } | null | undefined): string {
  return type?.icaoType?.trim() || "";
}

export type DigestRowCells = {
  kind: keyof typeof DIGEST_KIND_LABEL;
  operatorLabel: string;
  aircraftTypeName: string;
  aircraftTypeCode: string;
  aircraftName: string;
  aircraftCode: string;
  title: string;
  detail: string;
  period: string;
  previous: string;
  cells?: Record<string, string>;
};

export function digestCellText(row: DigestRowCells, key: string): string {
  const canon = canonicalDigestColumn(key);
  switch (canon) {
    case "kind":
      return DIGEST_KIND_LABEL[row.kind] ?? row.kind;
    case "operator":
      return row.operatorLabel;
    case "aircraftType":
      return row.aircraftTypeName;
    case "aircraftTypeCode":
      return row.aircraftTypeCode;
    case "aircraft":
      return row.aircraftName;
    case "aircraftCode":
      return row.aircraftCode;
    case "title":
      return row.title;
    case "detail":
      return row.detail;
    case "period":
      return row.period;
    case "previous":
      return row.previous;
    default:
      return row.cells?.[key] ?? row.cells?.[canon] ?? "";
  }
}
