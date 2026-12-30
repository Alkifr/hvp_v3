import type { PrismaClient } from "@prisma/client";
import { EventAuditAction } from "@prisma/client";
import dayjs from "dayjs";

import { EventStatus } from "./eventStatusCatalog.js";
import { isChangeReasonCorrection } from "./changeReasonCorrection.js";

import {
  aircraftDisplayCode,
  aircraftDisplayName,
  aircraftTypeDisplayCode,
  aircraftTypeDisplayName,
  digestCellText,
  digestColumnLabel,
  parseDigestColumns,
  type DigestColumnKey
} from "./mailDigestColumns.js";
import { PRIMARY_TABLE_COLUMN_BY_KEY } from "./primaryTable/columnCatalog.generated.js";
import { formatPrimaryDateDisplay, isTemporalPrimaryType } from "./primaryTable/dateFormat.js";
import { EVENT_INCLUDE } from "./primaryTable/queryService.js";
import { toPrimaryTableRow } from "./primaryTable/rowMapper.js";

const OPERATOR_LABEL: Record<string, string> = {
  AFL: "АФЛ",
  AKR: "АКР"
};

const AUTO_STATUS_TARGETS = new Set<string>([EventStatus.IN_PROGRESS, EventStatus.DONE]);

/** Цвета для HTML (Outlook-friendly inline). */
const KIND_STYLE = {
  added: { label: "Добавлено", bg: "#dcfce7", fg: "#166534", border: "#86efac" },
  cancelled: { label: "Отменено", bg: "#fee2e2", fg: "#991b1b", border: "#fca5a5" },
  moved: { label: "Перенос", bg: "#fef9c3", fg: "#854d0e", border: "#fde047" }
} as const;

export type DigestKind = keyof typeof KIND_STYLE;

export const DIGEST_ORIGINS = ["manual", "import", "mass", "system", "sandbox"] as const;
export type DigestOrigin = (typeof DIGEST_ORIGINS)[number];

/** По умолчанию системные переводы статусов в письмо не входят. */
export const DEFAULT_DIGEST_ORIGINS: DigestOrigin[] = ["manual", "import", "mass", "sandbox"];

export const DIGEST_ORIGIN_LABEL: Record<DigestOrigin, string> = {
  manual: "Ручные",
  import: "Импорт",
  mass: "Массовое",
  system: "Система",
  sandbox: "Песочница"
};

export type ChangeDigestStats = {
  operators: number;
  prolonged: number;
  cancelled: number;
  added: number;
  otherChanges: number;
  audits: number;
};

export type DigestRow = {
  eventId: string;
  kind: DigestKind;
  operatorCode: string;
  operatorLabel: string;
  aircraftTypeName: string;
  aircraftTypeCode: string;
  aircraftName: string;
  aircraftCode: string;
  title: string;
  detail: string;
  period: string;
  previous: string;
  actors: string[];
  changedAt: string;
  prolonged: boolean;
  origin: DigestOrigin;
  cells?: Record<string, string>;
};

export type ChangeDigestResult = {
  text: string;
  html: string;
  rows: DigestRow[];
  stats: ChangeDigestStats;
  actors: string[];
};

export type ChangeDigestBuildParams = {
  from: Date;
  to: Date;
  columns?: unknown;
  /** undefined — все события периода; массив (в т.ч. пустой) — только эти id в письме */
  eventIds?: string[];
  /** undefined — все авторы; иначе события, которые правил хотя бы один из списка */
  actors?: string[];
  /** undefined — ручные, импорт, массовое и песочница; система по умолчанию выключена */
  origins?: DigestOrigin[];
};

type DiffValue = { from?: unknown; to?: unknown };

type EventCtx = {
  eventId: string;
  title: string;
  startAt: Date;
  endAt: Date;
  operatorCode: string;
  operatorLabel: string;
  aircraftName: string;
  aircraftCode: string;
  aircraftTypeName: string;
  aircraftTypeCode: string;
};

type FieldCollapse = {
  from: unknown;
  to: unknown;
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function parseDate(v: unknown): Date | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v;
  if (typeof v === "string" && v.trim()) {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return null;
}

function formatShortDate(d: Date): string {
  return dayjs(d).format("DD.MM.YY");
}

function formatRange(start: Date, end: Date): string {
  const s = dayjs(start);
  const e = dayjs(end);
  if (s.isSame(e, "month") && s.isSame(e, "year")) {
    return `${s.format("DD")}-${e.format("DD.MM.YY")}`;
  }
  return `${s.format("DD.MM")}-${e.format("DD.MM.YY")}`;
}

function operatorDisplay(code: string): string {
  return OPERATOR_LABEL[code] ?? code;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isSystemStatusOnlyUpdate(actor: string, changes: unknown): boolean {
  if (actor !== "system") return false;
  if (!isPlainObject(changes)) return false;
  const keys = Object.keys(changes);
  if (keys.length === 0) return true;
  if (keys.length === 1 && keys[0] === "status") {
    const to = String((changes.status as DiffValue)?.to ?? "");
    return AUTO_STATUS_TARGETS.has(to);
  }
  return keys.every((k) => k === "status") && AUTO_STATUS_TARGETS.has(String((changes.status as DiffValue)?.to ?? ""));
}

export function normalizeDigestOrigins(raw: unknown): DigestOrigin[] | undefined {
  if (raw == null) return undefined;
  if (!Array.isArray(raw)) return undefined;
  const out: DigestOrigin[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const value = String(item ?? "").trim();
    if (!DIGEST_ORIGINS.includes(value as DigestOrigin) || seen.has(value)) continue;
    seen.add(value);
    out.push(value as DigestOrigin);
  }
  return out;
}

export function classifyDigestOrigin(audit: {
  actor?: string | null;
  reason?: string | null;
  changes?: unknown;
}): DigestOrigin {
  const actor = String(audit.actor ?? "").trim().toLowerCase();
  const reason = String(audit.reason ?? "").trim();
  const changes = audit.changes;
  if (actor === "system" || reason === "Автостатус") return "system";
  if (isPlainObject(changes)) {
    if ("imported" in changes) return "import";
    if ("massPlan" in changes || "massAdjust" in changes) return "mass";
    if ("promotedFrom" in changes) return "sandbox";
  }
  if (reason === "Импорт из Excel" || reason === "Импорт из песочницы") return "import";
  if (reason.startsWith("Массовое планирование")) return "mass";
  if (
    reason === "Перенос из песочницы" ||
    reason === "Копия плана" ||
    reason === "Создание песочницы слиянием"
  ) {
    return "sandbox";
  }
  return "manual";
}

export function auditMatchesDigestOrigins(
  audit: { actor?: string | null; reason?: string | null; changes?: unknown },
  origins?: DigestOrigin[]
): boolean {
  const selected = origins ?? DEFAULT_DIGEST_ORIGINS;
  return selected.includes(classifyDigestOrigin(audit));
}

function collapseFieldDiffs(audits: Array<{ changes: unknown }>): Map<string, FieldCollapse> {
  const map = new Map<string, FieldCollapse>();
  for (const a of audits) {
    if (!isPlainObject(a.changes)) continue;
    for (const [field, raw] of Object.entries(a.changes)) {
      if (!isPlainObject(raw) || !("from" in raw || "to" in raw)) continue;
      const diff = raw as DiffValue;
      const prev = map.get(field);
      if (!prev) {
        map.set(field, { from: diff.from, to: diff.to });
      } else {
        map.set(field, { from: prev.from, to: diff.to !== undefined ? diff.to : prev.to });
      }
    }
  }
  return map;
}

function buildEventCtx(
  event: any,
  operatorsById: Map<string, { code: string; name: string }>,
  typesById: Map<string, { name: string; icaoType: string | null }>
): EventCtx | null {
  if (!event) return null;

  let operatorCode = "UNKNOWN";
  let aircraftName = "?";
  let aircraftCode = "";
  let aircraftTypeName = "";
  let aircraftTypeCode = "";

  if (event.aircraft) {
    operatorCode = event.aircraft.operator?.code ?? "UNKNOWN";
    aircraftName = aircraftDisplayName({
      tailNumber: event.aircraft.tailNumber,
      serialNumber: event.aircraft.serialNumber
    });
    aircraftCode = aircraftDisplayCode({ serialNumber: event.aircraft.serialNumber });
    aircraftTypeName = aircraftTypeDisplayName(event.aircraft.type);
    aircraftTypeCode = aircraftTypeDisplayCode(event.aircraft.type);
  } else if (isPlainObject(event.virtualAircraft)) {
    const va = event.virtualAircraft as Record<string, unknown>;
    const opId = typeof va.operatorId === "string" ? va.operatorId : null;
    const typeId = typeof va.aircraftTypeId === "string" ? va.aircraftTypeId : null;
    const label = typeof va.label === "string" ? va.label : null;
    if (opId && operatorsById.has(opId)) operatorCode = operatorsById.get(opId)!.code;
    if (typeId && typesById.has(typeId)) {
      aircraftTypeName = aircraftTypeDisplayName(typesById.get(typeId)!);
      aircraftTypeCode = aircraftTypeDisplayCode(typesById.get(typeId)!);
    }
    aircraftName = aircraftDisplayName({ virtualLabel: label });
  }

  return {
    eventId: event.id,
    title: String(event.title ?? "").trim(),
    startAt: new Date(event.startAt),
    endAt: new Date(event.endAt),
    operatorCode,
    operatorLabel: operatorDisplay(operatorCode),
    aircraftName,
    aircraftCode,
    aircraftTypeName,
    aircraftTypeCode
  };
}

function rowFromCtx(
  ctx: EventCtx,
  kind: DigestKind,
  opts: {
    detail: string;
    period: string;
    previous: string;
    actors: string[];
    changedAt: string;
    origin: DigestOrigin;
    prolonged?: boolean;
  }
): DigestRow {
  return {
    eventId: ctx.eventId,
    kind,
    operatorCode: ctx.operatorCode,
    operatorLabel: ctx.operatorLabel,
    aircraftTypeName: ctx.aircraftTypeName,
    aircraftTypeCode: ctx.aircraftTypeCode,
    aircraftName: ctx.aircraftName,
    aircraftCode: ctx.aircraftCode,
    title: ctx.title,
    detail: opts.detail,
    period: opts.period,
    previous: opts.previous,
    actors: opts.actors,
    changedAt: opts.changedAt,
    origin: opts.origin,
    prolonged: Boolean(opts.prolonged)
  };
}

function digestRowOrigin(
  audits: Array<{ actor?: string | null; reason?: string | null; changes?: unknown; action?: string }>
): DigestOrigin {
  const create = audits.find((a) => a.action === EventAuditAction.CREATE);
  if (create) return classifyDigestOrigin(create);
  const last = audits[audits.length - 1];
  return last ? classifyDigestOrigin(last) : "manual";
}

export function normalizeDigestActors(raw: unknown): string[] | undefined {
  if (raw == null) return undefined;
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const value = String(item ?? "").trim().toLowerCase();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

export function normalizeDigestEventIds(raw: unknown): string[] | undefined {
  if (raw == null) return undefined;
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const value = String(item ?? "").trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

export function eventTouchedByActors(actors: string[], selected?: string[]): boolean {
  if (!selected) return true;
  if (!selected.length) return false;
  const set = new Set(selected.map((a) => a.trim().toLowerCase()).filter(Boolean));
  return actors.some((actor) => set.has(actor.trim().toLowerCase()));
}

export function filterDigestRowsByEventIds(rows: DigestRow[], eventIds?: string[]): DigestRow[] {
  if (!eventIds) return rows;
  const set = new Set(eventIds);
  return rows.filter((row) => set.has(row.eventId));
}

export function digestStatsFromRows(rows: DigestRow[], audits: number): ChangeDigestStats {
  let prolonged = 0;
  let cancelled = 0;
  let added = 0;
  let otherChanges = 0;
  for (const row of rows) {
    if (row.kind === "added") added += 1;
    else if (row.kind === "cancelled") cancelled += 1;
    else if (row.prolonged) prolonged += 1;
    else otherChanges += 1;
  }
  return {
    operators: new Set(rows.map((r) => r.operatorCode)).size,
    prolonged,
    cancelled,
    added,
    otherChanges,
    audits
  };
}

export function uniqueDigestActors(rows: DigestRow[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of rows) {
    for (const actor of row.actors) {
      const key = actor.trim();
      if (!key || seen.has(key.toLowerCase())) continue;
      seen.add(key.toLowerCase());
      out.push(key);
    }
  }
  return out.sort((a, b) => a.localeCompare(b, "ru"));
}

export function renderChangeDigest(rows: DigestRow[], columns?: unknown): { text: string; html: string } {
  const cols = parseDigestColumns(columns);
  return { text: formatText(rows, cols), html: formatHtml(rows, cols) };
}

const KIND_ORDER: DigestKind[] = ["added", "moved", "cancelled"];

function formatText(rows: DigestRow[], columns: DigestColumnKey[]): string {
  const cols = columns.length ? columns : parseDigestColumns(null);
  const byOp = new Map<string, { label: string; rows: DigestRow[] }>();
  for (const row of rows) {
    const g = byOp.get(row.operatorCode) ?? { label: row.operatorLabel, rows: [] };
    g.rows.push(row);
    byOp.set(row.operatorCode, g);
  }
  const ordered = [...byOp.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label, "ru"));
  const lines: string[] = [];
  for (const [, g] of ordered) {
    lines.push(`Изменения ${g.label}:`);
    for (const kind of KIND_ORDER) {
      const subset = g.rows.filter((r) => r.kind === kind);
      if (!subset.length) continue;
      lines.push(`  ${KIND_STYLE[kind].label}:`);
      for (const r of subset) {
        const parts = cols
          .filter((key) => key !== "kind")
          .map((key) => digestCellText(r, key).trim())
          .filter(Boolean);
        const prev = r.previous && !cols.includes("previous") ? ` (ранее ${r.previous})` : "";
        lines.push(`  - ${parts.join(" ")}${prev}`);
      }
    }
    lines.push("");
  }
  return lines.join("\n").trim();
}

function formatHtml(rows: DigestRow[], columns: DigestColumnKey[]): string {
  if (!rows.length) return "";
  const cols = columns.length ? columns : parseDigestColumns(null);

  const byOp = new Map<string, { label: string; rows: DigestRow[] }>();
  for (const row of rows) {
    const g = byOp.get(row.operatorCode) ?? { label: row.operatorLabel, rows: [] };
    g.rows.push(row);
    byOp.set(row.operatorCode, g);
  }
  const ordered = [...byOp.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label, "ru"));

  const sections: string[] = [];
  for (const [, g] of ordered) {
    const sorted = [...g.rows].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
    const bodyRows = sorted
      .map((r) => {
        const st = KIND_STYLE[r.kind];
        const cells = cols
          .map((key) => {
            const extra =
              key === "kind"
                ? `color:${st.fg};font-weight:600;white-space:nowrap;`
                : key === "aircraft"
                  ? "font-weight:600;"
                  : key === "previous"
                    ? "color:#6b7280;"
                    : "";
            return `<td style="padding:8px 10px;border:1px solid ${key === "kind" ? st.border : "#e5e7eb"};background:${st.bg};${extra}">${escapeHtml(digestCellText(r, key) || "—")}</td>`;
          })
          .join("\n  ");
        return `<tr>\n  ${cells}\n</tr>`;
      })
      .join("\n");

    const headCells = cols
      .map(
        (key) =>
          `<th style="padding:8px 10px;text-align:left;background:#f3f4f6;border:1px solid #e5e7eb;">${escapeHtml(digestColumnLabel(key))}</th>`
      )
      .join("\n      ");

    sections.push(`
<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;max-width:900px;margin:0 0 24px;font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.4;">
  <thead>
    <tr>
      <th colspan="${cols.length}" style="padding:10px 12px;text-align:left;background:#1f2937;color:#fff;font-size:15px;border:1px solid #111827;">
        ${escapeHtml(g.label)}
      </th>
    </tr>
    <tr>
      ${headCells}
    </tr>
  </thead>
  <tbody>
${bodyRows}
  </tbody>
</table>`);
  }

  const legend = `
<table class="letterLegend" role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:separate;border-spacing:4px 0;margin:8px 0 8px 12px;font-family:Segoe UI,Arial,sans-serif;font-size:11px;line-height:1.2;width:auto;">
  <tr>
    <td style="width:68px;padding:2px 4px;text-align:center;white-space:nowrap;background:${KIND_STYLE.added.bg};color:${KIND_STYLE.added.fg};border:1px solid ${KIND_STYLE.added.border};">Добавлено</td>
    <td style="width:68px;padding:2px 4px;text-align:center;white-space:nowrap;background:${KIND_STYLE.moved.bg};color:${KIND_STYLE.moved.fg};border:1px solid ${KIND_STYLE.moved.border};">Перенос</td>
    <td style="width:68px;padding:2px 4px;text-align:center;white-space:nowrap;background:${KIND_STYLE.cancelled.bg};color:${KIND_STYLE.cancelled.fg};border:1px solid ${KIND_STYLE.cancelled.border};">Отменено</td>
  </tr>
</table>`;

  return `<!DOCTYPE html>
<html><body style="margin:0;padding:16px;background:#fff;color:#111;">
${legend}
${sections.join("\n")}
</body></html>`;
}

function emptyResult(audits = 0): ChangeDigestResult {
  return {
    text: "",
    html: "",
    rows: [],
    stats: { operators: 0, prolonged: 0, cancelled: 0, added: 0, otherChanges: 0, audits },
    actors: []
  };
}

function extraCellText(value: unknown): string {
  if (value == null || value === "") return "";
  if (typeof value === "boolean") return value ? "да" : "нет";
  return String(value);
}

async function fillDigestExtraCells(prisma: PrismaClient, rows: DigestRow[], columns: string[]) {
  const extra = columns.filter((key) => key.startsWith("primary.") || ["level", "lineBase", "layoutId", "allowOverlap", "comment"].includes(key));
  if (!extra.length || !rows.length) return;
  const eventIds = [...new Set(rows.map((row) => row.eventId))];
  const events = await prisma.maintenanceEvent.findMany({
    where: { id: { in: eventIds } },
    include: EVENT_INCLUDE
  });
  const [statusRows, aircraftTypes] = await Promise.all([
    prisma.eventStatusCatalog.findMany({ select: { code: true, name: true } }),
    prisma.aircraftType.findMany({ select: { id: true, bodyType: true } })
  ]);
  const statusNames = new Map(statusRows.map((row) => [row.code, row.name]));
  const bodyTypeByAircraftTypeId = new Map(aircraftTypes.map((row) => [row.id, row.bodyType]));
  const byId = new Map(events.map((event) => [event.id, event]));
  for (const row of rows) {
    const event = byId.get(row.eventId);
    if (!event) continue;
    const primary = toPrimaryTableRow(event, statusNames, bodyTypeByAircraftTypeId);
    const cells: Record<string, string> = { ...(row.cells ?? {}) };
    for (const key of extra) {
      if (key.startsWith("primary.")) {
        const column = PRIMARY_TABLE_COLUMN_BY_KEY.get(key);
        const raw = primary[key];
        const formatted =
          column && isTemporalPrimaryType(column.type) && raw != null
            ? formatPrimaryDateDisplay(raw, column.type)
            : raw;
        cells[key] = extraCellText(formatted);
        continue;
      }
      if (key === "level") cells[key] = extraCellText(event.level);
      if (key === "lineBase") cells[key] = extraCellText(event.lineBase);
      if (key === "layoutId") cells[key] = extraCellText(event.layoutId);
      if (key === "allowOverlap") cells[key] = extraCellText(event.allowOverlap);
      if (key === "comment") cells[key] = extraCellText(event.comment);
    }
    row.cells = cells;
  }
}

export async function buildChangeDigest(
  prisma: PrismaClient,
  params: ChangeDigestBuildParams
): Promise<ChangeDigestResult> {
  const { from, to } = params;
  const columns = parseDigestColumns(params.columns);
  const actorFilter = normalizeDigestActors(params.actors);
  const eventIdFilter = normalizeDigestEventIds(params.eventIds);
  const originFilter = normalizeDigestOrigins(params.origins);
  if (!(to > from)) return emptyResult();
  if (originFilter && originFilter.length === 0) return emptyResult();

  const audits = await prisma.maintenanceEventAudit.findMany({
    where: {
      sandboxId: null,
      createdAt: { gte: from, lt: to },
      action: { in: [EventAuditAction.CREATE, EventAuditAction.UPDATE] }
    },
    orderBy: { createdAt: "asc" },
    include: {
      event: {
        include: {
          aircraft: { include: { operator: true, type: true } }
        }
      }
    }
  });

  const relevant = audits.filter(
    (a) =>
      !isChangeReasonCorrection(a.changes) &&
      auditMatchesDigestOrigins(a, originFilter) &&
      !isSystemStatusOnlyUpdate(a.actor, a.changes)
  );

  const [operators, aircraftTypes] = await Promise.all([
    prisma.operator.findMany({ select: { id: true, code: true, name: true } }),
    prisma.aircraftType.findMany({ select: { id: true, name: true, icaoType: true } })
  ]);
  const operatorsById = new Map(operators.map((o) => [o.id, o] as const));
  const typesById = new Map(aircraftTypes.map((t) => [t.id, t] as const));

  const byEvent = new Map<string, typeof relevant>();
  for (const a of relevant) {
    const list = byEvent.get(a.eventId) ?? [];
    list.push(a);
    byEvent.set(a.eventId, list);
  }

  const rows: DigestRow[] = [];

  for (const [, eventAudits] of byEvent) {
    const event = eventAudits[0]?.event;
    const ctx = buildEventCtx(event, operatorsById, typesById);
    if (!ctx) continue;

    const actors = [...new Set(eventAudits.map((a) => String(a.actor ?? "").trim()).filter(Boolean))];
    if (!eventTouchedByActors(actors, actorFilter)) continue;
    const lastAudit = eventAudits[eventAudits.length - 1];
    const changedAt = (lastAudit?.createdAt instanceof Date ? lastAudit.createdAt : new Date()).toISOString();
    const rowMeta = { actors, changedAt, origin: digestRowOrigin(eventAudits) };

    const creates = eventAudits.filter((a) => a.action === EventAuditAction.CREATE);
    const updates = eventAudits.filter((a) => a.action === EventAuditAction.UPDATE);
    const collapsed = collapseFieldDiffs(updates);

    const statusDiff = collapsed.get("status");
    const becameCancelled =
      statusDiff && String(statusDiff.to) === EventStatus.CANCELLED && String(statusDiff.from) !== EventStatus.CANCELLED;
    const becameDeleted = statusDiff && String(statusDiff.to) === EventStatus.DELETED;

    if (becameDeleted) continue;

    if (becameCancelled) {
      const startFrom = parseDate(collapsed.get("startAt")?.from) ?? ctx.startAt;
      const endFrom = parseDate(collapsed.get("endAt")?.from) ?? ctx.endAt;
      rows.push(
        rowFromCtx(ctx, "cancelled", {
          detail: "отменено",
          period: formatRange(startFrom, endFrom),
          previous: formatRange(startFrom, endFrom),
          ...rowMeta
        })
      );
      continue;
    }

    if (creates.length > 0) {
      rows.push(
        rowFromCtx(ctx, "added", {
          detail: `на ${formatRange(ctx.startAt, ctx.endAt)}`,
          period: formatRange(ctx.startAt, ctx.endAt),
          previous: "",
          ...rowMeta
        })
      );
      continue;
    }

    if (updates.length === 0) continue;

    const endDiff = collapsed.get("endAt");
    const startDiff = collapsed.get("startAt");
    const endFrom = endDiff ? parseDate(endDiff.from) : null;
    const endTo = endDiff ? parseDate(endDiff.to) : null;
    const startFrom = startDiff ? parseDate(startDiff.from) : null;
    const startTo = startDiff ? parseDate(startDiff.to) : null;

    const datesChanged = Boolean(endDiff || startDiff);
    if (!datesChanged) continue;

    const onlyEndLater =
      endFrom &&
      endTo &&
      endTo.getTime() > endFrom.getTime() &&
      (!startDiff || (startFrom && startTo && startFrom.getTime() === startTo.getTime()));

    if (onlyEndLater) {
      rows.push(
        rowFromCtx(ctx, "moved", {
          detail: `продлен до ${formatShortDate(endTo)}`,
          period: formatShortDate(endTo),
          previous: `до ${formatShortDate(endFrom)}`,
          prolonged: true,
          ...rowMeta
        })
      );
      continue;
    }

    const prevStart = startFrom ?? ctx.startAt;
    const prevEnd = endFrom ?? ctx.endAt;
    const nextStart = startTo ?? ctx.startAt;
    const nextEnd = endTo ?? ctx.endAt;
    rows.push(
      rowFromCtx(ctx, "moved", {
        detail: `на ${formatRange(nextStart, nextEnd)}`,
        period: formatRange(nextStart, nextEnd),
        previous: formatRange(prevStart, prevEnd),
        ...rowMeta
      })
    );
  }

  await fillDigestExtraCells(prisma, rows, columns);
  const letterRows = filterDigestRowsByEventIds(rows, eventIdFilter);
  const rendered = renderChangeDigest(letterRows, columns);

  return {
    text: rendered.text,
    html: rendered.html,
    rows,
    stats: digestStatsFromRows(letterRows, relevant.length),
    actors: uniqueDigestActors(rows)
  };
}
