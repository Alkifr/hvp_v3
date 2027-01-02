import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import * as XLSX from "xlsx";

import { apiDelete, apiGet, apiPatch, apiPost, getActiveSandboxId, setActiveSandboxId } from "../../lib/api";
import { LIVE_EVENT, draftTouchedBySignal, setLiveOpenEventIds, EVENTS_LIST_STALE_MS, type LiveSignal } from "../../lib/liveSync";
import {
  closeParkedConfirmMessage,
  collapsedUnsavedLabel,
  eventEditorSessionKey,
  findParkedByEventId,
  findParkedNewSession,
  localEditorSessionKey,
  markParkedRemoteHint,
  parkEditorSession,
  parkedDirtyEventIds,
  parkedEventIds,
  sandboxSwitchConfirmMessage,
  takeParkedSession,
  unsavedEditorCount,
  type GanttEditorSession,
  type LaborDraftMap
} from "../../lib/ganttEditorSessions";
import { reportPresenceAction } from "../../lib/presence";
import { ChangeReasonFields, useChangeReasons } from "../components/ChangeReasonFields";
import { isValidDateInput, isValidDateTimeLocal } from "../../lib/dateInput";
import {
  ensurePlacementClientKey,
  interleaveAutoGaps,
  manualPlacements,
  placementWarnings,
  type PlacementDraft
} from "../../lib/placementDraft";
import { buildEventShareUrl, copyTextToClipboard, parseHashPage } from "../../lib/eventDeepLink";
import {
  CHANGE_REASON_REQUIRED_MESSAGE,
  changeReasonBlocksSave,
  changeReasonRequest,
  eventDraftNeedsChangeReason,
  isChangeReasonError,
  moveNeedsChangeReason
} from "../../lib/eventChangeReason";
import {
  effectiveChangeReason,
  formatEffectiveChangeReason,
  historyCorrectionRootId,
  isChangeReasonCorrection,
  isCorrectableReasonAudit,
  storedChangeReason
} from "../../lib/changeReasonCorrection";
import { clippedBarTime, towOverlayRect } from "../../lib/towOverlay";
import {
  newTowDraftKey,
  resolveTowPlacementId,
  towDraftDirty,
  towMutationPlan,
  towRowsFromServer,
  type PlacementLink,
  type SavedPlacementLink,
  type TowDraftRow,
  type TowServerRow
} from "../../lib/towDraft";
import { DEADLINE_SLOT_HINT, isCCheckType, slotStartAfterDeadline } from "../../lib/deadline";
import { barPlannerWarnings, eventWarningLines, formatEventTooltip, type EventWarning, type LaborPresence } from "../../lib/eventTooltip";
import { planDndDisplace, planDndLayoutLock, type DndDisplacePlan, type DndStandOccupant } from "../../lib/dndDisplace";
import {
  occupancyWindow,
  packFreeSlots,
  singleEventFreeSlots,
  type DndSlotOccupant,
  type DndSlotStand
} from "../../lib/dndSlotHighlight";
import { buildDndReasonPreview, type DndReasonPreviewInput } from "../../lib/dndReasonPreview";
import {
  dndStandIsDropZone,
  parseDndCatalogMode,
  standAllowedAircraftTypeIds,
  type DndCatalogMode
} from "../../lib/dndCatalogMode";
import { planEdgeTows, type EdgePlacement } from "../../lib/edgeTowPlan";
import { parseGanttViewShare, syncGanttViewHash } from "../../lib/viewShareUrl";
import {
  hangarPadGoesLast,
  parseAircraftRowSort,
  pickPlacementForAircraftRowSort,
  sortAircraftEventsByHangarStand,
  type AircraftRowSort,
  type AircraftRowSortEvent
} from "../../lib/aircraftRowSort";
import {
  compareHangarAxisNames,
  compareHangarStandRows,
  HANGAR_STAND_SORT_OPTIONS,
  hangarStandLayoutSortKey,
  parseHangarStandSort,
  type HangarStandSort
} from "../../lib/hangarStandSort";
import { eventAllowsOverlap, eventHasSlotOverlap } from "../../lib/eventSlotOverlap";
import { ganttBarNotesText, rowHasGanttBarNotes } from "../../lib/ganttBarNotes";
import {
  eventBarOutsideHangar,
  ganttAircraftBarColor,
  OUTSIDE_HANGAR_BAR_COLOR,
  withApronHangarFlag
} from "../../lib/ganttOutsideHangar";
import {
  OCCUPANCY_BAR_COLOR,
  occupancyEventBarColor,
  occupancyHoldBackground
} from "../../lib/ganttOccupancyBar";
import { draftDisplayHangarFields, eventCardHangarFields } from "../../lib/eventDisplayHangar";
import { hasPermission } from "../../lib/permissionCatalog";
import {
  hangarAllowsStandPlacement,
  hangarFilterLabel,
  VIRTUAL_HANGAR_NO_PLACEMENT
} from "../../lib/hangarPlacement";
import { lineBaseAfterWorkshopChange, parseLineBase, LINE_BASE_LABEL, type LineBase } from "../../lib/lineBase";
import {
  extractDiffEntries,
  formatActionLabel,
  formatHistoryActor,
  historyReasonRows,
  historyTableRows,
  resolveHistoryValue,
  type HistoryRefMaps
} from "../../lib/eventHistoryFormat";
import {
  AIRCRAFT_EDITABLE_STATUSES,
  DEFAULT_EVENT_STATUS,
  ganttStatusStripeColor,
  isPendingApprovalStatus,
  overlayStatusCatalog,
  statusCatalogLabel,
  type EventStatusCatalogItem,
  type EventStatusCode
} from "../../lib/eventStatusCatalog";
import {
  statusAllowsVirtualAircraft,
  VIRTUAL_AIRCRAFT_LABEL,
  VIRTUAL_AIRCRAFT_OPTION_ID,
  VIRTUAL_AIRCRAFT_NEEDS_REAL_MESSAGE,
  aircraftFilterId,
  virtualAircraftDisplayLabel,
  virtualAircraftStatusError
} from "../../lib/virtualAircraft";
import { formatMskDate, formatMskDateTime, fromInputMskDate, fromInputMskOptional, MSK_OFFSET_MINUTES, startOfMskDayIso, toInputMsk, toInputMskDate } from "../../lib/localDate";
import { authMe } from "../auth/authApi";
import { EventPlacementsEditor } from "../components/EventPlacementsEditor";
import { EventWatchButton } from "../components/EventWatchButton";
import { EventResourcesPanel, type LaborMetricsHandle } from "../components/EventResourcesPanel";
import { FilterIndicator, IndicatorGlyph } from "../components/FilterIndicator";
import { GanttEventsTable } from "../components/GanttEventsTable";
import { MultiSelectDropdown } from "../components/MultiSelectDropdown";
import { SingleSelectDropdown } from "../components/SingleSelectDropdown";
import { useActiveSandbox } from "../components/SandboxSwitcher";
import { ToolbarPopover } from "../components/ToolbarPopover";
import { SwitchToggle } from "../components/SwitchToggle";
import { FieldPicker } from "../components/FieldPicker";
import { extraPrimaryFieldKeys, type PrimaryCatalogField } from "../../lib/ganttTableColumns";
import {
  clipRange,
  EMPTY_GANTT_VIRT,
  GANTT_BAR_SLOP_PX,
  buildGanttRowOffsets,
  ganttRowIndexAtY,
  measureGanttVisibleY,
  nextGanttVirtState,
  pointerContentOffset,
  sameGanttVirtState,
  rangesOverlap,
  type GanttVirtState
} from "../../lib/ganttVirtualize";

dayjs.extend(utc);

const GANTT_UI_LS_KEY = "hangarPlanning:ganttUi:v1";
const BULK_STATUS_MAX = 1000;
const BULK_STATUS_TERMINAL = new Set(["DONE", "CANCELLED", "DELETED"]);

const FIELD_LABEL: Record<string, string> = {
  title: "Название",
  level: "Уровень",
  status: "Статус",
  planningKind: "Тип планирования",
  aircraftId: "Борт",
  virtualOperatorId: "Оператор VIRT",
  virtualTypeId: "Тип ВС VIRT",
  eventTypeId: "Тип события",
  startAtLocal: "Начало",
  endAtLocal: "Окончание",
  budgetStartAtLocal: "Бюджетное начало",
  budgetEndAtLocal: "Бюджетное окончание",
  actualStartAtLocal: "Фактическое начало",
  actualEndAtLocal: "Фактическое окончание",
  notes: "Примечание",
  comment: "Комментарий",
  hangarId: "Ангар",
  workshopId: "Цех",
  lineBase: "L/B",
  deadlineAtLocal: "DeadLine",
  layoutId: "Вариант размещения",
  standId: "Место",
  multiPlacement: "Несколько ангаров",
  autoFillGapPlacements: "Автозаполнение разрывов",
  placements: "Размещения",
  allowOverlap: "Разрешить нахлёст"
};

const LEVEL_LABEL: Record<string, string> = {
  OPERATIONAL: "Оперативный",
  STRATEGIC: "Стратегический"
};

const PLANNING_KIND_LABEL: Record<string, string> = {
  PLANNED: "Плановое",
  UNPLANNED: "Внеплановое"
};

function parseStoredPlanningKinds(saved: any): Array<"PLANNED" | "UNPLANNED"> {
  const arr = saved?.filterPlanningKinds;
  if (Array.isArray(arr)) {
    return arr.filter((x: unknown): x is "PLANNED" | "UNPLANNED" => x === "PLANNED" || x === "UNPLANNED");
  }
  const one = saved?.filterPlanningKind;
  if (one === "PLANNED" || one === "UNPLANNED") return [one];
  return [];
}

function parseStoredLineBases(saved: any): LineBase[] {
  const arr = saved?.filterLineBases;
  if (Array.isArray(arr)) {
    return arr.filter((x: unknown): x is LineBase => x === "LINE" || x === "BASE");
  }
  const one = saved?.filterLineBase;
  if (one === "LINE" || one === "BASE") return [one];
  return [];
}

function toggleIncluded<T extends string>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
}

function safeReadGanttUi(): any | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(GANTT_UI_LS_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function safeWriteGanttUi(v: any) {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(GANTT_UI_LS_KEY, JSON.stringify(v));
  } catch {
    // ignore
  }
}

type EventRow = {
  id: string;
  segmentKey?: string;
  placementCount?: number;
  placementOrigin?: "MANUAL" | "AUTO_GAP";
  title: string;
  startAt: string;
  endAt: string;
  budgetStartAt?: string | null;
  budgetEndAt?: string | null;
  actualStartAt?: string | null;
  actualEndAt?: string | null;
  level: "STRATEGIC" | "OPERATIONAL";
  status: string;
  planningKind?: "PLANNED" | "UNPLANNED" | string;
  notes?: string | null;
  comment?: string | null;
  towRegistryPosition?: string | null;
  aircraft?: {
    id?: string;
    tailNumber: string;
    operatorId?: string | null;
    typeId?: string | null;
    operator?: { id: string; code?: string | null; name: string } | null;
    type?: { id: string; icaoType?: string | null; name: string } | null;
  } | null;
  virtualAircraft?: { operatorId?: string; aircraftTypeId?: string; label?: string } | null;
  eventType: { id?: string; code?: string | null; name: string; color?: string | null; kind?: "EVENT" | "OCCUPANCY" | null };
  normalizedFormDetail?: string | null;
  hangar?: { id?: string; name: string; isApron?: boolean } | null;
  workshop?: { id?: string; code?: string | null; name: string } | null;
  layout?: { id?: string; name: string; hangarId?: string } | null;
  reservation?: { stand?: { id?: string; code: string } | null } | null;
  placements?: EventPlacementRow[];
  towSegments?: Array<{ id: string; startAt: string; endAt: string }>;
  allowOverlap?: boolean;
  lineBase?: LineBase | null;
  deadlineAt?: string | null;
  laborPresence?: LaborPresence | null;
  /** Даты события до подмены периодом этапа на полосе ангара. */
  eventStartAt?: string | null;
  eventEndAt?: string | null;
  eventActualStartAt?: string | null;
  eventActualEndAt?: string | null;
  updatedAt?: string;
};

const EMPTY_EVENTS: EventRow[] = [];

type EventPlacementRow = {
  id: string;
  eventId: string;
  origin?: "MANUAL" | "AUTO_GAP";
  startAt: string;
  endAt: string;
  budgetStartAt?: string | null;
  budgetEndAt?: string | null;
  actualStartAt?: string | null;
  actualEndAt?: string | null;
  hangarId?: string | null;
  layoutId?: string | null;
  standId?: string | null;
  sortOrder?: number;
  hangar?: { id?: string; name: string; isApron?: boolean } | null;
  layout?: { id?: string; name: string; hangarId?: string; hangar?: { id?: string; name?: string; isApron?: boolean } | null } | null;
  stand?: { id?: string; code: string; name?: string } | null;
};

function eventAircraftLabel(ev: EventRow): string {
  return ev.aircraft?.tailNumber ?? (ev.virtualAircraft ? virtualAircraftDisplayLabel() : "—");
}

function eventOperatorId(ev: EventRow): string {
  return ev.aircraft?.operatorId ?? ev.aircraft?.operator?.id ?? ev.virtualAircraft?.operatorId ?? "";
}

function eventAircraftTypeId(ev: EventRow): string {
  return String(
    (ev.aircraft as any)?.typeId ??
      (ev.aircraft as any)?.type?.id ??
      (ev.virtualAircraft as any)?.aircraftTypeId ??
      ""
  );
}

function eventAircraftId(ev: EventRow): string {
  return aircraftFilterId(ev);
}

function eventEventTypeId(ev: EventRow): string {
  return String((ev.eventType as any)?.id ?? (ev as any).eventTypeId ?? "");
}

function eventWorkshopId(ev: EventRow): string {
  return String((ev.workshop as any)?.id ?? (ev as any).workshopId ?? "");
}

function eventLineBase(ev: EventRow): LineBase | "" {
  return parseLineBase(ev.lineBase) ?? "";
}

function eventStatusId(ev: EventRow): string {
  return String(ev.status ?? "");
}

function eventPrimaryHangarId(ev: EventRow): string {
  return String((ev.hangar as any)?.id ?? (ev.layout as any)?.hangarId ?? "");
}

function eventHangarIds(ev: EventRow): string[] {
  const ids = new Set<string>();
  const primary = eventPrimaryHangarId(ev);
  if (primary) ids.add(primary);
  for (const p of ev.placements ?? []) {
    const hid = String(p.hangarId ?? (p.hangar as any)?.id ?? "");
    if (hid) ids.add(hid);
  }
  return Array.from(ids);
}

/** Пункт фильтра «Без ангара»: события, у которых ангар не назначен. */
const NO_HANGAR_FILTER_ID = "__no_hangar__";

function hangarIdsWithoutNone(ids: string[]): string[] {
  return ids.filter((id) => id !== NO_HANGAR_FILTER_ID);
}

function eventMatchesHangarFilter(ev: EventRow, hangarIds: string[]): boolean {
  if (hangarIds.length === 0) return true;
  const ids = eventHangarIds(ev);
  if (ids.length === 0) return hangarIds.includes(NO_HANGAR_FILTER_ID);
  return ids.some((id) => hangarIds.includes(id));
}

function eventOperatorLabel(ev: EventRow, operatorNameById?: Map<string, string>): string {
  const opId = eventOperatorId(ev);
  return ev.aircraft?.operator?.name ?? (opId ? operatorNameById?.get(opId) : undefined) ?? "—";
}

function eventAircraftTypeLabel(ev: EventRow, aircraftTypeById?: Map<string, AircraftTypeRef>): string {
  const type = ev.aircraft?.type;
  if (type) return type.icaoType ? `${type.icaoType} • ${type.name}` : type.name;
  const typeId = ev.aircraft?.typeId ?? ev.virtualAircraft?.aircraftTypeId ?? "";
  const fromRef = typeId ? aircraftTypeById?.get(typeId) : null;
  return fromRef ? (fromRef.icaoType ? `${fromRef.icaoType} • ${fromRef.name}` : fromRef.name) : "—";
}

/** Код типа для тултипа: «A320 CEO», без повтора названия через «•». */
function eventAircraftTypeCode(ev: EventRow, aircraftTypeById?: Map<string, AircraftTypeRef>): string {
  const type = ev.aircraft?.type;
  const fromEvent = type?.icaoType?.trim() || type?.name?.trim();
  if (fromEvent) return fromEvent;
  const typeId = ev.aircraft?.typeId ?? ev.virtualAircraft?.aircraftTypeId ?? "";
  const fromRef = typeId ? aircraftTypeById?.get(typeId) : null;
  return fromRef?.icaoType?.trim() || fromRef?.name?.trim() || "—";
}

function formatExportDate(v: string | Date | null | undefined): string {
  return formatMskDateTime(v) || "—";
}

function toExcelDate(v: string | Date | null | undefined): Date | "" {
  if (!v) return "";
  const d = dayjs(v);
  return d.isValid() ? d.toDate() : "";
}

function toExcelDeadline(v: string | Date | null | undefined): Date | "" {
  const day = toInputMskDate(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "";
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date!);
}

function formatReportCell(v: unknown, column?: string): string {
  if (column === "DeadLine") {
    if (v instanceof Date && Number.isFinite(v.getTime())) {
      const day = String(v.getDate()).padStart(2, "0");
      const month = String(v.getMonth() + 1).padStart(2, "0");
      return `${day}.${month}.${v.getFullYear()}`;
    }
    return formatMskDate(typeof v === "string" ? v : null) || "—";
  }
  if (v instanceof Date) return formatExportDate(v);
  return String(v ?? "");
}

/** Поля карточки и буксировки — wall clock MSK, как шкала Гантта в режиме Local. */
function toInputLocal(v: string | Date | null | undefined): string {
  return toInputMsk(v);
}

function fromInputLocalOptional(v: string): string | null {
  return fromInputMskOptional(v);
}

function withDraftDisplayHangar<T extends { multiPlacement: boolean; hangarId: string; layoutId: string; standId: string; placements: PlacementDraft[] }>(
  draft: T,
  hangars: Array<{ id: string; name?: string | null; isApron?: boolean | null }>
): T {
  if (!draft.multiPlacement) return draft;
  const fields = draftDisplayHangarFields(draft.placements, hangars);
  if (!fields) return draft;
  if (draft.hangarId === fields.hangarId && draft.layoutId === fields.layoutId && draft.standId === fields.standId) return draft;
  return { ...draft, ...fields };
}

function placementDraftFromEvent(ev: EventRow): PlacementDraft[] {
  const rows = ev.placements?.length
    ? ev.placements.filter((p) => (p.origin ?? "MANUAL") !== "AUTO_GAP")
    : [
        {
          id: "legacy",
          eventId: ev.id,
          startAt: ev.startAt,
          endAt: ev.endAt,
          budgetStartAt: ev.budgetStartAt,
          budgetEndAt: ev.budgetEndAt,
          actualStartAt: ev.actualStartAt,
          actualEndAt: ev.actualEndAt,
          hangarId: (ev.hangar as any)?.id ?? (ev.layout as any)?.hangarId ?? "",
          layoutId: (ev.layout as any)?.id ?? "",
          standId: (ev.reservation?.stand as any)?.id ?? "",
          hangar: ev.hangar,
          layout: ev.layout,
          stand: ev.reservation?.stand ?? null
        } as EventPlacementRow
      ];
  return rows.map((p) =>
    ensurePlacementClientKey({
      id: p.id === "legacy" ? undefined : p.id,
      origin: "MANUAL",
      startAtLocal: toInputLocal(p.startAt),
      endAtLocal: toInputLocal(p.endAt),
      budgetStartAtLocal: toInputLocal(p.budgetStartAt),
      budgetEndAtLocal: toInputLocal(p.budgetEndAt),
      actualStartAtLocal: toInputLocal(p.actualStartAt),
      actualEndAtLocal: toInputLocal(p.actualEndAt),
      hangarId: p.hangarId ?? (p.hangar as any)?.id ?? (p.layout as any)?.hangarId ?? "",
      layoutId: p.layoutId ?? (p.layout as any)?.id ?? "",
      standId: p.standId ?? (p.stand as any)?.id ?? ""
    })
  );
}

function normalizePlacementDraftGaps(placements: PlacementDraft[], enabled: boolean): PlacementDraft[] {
  const manual = manualPlacements(placements).filter(
    (placement) => isValidDateTimeLocal(placement.startAtLocal) && isValidDateTimeLocal(placement.endAtLocal)
  );
  if (!enabled || manual.length < 2) return manual;

  const result: PlacementDraft[] = [];
  for (const placement of manual) {
    const previous = result[result.length - 1];
    if (previous) {
      const gapMinutes = dayjs(placement.startAtLocal).diff(dayjs(previous.endAtLocal), "minute");
      if (gapMinutes >= 1) {
        result.push(
          ensurePlacementClientKey({
            id: `auto-gap:${previous.clientKey}:${placement.clientKey}`,
            origin: "AUTO_GAP",
            startAtLocal: previous.endAtLocal,
            endAtLocal: placement.startAtLocal,
            budgetStartAtLocal: "",
            budgetEndAtLocal: "",
            actualStartAtLocal: "",
            actualEndAtLocal: "",
            hangarId: "",
            layoutId: "",
            standId: ""
          })
        );
      }
    }
    result.push(placement);
  }
  return result;
}

function placementApiPayload(placements: PlacementDraft[]) {
  return placements.map((p, idx) => {
    const startAt = fromInputMskOptional(p.startAtLocal);
    const endAt = fromInputMskOptional(p.endAtLocal);
    if (!startAt || !endAt) throw new Error("Заполните даты всех этапов размещения");
    if (dayjs(endAt).valueOf() <= dayjs(startAt).valueOf()) throw new Error("Окончание этапа должно быть позже начала");
    const budgetStartAt = fromInputLocalOptional(p.budgetStartAtLocal);
    const budgetEndAt = fromInputLocalOptional(p.budgetEndAtLocal);
    if ((budgetStartAt && !budgetEndAt) || (!budgetStartAt && budgetEndAt)) throw new Error("Заполните обе плановые даты этапа");
    if (budgetStartAt && budgetEndAt && dayjs(budgetEndAt).valueOf() <= dayjs(budgetStartAt).valueOf()) {
      throw new Error("Плановое окончание этапа должно быть позже начала");
    }
    const actualStartAt = fromInputLocalOptional(p.actualStartAtLocal);
    const actualEndAt = fromInputLocalOptional(p.actualEndAtLocal);
    if ((actualStartAt && !actualEndAt) || (!actualStartAt && actualEndAt)) throw new Error("Заполните обе фактические даты этапа");
    if (actualStartAt && actualEndAt && dayjs(actualEndAt).valueOf() <= dayjs(actualStartAt).valueOf()) {
      throw new Error("Фактическое окончание этапа должно быть позже начала");
    }
    return {
      origin: p.origin ?? "MANUAL",
      startAt,
      endAt,
      budgetStartAt,
      budgetEndAt,
      actualStartAt,
      actualEndAt,
      hangarId: p.hangarId || null,
      layoutId: p.layoutId || null,
      standId: p.standId || null,
      sortOrder: idx
    };
  });
}

function tatHours(start: string | Date | null | undefined, end: string | Date | null | undefined): number | null {
  if (!start || !end) return null;
  const s = dayjs(start);
  const e = dayjs(end);
  if (!s.isValid() || !e.isValid() || e.valueOf() <= s.valueOf()) return null;
  return Math.max(0, e.diff(s, "minute")) / 60;
}

function formatTat(start: string | Date | null | undefined, end: string | Date | null | undefined): string {
  const hours = tatHours(start, end);
  if (hours == null) return "—";
  const days = hours / 24;
  return String(Number(days.toFixed(days < 1 ? 1 : 0)));
}

function formatTatDetailed(start: string | Date | null | undefined, end: string | Date | null | undefined): string {
  const hours = tatHours(start, end);
  if (hours == null) return "—";
  return `${Number(hours.toFixed(1))} ч / ${Number((hours / 24).toFixed(2))} дн`;
}

/** Компактно: <24ч → «12ч», иначе → «2дн». */
function formatHoursDaysCompact(hours: number): string {
  if (hours < 24) return `${Number(hours.toFixed(1))}ч`;
  return `${Number((hours / 24).toFixed(1))}дн`;
}

/** Дельта: <24ч → «+12ч»/«−12ч», иначе → «+2дн»/«−2дн». */
function formatHoursDaysDelta(hours: number): string {
  const abs = Math.abs(hours);
  const sign = hours < 0 ? "−" : "+";
  if (abs < 24) return `${sign}${Number(abs.toFixed(1))}ч`;
  return `${sign}${Number((abs / 24).toFixed(1))}дн`;
}

function htmlEscape(v: unknown): string {
  return String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function openPrintableDocument(title: string, bodyHtml: string) {
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.setAttribute("aria-hidden", "true");
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument;
  const win = iframe.contentWindow;
  if (!doc || !win) {
    iframe.remove();
    alert("Не удалось подготовить документ для печати.");
    return;
  }

  doc.open();
  doc.write(`<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <title>${htmlEscape(title)}</title>
  <style>
    @page { size: A4 landscape; margin: 10mm; }
    * { box-sizing: border-box; }
    body { font-family: Arial, sans-serif; color: #0f172a; margin: 0; }
    h1 { font-size: 18px; margin: 0 0 6px; }
    .meta { color: #475569; font-size: 11px; margin-bottom: 10px; }
    table { width: 100%; border-collapse: collapse; font-size: 8.5px; }
    th, td { border: 1px solid #cbd5e1; padding: 4px 5px; vertical-align: top; }
    th { background: #f1f5f9; text-align: left; }
    tr:nth-child(even) td { background: #f8fafc; }
    .ganttSvg { width: 100%; height: auto; border: 1px solid #cbd5e1; border-radius: 8px; }
    .hint { color: #64748b; font-size: 10px; margin-top: 8px; }
  </style>
</head>
<body>
${bodyHtml}
<script>
  window.addEventListener("load", () => {
    setTimeout(() => window.print(), 150);
  });
</script>
</body>
</html>`);
  doc.close();

  const cleanup = () => {
    setTimeout(() => iframe.remove(), 500);
    window.removeEventListener("focus", cleanup);
  };
  win.addEventListener("afterprint", () => iframe.remove(), { once: true });
  window.addEventListener("focus", cleanup);
}

type Aircraft = {
  id: string;
  tailNumber: string;
  operatorId: string;
  typeId: string;
  operator?: { id: string; code?: string | null; name: string } | null;
  type?: { id: string; icaoType?: string | null; name: string } | null;
};
type AircraftTypeRef = { id: string; icaoType?: string | null; name: string };
type EventType = { id: string; code: string; name: string; color?: string | null; kind?: "EVENT" | "OCCUPANCY" | null };
type OperatorRef = { id: string; code?: string | null; name: string; isActive?: boolean };
type Hangar = { id: string; name: string; code?: string; station?: string | null; isPhysical?: boolean; isApron?: boolean };
type Layout = { id: string; name: string; hangarId: string; code?: string; capacitySummary?: string; standsSummary?: string; isCompatible?: boolean };
type Stand = { id: string; layoutId: string; code: string; name: string; isActive?: boolean; isCompatible?: boolean };
type AircraftTypePaletteRow = { id: string; operatorId: string; aircraftTypeId: string; color: string; isActive: boolean };
type DndStand = Stand & {
  hangarId: string;
  hangarName: string;
  hangarCode?: string;
  layoutName: string;
  layoutCode?: string;
  allowedAircraftTypes?: Array<{ aircraftTypeId?: string }>;
};

function slotMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function dndSlotStands(rows: DndStand[] | undefined): DndSlotStand[] {
  const out: DndSlotStand[] = [];
  const seen = new Set<string>();
  for (const stand of rows ?? []) {
    if (!stand.id || seen.has(stand.id)) continue;
    seen.add(stand.id);
    out.push({
      standId: stand.id,
      hangarId: stand.hangarId,
      layoutId: stand.layoutId,
      allowedAircraftTypeIds: (stand.allowedAircraftTypes ?? [])
        .map((link) => link.aircraftTypeId)
        .filter((id): id is string => Boolean(id))
    });
  }
  return out;
}

/** Занятость для подсветки берётся из брони, как её видит проверка переноса, а не из отфильтрованных полос. */
function eventSlotOccupants(events: EventRow[]): DndSlotOccupant[] {
  const out: DndSlotOccupant[] = [];
  for (const ev of events) {
    if (ev.status === "CANCELLED" || ev.status === "DELETED") continue;
    const placements = ev.placements ?? [];
    if (placements.length > 0) {
      for (const placement of placements) {
        if (placement.origin === "AUTO_GAP") continue;
        const reservation = (
          placement as EventPlacementRow & {
            reservation?: { standId?: string | null; layoutId?: string | null; startAt?: string; endAt?: string; stand?: { id?: string } | null };
          }
        ).reservation;
        const standId = reservation?.standId ?? reservation?.stand?.id ?? placement.standId ?? placement.stand?.id ?? "";
        const layoutId = reservation?.layoutId ?? placement.layoutId ?? placement.layout?.id ?? "";
        const hangarId =
          placement.hangarId ?? placement.hangar?.id ?? placement.layout?.hangarId ?? ev.hangar?.id ?? ev.layout?.hangarId ?? "";
        const reserved =
          reservation?.startAt && reservation?.endAt
            ? occupancyWindow(Date.parse(reservation.startAt), Date.parse(reservation.endAt), null, null)
            : occupancyWindow(
                Date.parse(placement.startAt),
                Date.parse(placement.endAt),
                slotMs(placement.actualStartAt),
                slotMs(placement.actualEndAt)
              );
        if (!standId || !layoutId || !hangarId || !reserved) continue;
        out.push({ eventId: ev.id, hangarId, layoutId, standId, startMs: reserved.startMs, endMs: reserved.endMs });
      }
      continue;
    }
    const reservation = ev.reservation as
      | (NonNullable<EventRow["reservation"]> & { standId?: string | null; layoutId?: string | null; startAt?: string; endAt?: string })
      | null
      | undefined;
    const standId = reservation?.standId ?? reservation?.stand?.id ?? "";
    const layoutId = reservation?.layoutId ?? ev.layout?.id ?? "";
    const hangarId = ev.hangar?.id ?? ev.layout?.hangarId ?? "";
    if (!standId || !layoutId || !hangarId) continue;
    const reserved =
      reservation?.startAt && reservation?.endAt
        ? occupancyWindow(Date.parse(reservation.startAt), Date.parse(reservation.endAt), null, null)
        : occupancyWindow(Date.parse(ev.startAt), Date.parse(ev.endAt), slotMs(ev.actualStartAt), slotMs(ev.actualEndAt));
    if (!reserved) continue;
    out.push({ eventId: ev.id, hangarId, layoutId, standId, startMs: reserved.startMs, endMs: reserved.endMs });
  }
  return out;
}

type GroupMode = "AIRCRAFT" | "HANGAR_STAND";
type GanttDisplayMode = "CURRENT" | "PLAN_FACT";
type TimelineTimeMode = "UTC" | "LOCAL";
type GanttPanelView = "DIAGRAM" | "TABLE";

type GanttFilters = {
  hangarIds: string[];
  operatorIds: string[];
  aircraftTypeIds: string[];
  aircraftIds: string[];
  eventTypeIds: string[];
  workshopIds: string[];
  statusIds: string[];
  planningKinds: Array<"PLANNED" | "UNPLANNED">;
  lineBases: LineBase[];
};

type GanttFilterKey = keyof GanttFilters;

type ExtraFilter = {
  key: string;
  selected: string[];
  from: string;
  to: string;
  text: string;
  bool: string[];
};

type ExtraControlKind = "bool" | "number" | "date" | "list" | "text";

const GANTT_DIAGRAM_FIELDS: PrimaryCatalogField[] = [
  { key: "gantt.level", label: "Уровень", group: "Поля диаграммы", excelColumn: "—", type: "string" },
  { key: "gantt.layout", label: "Вариант расстановки", group: "Поля диаграммы", excelColumn: "—", type: "string" },
  { key: "gantt.overlap", label: "Нахлёст", group: "Поля диаграммы", excelColumn: "—", type: "boolean" },
  { key: "gantt.lb", label: "Контур L/B", group: "Поля диаграммы", excelColumn: "—", type: "string" }
];

const PINNED_FILTER_KEYS = new Set(["primary.af", "primary.h", "primary.g", "primary.k", "primary.ah", "primary.ai"]);

const TOOLBAR_ROW_HEIGHT = 58;
const MAX_TOOLBAR_ROWS = 8;

function toolbarRowId(index: number): string {
  return `row${index}`;
}

const DEFAULT_TILE_ROWS = [
  ["reset", "copy", "create", "dnd", "view", "inds", "period", "hangar", "aircraft-type", "aircraft", "event-type", "workshop", "status"],
  ["cursor", "add-field"]
];

const FIXED_TILE_IDS = new Set(DEFAULT_TILE_ROWS.flat());

function tileRowsFrom(stored: unknown): unknown[][] {
  const source = stored && typeof stored === "object" ? stored as Record<string, unknown> : {};
  if (Array.isArray(source.rows)) return source.rows.filter((row): row is string[] => Array.isArray(row));
  const legacy = [source.top, source.middle ?? source.bottom, Array.isArray(source.middle) ? source.bottom : []]
    .filter((row): row is unknown[] => Array.isArray(row));
  return legacy.length ? legacy : DEFAULT_TILE_ROWS;
}

function occupiedTileRows(rows: string[][]): number {
  let last = 0;
  rows.forEach((row, index) => {
    if (row.length) last = index;
  });
  return last + 1;
}

function visibleToolbarRows(rows: string[][], toolbarHeight: number | null): number {
  if (toolbarHeight == null) return occupiedTileRows(rows);
  return Math.max(occupiedTileRows(rows), Math.min(rows.length, Math.round(toolbarHeight / TOOLBAR_ROW_HEIGHT)));
}

function normalizeTileRows(stored: unknown, extraKeys: string[], toolbarHeight: number | null = null): string[][] {
  const rows = tileRowsFrom(stored).map(() => [] as string[]);
  if (!rows.length) rows.push([]);
  const seen = new Set<string>();
  tileRowsFrom(stored).forEach((list, index) => {
    for (const raw of list) {
      if (typeof raw !== "string" || seen.has(raw)) continue;
      const extraKey = raw.startsWith("extra:") ? raw.slice(6) : "";
      if (!(extraKey ? extraKeys.includes(extraKey) : FIXED_TILE_IDS.has(raw))) continue;
      rows[Math.min(index, rows.length - 1)].push(raw);
      seen.add(raw);
    }
  });
  const placeNewTile = (id: string) => {
    if (seen.has(id)) return;
    const anchor = rows.findIndex((row) => row.includes("add-field"));
    const visibleEnd = Math.max(0, visibleToolbarRows(rows, toolbarHeight) - 1);
    const target = anchor >= 0 ? Math.min(anchor, visibleEnd) : visibleEnd;
    const at = rows[target].indexOf("add-field");
    rows[target].splice(at >= 0 ? at + 1 : rows[target].length, 0, id);
    seen.add(id);
  };
  for (const id of [...DEFAULT_TILE_ROWS.flat(), ...extraKeys.map((key) => `extra:${key}`)]) placeNewTile(id);
  return rows;
}

function resizeTileRows(rows: string[][], count: number): string[][] {
  const next = rows.slice(0, count).map((row) => [...row]);
  while (next.length < count) next.push([]);
  for (const id of rows.slice(count).flat()) next[count - 1].push(id);
  return next;
}

const DROP_ROW_HEIGHT = 50;
const DROP_ROW_GAP = 8;

function toolbarContentBottom(toolbar: HTMLElement, includeDropRow: boolean, pad = 4): number {
  const rect = toolbar.getBoundingClientRect();
  const padBottom = parseFloat(getComputedStyle(toolbar).paddingBottom) || 0;
  let bottom = 0;
  toolbar.querySelectorAll<HTMLElement>(".ganttToolbarRow [data-tile]").forEach((tile) => {
    bottom = Math.max(bottom, tile.getBoundingClientRect().bottom - rect.top);
  });
  if (includeDropRow && toolbar.querySelector(".ganttToolbarRowDrop")) bottom += DROP_ROW_GAP + DROP_ROW_HEIGHT;
  return Math.ceil(Math.max(60, bottom + padBottom + pad));
}

function trimEmptyTileRows(rows: string[][]): string[][] {
  const occupied = occupiedTileRows(rows);
  return rows.length > occupied ? rows.slice(0, Math.max(occupied, 1)) : rows;
}

/** В режиме правки снизу всегда есть пустая строка: фильтр можно опустить, даже если сверху ещё есть место. */
function ensureTrailingDropRow(rows: string[][]): string[][] {
  if (!rows.length) return [[]];
  if (rows[rows.length - 1].length === 0) return rows;
  return [...rows, []];
}

function moveToolbarTile(rows: string[][], dragId: string, targetRow: number, targetIndex: number): string[][] {
  const next = rows.map((row) => row.filter((id) => id !== dragId));
  while (next.length <= targetRow) next.push([]);
  const row = Math.max(0, Math.min(targetRow, next.length - 1));
  next[row].splice(Math.max(0, Math.min(targetIndex, next[row].length)), 0, dragId);
  const compact = next.filter((ids) => ids.length > 0);
  const result = compact.length ? compact : [[]];
  return result.length === rows.length && result.every((ids, index) => ids.join("|") === rows[index].join("|"))
    ? rows
    : result;
}

const SHORT_FIELD_GROUP: Record<string, string> = {
  "Плановая трудоемкость WP согласно MPS": "MPS",
  "Фактическая трудоемкость WP (завершенное)": "Факт WP",
  "Фиксированная стоимость WP (План)": "Стоимость план",
  "T&M (План)": "T&M план",
  "Трудоемкость на обеспечение доступа (План)": "Доступ план",
  "Трудоемкость на NRC (План)": "NRC план",
  "Трудоемкость на ADD (План)": "ADD план",
  "Фиксированная стоимость (Факт)": "Стоимость факт",
  "T&M (Факт)": "T&M факт",
  "Фактические данные NRC (Факт)": "NRC факт",
  "Фактические данные ADD (Факт)": "ADD факт",
  "Трудоемкость (Бюджет)": "Бюджет",
  "Фактическая трудоемкость по подразделениям": "Подразд."
};

const AMBIGUOUS_FIELD_LABELS = new Set([
  "ME",
  "AV",
  "INT",
  "NDT",
  "SHOP",
  "CabRep",
  "TOTAL",
  "MAIN",
  "NRC",
  "Статус",
  "Прирост %",
  "Без учета SHOP",
  "С учетом SHOP"
]);

function catalogFieldTitle(field: PrimaryCatalogField | undefined, fallback: string): string {
  if (!field) return fallback;
  const label = field.label || field.key;
  const group = field.group ?? "";
  if (AMBIGUOUS_FIELD_LABELS.has(label) && SHORT_FIELD_GROUP[group]) return `${SHORT_FIELD_GROUP[group]} · ${label}`;
  return label;
}

function extraControlKind(field: PrimaryCatalogField | undefined, uniqueCount: number): ExtraControlKind {
  const type = field?.type ?? "string";
  if (type === "boolean") return "bool";
  if (type === "number" || type === "integer" || type === "percent") return "number";
  if (type === "date" || type === "datetime") return "date";
  if (uniqueCount > 0 && uniqueCount <= 12) return "list";
  return "text";
}

function extraFilterActive(kind: ExtraControlKind, ef: ExtraFilter): boolean {
  if (kind === "list") return ef.selected.length > 0;
  if (kind === "bool") return ef.bool.length > 0;
  if (kind === "text") return Boolean(ef.text.trim());
  return Boolean(ef.from || ef.to);
}

function isoDatePrefix(value: unknown): string {
  if (value == null || value === "") return "";
  if (typeof value === "string") {
    const iso = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
    if (iso) return iso[1] ?? "";
    const ru = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(value.trim());
    if (ru) return `${ru[3]}-${ru[2]!.padStart(2, "0")}-${ru[1]!.padStart(2, "0")}`;
  }
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) return "";
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Сырое значение поля события: primary-table, иначе нативные реквизиты диаграммы. */
function eventFieldRaw(ev: EventRow, key: string, primaryByEventId: Map<string, Record<string, unknown>>): unknown {
  const row = primaryByEventId.get(ev.id);
  if (row && key in row && row[key] != null && row[key] !== "") return row[key];
  if (key === "gantt.level") return ev.level ?? "";
  if (key === "gantt.layout") return ev.layout?.name ?? "";
  if (key === "gantt.overlap") return Boolean(ev.allowOverlap);
  if (key === "gantt.lb") return eventLineBase(ev);
  if (key === "primary.g") return ev.aircraft?.tailNumber ?? "";
  if (key === "primary.h") return ev.aircraft?.type?.name ?? "";
  if (key === "primary.e") return ev.aircraft?.operator?.name ?? "";
  if (key === "primary.k") return ev.eventType?.name ?? "";
  if (key === "primary.af") return ev.hangar?.name || "Без ангара";
  if (key === "primary.ah") return ev.workshop?.name ?? "";
  if (key === "primary.ai") return ev.status ?? "";
  if (key === "primary.ag") return ev.reservation?.stand?.code ?? "";
  if (key === "primary.gi") return ev.deadlineAt ?? "";
  if (key === "primary.y" || key === "primary.x") return ev.startAt;
  if (key === "primary.z" || key === "primary.aa") return ev.endAt;
  return row?.[key];
}

function displayFieldValue(raw: unknown, kind: ExtraControlKind): string {
  if (raw == null || raw === "") return "";
  if (typeof raw === "boolean" || kind === "bool") return raw === true || raw === "true" || raw === "Да" ? "Да" : "Нет";
  if (kind === "date") return isoDatePrefix(raw);
  return String(raw);
}

function matchesExtraFilter(
  ev: EventRow,
  ef: ExtraFilter,
  kind: ExtraControlKind,
  primaryByEventId: Map<string, Record<string, unknown>>
): boolean {
  if (!extraFilterActive(kind, ef)) return true;
  const raw = eventFieldRaw(ev, ef.key, primaryByEventId);
  if (kind === "list") return ef.selected.includes(displayFieldValue(raw, "text"));
  if (kind === "bool") {
    const label = raw === true || raw === "true" || raw === "Да" ? "Да" : raw === false || raw === "false" || raw === "Нет" ? "Нет" : "";
    return ef.bool.includes(label);
  }
  if (kind === "text") return String(raw ?? "").toLocaleLowerCase("ru").includes(ef.text.trim().toLocaleLowerCase("ru"));
  if (raw == null || raw === "") return false;
  if (kind === "number") {
    const n = Number(raw);
    if (!Number.isFinite(n)) return false;
    if (ef.from !== "" && n < Number(ef.from)) return false;
    if (ef.to !== "" && n > Number(ef.to)) return false;
    return true;
  }
  const d = isoDatePrefix(raw);
  if (!d) return false;
  if (ef.from && d < ef.from) return false;
  if (ef.to && d > ef.to) return false;
  return true;
}

const APRON_STAND_LABEL = "МС";

type TowKind = "IN" | "OUT" | "TRANSFER";

type PendingTowWrite = {
  kind: "add" | "edit";
  towId?: string;
  startAt: string;
  endAt: string;
  placementId: string | null;
  fromLabel: string;
  toLabel: string;
};

function standCodeForLayout(standId: string, layoutId: string, standsByLayout: Map<string, Stand[]>): string {
  if (!standId || !layoutId) return "";
  return (standsByLayout.get(layoutId) ?? []).find((s) => s.id === standId)?.code ?? "";
}

function towLabelsForKind(
  kind: TowKind,
  target: PlacementDraft | undefined,
  previous: PlacementDraft | undefined,
  standsByLayout: Map<string, Stand[]>
): { fromLabel: string; toLabel: string } {
  const toStand = target ? standCodeForLayout(target.standId, target.layoutId, standsByLayout) : "";
  const fromStand = previous ? standCodeForLayout(previous.standId, previous.layoutId, standsByLayout) : "";
  if (kind === "OUT") return { fromLabel: toStand || APRON_STAND_LABEL, toLabel: APRON_STAND_LABEL };
  if (kind === "TRANSFER") return { fromLabel: fromStand || APRON_STAND_LABEL, toLabel: toStand || APRON_STAND_LABEL };
  return { fromLabel: APRON_STAND_LABEL, toLabel: toStand };
}

function towKindFromLabels(fromLabel?: string | null, toLabel?: string | null): TowKind {
  const from = String(fromLabel ?? "").trim();
  const to = String(toLabel ?? "").trim();
  const fromApron = !from || from === APRON_STAND_LABEL;
  const toApron = to === APRON_STAND_LABEL;
  if (!fromApron && toApron) return "OUT";
  if (!fromApron && !toApron && to) return "TRANSFER";
  return "IN";
}

type DndDisplaceChange = {
  eventId: string;
  label: string;
  role: "move" | "displace";
  currentPlace: string;
  nextPlace: string;
  currentStartAt: string;
  currentEndAt: string;
  nextStartAt: string;
  nextEndAt: string;
  currentStatus: string;
  nextStatus: string;
};

type DndMoveRequest = {
  eventId: string;
  hangarId: string;
  baseUpdatedAt: string;
  bumpOnConflict: boolean;
  bumpedEventId?: string;
  layoutId?: string;
  standId?: string;
  /** Подписи событий, которые будут смещены. На сервер не отправляются. */
  bumpedEventLabels?: string[];
  /** Снимок предварительных изменений для диалога. На сервер не отправляется. */
  displaceChanges?: DndDisplaceChange[];
  /** Было → стало для окна причины. На сервер не отправляется. */
  reasonPreview?: DndReasonPreviewInput[];
};
type DndPlaceRequest = DndMoveRequest & { startAt: string; endAt: string };
type DndBatchPlaceRequest = {
  eventIds: string[];
  hangarId: string;
  startAt: string;
  endAt: string;
  versions: Array<{ eventId: string; baseUpdatedAt: string }>;
  /** Было → стало для окна причины. На сервер не отправляется. */
  reasonPreview?: DndReasonPreviewInput[];
};

type DndDragItem = { eventId: string; origStartMs: number; origEndMs: number };

type DndPtrDrag = {
  eventId: string;
  eventIds: string[];
  mode: "move";
  started: boolean;
  startClientX: number;
  startClientY: number;
  grabOffsetPx: number;
  origStartMs: number;
  origEndMs: number;
  originHangarId: string;
  originRowKey: string;
  items: DndDragItem[];
};

type DndPreviewBar = { startAt: string; endAt: string; x: number; w: number };

type DndPtrPreview = DndPreviewBar & {
  envelopeStartAt: string;
  envelopeEndAt: string;
  envelopeX: number;
  envelopeW: number;
  bars: DndPreviewBar[];
};

type DndPtrTarget = {
  hangarId: string;
  rowKey: string;
  intent: "move" | "bump";
  standId?: string;
  layoutId?: string;
  bumpedEventIds?: string[];
  bumpedEventLabels?: string[];
  displaceChanges?: DndDisplaceChange[];
  displaceBlockedLabel?: string;
  /** Схема цели противоречит уже занятой схеме ангара. На сервер не отправляется. */
  layoutBlockedReason?: string;
};

type EditorSection = "warnings" | "main" | "periods" | "place" | "tows" | "notes" | "labor" | "history";

const EVENT_CARD_SECTION_IDS: EditorSection[] = ["warnings", "main", "periods", "place", "tows", "notes", "labor", "history"];
const DEFAULT_OPEN_SECTIONS: EditorSection[] = ["warnings", "main", "periods", "place", "tows", "notes", "labor"];
const EVENT_CARD_SECTIONS_PREFIX = "hangarPlanning:eventCardSections:";

function readCardSections(userId: string | undefined): EditorSection[] {
  if (!userId || typeof window === "undefined") return [...DEFAULT_OPEN_SECTIONS];
  try {
    const raw = window.localStorage.getItem(EVENT_CARD_SECTIONS_PREFIX + userId);
    if (raw == null) return [...DEFAULT_OPEN_SECTIONS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_OPEN_SECTIONS];
    const allowed = new Set<string>(EVENT_CARD_SECTION_IDS);
    return parsed.filter((id): id is EditorSection => typeof id === "string" && allowed.has(id));
  } catch {
    return [...DEFAULT_OPEN_SECTIONS];
  }
}

function writeCardSections(userId: string | undefined, sections: EditorSection[]) {
  if (!userId || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(EVENT_CARD_SECTIONS_PREFIX + userId, JSON.stringify(sections));
  } catch {
    // ignore
  }
}

function SectionDigit(props: { index: number; label: string; warn?: boolean; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={`evSectionNavBtn${props.open ? " evSectionNavBtnActive" : ""}${props.warn && !props.open ? " evSectionNavBtnWarn" : ""}`}
      title={props.open ? `Скрыть: ${props.label}` : `Показать: ${props.label}`}
      aria-expanded={props.open}
      aria-controls={`ev-section-${EVENT_CARD_SECTION_IDS[props.index]}`}
      aria-label={`${props.index + 1}. ${props.label}`}
      onClick={props.onToggle}
    >
      <span className="evSectionNavNum">{props.index + 1}</span>
      <span className="evSectionNavLabel">{props.label}</span>
    </button>
  );
}

type EditorDraft = {
  id?: string;
  title: string;
  level: "STRATEGIC" | "OPERATIONAL";
  status: EventStatusCode | string;
  planningKind: "PLANNED" | "UNPLANNED";
  aircraftId: string;
  virtualOperatorId: string;
  virtualTypeId: string;
  eventTypeId: string;
  normalizedFormDetail: string;
  startAtLocal: string; // YYYY-MM-DDTHH:mm
  endAtLocal: string; // YYYY-MM-DDTHH:mm
  budgetStartAtLocal: string;
  budgetEndAtLocal: string;
  actualStartAtLocal: string;
  actualEndAtLocal: string;
  notes: string;
  comment: string;
  towInfo: string;
  hangarId: string; // optional, "" means null
  workshopId: string; // optional, "" means null
  layoutId: string; // optional, "" means null
  standId: string; // пусто — место не назначено, слот не занят
  allowOverlap: boolean;
  lineBase: LineBase | "";
  deadlineAtLocal: string;
  multiPlacement: boolean;
  autoFillGapPlacements: boolean;
  placements: PlacementDraft[];
  baseUpdatedAt?: string;
};

type ParkedEditorSession = GanttEditorSession<EditorDraft, TowDraftRow>;

function aircraftDraftFromEvent(ev: EventRow): Pick<EditorDraft, "aircraftId" | "virtualOperatorId" | "virtualTypeId"> {
  const aircraftId = String((ev.aircraft as { id?: string } | null | undefined)?.id ?? (ev as { aircraftId?: string }).aircraftId ?? "");
  if (aircraftId) return { aircraftId, virtualOperatorId: "", virtualTypeId: "" };
  const virtual = ev.virtualAircraft;
  if (virtual) {
    return {
      aircraftId: VIRTUAL_AIRCRAFT_OPTION_ID,
      virtualOperatorId: virtual.operatorId ?? "",
      virtualTypeId: virtual.aircraftTypeId ?? ""
    };
  }
  return { aircraftId: "", virtualOperatorId: "", virtualTypeId: "" };
}

type EventAudit = {
  id: string;
  eventId: string;
  action: "CREATE" | "UPDATE" | "RESERVE" | "UNRESERVE";
  actor: string;
  reason?: string | null;
  changeReasonIds?: string[] | null;
  changeReasonNames?: string[] | null;
  changeReasonComment?: string | null;
  changes?: any;
  createdAt: string;
};

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

function timelineDate(value: string | Date | number, mode: TimelineTimeMode): dayjs.Dayjs {
  if (mode === "UTC") return dayjs.utc(value);
  // Date-only (календарный день с type=date) → полночь MSK
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const iso = startOfMskDayIso(value);
    return dayjs(iso ?? value).utcOffset(MSK_OFFSET_MINUTES);
  }
  // Абсолютный инстант → показать wall clock MSK
  return dayjs(value).utcOffset(MSK_OFFSET_MINUTES);
}

function formatTimelineDate(value: string | Date | null | undefined, mode: TimelineTimeMode): string {
  if (!value) return "—";
  const d = timelineDate(value, mode);
  return d.isValid() ? d.format("DD.MM.YYYY HH:mm") : "—";
}

/** Точка курсора на шкале: 18.Nov.2026 20:47:13 Wednesday */
function formatGanttCursor(d: dayjs.Dayjs): string {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.date())}.${months[d.month()] ?? d.format("MMM")}.${d.year()} ${pad(d.hour())}:${pad(d.minute())}:${pad(d.second())} ${weekdays[d.day()] ?? ""}`;
}

function timelineInstant(ms: number, mode: TimelineTimeMode): dayjs.Dayjs {
  return mode === "UTC" ? dayjs.utc(ms) : dayjs(ms).utcOffset(MSK_OFFSET_MINUTES);
}

const GANTT_MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Пиксель шкалы → абсолютное время. dayjs.add(дробное, "day") округляет до целых суток. */
function timelineMsAtX(from: dayjs.Dayjs, x: number, dayWidth: number): number {
  return from.valueOf() + (x / Math.max(dayWidth, 1e-6)) * GANTT_MS_PER_DAY;
}

function calcBarXW(params: {
  startAt: string;
  endAt: string;
  from: dayjs.Dayjs;
  dayWidth: number;
  canvasWidth: number;
  timeMode?: TimelineTimeMode;
}): { x: number; w: number; leftRaw: number; rightRaw: number } | null {
  const mode = params.timeMode ?? "LOCAL";
  const s = timelineDate(params.startAt, mode);
  const e = timelineDate(params.endAt, mode);
  if (!s.isValid() || !e.isValid()) return null;
  if (e.valueOf() <= s.valueOf()) return null;

  const leftRaw = s.diff(params.from, "day", true) * params.dayWidth;
  const rightRaw = e.diff(params.from, "day", true) * params.dayWidth;

  const x = clamp(leftRaw, 0, params.canvasWidth);
  const r = clamp(rightRaw, 0, params.canvasWidth);
  const visible = r - x;
  if (!(visible > 0)) return null;

  // минимальная ширина для кликабельности, но без "вылета" за канвас;
  // на очень мелком зуме допускаем меньший минимум, чтобы не раздувать короткие события.
  const minBar = params.dayWidth < 2 ? 3 : 6;
  // визуальный зазор 1 px между примыкающими полосами, чтобы соседние события
  // не сливались (актуально на мелком зуме, где события могут идти встык).
  const desired = Math.max(minBar, visible > minBar ? visible - 1 : visible);
  const w = clamp(desired, minBar, Math.max(minBar, params.canvasWidth - x));
  return { x, w, leftRaw, rightRaw };
}

function dndPreviewBarGeom(params: {
  startMs: number;
  endMs: number;
  from: dayjs.Dayjs;
  dayWidth: number;
  canvasWidth: number;
  timeMode: TimelineTimeMode;
}): DndPreviewBar {
  const startAt = new Date(params.startMs).toISOString();
  const endAt = new Date(params.endMs).toISOString();
  const g = calcBarXW({
    startAt,
    endAt,
    from: params.from,
    dayWidth: params.dayWidth,
    canvasWidth: params.canvasWidth,
    timeMode: params.timeMode
  });
  if (g) return { startAt, endAt, x: g.x, w: g.w };
  const leftRaw = ((params.startMs - params.from.valueOf()) / (24 * 60 * 60 * 1000)) * params.dayWidth;
  const rightRaw = ((params.endMs - params.from.valueOf()) / (24 * 60 * 60 * 1000)) * params.dayWidth;
  const x = clamp(leftRaw, 0, params.canvasWidth);
  const r = clamp(rightRaw, 0, params.canvasWidth);
  return { startAt, endAt, x, w: Math.max(6, r - x) };
}

function dndItemsForSelection(selectedIds: string[], grabbed: EventRow, allEvents: EventRow[]): DndDragItem[] {
  const byId = new Map<string, EventRow>();
  byId.set(grabbed.id, grabbed);
  for (const e of allEvents) if (!byId.has(e.id)) byId.set(e.id, e);
  const items: DndDragItem[] = [];
  const seen = new Set<string>();
  for (const id of selectedIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const e = byId.get(id);
    if (!e) continue;
    const origStartMs = dayjs(e.startAt).valueOf();
    const origEndMs = dayjs(e.endAt).valueOf();
    if (!Number.isFinite(origStartMs) || !Number.isFinite(origEndMs) || origEndMs <= origStartMs) continue;
    items.push({ eventId: id, origStartMs, origEndMs });
  }
  if (items.length > 0) return items;
  return [
    {
      eventId: grabbed.id,
      origStartMs: dayjs(grabbed.startAt).valueOf(),
      origEndMs: dayjs(grabbed.endAt).valueOf()
    }
  ];
}

function formatDndRangeLabel(startAt: string, endAt: string, mode: TimelineTimeMode): string {
  return `${formatTimelineDate(startAt, mode)} → ${formatTimelineDate(endAt, mode)}`;
}

/** Подбор внутренних отступов .bar в зависимости от фактической ширины. */
function barPaddingStyle(w: number): React.CSSProperties {
  if (w < 12) return { padding: 0 };
  if (w < 36) return { paddingLeft: 2, paddingRight: 2 };
  return {};
}

/** Показывать ли подпись внутри полосы. На узких — только нативный title (tooltip). */
function canShowBarTitle(w: number) {
  return w >= 36;
}

function renderTowBreaks(params: {
  ev: EventRow;
  barW: number;
  barStartAt: string;
  barEndAt: string;
  barLeftPx: number;
  barRightPx: number;
  canvasWidth: number;
  dayWidth: number;
  timeMode: TimelineTimeMode;
}) {
  const segs = params.ev.towSegments ?? [];
  if (segs.length === 0 || !(params.barW > 0)) return null;
  const barStartMs = timelineDate(params.barStartAt, params.timeMode).valueOf();
  const barEndMs = timelineDate(params.barEndAt, params.timeMode).valueOf();
  if (!Number.isFinite(barStartMs) || !Number.isFinite(barEndMs)) return null;
  const visible = clippedBarTime({
    barStartMs,
    barEndMs,
    barLeftPx: params.barLeftPx,
    barRightPx: params.barRightPx,
    canvasWidth: params.canvasWidth
  });

  const out: React.ReactNode[] = [];
  for (const s of segs) {
    const towStartMs = timelineDate(s.startAt, params.timeMode).valueOf();
    const towEndMs = timelineDate(s.endAt, params.timeMode).valueOf();
    const rect = towOverlayRect({
      barStartMs,
      barEndMs,
      barW: params.barW,
      towStartMs,
      towEndMs,
      minPx: Math.min(params.barW, params.dayWidth < 2 ? 2 : 5),
      visibleStartMs: visible.startMs,
      visibleEndMs: visible.endMs
    });
    if (!rect) continue;
    out.push(
      <div
        key={`tow:${s.id}`}
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          width: rect.width,
          boxSizing: "border-box",
          ...(rect.anchor === "end" ? { right: 0 } : { left: rect.left }),
          background: "rgba(239, 68, 68, 0.95)",
          borderLeft: "1px solid rgba(255,255,255,0.95)",
          borderRight: "1px solid rgba(255,255,255,0.95)",
          zIndex: 4,
          pointerEvents: "none"
        }}
        title="Буксировка"
      />
    );
  }
  return out.length ? out : null;
}

function renderPlacementBreaks(params: {
  ev: EventRow;
  barX: number;
  barW: number;
  from: dayjs.Dayjs;
  dayWidth: number;
  canvasWidth: number;
  timeMode: TimelineTimeMode;
}) {
  const placements = params.ev.placements ?? [];
  if (placements.length < 2) return null;
  return placements
    .slice(1)
    .map((p, idx) => {
      const seg = calcBarXW({
        startAt: p.startAt,
        endAt: p.endAt,
        from: params.from,
        dayWidth: params.dayWidth,
        canvasWidth: params.canvasWidth,
        timeMode: params.timeMode
      });
      if (!seg) return null;
      const left = clamp(seg.x - params.barX, 0, params.barW);
      return (
        <div
          key={`placement-break:${p.id ?? idx}`}
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left,
            borderLeft: "2px dashed rgba(255,255,255,0.95)",
            zIndex: 1,
            pointerEvents: "none"
          }}
          title="Смена ангара"
        />
      );
    })
    .filter(Boolean);
}

function eventPlanningKind(ev: EventRow): "PLANNED" | "UNPLANNED" {
  if (ev.planningKind === "PLANNED" || ev.planningKind === "UNPLANNED") return ev.planningKind;
  return ev.budgetStartAt && ev.budgetEndAt ? "PLANNED" : "UNPLANNED";
}

function eventMatchesGanttFilters(ev: EventRow, filters: GanttFilters, skip?: GanttFilterKey): boolean {
  if (skip !== "hangarIds" && !eventMatchesHangarFilter(ev, filters.hangarIds)) return false;
  if (skip !== "aircraftTypeIds") {
    if (filters.aircraftTypeIds.length > 0 && !filters.aircraftTypeIds.includes(eventAircraftTypeId(ev))) return false;
  }
  if (skip !== "operatorIds") {
    if (filters.operatorIds.length > 0 && !filters.operatorIds.includes(String(eventOperatorId(ev)))) return false;
  }
  if (skip !== "aircraftIds") {
    if (filters.aircraftIds.length > 0 && !filters.aircraftIds.includes(eventAircraftId(ev))) return false;
  }
  if (skip !== "eventTypeIds") {
    if (filters.eventTypeIds.length > 0 && !filters.eventTypeIds.includes(eventEventTypeId(ev))) return false;
  }
  if (skip !== "workshopIds") {
    if (filters.workshopIds.length > 0 && !filters.workshopIds.includes(eventWorkshopId(ev))) return false;
  }
  if (skip !== "statusIds") {
    if (filters.statusIds.length > 0 && !filters.statusIds.includes(eventStatusId(ev))) return false;
  }
  if (skip !== "planningKinds") {
    if (filters.planningKinds.length > 0 && !filters.planningKinds.includes(eventPlanningKind(ev))) return false;
  }
  if (skip !== "lineBases") {
    if (filters.lineBases.length > 0) {
      const lb = eventLineBase(ev);
      if (!lb || !filters.lineBases.includes(lb)) return false;
    }
  }
  return true;
}

function displayPeriodForMode(ev: EventRow, mode: GanttDisplayMode): { startAt: string; endAt: string; source: "Опер." | "Факт" } {
  if (mode === "CURRENT" && ev.actualStartAt && ev.actualEndAt) {
    return { startAt: ev.actualStartAt, endAt: ev.actualEndAt, source: "Факт" };
  }
  return { startAt: ev.startAt, endAt: ev.endAt, source: "Опер." };
}

/** Интервал для раскладки строк: должен совпадать с тем, что реально рисуется на Гантте. */
function eventPackRangeMs(ev: EventRow, mode: GanttDisplayMode): { startMs: number; endMs: number } {
  if (mode === "PLAN_FACT") {
    const starts = [ev.startAt, ev.actualStartAt]
      .filter(Boolean)
      .map((d) => Date.parse(String(d)))
      .filter((n) => Number.isFinite(n));
    const ends = [ev.endAt, ev.actualEndAt]
      .filter(Boolean)
      .map((d) => Date.parse(String(d)))
      .filter((n) => Number.isFinite(n));
    if (starts.length && ends.length) {
      return { startMs: Math.min(...starts), endMs: Math.max(...ends) };
    }
  }
  const period = displayPeriodForMode(ev, mode);
  return { startMs: Date.parse(period.startAt), endMs: Date.parse(period.endAt) };
}

function displayTatForMode(ev: EventRow, mode: GanttDisplayMode): { label: string; source: "Опер." | "Факт" } {
  const period = displayPeriodForMode(ev, mode);
  return { label: formatTat(period.startAt, period.endAt), source: period.source };
}

function operationalTat(ev: EventRow) {
  return { label: formatTat(ev.startAt, ev.endAt), source: "Опер." };
}

function factTone(ev: EventRow): "good" | "warn" | "bad" {
  const actualHours = tatHours(ev.actualStartAt, ev.actualEndAt);
  const operationalHours = tatHours(ev.startAt, ev.endAt);
  if (actualHours == null || operationalHours == null || !ev.actualEndAt) return "warn";
  const endsLater = dayjs(ev.actualEndAt).valueOf() > dayjs(ev.endAt).valueOf();
  const tatLonger = actualHours > operationalHours;
  if (endsLater && tatLonger) return "bad";
  if (!endsLater && !tatLonger) return "good";
  return "warn";
}

function factToneLabel(tone: "good" | "warn" | "bad") {
  if (tone === "bad") return "Факт позже плана, TAT больше";
  if (tone === "good") return "Факт в срок, TAT не больше плана";
  return "Факт требует внимания";
}

/** Факт TAT и дельта к оперативному плану: «2дн (+12ч)» / «18ч (−3ч)». */
function factTatLabel(ev: EventRow): string | null {
  const actualHours = tatHours(ev.actualStartAt, ev.actualEndAt);
  const operationalHours = tatHours(ev.startAt, ev.endAt);
  if (actualHours == null || operationalHours == null) return null;
  return `${formatHoursDaysCompact(actualHours)} (${formatHoursDaysDelta(actualHours - operationalHours)})`;
}

const EXIT_TIME_LABEL_WIDTH = 42;
const EXIT_TIME_LABEL_GAP = 4;
const ENTRY_TIME_LABEL_WIDTH = 42;
const ENTRY_TIME_LABEL_GAP = 4;
const MIN_GANTT_LABEL_WIDTH = 160;
const MAX_GANTT_LABEL_WIDTH = 720;
/** Ниже порога левая ось показывает коды вместо наименований. */
const AXIS_CODES_BELOW_WIDTH = 210;
const MIN_FIT_DAY_WIDTH = 0.25;

function canShowBarEdgeTimeLabel(zoom: ZoomLevel) {
  return zoom === "hour" || zoom === "day";
}

function exitTimeLabel(ev: EventRow, mode: TimelineTimeMode) {
  return timelineDate(ev.actualEndAt ?? ev.endAt, mode).format("HH:mm");
}

function exitTimeTitle(ev: EventRow, mode: TimelineTimeMode) {
  return ev.actualEndAt
    ? `Фактическое время окончания: ${formatTimelineDate(ev.actualEndAt, mode)}`
    : `Плановое время окончания: ${formatTimelineDate(ev.endAt, mode)}`;
}

function entryTimeLabel(ev: EventRow, mode: TimelineTimeMode) {
  return timelineDate(ev.actualStartAt ?? ev.startAt, mode).format("HH:mm");
}

function entryTimeTitle(ev: EventRow, mode: TimelineTimeMode) {
  return ev.actualStartAt
    ? `Фактическое время начала: ${formatTimelineDate(ev.actualStartAt, mode)}`
    : `Плановое время начала: ${formatTimelineDate(ev.startAt, mode)}`;
}

function BarStatusStripe(props: { status: string; catalog?: EventStatusCatalogItem[] }) {
  const color = ganttStatusStripeColor(props.status, props.catalog);
  if (!color) return null;
  return <span className="barStatusStripe" style={{ background: color }} aria-hidden="true" />;
}

// Образец бара статуса для легенды — использует тот же barVisualStyle,
// что и фактический рендер событий, поэтому легенда всегда синхронна с UI.
function LegendStatus(props: { status: string; baseColor: string; label: string; catalog?: EventStatusCatalogItem[] }) {
  const visual = barVisualStyle(props.status, props.baseColor);
  return (
    <span className="ganttLegendItem">
      <span
        className="legendBar legendBarSample"
        aria-hidden="true"
        style={{
          ...visual,
          width: 56,
          height: 16,
          borderRadius: 6,
          boxSizing: "border-box",
          margin: 3
        }}
      >
        <BarStatusStripe status={props.status} catalog={props.catalog} />
      </span>
      <span>{props.label}</span>
    </span>
  );
}

function formatRowLabel(ev: EventRow) {
  return ev.eventType?.name ?? "";
}

function placementLabel(ev: EventRow) {
  return [ev.hangar?.name, ev.reservation?.stand?.code ?? ev.layout?.name].filter(Boolean).join(" / ") || "Без места";
}

function hangarAssignedOnBar(ev: EventRow) {
  return Boolean(String(ev.hangar?.id ?? ev.layout?.hangarId ?? "").trim() || String(ev.hangar?.name ?? "").trim());
}

function stageLabel(ev: EventRow) {
  if (ev.placementOrigin === "AUTO_GAP" || !hangarAssignedOnBar(ev)) return "без ангара";
  if (ev.segmentKey) return placementLabel(ev);
  const stages = (ev.placements ?? []).filter((p) => (p.origin ?? "MANUAL") !== "AUTO_GAP");
  if (stages.length > 1) {
    return stages
      .map((p) => [p.hangar?.name, p.stand?.code].filter(Boolean).join(" / ") || "без ангара")
      .join(" → ");
  }
  return placementLabel(ev);
}

function eventCurrentPlace(ev: EventRow | undefined): string {
  if (!ev) return "—";
  const hangar = ev.hangar?.name?.trim() ?? "";
  const stand = ev.reservation?.stand?.code?.trim() ?? "";
  if (hangar && stand) return `${hangar} / ${stand}`;
  if (hangar) return `${hangar} / без места`;
  if (stand) return stand;
  return "Без ангара и места";
}

function placeFromGanttRow(row: { title?: string; label?: string } | undefined): string {
  const raw = String(row?.title || row?.label || "")
    .replace(/\s*·\s*Нахлёст\s+\d+\s*$/i, "")
    .trim();
  return raw;
}

/** Куда встанет событие: на выбранную стоянку или на свободное место ангара, если стоянку назначает сервер. */
function dndDropPlaceLabel(row: { title?: string; label?: string } | undefined, specificStand: boolean): string {
  const place = placeFromGanttRow(row);
  if (specificStand) return place || "Выбранное место";
  const splitAt = place.indexOf(" / ");
  const hangar = (splitAt >= 0 ? place.slice(0, splitAt) : place).trim();
  return hangar ? `${hangar} / свободное место` : "Свободное место в ангаре";
}

function compactHangarLabel(name: string | null | undefined) {
  if (!name) return "";
  const n = String(name).trim();
  const digits = n.match(/\d+/)?.[0];
  if (digits) return `H-${digits}`;
  return n.replace(/^ангар\s*/i, "H-").replace(/\s+/g, "");
}

function hangarAxisLabel(
  hangar: { name?: string | null; code?: string | null } | string | null | undefined,
  preferCode = false
) {
  if (hangar == null) return "Ангар";
  if (typeof hangar === "string") {
    const name = hangar.trim();
    return preferCode ? compactHangarLabel(name) || name || "Ангар" : name || "Ангар";
  }
  const name = String(hangar.name ?? "").trim();
  const code = String(hangar.code ?? "").trim();
  if (preferCode) return code || compactHangarLabel(name) || name || "Ангар";
  return name || code || "Ангар";
}

function layoutAxisLabel(
  layout: { name?: string | null; code?: string | null } | string | null | undefined,
  preferCode = false
) {
  if (layout == null) return "";
  if (typeof layout === "string") return layout.trim();
  const name = String(layout.name ?? "").trim();
  const code = String(layout.code ?? "").trim();
  if (preferCode) return code || name;
  return name || code;
}

function compactStandLabel(code: string | null | undefined) {
  if (!code) return "";
  return String(code).trim().replace(/\s*-\s*/g, "-").replace(/\s+/g, "");
}

function formatHangarStandAxisLabel(hangarLabel: string, standCode: string) {
  const stand = compactStandLabel(standCode);
  return stand ? `${hangarLabel} / ${stand}` : hangarLabel;
}

/** Доп. полоса нахлёста на оси: «· 2»; в title — «· Нахлёст 2». */
function overlapLaneAxisLabel(base: string, laneIndex: number): string {
  if (laneIndex <= 0) return base;
  return `${base} · ${laneIndex + 1}`;
}

function overlapLaneAxisTitle(base: string, laneIndex: number): string {
  if (laneIndex <= 0) return base;
  return `${base} · Нахлёст ${laneIndex + 1}`;
}

function compactBarLabel(ev: EventRow) {
  const type = ev.eventType?.name || ev.title;
  const hangar = compactHangarLabel(ev.hangar?.name);
  const stand = compactStandLabel(ev.reservation?.stand?.code);
  const place = [hangar, stand].filter(Boolean).join("-");
  return place ? `${type}/${place}` : type;
}

function hangarSummaryLabel(
  ev: EventRow,
  preferCode = false,
  hangarById?: Map<string, { name: string; code: string; station?: string }>
) {
  const placements = ev.placements ?? [];
  const resolve = (hangarId: string | null | undefined, fallbackName: string | null | undefined) => {
    const meta = hangarId ? hangarById?.get(hangarId) : undefined;
    return hangarAxisLabel(
      { name: meta?.name ?? fallbackName, code: meta?.code },
      preferCode
    );
  };
  const names = placements.length
    ? placements.map((p) =>
        (p.origin ?? "MANUAL") === "AUTO_GAP" ||
        !(p.hangarId || p.hangar?.id || p.hangar?.name || p.layout?.hangarId)
          ? "Без ангара"
          : resolve(
              p.hangarId ?? p.hangar?.id ?? (p.layout as any)?.hangar?.id,
              p.hangar?.name ?? (p.layout as any)?.hangar?.name ?? ""
            )
      )
    : [hangarAssignedOnBar(ev) ? resolve(ev.hangar?.id, ev.hangar?.name ?? null) : "Без ангара"];
  return Array.from(new Set(names.filter(Boolean))).join(" → ");
}

function standSummaryLabel(ev: EventRow) {
  const placements = ev.placements ?? [];
  const names = placements.length
    ? placements.map((p) => compactStandLabel(p.stand?.code ?? ""))
    : [compactStandLabel(ev.reservation?.stand?.code)];
  return Array.from(new Set(names.filter(Boolean))).join(" → ");
}

function aircraftAxisSubLabel(
  ev: EventRow,
  preferCode = false,
  hangarById?: Map<string, { name: string; code: string; station?: string }>
) {
  return [ev.eventType?.name, hangarSummaryLabel(ev, preferCode, hangarById), standSummaryLabel(ev)]
    .filter(Boolean)
    .join(" • ");
}

function ganttBarText(ev: EventRow, mode: GanttDisplayMode = "CURRENT") {
  const tat = mode === "PLAN_FACT" ? operationalTat(ev) : displayTatForMode(ev, mode);
  const deadline = formatMskDate(ev.deadlineAt);
  return {
    tat,
    parts: [eventAircraftLabel(ev), ev.eventType?.name?.trim() ?? "", ev.title?.trim() ?? "", deadline].filter(Boolean)
  };
}

function BarWarnMark(props: { warnings: string[]; onClick?: (event: ReactMouseEvent<HTMLSpanElement>) => void }) {
  if (!props.warnings.length) return null;
  return (
    <span
      className="barWarnMark"
      title={props.warnings.join("\n")}
      aria-label={`Предупреждения: ${props.warnings.length}`}
      onClick={props.onClick}
    >
      !
    </span>
  );
}

function BarLabel(props: {
  tat: { label: string; source: string };
  parts: string[];
  warnings?: string[];
  onWarnClick?: (event: ReactMouseEvent<HTMLSpanElement>) => void;
}) {
  return (
    <span className="barLabel">
      <BarWarnMark warnings={props.warnings ?? []} onClick={props.onWarnClick} />
      <strong className="barTat" title={props.tat.source}>{props.tat.label}</strong>
      {props.parts.length ? <span className="barText">{props.parts.join(" • ")}</span> : null}
    </span>
  );
}

function draftPlacedInHangar(draft: EditorDraft): boolean {
  if (draft.multiPlacement) {
    return draft.placements.some((p) => (p.origin ?? "MANUAL") !== "AUTO_GAP" && Boolean(p.hangarId));
  }
  return Boolean(draft.hangarId);
}

function eventPlacedInHangar(ev: EventRow): boolean {
  if (ev.placementOrigin === "AUTO_GAP") return false;
  if (ev.segmentKey) return Boolean(ev.hangar?.id || ev.hangar?.name);
  const placements = (ev.placements ?? []).filter((p) => (p.origin ?? "MANUAL") !== "AUTO_GAP");
  if (placements.length) {
    return placements.some((p) => Boolean(p.hangar?.id || p.hangar?.name || p.hangarId));
  }
  return Boolean(ev.hangar?.id || ev.hangar?.name);
}

function eventWarningInput(ev: EventRow, catalog: EventStatusCatalogItem[] | undefined, allowOverlap: boolean) {
  const startAt = ev.segmentKey ? ev.eventStartAt ?? ev.startAt : ev.startAt;
  const actualStart = ev.segmentKey ? ev.eventActualStartAt : ev.actualStartAt;
  const actualEnd = ev.segmentKey ? ev.eventActualEndAt : ev.actualEndAt;
  return {
    workshop: ev.workshop?.name?.trim() || null,
    maintenanceType: ev.eventType?.name?.trim() || null,
    deadlineFilled: Boolean(ev.deadlineAt),
    hasTows: ev.towSegments == null ? null : ev.towSegments.length > 0,
    status: ev.status,
    actualPeriodFilled: Boolean(actualStart && actualEnd),
    labor: ev.laborPresence ?? null,
    statusSortOrder: catalog?.find((item) => item.code === ev.status)?.sortOrder,
    inProgressSortOrder: catalog?.find((item) => item.code === "IN_PROGRESS")?.sortOrder,
    inHangar: eventPlacedInHangar(ev),
    allowOverlap,
    slotAfterDeadline: slotStartAfterDeadline(toInputMsk(startAt), ev.deadlineAt ? toInputMskDate(ev.deadlineAt) : ""),
    cCheck: isCCheckType(ev.eventType),
    occupancy: ev.eventType?.kind === "OCCUPANCY"
  };
}

function barWarningTexts(ev: EventRow, catalog: EventStatusCatalogItem[] | undefined, allowOverlap: boolean): string[] {
  return barPlannerWarnings(eventWarningInput(ev, catalog, allowOverlap)).map((item) => item.text);
}

function eventTooltip(
  ev: EventRow,
  mode: TimelineTimeMode = "LOCAL",
  catalog?: EventStatusCatalogItem[],
  allowOverlap = false,
  aircraftTypeById?: Map<string, AircraftTypeRef>
) {
  const startAt = ev.segmentKey ? ev.eventStartAt ?? ev.startAt : ev.startAt;
  const endAt = ev.segmentKey ? ev.eventEndAt ?? ev.endAt : ev.endAt;
  const hours = tatHours(startAt, endAt);
  return formatEventTooltip({
    tat: hours == null ? "—" : formatHoursDaysCompact(hours),
    aircraftType: eventAircraftTypeCode(ev, aircraftTypeById),
    tailNumber: eventAircraftLabel(ev),
    title: ev.title?.trim() || "—",
    stage: stageLabel(ev),
    operationalPeriod: `${formatTimelineDate(startAt, mode)} – ${formatTimelineDate(endAt, mode)}`,
    ...eventWarningInput(ev, catalog, allowOverlap)
  });
}

const GANTT_NOTES_BAND = 20;

function rowHasGanttNotes(events: Array<{ ev: EventRow }>): boolean {
  return rowHasGanttBarNotes(events);
}

function GanttBarNotes(props: { text?: string | null; left: number; width: number; onClick?: () => void }) {
  const text = props.text?.trim() ?? "";
  if (!text) return null;
  return (
    <span
      className="ganttBarNotes"
      style={{ left: props.left, width: Math.max(props.width, 72) }}
      title={text}
      onClick={(e) => {
        e.stopPropagation();
        props.onClick?.();
      }}
    >
      {text}
    </span>
  );
}

function eventSegmentsForHangarRows(ev: EventRow): EventRow[] {
  if (!ev.placements?.length) return [ev];
  const sorted = sortEventPlacements(ev.placements);
  return sorted.map((p, idx) => ({
    ...ev,
    segmentKey: placementSegmentKey(ev.id, p, idx),
    placementCount: sorted.length,
    placementOrigin: p.origin ?? "MANUAL",
    startAt: p.startAt,
    endAt: p.endAt,
    budgetStartAt: p.budgetStartAt ?? null,
    budgetEndAt: p.budgetEndAt ?? null,
    actualStartAt: p.actualStartAt ?? null,
    actualEndAt: p.actualEndAt ?? null,
    eventStartAt: ev.startAt,
    eventEndAt: ev.endAt,
    eventActualStartAt: ev.actualStartAt ?? null,
    eventActualEndAt: ev.actualEndAt ?? null,
    placements: undefined,
    hangar: p.hangar ?? (p.hangarId ? ({ id: p.hangarId, name: ev.hangar?.name ?? "Ангар" } as any) : null),
    layout: p.layout ?? (p.layoutId ? ({ id: p.layoutId, name: ev.layout?.name ?? "Вариант", hangarId: p.hangarId ?? undefined } as any) : null),
    reservation: p.stand ? { stand: p.stand } : null
  }));
}

/** Интервалы баров на шкале. В «Текущем графике» факт заменяет оперативный период, в «План-факт» учитываются оба бара. */
function drawnBarIntervals(ev: EventRow, mode: GanttDisplayMode, dndActive = false): Array<{ startAt: string; endAt: string }> {
  const segments = ev.placements?.length ? eventSegmentsForHangarRows(ev) : [ev];
  const intervals: Array<{ startAt: string; endAt: string }> = [];
  for (const seg of segments) {
    const period = dndActive ? { startAt: seg.startAt, endAt: seg.endAt, source: "Опер." as const } : displayPeriodForMode(seg, mode);
    intervals.push({ startAt: period.startAt, endAt: period.endAt });
    if (mode === "PLAN_FACT" && seg.actualStartAt && seg.actualEndAt && period.source !== "Факт") {
      intervals.push({ startAt: seg.actualStartAt, endAt: seg.actualEndAt });
    }
  }
  return intervals;
}

type GanttCreatePlace = { hangarId: string; layoutId: string; standId: string };

function ganttCreatePlaceFromEvent(ev: EventRow): GanttCreatePlace {
  return {
    hangarId: String(ev.hangar?.id ?? ev.layout?.hangarId ?? ""),
    layoutId: String(ev.layout?.id ?? ""),
    standId: String(ev.reservation?.stand?.id ?? "")
  };
}

/** Место события в момент клика: этап под курсором, в разрыве — пусто, иначе место строки. */
function ganttCreatePlaceAtMs(ev: EventRow, atMs: number | null): GanttCreatePlace {
  const segments = ev.placements?.length ? eventSegmentsForHangarRows(ev) : [ev];
  if (atMs != null) {
    const hit = segments.find((seg) => {
      const start = Date.parse(seg.startAt);
      const end = Date.parse(seg.endAt);
      return Number.isFinite(start) && Number.isFinite(end) && atMs >= start && atMs <= end;
    });
    if (hit) return ganttCreatePlaceFromEvent(hit);
    const eventStart = Date.parse(String(ev.eventStartAt ?? ev.startAt));
    const eventEnd = Date.parse(String(ev.eventEndAt ?? ev.endAt));
    if (
      ev.placements?.length &&
      Number.isFinite(eventStart) &&
      Number.isFinite(eventEnd) &&
      atMs >= eventStart &&
      atMs <= eventEnd
    ) {
      return { hangarId: "", layoutId: "", standId: "" };
    }
  }
  return ganttCreatePlaceFromEvent(ev);
}

/** Толстая внешняя чёрная рамка у всех событий. */
const SLOT_FRAME_BORDER = "2px solid #000000";

function barVisualStyle(status: string, baseColor: string) {
  // Базовая логика:
  // - основной цвет = тип ВС (в связке с оператором)
  // - статус — узкая полоска внизу бара (BarStatusStripe)
  // - толстая сплошная чёрная рамка у всех событий
  // - CANCELLED всегда серый
  if (status === "CANCELLED" || status === "DELETED") {
    return {
      background: "rgba(148, 163, 184, 0.85)",
      border: "none",
      outline: SLOT_FRAME_BORDER,
      outlineOffset: 0,
      color: "rgba(15, 23, 42, 0.85)"
    } as const;
  }

  const textColor = pickTextColorForBg(baseColor);

  return {
    background: baseColor,
    ...(isPendingApprovalStatus(status) ? { opacity: 0.78 } : {}),
    border: "none",
    outline: SLOT_FRAME_BORDER,
    outlineOffset: 0,
    color: textColor
  };
}

function pickTextColorForBg(color: string) {
  // Ожидаем #RRGGBB. Для неизвестных форматов — белый (как раньше).
  const m = String(color ?? "").trim().match(/^#([0-9a-fA-F]{6})$/);
  if (!m) return "white";
  const hex = m[1]!;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);

  // YIQ, быстро и достаточно для UI:
  // чем выше значение, тем светлее фон. Порог ~155 даёт хорошее разделение.
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 155 ? "rgba(15, 23, 42, 0.92)" : "white";
}

/** Цвет соединителя между placements: затемняем светлые оттенки, чтобы линия не терялась. */
function placementLinkColor(baseColor: string): string {
  const m = String(baseColor ?? "").trim().match(/^#([0-9a-fA-F]{6})$/);
  if (!m) return "#475569";
  const hex = m[1]!;
  let r = parseInt(hex.slice(0, 2), 16);
  let g = parseInt(hex.slice(2, 4), 16);
  let b = parseInt(hex.slice(4, 6), 16);
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  // Слишком светлый — тянем к slate; иначе слегка затемняем.
  if (yiq >= 150) {
    const t = 0.55;
    r = Math.round(r * (1 - t) + 51 * t); // #334155
    g = Math.round(g * (1 - t) + 65 * t);
    b = Math.round(b * (1 - t) + 85 * t);
  } else {
    r = Math.round(r * 0.72);
    g = Math.round(g * 0.72);
    b = Math.round(b * 0.72);
  }
  const toHex = (n: number) => n.toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/** Плавная S-кривая между краями соседних сегментов (горизонтальные касательные). */
function placementLinkPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = x2 - x1;
  // Меньший tension → более спрямлённая кривая.
  const tension = Math.max(12, Math.abs(dx) * 0.28);
  const c1x = x1 + tension;
  const c2x = x2 - tension;
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${c1x.toFixed(1)} ${y1.toFixed(1)}, ${c2x.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

function sortEventPlacements(placements: EventPlacementRow[]): EventPlacementRow[] {
  return [...placements].sort(
    (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || Date.parse(a.startAt) - Date.parse(b.startAt)
  );
}

function aircraftRowSortKey(
  ev: EventRow,
  hangarById?: Map<string, { name: string; code: string; station?: string }>,
  hangarSortMetaById?: ReadonlyMap<string, { name: string; isApron?: boolean }>
): AircraftRowSortEvent {
  const placements = ev.placements?.length ? sortEventPlacements(ev.placements) : [];
  const placed = pickPlacementForAircraftRowSort(placements, hangarSortMetaById);
  const hangarId = String(
    placed?.hangarId ?? placed?.hangar?.id ?? placed?.layout?.hangarId ?? ev.hangar?.id ?? ""
  ).trim();
  const meta = hangarId ? hangarById?.get(hangarId) : undefined;
  const hangarName = meta?.name ?? placed?.hangar?.name ?? ev.hangar?.name ?? "";
  return {
    id: ev.id,
    startAt: ev.startAt,
    hangarName,
    station: meta?.station ?? "",
    standCode: placed?.stand?.code ?? ev.reservation?.stand?.code ?? "",
    layoutCode: placed?.layout?.name ?? ev.layout?.name ?? "",
    tailNumber: eventAircraftLabel(ev)
  };
}

function placementSegmentKey(eventId: string, placement: EventPlacementRow, sortedIndex: number): string {
  return `${eventId}:placement:${placement.id ?? sortedIndex}`;
}

function formatPlacementBridgeLabel(
  p: EventPlacementRow,
  hangarById: Map<string, { name: string; code: string; station?: string }>
): string {
  const hid = String(p.hangarId ?? p.hangar?.id ?? "").trim();
  const stand = compactStandLabel(p.stand?.code);
  const hasHangar = Boolean(hid || String(p.hangar?.name ?? "").trim());
  if (p.origin === "AUTO_GAP" || (!hasHangar && !stand)) return "Без ангара/места";
  const meta = hid ? hangarById.get(hid) : undefined;
  const hangar = hangarAxisLabel({ name: meta?.name ?? p.hangar?.name, code: meta?.code }, true);
  if (!stand) return `${hangar} / Без места`;
  return `${hangar} / ${stand}`;
}

const AIRCRAFT_MARK_PALETTE = [
  "#0ea5e9",
  "#22c55e",
  "#a855f7",
  "#f97316",
  "#e11d48",
  "#14b8a6",
  "#6366f1",
  "#f59e0b",
  "#10b981",
  "#8b5cf6"
] as const;

function hashToIndex(s: string, mod: number) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  const n = Math.abs(h);
  return mod <= 0 ? 0 : n % mod;
}

function aircraftTypeMarkColor(ev: EventRow, palette?: Map<string, string>) {
  const opId = ev.aircraft?.operatorId ?? ev.aircraft?.operator?.id ?? ev.virtualAircraft?.operatorId ?? "";
  const typeId = ev.aircraft?.typeId ?? ev.aircraft?.type?.id ?? ev.virtualAircraft?.aircraftTypeId ?? "";
  const key = `${opId}|${typeId}`;
  if (!opId && !typeId) return "rgba(15, 23, 42, 0.22)";
  const fromRef = palette?.get(key);
  if (fromRef) return fromRef;
  return AIRCRAFT_MARK_PALETTE[hashToIndex(key, AIRCRAFT_MARK_PALETTE.length)]!;
}

type PlacedEvent = { ev: EventRow };

function packOverlapsIntoLanes(
  events: EventRow[],
  getRange: (ev: EventRow) => { startMs: number; endMs: number } = (ev) => ({
    startMs: Date.parse(ev.startAt),
    endMs: Date.parse(ev.endAt)
  })
): PlacedEvent[][] {
  const sorted = [...events].sort((a, b) => {
    const ar = getRange(a);
    const br = getRange(b);
    if (ar.startMs !== br.startMs) return ar.startMs - br.startMs;
    return ar.endMs - br.endMs;
  });

  const lanes: Array<{ items: PlacedEvent[]; lastEndMs: number }> = [];

  for (const ev of sorted) {
    const { startMs, endMs } = getRange(ev);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      lanes.push({ items: [{ ev }], lastEndMs: Number.isFinite(endMs) ? endMs : startMs });
      continue;
    }

    if (lanes.length === 0) {
      lanes.push({ items: [{ ev }], lastEndMs: endMs });
      continue;
    }

    const laneIdx = lanes.findIndex((l) => l.lastEndMs <= startMs);
    if (laneIdx >= 0) {
      lanes[laneIdx]!.items.push({ ev });
      lanes[laneIdx]!.lastEndMs = Math.max(lanes[laneIdx]!.lastEndMs, endMs);
      continue;
    }

    lanes.push({ items: [{ ev }], lastEndMs: endMs });
  }

  return lanes.map((l) => l.items);
}

type TimeScale = "hour" | "day" | "week" | "month" | "quarter" | "year";
type ZoomLevel = TimeScale;

const ZOOM_ORDER: TimeScale[] = ["hour", "day", "week", "month", "quarter", "year"];

const ZOOM_LABEL: Record<TimeScale, string> = {
  hour: "час",
  day: "сутки",
  week: "неделя",
  month: "месяц",
  quarter: "квартал",
  year: "год"
};

// ширина "одного дня" в пикселях на разных уровнях зума.
// умный зум: чем крупнее группировка, тем меньше px приходится на 1 день,
// и тем короче общая горизонтальная полоса при том же диапазоне дат.
// Ширины не равны 1440/k. Иначе целый CSS-пиксель (зум браузера 100%)
// попадает в целую минуту, а на «сутках» — в целый час, и точка курсора
// теряет секунды. При зуме 90% координата и так дробная.
const ZOOM_PX_PER_DAY: Record<TimeScale, number> = {
  hour: 487,     // ~20.3 px / час
  day: 24.5,
  week: 10.25,   // ~72 px / неделя
  month: 3.15,   // ~95 px / месяц
  quarter: 1.1,  // ~100 px / квартал
  year: 0.42     // ~153 px / год
};

type GanttTick = { at: dayjs.Dayjs; minorLabel: string; majorLabel: string | null; majorKey: string };

function startOfScale(d: dayjs.Dayjs, scale: TimeScale): dayjs.Dayjs {
  switch (scale) {
    case "hour":
      return d.startOf("hour");
    case "day":
      return d.startOf("day");
    case "week":
      return d.startOf("week");
    case "month":
      return d.startOf("month");
    case "quarter":
      return d.startOf("month").subtract(d.month() % 3, "month");
    case "year":
      return d.startOf("year");
  }
}

function addScale(d: dayjs.Dayjs, scale: TimeScale): dayjs.Dayjs {
  switch (scale) {
    case "hour":
      return d.add(1, "hour");
    case "day":
      return d.add(1, "day");
    case "week":
      return d.add(1, "week");
    case "month":
      return d.add(1, "month");
    case "quarter":
      return d.add(3, "month");
    case "year":
      return d.add(1, "year");
  }
}

function labelForScale(d: dayjs.Dayjs, scale: TimeScale) {
  switch (scale) {
    case "hour":
      return d.format("HH");
    case "day":
      return d.format("D");
    case "week": {
      const end = d.add(6, "day");
      return `${d.format("D")}–${end.format("D MMM")}`;
    }
    case "month":
      return d.format("MMM");
    case "quarter": {
      const q = Math.floor(d.month() / 3) + 1;
      return `Q${q}`;
    }
    case "year":
      return d.format("YYYY");
  }
}

function majorLabelForScale(d: dayjs.Dayjs, scale: TimeScale) {
  switch (scale) {
    case "hour":
      return d.format("DD.MM.YYYY HH:00");
    case "day":
      return d.format("DD.MM.YYYY");
    case "week": {
      const end = d.add(6, "day");
      return `${d.format("D MMM YYYY")}–${end.format("D MMM YYYY")}`;
    }
    case "month":
      return d.format("MMM YYYY");
    case "quarter": {
      const q = Math.floor(d.month() / 3) + 1;
      return `Q${q} ${d.format("YYYY")}`;
    }
    case "year":
      return d.format("YYYY");
  }
}

function histogramLabelForScale(d: dayjs.Dayjs, scale: TimeScale) {
  switch (scale) {
    case "hour":
      return d.format("DD.MM HH:00");
    case "day":
      return d.format("DD.MM");
    case "week":
      return `${d.format("DD.MM")}–${d.add(6, "day").format("DD.MM")}`;
    case "month":
      return d.format("MMM YYYY");
    case "quarter":
      return `Q${Math.floor(d.month() / 3) + 1} ${d.format("YYYY")}`;
    case "year":
      return d.format("YYYY");
  }
}

function majorKeyFor(d: dayjs.Dayjs, scale: TimeScale) {
  return startOfScale(d, scale).toISOString();
}

function buildGanttTicks(from: dayjs.Dayjs, to: dayjs.Dayjs, majorScale: TimeScale, minorScale: TimeScale): GanttTick[] {
  const out: GanttTick[] = [];
  let cur = startOfScale(from, minorScale);
  let lastMajorKey = "";
  const HARD_LIMIT = 5000;

  for (let i = 0; i < HARD_LIMIT && cur.valueOf() < to.valueOf(); i++) {
    const majorKey = majorKeyFor(cur, majorScale);
    out.push({
      at: cur,
      minorLabel: labelForScale(cur, minorScale),
      majorLabel: majorKey !== lastMajorKey ? labelForScale(startOfScale(cur, majorScale), majorScale) : null,
      majorKey
    });
    lastMajorKey = majorKey;
    cur = addScale(cur, minorScale);
  }
  return out;
}

function TodayLine(props: {
  from: dayjs.Dayjs;
  to: dayjs.Dayjs;
  canvasWidth: number;
  currentMinute: dayjs.Dayjs;
  timeMode: TimelineTimeMode;
  offsetX?: number;
  paneWidth?: number;
}) {
  const now = props.currentMinute;
  if (now.valueOf() < props.from.valueOf() || now.valueOf() >= props.to.valueOf()) return null;
  const totalDays = Math.max(1 / 1440, props.to.diff(props.from, "day", true));
  const x = (now.diff(props.from, "day", true) / totalDays) * props.canvasWidth;
  const offsetX = props.offsetX ?? 0;
  const paneWidth = props.paneWidth ?? props.canvasWidth;
  if (x < offsetX - 2 || x > offsetX + paneWidth + 2) return null;
  return (
    <div
      className="ganttTodayLine"
      style={{
        position: "absolute",
        top: 0,
        bottom: 0,
        left: x - offsetX,
        width: 2,
        background: "rgba(220, 38, 38, 0.35)",
        zIndex: 5,
        pointerEvents: "none"
      }}
      title={`Текущее время (${props.timeMode}): ${now.format("DD.MM.YYYY HH:mm")}`}
    />
  );
}

function spacedGuideLefts(xs: number[], minGap: number) {
  const out: number[] = [];
  let last = -1e9;
  for (const x of xs) {
    if (x - last < minGap) continue;
    out.push(x);
    last = x;
  }
  return out;
}

function GanttScaleGuides(props: { minorLefts: number[]; majorLefts: number[] }) {
  if (props.minorLefts.length === 0 && props.majorLefts.length === 0) return null;
  return (
    <div className="ganttScaleGuides" aria-hidden="true">
      {props.minorLefts.map((left, i) => (
        <div key={`n${i}`} className="ganttScaleGuide ganttScaleGuideMinor" style={{ left }} />
      ))}
      {props.majorLefts.map((left, i) => (
        <div key={`j${i}`} className="ganttScaleGuide ganttScaleGuideMajor" style={{ left }} />
      ))}
    </div>
  );
}

function GanttMarkerLine(props: { left: number | null; title: string; head?: boolean }) {
  if (props.left == null) return null;
  return (
    <div
      className={`ganttMarkerLine${props.head ? " ganttMarkerLineHead" : ""}`}
      style={{ left: props.left }}
      title={props.title}
    />
  );
}

/** Модальный drawer (легенда, подтверждения) — portal на body, всегда поверх карточки события. */
/** Диаграмма не перерисовывается, пока не меняется stamp. Ввод в карточке stamp не трогает. */
const GanttDiagramSlot = memo(
  function GanttDiagramSlot(props: { stamp: number; render: () => React.ReactNode }) {
    return props.render();
  },
  (prev, next) => prev.stamp === next.stamp
);

function Drawer(props: {
  open: boolean;
  title: string;
  subtitle?: React.ReactNode;
  onClose: () => void;
  headerActions?: React.ReactNode;
  children: React.ReactNode;
}) {
  if (!props.open) return null;
  return createPortal(
    <div className="drawerBackdrop drawerBackdropElevated" style={{ zIndex: 12000 }}>
      <div className="drawer drawerV2" role="dialog" aria-modal="true" aria-label={props.title}>
        <header className="drawerHeader">
          <div className="drawerHeaderText">
            <div className="drawerTitle">{props.title}</div>
            {props.subtitle ? <div className="drawerSubtitle">{props.subtitle}</div> : null}
          </div>
          <div className="drawerHeaderActions">
            {props.headerActions}
            <button
              className="drawerCloseBtn"
              onClick={props.onClose}
              aria-label="Закрыть"
              title="Закрыть"
              type="button"
            >
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="M5 5l10 10M15 5L5 15" />
              </svg>
              <span className="drawerCloseBtnLabel">Закрыть</span>
            </button>
          </div>
        </header>
        <div className="drawerBody">{props.children}</div>
      </div>
    </div>,
    document.body
  );
}

/**
 * Плавающая карточка события (VS Code tool window / Chakra FloatingPanel):
 * — modeless: план остаётся доступен;
 * — drag за заголовок;
 * — свернуть → карточка уходит в стопку справа внизу, план снова кликабелен;
 * — одновременно развёрнута одна карточка, свёрнутых черновиков может быть несколько.
 *
 * Верх до перетаскивания задаёт CSS (top: 4vh). Нельзя фиксировать его из
 * ResizeObserver: max-height в vh меняется вместе с окном, наблюдатель
 * принимает это за рост содержимого и прижимает панель к низу на кадр позже.
 */
function FloatingEditorPanel(props: {
  open: boolean;
  collapsed: boolean;
  onCollapsedChange: (v: boolean) => void;
  title: string;
  summary: string;
  onClose: () => void;
  headerActions?: React.ReactNode;
  /** Когда поверх открыт модальный диалог (причина изменения и т.п.) */
  beneathModal?: boolean;
  /** На мобиле отключаем перетаскивание панели */
  disableDrag?: boolean;
  children: React.ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<null | { pointerId: number; offsetX: number; offsetY: number }>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!props.open) setPos(null);
  }, [props.open]);

  const clampPos = useCallback((x: number, y: number, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const maxX = Math.max(8, window.innerWidth - Math.min(rect.width, window.innerWidth - 8));
    const maxY = Math.max(8, window.innerHeight - 48);
    return {
      x: Math.min(maxX, Math.max(8, x)),
      y: Math.min(maxY, Math.max(8, y))
    };
  }, []);

  useEffect(() => {
    if (!props.open || props.collapsed) return;
    const onResize = () => {
      const el = panelRef.current;
      if (!el) return;
      setPos((current) => {
        if (!current) return current;
        const next = clampPos(current.x, current.y, el);
        return next.x === current.x && next.y === current.y ? current : next;
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [props.open, props.collapsed, clampPos]);

  useEffect(() => {
    if (!props.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !props.collapsed) props.onCollapsedChange(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.open, props.collapsed, props.onCollapsedChange]);

  const onHeaderPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (props.disableDrag || props.collapsed) return;
    if (e.button !== 0) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest?.("button, a, input, select, textarea, label")) return;
    const el = panelRef.current;
    if (!el) return;
    e.preventDefault();
    const rect = el.getBoundingClientRect();
    dragRef.current = {
      pointerId: e.pointerId,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top
    };
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
  };

  const onHeaderPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const el = panelRef.current;
    if (!el) return;
    setPos(clampPos(e.clientX - d.offsetX, e.clientY - d.offsetY, el));
  };

  const onHeaderPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
  };

  if (!props.open) return null;

  if (props.collapsed) {
    return createPortal(
      <div
        className={`floatingEditor floatingEditorCollapsed${props.beneathModal ? " floatingEditorBeneathModal" : ""}`}
        role="dialog"
        aria-label={props.summary}
        style={props.beneathModal ? { zIndex: 40 } : undefined}
      >
        <button
          type="button"
          className="floatingEditorCollapsedMain"
          onClick={() => props.onCollapsedChange(false)}
          title="Развернуть карточку"
        >
          <span className="floatingEditorCollapsedTitle">{props.summary}</span>
        </button>
        <div className="floatingEditorCollapsedActions">
          <button
            type="button"
            className="drawerCloseBtn"
            onClick={() => props.onCollapsedChange(false)}
            aria-label="Развернуть"
            title="Развернуть"
          >
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M4 12l6-6 6 6" />
            </svg>
          </button>
          <button
            type="button"
            className="drawerCloseBtn"
            onClick={props.onClose}
            aria-label="Закрыть"
            title="Закрыть"
          >
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M5 5l10 10M15 5L5 15" />
            </svg>
          </button>
        </div>
      </div>,
      document.body
    );
  }

  return createPortal(
    <div
      ref={panelRef}
      className={`floatingEditor floatingEditorExpanded drawer drawerV2${props.beneathModal ? " floatingEditorBeneathModal" : ""}`}
      role="dialog"
      aria-modal="false"
      aria-label={props.title}
      style={{
        ...(pos
          ? {
              left: pos.x,
              top: pos.y,
              transform: "none",
              maxHeight: `min(92vh, calc(100vh - ${pos.y + 16}px))`
            }
          : null),
        ...(props.beneathModal ? { zIndex: 40 } : null)
      }}
    >
      <header
        className="drawerHeader floatingEditorHeader"
        onPointerDown={onHeaderPointerDown}
        onPointerMove={onHeaderPointerMove}
        onPointerUp={onHeaderPointerUp}
        onPointerCancel={onHeaderPointerUp}
      >
        <div className="drawerHeaderText">
          <div className="drawerTitle">{props.title}</div>
          <div className="drawerSubtitle floatingEditorSummary">{props.summary}</div>
        </div>
        <div className="drawerHeaderActions">
          {props.headerActions}
          <button
            type="button"
            className="drawerCloseBtn drawerCloseBtnIcon"
            onClick={() => props.onCollapsedChange(true)}
            aria-label="Свернуть"
            title="Свернуть"
          >
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M5 10h10" />
            </svg>
          </button>
          <button
            type="button"
            className="drawerCloseBtn"
            onClick={props.onClose}
            aria-label="Закрыть"
            title="Закрыть"
          >
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M5 5l10 10M15 5L5 15" />
            </svg>
            <span className="drawerCloseBtnLabel">Закрыть</span>
          </button>
        </div>
      </header>
      <div className="drawerBody">{props.children}</div>
    </div>,
    document.body
  );
}

function ParkedEditorStack(props: {
  sessions: Array<{
    key: string;
    summary: string;
    unsavedCount: number;
    saveError: string | null;
  }>;
  beneathModal?: boolean;
  onRestore: (key: string) => void;
  onClose: (key: string) => void;
}) {
  if (props.sessions.length === 0) return null;
  return createPortal(
    <div
      className={`floatingEditorStack${props.beneathModal ? " floatingEditorBeneathModal" : ""}`}
      style={props.beneathModal ? { zIndex: 40 } : undefined}
    >
      {props.sessions.map((session) => {
        const dirty = session.unsavedCount > 0;
        const failed = Boolean(session.saveError);
        return (
          <div
            key={session.key}
            className={`floatingEditor floatingEditorCollapsed${dirty ? " floatingEditorCollapsedDirty" : ""}${
              failed ? " floatingEditorCollapsedError" : ""
            }`}
            role="dialog"
            aria-label={session.summary}
          >
            <button
              type="button"
              className="floatingEditorCollapsedMain"
              onClick={() => props.onRestore(session.key)}
              title="Развернуть карточку"
            >
              <span className="floatingEditorCollapsedTitle">{session.summary}</span>
              {failed ? (
                <span className="floatingEditorCollapsedBadge floatingEditorCollapsedBadgeError">
                  Ошибка сохранения
                  {session.saveError ? ` · ${session.saveError}` : ""}
                </span>
              ) : dirty ? (
                <span className="floatingEditorCollapsedBadge">{collapsedUnsavedLabel(session.unsavedCount)}</span>
              ) : null}
            </button>
            <div className="floatingEditorCollapsedActions">
              <button
                type="button"
                className="drawerCloseBtn"
                onClick={() => props.onRestore(session.key)}
                aria-label="Развернуть"
                title="Развернуть"
              >
                <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                  <path d="M4 12l6-6 6 6" />
                </svg>
              </button>
              <button
                type="button"
                className="drawerCloseBtn"
                onClick={() => props.onClose(session.key)}
                aria-label="Закрыть"
                title="Закрыть"
              >
                <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                  <path d="M5 5l10 10M15 5L5 15" />
                </svg>
              </button>
            </div>
          </div>
        );
      })}
    </div>,
    document.body
  );
}

/** Подсказка блока карточки: «?» рядом с заголовком; панель через portal, чтобы не обрезалась overflow. */
function EvCardHelp(props: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLSpanElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [panelPos, setPanelPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    maxWidth: number;
  } | null>(null);

  const syncPanelPos = useCallback(() => {
    const btn = btnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const maxWidth = Math.min(340, window.innerWidth - 24);
    let left = rect.left;
    if (left + maxWidth > window.innerWidth - 12) {
      left = Math.max(12, window.innerWidth - maxWidth - 12);
    }
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const openUp = spaceBelow < 160 && rect.top > spaceBelow;
    if (openUp) {
      setPanelPos({ bottom: window.innerHeight - rect.top + 6, left, maxWidth });
    } else {
      setPanelPos({ top: rect.bottom + 6, left, maxWidth });
    }
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setPanelPos(null);
      return;
    }
    syncPanelPos();
  }, [open, syncPanelPos]);

  useEffect(() => {
    if (!open) return;
    const onWin = () => syncPanelPos();
    window.addEventListener("resize", onWin);
    window.addEventListener("scroll", onWin, true);
    return () => {
      window.removeEventListener("resize", onWin);
      window.removeEventListener("scroll", onWin, true);
    };
  }, [open, syncPanelPos]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target;
      if (!(t instanceof Node)) return;
      if (rootRef.current?.contains(t)) return;
      if (panelRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const panel =
    open && panelPos
      ? createPortal(
          <div
            ref={panelRef}
            className="evCardHelpPanel evCardHelpPanelPortal"
            role="dialog"
            aria-label={`Справка: ${props.label}`}
            style={{
              position: "fixed",
              top: panelPos.top,
              bottom: panelPos.bottom,
              left: panelPos.left,
              maxWidth: panelPos.maxWidth,
              zIndex: 1400
            }}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="evCardHelpPanelTitle">{props.label}</div>
            <div className="evCardHelpPanelBody">{props.children}</div>
          </div>,
          document.body
        )
      : null;

  return (
    <div
      ref={rootRef}
      className={`evCardHelp${open ? " evCardHelpOpen" : ""}`}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <span
        ref={btnRef}
        role="button"
        tabIndex={0}
        className="evCardHelpBtn"
        aria-label={`Справка: ${props.label}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Справка по блоку"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            setOpen((v) => !v);
          }
        }}
      >
        ?
      </span>
      {panel}
    </div>
  );
}

function EvToggle(props: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <SwitchToggle
      checked={props.checked}
      onChange={props.onChange}
      label={props.label}
      hint={props.hint}
      disabled={props.disabled}
    />
  );
}

function ganttRowKeyFromPoint(clientX: number, clientY: number): string | null {
  const top = document.elementFromPoint(clientX, clientY);
  if (!(top instanceof Element)) return null;
  const key = top.closest("[data-gantt-row]")?.getAttribute("data-gantt-row");
  return key || null;
}

function EvCardTitle(props: { children: React.ReactNode; helpLabel: string; help: React.ReactNode; badge?: React.ReactNode }) {
  return (
    <div className="evCardTitleRow">
      <div className="evCardTitle">
        {props.children}
        {props.badge}
      </div>
      <EvCardHelp label={props.helpLabel}>{props.help}</EvCardHelp>
    </div>
  );
}

export function GanttView() {
  const qc = useQueryClient();
  const meQ = useQuery({ queryKey: ["auth", "me"], queryFn: () => authMe(), retry: 0 });
  const { active: activeSandbox, activeId: activeSandboxId } = useActiveSandbox();
  const me = meQ.data && (meQ.data as any).ok ? (meQ.data as any).user : null;
  const canWriteSandbox = activeSandbox?.myRole === "OWNER" || activeSandbox?.myRole === "EDITOR";
  const canEditEvents = Boolean(hasPermission(me?.permissions, "gantt:write") || canWriteSandbox);
  const canAllowOverlap = Boolean(hasPermission(me?.permissions, "gantt:overlap"));
  const canEditEventsEffective = canEditEvents;
  const canPlanLabor = Boolean(hasPermission(me?.permissions, "resources:plan") || canWriteSandbox);
  const canDnd = Boolean(
    canWriteSandbox ||
      (hasPermission(me?.permissions, "gantt:write") && (me?.roles?.includes("ADMIN") || me?.roles?.includes("PLANNER")))
  );

  const headerViewportRef = useRef<HTMLDivElement | null>(null);
  const bodyScrollRef = useRef<HTMLDivElement | null>(null);
  const histogramViewportRef = useRef<HTMLDivElement | null>(null);
  const bottomScrollRef = useRef<HTMLDivElement | null>(null);
  const ganttFiltersStickyRef = useRef<HTMLDivElement | null>(null);
  const ganttPageMainRef = useRef<HTMLDivElement | null>(null);
  const addFieldBtnRef = useRef<HTMLButtonElement | null>(null);
  const ganttHeaderRowRef = useRef<HTMLDivElement | null>(null);
  const ganttStickyFooterRef = useRef<HTMLDivElement | null>(null);
  const paneLeftRef = useRef(0);
  const diagramStampRef = useRef(0);

  const ptrPreviewRef = useRef<null | DndPtrPreview>(null);
  const ptrTargetRef = useRef<null | DndPtrTarget>(null);
  const ptrDragRef = useRef<null | DndPtrDrag>(null);
  const hangarStandRowsRef = useRef<any[]>([]);
  const ganttRowOffsetsRef = useRef<number[]>([0]);
  const autoScrollRafRef = useRef<number | null>(null);
  const lastPointerClientRef = useRef<{ x: number; y: number } | null>(null);
  const ganttHoverClientXRef = useRef<number | null>(null);
  const ganttHoverClientYRef = useRef<number | null>(null);
  const ganttHoverXRef = useRef<number | null>(null);
  const publishGanttHoverRef = useRef<(clientX: number, clientY: number) => void>(() => {});
  const initialFrom = useMemo(() => dayjs().add(-20, "day").format("YYYY-MM-DD"), []);
  const initialTo = useMemo(() => dayjs().add(30, "day").format("YYYY-MM-DD"), []);
  const savedUi = useMemo(() => {
    const ls = safeReadGanttUi();
    if (typeof window === "undefined") return ls;
    const { page, query } = parseHashPage(location.hash);
    if (page !== "gantt") return ls;
    const share = parseGanttViewShare(query);
    if (!share) return ls;
    return {
      ...ls,
      ...share,
      rangeFromApplied: share.rangeFromApplied || ls?.rangeFromApplied,
      rangeToApplied: share.rangeToApplied || ls?.rangeToApplied,
      rangeFromInput: share.rangeFromApplied || ls?.rangeFromInput || ls?.rangeFromApplied,
      rangeToInput: share.rangeToApplied || ls?.rangeToInput || ls?.rangeToApplied,
      timeModeMigratedToLocalDefault: true
    };
  }, []);

  // input* — то, что пользователь вводит (может быть временно невалидным)
  // applied* — последнее валидное значение, которое используется в вычислениях/запросах
  const [rangeFromApplied, setRangeFromApplied] = useState<string>(() => String(savedUi?.rangeFromApplied ?? initialFrom));
  const [rangeToApplied, setRangeToApplied] = useState<string>(() => String(savedUi?.rangeToApplied ?? initialTo));
  const [rangeFromInput, setRangeFromInput] = useState<string>(() => String(savedUi?.rangeFromInput ?? savedUi?.rangeFromApplied ?? initialFrom));
  const [rangeToInput, setRangeToInput] = useState<string>(() => String(savedUi?.rangeToInput ?? savedUi?.rangeToApplied ?? initialTo));
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [ganttLabelWidth, setGanttLabelWidth] = useState<number>(() => {
    const raw = Number(savedUi?.ganttLabelWidth);
    return Number.isFinite(raw) ? clamp(raw, MIN_GANTT_LABEL_WIDTH, MAX_GANTT_LABEL_WIDTH) : 220;
  });
  const [currentMinute, setCurrentMinute] = useState(() => dayjs().second(0).millisecond(0));
  const [timelineTimeMode, setTimelineTimeMode] = useState<TimelineTimeMode>(() => {
    // Ранее дефолт был UTC; с v2 дефолт — LOCAL (MSK). Явный выбор UTC сохраняем только после миграции.
    if (savedUi?.timeModeMigratedToLocalDefault) {
      return savedUi.timelineTimeMode === "UTC" ? "UTC" : "LOCAL";
    }
    return "LOCAL";
  });

  const from = useMemo(() => timelineDate(rangeFromApplied, timelineTimeMode).startOf("day"), [rangeFromApplied, timelineTimeMode]);
  // полузакрытый интервал [from, to)
  const to = useMemo(() => timelineDate(rangeToApplied, timelineTimeMode).add(1, "day").startOf("day"), [rangeToApplied, timelineTimeMode]);
  const days = useMemo(() => {
    const d = to.diff(from, "day");
    if (!Number.isFinite(d) || d <= 0) return 1;
    return d;
  }, [from, to]);

  const [groupMode, setGroupMode] = useState<GroupMode>(() => (savedUi?.groupMode === "HANGAR_STAND" ? "HANGAR_STAND" : "AIRCRAFT"));
  const [hangarStandSort, setHangarStandSort] = useState<HangarStandSort>(() => parseHangarStandSort(savedUi?.hangarStandSort));
  const [aircraftRowSort, setAircraftRowSort] = useState<AircraftRowSort>(() => parseAircraftRowSort(savedUi?.aircraftRowSort));
  const [panelView, setPanelView] = useState<GanttPanelView>(() =>
    savedUi?.panelView === "TABLE" ? "TABLE" : "DIAGRAM"
  );
  const [tableSettingsOpen, setTableSettingsOpen] = useState(false);
  const [selectedTableEventIds, setSelectedTableEventIds] = useState<string[]>([]);
  const [bulkStatusPanelOpen, setBulkStatusPanelOpen] = useState(false);
  const [bulkStatusTarget, setBulkStatusTarget] = useState<EventStatusCode>(DEFAULT_EVENT_STATUS);
  const [bulkStatusNotice, setBulkStatusNotice] = useState<string | null>(null);

  useEffect(() => {
    if (panelView !== "TABLE") {
      setTableSettingsOpen(false);
      setSelectedTableEventIds([]);
      setBulkStatusPanelOpen(false);
    }
  }, [panelView]);
  const [ganttDisplayMode, setGanttDisplayMode] = useState<GanttDisplayMode>(() =>
    savedUi?.ganttDisplayMode === "PLAN_FACT" ? "PLAN_FACT" : "CURRENT"
  );
  const [majorScale, setMajorScale] = useState<TimeScale>(() => {
    const z = savedUi?.majorScale;
    if ((ZOOM_ORDER as string[]).includes(String(z))) return z as TimeScale;
    const legacy = savedUi?.zoom;
    if (legacy === "hour") return "day";
    if (legacy === "day") return "week";
    if (legacy === "week") return "month";
    if (legacy === "month" || legacy === "quarter") return "year";
    return "week";
  });
  const [minorScale, setMinorScale] = useState<TimeScale>(() => {
    const z = savedUi?.minorScale ?? savedUi?.zoom;
    return (ZOOM_ORDER as string[]).includes(String(z)) ? (z as ZoomLevel) : "day";
  });
  const [fitWidth, setFitWidth] = useState<boolean>(() => Boolean(savedUi?.fitWidth ?? false));
  const [showAllPlacementLinks, setShowAllPlacementLinks] = useState<boolean>(() =>
    Boolean(savedUi?.showAllPlacementLinks ?? false)
  );
  const [showGanttGrid, setShowGanttGrid] = useState<boolean>(() => savedUi?.showGanttGrid !== false);
  const [ganttToolbarOpen, setGanttToolbarOpen] = useState<boolean>(
    () => savedUi?.ganttToolbarOpen !== false && savedUi?.ganttFiltersOpen !== false
  );
  const [timelineViewportWidth, setTimelineViewportWidth] = useState<number>(0);
  const [timelineScaleMenu, setTimelineScaleMenu] = useState<null | { x: number; y: number }>(null);
  const timelineScaleMenuRef = useRef<HTMLDivElement | null>(null);
  const [axisSortMenu, setAxisSortMenu] = useState<null | { x: number; y: number }>(null);
  const axisSortMenuRef = useRef<HTMLDivElement | null>(null);
  const [hoverCursorLabel, setHoverCursorLabel] = useState("");
  const [markerAtMs, setMarkerAtMs] = useState<number | null>(null);
  const [markedGanttRowKeys, setMarkedGanttRowKeys] = useState<Set<string>>(() => new Set());
  const ganttRowPointerRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const minorIdx = ZOOM_ORDER.indexOf(minorScale);
    const majorIdx = ZOOM_ORDER.indexOf(majorScale);
    if (majorIdx > minorIdx || minorScale === "year") return;
    setMajorScale(ZOOM_ORDER[Math.min(minorIdx + 1, ZOOM_ORDER.length - 1)]!);
  }, [majorScale, minorScale]);

  const [filterAircraftTypeIds, setFilterAircraftTypeIds] = useState<string[]>(() => {
    const arr = savedUi?.filterAircraftTypeIds;
    if (Array.isArray(arr)) return arr.map(String).filter(Boolean);
    const one = savedUi?.filterAircraftTypeId;
    return one ? [String(one)] : [];
  });
  const [filterOperatorIds, setFilterOperatorIds] = useState<string[]>(() => {
    const arr = savedUi?.filterOperatorIds;
    if (Array.isArray(arr)) return arr.map(String).filter(Boolean);
    return [];
  });
  const [filterAircraftIds, setFilterAircraftIds] = useState<string[]>(() => {
    const arr = savedUi?.filterAircraftIds;
    if (Array.isArray(arr)) return arr.map(String).filter(Boolean);
    const one = savedUi?.filterAircraftId;
    return one ? [String(one)] : [];
  });
  const [filterEventTypeIds, setFilterEventTypeIds] = useState<string[]>(() => {
    const arr = savedUi?.filterEventTypeIds;
    if (Array.isArray(arr)) return arr.map(String).filter(Boolean);
    return [];
  });
  const [filterWorkshopIds, setFilterWorkshopIds] = useState<string[]>(() => {
    const arr = savedUi?.filterWorkshopIds;
    if (Array.isArray(arr)) return arr.map(String).filter(Boolean);
    return [];
  });
  const [filterStatusIds, setFilterStatusIds] = useState<string[]>(() => {
    const arr = savedUi?.filterStatusIds;
    if (Array.isArray(arr)) return arr.map(String).filter(Boolean);
    return [];
  });
  const [filterPlanningKinds, setFilterPlanningKinds] = useState<Array<"PLANNED" | "UNPLANNED">>(() =>
    parseStoredPlanningKinds(savedUi)
  );
  const [filterLineBases, setFilterLineBases] = useState<LineBase[]>(() => parseStoredLineBases(savedUi));

  const [extraFilters, setExtraFilters] = useState<ExtraFilter[]>(() => {
    const arr = savedUi?.extraFilters;
    if (Array.isArray(arr)) return arr.map((x: any) => ({
      key: String(x.key ?? ""),
      selected: Array.isArray(x.selected) ? x.selected.map(String) : [],
      from: String(x.from ?? ""),
      to: String(x.to ?? ""),
      text: String(x.text ?? ""),
      bool: Array.isArray(x.bool) ? x.bool.map(String) : [],
    }));
    return [];
  });
  const [indsOpen, setIndsOpen] = useState<boolean>(() => savedUi?.indsOpen !== false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [toolbarEditing, setToolbarEditing] = useState(false);
  const [toolbarHeight, setToolbarHeight] = useState<number | null>(() => {
    const n = Number(savedUi?.toolbarHeight);
    return Number.isFinite(n) && n >= 60 ? n : null;
  });
  const [draggingTileId, setDraggingTileId] = useState<string | null>(null);
  const [tileDrop, setTileDrop] = useState<{ row: number; index: number } | null>(null);
  const [tileGhost, setTileGhost] = useState<{ x: number; y: number; label: string } | null>(null);
  const [tileRows, setTileRows] = useState<string[][]>(() =>
    normalizeTileRows(savedUi?.tileOrder, (savedUi?.extraFilters ?? []).map((x: any) => String(x?.key ?? "")).filter(Boolean))
  );
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const tileDragRef = useRef<{ id: string; pointerId: number; startX: number; startY: number; active: boolean } | null>(null);
  const tileDropRef = useRef<{ row: number; index: number } | null>(null);
  const toolbarResizeRef = useRef<{ startY: number; startH: number } | null>(null);

  const aircraftTypesQ = useQuery({
    queryKey: ["ref", "aircraft-types"],
    queryFn: () => apiGet<AircraftTypeRef[]>("/api/ref/aircraft-types")
  });

  const extraTileKeyList = extraFilters.map((filter) => filter.key).join("\0");
  useEffect(() => {
    const keys = extraTileKeyList ? extraTileKeyList.split("\0") : [];
    setTileRows((rows) => normalizeTileRows({ rows }, keys, toolbarHeight));
  }, [extraTileKeyList]);

  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar) return;
    const fit = () => {
      if (toolbarResizeRef.current) return;
      setTileRows((rows) => toolbarEditing ? ensureTrailingDropRow(rows) : trimEmptyTileRows(rows));
      const floor = toolbarContentBottom(toolbar, toolbarEditing);
      setToolbarHeight((height) => {
        if (toolbarEditing) return height == null || height < floor ? floor : height;
        return height == null || Math.abs(height - floor) < 2 ? height : floor;
      });
    };
    fit();
    const observer = new ResizeObserver(fit);
    toolbar.querySelectorAll<HTMLElement>(".ganttToolbarRow").forEach((row) => observer.observe(row));
    return () => observer.disconnect();
  }, [tileRows, extraTileKeyList, indsOpen, panelView, groupMode, aircraftRowSort, toolbarEditing]);

  const catalogQ = useQuery({
    queryKey: ["analytics", "primary-table", "meta", "fields"],
    queryFn: () => apiGet<{ ok: true; fields: PrimaryCatalogField[] }>("/api/analytics/primary-table/meta").then((r) => r.fields),
    staleTime: 600_000,
  });

  const pickerFields = useMemo(() => {
    const seen = new Set<string>();
    const fields: PrimaryCatalogField[] = [];
    for (const field of [...(Array.isArray(catalogQ.data) ? catalogQ.data : []), ...GANTT_DIAGRAM_FIELDS]) {
      if (seen.has(field.key)) continue;
      seen.add(field.key);
      fields.push(field);
    }
    return fields;
  }, [catalogQ.data]);

  const fieldByKey = useMemo(() => new Map(pickerFields.map((field) => [field.key, field])), [pickerFields]);

  const operatorsQ = useQuery({
    queryKey: ["ref", "operators"],
    queryFn: () => apiGet<OperatorRef[]>("/api/ref/operators")
  });

  const q = useQuery({
    queryKey: ["events", from.toISOString(), to.toISOString()],
    queryFn: () =>
      apiGet<EventRow[]>(
        `/api/events?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`
      ),
    // фильтры типа ВС / борта / ангара применяются на клиенте, т.к. поддерживается мультиселект
    placeholderData: (prev) => prev ?? EMPTY_EVENTS,
    staleTime: EVENTS_LIST_STALE_MS
  });
  const spaceHoldsQ = useQuery({
    queryKey: ["space-holds", from.toISOString(), to.toISOString()],
    queryFn: () =>
      apiGet<{ holds: Array<{
        id: string;
        hangarId: string;
        hangarName: string;
        layoutId: string | null;
        standId: string | null;
        standCode: string | null;
        scope: "hangar" | "stand";
        startAt: string;
        endAt: string;
        title: string;
      }> }>(`/api/space-holds?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`)
  });
  const aircraftQ = useQuery({
    queryKey: ["ref", "aircraft"],
    queryFn: () => apiGet<Aircraft[]>("/api/ref/aircraft")
  });

  const aircraftPaletteQ = useQuery({
    queryKey: ["ref", "aircraft-type-palette"],
    queryFn: () => apiGet<AircraftTypePaletteRow[]>("/api/ref/aircraft-type-palette")
  });

  const eventStatusesQ = useQuery({
    queryKey: ["ref", "event-statuses"],
    queryFn: () => apiGet<EventStatusCatalogItem[]>("/api/ref/event-statuses"),
    staleTime: 60_000
  });
  const statusCatalog = useMemo(
    () => overlayStatusCatalog(Array.isArray(eventStatusesQ.data) ? eventStatusesQ.data : []),
    [eventStatusesQ.data]
  );
  const selectableStatusOptions = useMemo(
    () => statusCatalog.filter((s) => s.selectable).map((s) => ({ id: s.code, label: s.name })),
    [statusCatalog]
  );

  const aircraftPaletteMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of aircraftPaletteQ.data ?? []) {
      if (r.isActive === false) continue;
      const key = `${r.operatorId}|${r.aircraftTypeId}`;
      if (!m.has(key)) m.set(key, String(r.color));
    }
    return m;
  }, [aircraftPaletteQ.data]);

  // Реальные записи палитры «оператор × тип ВС» для легенды:
  // берём цвета из aircraftPaletteMap, подписи (оператор + тип) собираем из
  // справочников aircraftQ / aircraftTypesQ
  const legendPaletteEntries = useMemo(() => {
    const opNameById = new Map<string, string>();
    for (const a of aircraftQ.data ?? []) {
      if (a.operator?.id && !opNameById.has(a.operator.id)) {
        opNameById.set(a.operator.id, a.operator.name);
      }
    }
    const typeById = new Map<string, AircraftTypeRef>();
    for (const t of aircraftTypesQ.data ?? []) typeById.set(t.id, t);
    const out: Array<{ key: string; color: string; operator: string; type: string }> = [];
    for (const [key, color] of aircraftPaletteMap) {
      const [opId = "", typeId = ""] = key.split("|");
      const t = typeById.get(typeId);
      out.push({
        key,
        color,
        operator: opNameById.get(opId) || "—",
        type: t?.name || "—"
      });
    }
    out.sort((a, b) => `${a.operator} ${a.type}`.localeCompare(`${b.operator} ${b.type}`, "ru"));
    return out;
  }, [aircraftPaletteMap, aircraftQ.data, aircraftTypesQ.data]);

  const eventTypesQ = useQuery({
    queryKey: ["ref", "event-types"],
    queryFn: () => apiGet<EventType[]>("/api/ref/event-types")
  });

  const workshopsQ = useQuery({
    queryKey: ["ref", "workshops"],
    queryFn: () => apiGet<Array<{ id: string; code: string; name: string; isActive?: boolean; defaultLineBase?: LineBase | null }>>("/api/ref/workshops")
  });

  const hangarsQ = useQuery({
    queryKey: ["ref", "hangars"],
    queryFn: () => apiGet<Hangar[]>("/api/ref/hangars")
  });

  // В режиме HANGAR_STAND: либо все ангары, либо один выбранный.
  // Важно: строки не строим заранее — только по событиям в диапазоне (без "пустых" строк).
  const [selectedHangarIds, setSelectedHangarIds] = useState<string[]>(() => {
    const arr = savedUi?.selectedHangarIds;
    if (Array.isArray(arr)) return arr.map(String).filter(Boolean);
    const legacy = savedUi?.selectedHangarId;
    if (legacy && legacy !== "ALL") return [String(legacy)];
    return [];
  });
  const [dndEnabled, setDndEnabled] = useState<boolean>(() => Boolean(savedUi?.dndEnabled ?? false));
  const [dndHangarIds, setDndHangarIds] = useState<string[]>(() => {
    const arr = savedUi?.dndHangarIds;
    if (Array.isArray(arr)) return arr.map(String).filter(Boolean);
    return [];
  });
  const [dndLayoutIds, setDndLayoutIds] = useState<string[]>(() => {
    const arr = savedUi?.dndLayoutIds;
    if (Array.isArray(arr)) return arr.map(String).filter(Boolean);
    return [];
  });
  const [dndZoneOnly, setDndZoneOnly] = useState<boolean>(() => Boolean(savedUi?.dndZoneOnly ?? false));
  const [dndCatalogMode, setDndCatalogMode] = useState<DndCatalogMode>(() => parseDndCatalogMode(savedUi?.dndCatalogMode));
  const [dndProbeAircraftTypeId, setDndProbeAircraftTypeId] = useState<string>(() =>
    String(savedUi?.dndProbeAircraftTypeId ?? "")
  );
  const [selectedDndEventIds, setSelectedDndEventIds] = useState<string[]>([]);
  /** Показывать на диаграмме отдельную строку отменённых событий. По умолчанию — да. */
  const [showCancelledOnGantt, setShowCancelledOnGantt] = useState<boolean>(
    () => savedUi?.showCancelledOnGantt !== false
  );
  const [showGanttNotes, setShowGanttNotes] = useState<boolean>(() => Boolean(savedUi?.showGanttNotes));

  const resetFilters = () => {
    const rf = dayjs().add(-20, "day").format("YYYY-MM-DD");
    const rt = dayjs().add(30, "day").format("YYYY-MM-DD");

    setFilterAircraftTypeIds([]);
    setFilterOperatorIds([]);
    setFilterAircraftIds([]);
    setFilterEventTypeIds([]);
    setFilterWorkshopIds([]);
    setFilterStatusIds([]);
    setFilterPlanningKinds([]);
    setFilterLineBases([]);
    setSelectedHangarIds([]);
    setExtraFilters([]);
    setToolbarHeight(null);
    setDndHangarIds([]);
    setDndLayoutIds([]);
    setDndZoneOnly(false);
    setDndCatalogMode("all");
    setDndProbeAircraftTypeId("");
    setSelectedDndEventIds([]);

    setRangeFromInput(rf);
    setRangeToInput(rt);
    setRangeFromApplied(rf);
    setRangeToApplied(rt);
    setRangeError(null);
  };

  const dndActive = dndEnabled && canDnd && groupMode === "HANGAR_STAND";
  const dndHangarSelection = dndHangarIds.length > 0 ? dndHangarIds : selectedHangarIds;
  const dndHangarScopeExplicit = dndHangarSelection.length > 0;
  const dndIncludeUnassigned = dndHangarSelection.includes(NO_HANGAR_FILTER_ID);
  const dndHangarScopeIds = hangarIdsWithoutNone(dndHangarSelection);
  const dndHangarScopeKey = dndHangarScopeExplicit ? dndHangarScopeIds.slice().sort().join(",") || "__none__" : "";
  // «Под тип ВС» ищет места по всем ангарам, пока список «Ангар DnD» пуст.
  // Фильтр ангара диаграммы при этом не прячет уже расставленные события.
  const dndProbeAllHangars =
    dndCatalogMode === "aircraft" && dndHangarIds.length === 0 && dndProbeAircraftTypeId.trim().length > 0;
  const dndCatalogHangarScopeExplicit = dndProbeAllHangars ? false : dndHangarScopeExplicit;
  const dndCatalogHangarScopeIds = dndProbeAllHangars ? [] : dndHangarScopeIds;
  const dndCatalogHangarScopeKey = dndProbeAllHangars ? "" : dndHangarScopeKey;

  const dndLayoutsQ = useQuery({
    queryKey: ["ref", "dnd-layouts", dndCatalogHangarScopeKey],
    enabled: dndActive,
    queryFn: async () => {
      if (!dndCatalogHangarScopeExplicit) {
        return await apiGet<Layout[]>("/api/ref/layouts?activeOnly=1");
      }
      if (dndCatalogHangarScopeIds.length === 0) return [];
      const chunks = await Promise.all(
        dndCatalogHangarScopeIds.map((hid) =>
          apiGet<Layout[]>(`/api/ref/layouts?hangarId=${encodeURIComponent(hid)}&activeOnly=1`)
        )
      );
      const byId = new Map<string, Layout>();
      for (const chunk of chunks) for (const l of chunk) byId.set(l.id, l);
      return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name, "ru"));
    }
  });

  const dndLayoutOptions = useMemo(() => {
    return (dndLayoutsQ.data ?? [])
      .filter((l) => hangarAllowsStandPlacement((hangarsQ.data ?? []).find((h) => h.id === l.hangarId) ?? { isPhysical: true }))
      .map((l) => {
        const hangarName = (hangarsQ.data ?? []).find((h) => h.id === l.hangarId)?.name ?? "Ангар";
        return { id: l.id, label: `${hangarName} / ${l.name}` };
      });
  }, [dndLayoutsQ.data, hangarsQ.data]);

  useEffect(() => {
    if (dndLayoutIds.length === 0) return;
    const avail = new Set((dndLayoutsQ.data ?? []).map((l) => l.id));
    if (avail.size === 0) return;
    const next = dndLayoutIds.filter((id) => avail.has(id));
    if (next.length !== dndLayoutIds.length) setDndLayoutIds(next);
  }, [dndLayoutsQ.data, dndLayoutIds]);

  const dndStandsQ = useQuery({
    queryKey: [
      "ref",
      "dnd-stands",
      dndCatalogHangarScopeKey,
      dndLayoutIds.slice().sort().join(","),
      (hangarsQ.data ?? []).map((h) => `${h.id}:${h.isPhysical === false ? 0 : 1}`).join(",")
    ],
    enabled: dndActive,
    queryFn: async () => {
      let layouts: Layout[];
      if (!dndCatalogHangarScopeExplicit) {
        layouts = await apiGet<Layout[]>("/api/ref/layouts?activeOnly=1");
      } else if (dndCatalogHangarScopeIds.length === 0) {
        layouts = [];
      } else {
        const chunks = await Promise.all(
          dndCatalogHangarScopeIds.map((hid) =>
            apiGet<Layout[]>(`/api/ref/layouts?hangarId=${encodeURIComponent(hid)}&activeOnly=1`)
          )
        );
        const layoutById = new Map<string, Layout>();
        for (const chunk of chunks) {
          for (const l of chunk) layoutById.set(l.id, l);
        }
        layouts = Array.from(layoutById.values());
      }
      if (dndLayoutIds.length > 0) {
        const allow = new Set(dndLayoutIds);
        layouts = layouts.filter((l) => allow.has(l.id));
      }
      const hangarById = new Map(
        (hangarsQ.data ?? []).map((h) => [h.id, { name: h.name, code: h.code ?? "", isPhysical: h.isPhysical }] as const)
      );
      layouts = layouts.filter((layout) => hangarAllowsStandPlacement(hangarById.get(layout.hangarId) ?? { isPhysical: true }));
      const standsPerLayout = await Promise.all(
        layouts.map((l) => apiGet<Stand[]>(`/api/ref/stands?layoutId=${encodeURIComponent(l.id)}&activeOnly=1`))
      );
      const out: DndStand[] = [];
      for (let i = 0; i < layouts.length; i++) {
        const l = layouts[i]!;
        const hangar = hangarById.get(l.hangarId);
        const hname = hangar?.name ?? "Ангар";
        for (const s of standsPerLayout[i] ?? []) {
          if ((s as any).isActive === false) continue;
          out.push({
            ...(s as any),
            layoutId: (s as any).layoutId ?? l.id,
            hangarId: l.hangarId,
            hangarName: hname,
            hangarCode: hangar?.code ?? "",
            layoutName: l.name,
            layoutCode: l.code ?? ""
          });
        }
      }
      out.sort((a, b) => `${a.hangarName} ${a.code}`.localeCompare(`${b.hangarName} ${b.code}`, "ru"));
      return out;
    }
  });

  const dndStandById = useMemo(() => {
    const m = new Map<string, DndStand>();
    for (const s of dndStandsQ.data ?? []) m.set(s.id, s);
    return m;
  }, [dndStandsQ.data]);

  const dndProbeLayoutIds = useMemo(() => {
    if (!dndActive || dndCatalogMode !== "aircraft" || !dndProbeAircraftTypeId.trim() || !dndStandsQ.data) return null;
    const ids = new Set<string>();
    for (const stand of dndStandsQ.data) {
      if (
        dndStandIsDropZone({
          mode: "aircraft",
          aircraftTypeId: dndProbeAircraftTypeId,
          allowedAircraftTypeIds: standAllowedAircraftTypeIds(stand.allowedAircraftTypes)
        })
      ) {
        ids.add(stand.layoutId);
      }
    }
    return ids;
  }, [dndActive, dndCatalogMode, dndProbeAircraftTypeId, dndStandsQ.data]);

  const dndProbeStandIds = useMemo(() => {
    if (!dndActive || dndCatalogMode !== "aircraft" || !dndProbeAircraftTypeId.trim() || !dndStandsQ.data) return null;
    const ids = new Set<string>();
    for (const stand of dndStandsQ.data) {
      if (
        dndStandIsDropZone({
          mode: "aircraft",
          aircraftTypeId: dndProbeAircraftTypeId,
          allowedAircraftTypeIds: standAllowedAircraftTypeIds(stand.allowedAircraftTypes)
        })
      ) {
        ids.add(stand.id);
      }
    }
    return ids;
  }, [dndActive, dndCatalogMode, dndProbeAircraftTypeId, dndStandsQ.data]);

  const dndProbeHangarIds = useMemo(() => {
    if (!dndActive || !dndProbeAllHangars || !dndStandsQ.data) return null;
    const ids = new Set<string>();
    for (const stand of dndStandsQ.data) {
      if (!dndProbeLayoutIds?.has(stand.layoutId)) continue;
      ids.add(stand.hangarId);
    }
    return ids;
  }, [dndActive, dndProbeAllHangars, dndProbeLayoutIds, dndStandsQ.data]);

  const dndVisibleLayoutOptions = useMemo(() => {
    if (!dndProbeLayoutIds) return dndLayoutOptions;
    return dndLayoutOptions.filter((option) => dndProbeLayoutIds.has(option.id));
  }, [dndLayoutOptions, dndProbeLayoutIds]);

  const dndProbeTypeOptions = useMemo(
    () =>
      (aircraftTypesQ.data ?? [])
        .map((type) => ({
          id: type.id,
          label: type.icaoType ? `${type.icaoType} · ${type.name}` : type.name
        }))
        .sort((a, b) => a.label.localeCompare(b.label, "ru")),
    [aircraftTypesQ.data]
  );

  useEffect(() => {
    if (!dndProbeLayoutIds || dndLayoutIds.length === 0) return;
    const next = dndLayoutIds.filter((id) => dndProbeLayoutIds.has(id));
    if (next.length !== dndLayoutIds.length) setDndLayoutIds(next);
  }, [dndProbeLayoutIds, dndLayoutIds]);

  useEffect(() => {
    safeWriteGanttUi({
      rangeFromApplied,
      rangeToApplied,
      rangeFromInput,
      rangeToInput,
      groupMode,
      hangarStandSort,
      aircraftRowSort,
      panelView,
      ganttDisplayMode,
      majorScale,
      minorScale,
      timelineTimeMode,
      timeModeMigratedToLocalDefault: true,
      selectedHangarIds,
      filterAircraftTypeIds,
      filterOperatorIds,
      filterAircraftIds,
      filterEventTypeIds,
      filterWorkshopIds,
      filterStatusIds,
      filterPlanningKinds,
      filterLineBases,
      extraFilters,
      tileOrder: { rows: trimEmptyTileRows(tileRows) },
      indsOpen,
      toolbarHeight,
      ganttLabelWidth,
      fitWidth,
      showAllPlacementLinks,
      showGanttGrid,
      ganttToolbarOpen,
      dndEnabled,
      dndHangarIds,
      dndLayoutIds,
      dndZoneOnly,
      dndCatalogMode,
      dndProbeAircraftTypeId,
      showCancelledOnGantt,
      showGanttNotes,
      zoom: minorScale
    });
  }, [
    rangeFromApplied,
    rangeToApplied,
    rangeFromInput,
    rangeToInput,
    groupMode,
    hangarStandSort,
    aircraftRowSort,
    panelView,
    ganttDisplayMode,
    majorScale,
    minorScale,
    timelineTimeMode,
    selectedHangarIds,
    filterAircraftTypeIds,
    filterOperatorIds,
    filterAircraftIds,
    filterEventTypeIds,
    filterWorkshopIds,
    filterStatusIds,
    filterPlanningKinds,
    filterLineBases,
    ganttLabelWidth,
    fitWidth,
    showAllPlacementLinks,
    showGanttGrid,
    ganttToolbarOpen,
    dndEnabled,
    dndHangarIds,
    dndLayoutIds,
    dndZoneOnly,
    dndCatalogMode,
    dndProbeAircraftTypeId,
    showCancelledOnGantt,
    showGanttNotes,
    extraFilters,
    tileRows,
    indsOpen,
    toolbarHeight,
  ]);

  useEffect(() => {
    syncGanttViewHash({
      rangeFromApplied,
      rangeToApplied,
      groupMode,
      hangarStandSort,
      aircraftRowSort,
      panelView,
      ganttDisplayMode,
      majorScale,
      minorScale,
      timelineTimeMode,
      selectedHangarIds,
      filterAircraftTypeIds,
      filterOperatorIds,
      filterAircraftIds,
      filterEventTypeIds,
      filterWorkshopIds,
      filterStatusIds,
      filterPlanningKinds,
      filterLineBases,
      fitWidth,
      showAllPlacementLinks,
      showGanttGrid,
      showCancelledOnGantt,
      showGanttNotes,
      extraFilters,
      sandboxId: activeSandboxId
    });
  }, [
    rangeFromApplied,
    rangeToApplied,
    groupMode,
    hangarStandSort,
    aircraftRowSort,
    panelView,
    ganttDisplayMode,
    majorScale,
    minorScale,
    timelineTimeMode,
    selectedHangarIds,
    filterAircraftTypeIds,
    filterOperatorIds,
    filterAircraftIds,
    filterEventTypeIds,
    filterWorkshopIds,
    filterStatusIds,
    filterPlanningKinds,
    filterLineBases,
    fitWidth,
    showAllPlacementLinks,
    showGanttGrid,
    showCancelledOnGantt,
    showGanttNotes,
    extraFilters,
    activeSandboxId
  ]);

  const events = q.data ?? EMPTY_EVENTS

  // Ключи primary.* для extra-фильтров (не нативные)
  const extraFilterKeys = useMemo(
    () => extraFilters.map((ef) => ef.key).filter((k) => k.startsWith("primary.")),
    [extraFilters]
  );

  const extraPrimaryKeys = useMemo(
    () => extraPrimaryFieldKeys(extraFilterKeys),
    [extraFilterKeys]
  );

  const eventIdsForPrimary = useMemo(() => events.map((e) => e.id), [events]);

  const primaryQ = useQuery({
    queryKey: ["analytics", "primary-table", "gantt-filters", from.toISOString(), to.toISOString(), extraPrimaryKeys, eventIdsForPrimary],
    enabled: extraPrimaryKeys.length > 0 && eventIdsForPrimary.length > 0,
    queryFn: () =>
      apiPost<{ ok: true; rows: Array<Record<string, unknown>> }>("/api/analytics/primary-table/query", {
        from: from.toISOString(),
        to: to.toISOString(),
        fields: extraPrimaryKeys,
        eventIds: eventIdsForPrimary,
        limit: Math.min(2000, Math.max(eventIdsForPrimary.length, 1)),
        rawDates: true
      }),
    staleTime: 30_000,
  });

  const primaryByEventId = useMemo(() => {
    const map = new Map<string, Record<string, unknown>>();
    for (const row of primaryQ.data?.rows ?? []) {
      const id = typeof row.eventId === "string" ? row.eventId : typeof row.__eventId === "string" ? row.__eventId : null;
      if (id) map.set(id, row);
    }
    return map;
  }, [primaryQ.data?.rows]);

  const extraUniqueCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ef of extraFilters) {
      const values = new Set<string>();
      for (const ev of events) {
        const text = displayFieldValue(eventFieldRaw(ev, ef.key, primaryByEventId), "text");
        if (text) values.add(text);
      }
      counts.set(ef.key, values.size);
    }
    return counts;
  }, [extraFilters, events, primaryByEventId]);

  const extraKindByKey = useMemo(() => {
    const kinds = new Map<string, ExtraControlKind>();
    for (const ef of extraFilters) {
      kinds.set(ef.key, extraControlKind(fieldByKey.get(ef.key), extraUniqueCounts.get(ef.key) ?? 0));
    }
    return kinds;
  }, [extraFilters, fieldByKey, extraUniqueCounts]);

  const eventPassesExtraFilters = useCallback((ev: EventRow, skipKey?: string) => {
    for (const ef of extraFilters) {
      if (ef.key === skipKey) continue;
      if (!matchesExtraFilter(ev, ef, extraKindByKey.get(ef.key) ?? "text", primaryByEventId)) return false;
    }
    return true;
  }, [extraFilters, extraKindByKey, primaryByEventId]);

  const overlapEventIds = useMemo(() => {
    const ids = new Set<string>();
    for (const ev of events) {
      if (eventAllowsOverlap(ev, events)) ids.add(ev.id);
    }
    return ids;
  }, [events]);

  const ganttFilters = useMemo<GanttFilters>(
    () => ({
      hangarIds: selectedHangarIds,
      operatorIds: filterOperatorIds,
      aircraftTypeIds: filterAircraftTypeIds,
      aircraftIds: filterAircraftIds,
      eventTypeIds: filterEventTypeIds,
      workshopIds: filterWorkshopIds,
      statusIds: filterStatusIds,
      planningKinds: filterPlanningKinds,
      lineBases: filterLineBases
    }),
    [selectedHangarIds, filterOperatorIds, filterAircraftTypeIds, filterAircraftIds, filterEventTypeIds, filterWorkshopIds, filterStatusIds, filterPlanningKinds, filterLineBases]
  );

  const smartFilterOptions = useMemo(() => {
    const hangarIdSet = new Set<string>();
    const operatorIdSet = new Set<string>();
    const aircraftTypeIdSet = new Set<string>();
    const aircraftIdSet = new Set<string>();
    const eventTypeIdSet = new Set<string>();
    const workshopIdSet = new Set<string>();
    const statusIdSet = new Set<string>();
    const planningKindSet = new Set<"PLANNED" | "UNPLANNED">();
    const lineBaseSet = new Set<LineBase>();

    for (const e of events) {
      if (!eventPassesExtraFilters(e)) continue;
      if (eventMatchesGanttFilters(e, ganttFilters, "hangarIds")) {
        for (const id of eventHangarIds(e)) if (id) hangarIdSet.add(id);
      }
      if (eventMatchesGanttFilters(e, ganttFilters, "operatorIds")) {
        const opId = eventOperatorId(e);
        if (opId) operatorIdSet.add(String(opId));
      }
      if (eventMatchesGanttFilters(e, ganttFilters, "aircraftTypeIds")) {
        const tid = eventAircraftTypeId(e);
        if (tid) aircraftTypeIdSet.add(tid);
      }
      if (eventMatchesGanttFilters(e, ganttFilters, "aircraftIds")) {
        const aid = eventAircraftId(e);
        if (aid) aircraftIdSet.add(aid);
      }
      if (eventMatchesGanttFilters(e, ganttFilters, "eventTypeIds")) {
        const etid = eventEventTypeId(e);
        if (etid) eventTypeIdSet.add(etid);
      }
      if (eventMatchesGanttFilters(e, ganttFilters, "workshopIds")) {
        const wid = eventWorkshopId(e);
        if (wid) workshopIdSet.add(wid);
      }
      if (eventMatchesGanttFilters(e, ganttFilters, "statusIds")) {
        const sid = eventStatusId(e);
        if (sid) statusIdSet.add(sid);
      }
      if (eventMatchesGanttFilters(e, ganttFilters, "planningKinds")) {
        const pk = String(e.planningKind ?? "").toUpperCase();
        if (pk === "PLANNED" || pk === "UNPLANNED") planningKindSet.add(pk);
      }
      if (eventMatchesGanttFilters(e, ganttFilters, "lineBases")) {
        const lb = eventLineBase(e);
        if (lb) lineBaseSet.add(lb);
      }
    }

    const hangars = [
      { id: NO_HANGAR_FILTER_ID, label: "Без ангара" },
      ...(hangarsQ.data ?? [])
        .filter((h) => events.length === 0 || hangarIdSet.has(h.id))
        .map((h) => ({
          id: h.id,
          label: hangarFilterLabel(h)
        }))
        .sort((a, b) => a.label.localeCompare(b.label, "ru"))
    ];

    const operators = (operatorsQ.data ?? [])
      .filter((o) => events.length === 0 || operatorIdSet.has(o.id))
      .map((o) => ({ id: o.id, label: o.code ? `${o.code} • ${o.name}` : o.name }))
      .sort((a, b) => a.label.localeCompare(b.label, "ru"));

    const aircraftTypes = (aircraftTypesQ.data ?? [])
      .filter((t) => events.length === 0 || aircraftTypeIdSet.has(t.id))
      .map((t) => ({ id: t.id, label: t.name }))
      .sort((a, b) => a.label.localeCompare(b.label, "ru"));

    const aircraft = [
      ...(events.length === 0 || aircraftIdSet.has(VIRTUAL_AIRCRAFT_OPTION_ID)
        ? [{ id: VIRTUAL_AIRCRAFT_OPTION_ID, label: VIRTUAL_AIRCRAFT_LABEL }]
        : []),
      ...(aircraftQ.data ?? [])
        .filter((a) => events.length === 0 || aircraftIdSet.has(String(a.id)))
        .map((a) => ({ id: a.id, label: a.tailNumber }))
        .sort((a, b) => a.label.localeCompare(b.label, "ru"))
    ];

    const eventTypes = (eventTypesQ.data ?? [])
      .filter((t) => events.length === 0 || eventTypeIdSet.has(t.id))
      .map((t) => ({ id: t.id, label: t.name }))
      .sort((a, b) => a.label.localeCompare(b.label, "ru"));

    const workshops = (workshopsQ.data ?? [])
      .filter((w) => w.isActive !== false)
      .filter((w) => events.length === 0 || workshopIdSet.has(w.id))
      .map((w) => ({ id: w.id, label: w.name }))
      .sort((a, b) => a.label.localeCompare(b.label, "ru"));

    const statusSortOrder = new Map<string, number>(statusCatalog.map((s) => [s.code, s.sortOrder]));
    const statuses =
      events.length === 0
        ? selectableStatusOptions
        : [...statusIdSet]
            .map((id) => ({
              id,
              label: statusCatalogLabel(id, statusCatalog),
              sortOrder: statusSortOrder.get(id) ?? 999
            }))
            .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label, "ru"))
            .map(({ id, label }) => ({ id, label }));

    return { hangars, operators, aircraftTypes, aircraft, eventTypes, workshops, statuses, planningKinds: planningKindSet, lineBases: lineBaseSet };
  }, [events, ganttFilters, eventPassesExtraFilters, hangarsQ.data, operatorsQ.data, aircraftTypesQ.data, aircraftQ.data, eventTypesQ.data, workshopsQ.data, statusCatalog, selectableStatusOptions]);

  useEffect(() => {
    if (events.length === 0) return;

    const prune = (selected: string[], available: Set<string>) => selected.filter((id) => available.has(id));
    const hangarAvail = new Set(smartFilterOptions.hangars.map((o) => o.id));
    const operatorAvail = new Set(smartFilterOptions.operators.map((o) => o.id));
    const typeAvail = new Set(smartFilterOptions.aircraftTypes.map((o) => o.id));
    const aircraftAvail = new Set(smartFilterOptions.aircraft.map((o) => o.id));
    const eventTypeAvail = new Set(smartFilterOptions.eventTypes.map((o) => o.id));
    const workshopAvail = new Set(smartFilterOptions.workshops.map((o) => o.id));
    const statusAvail = new Set(smartFilterOptions.statuses.map((o) => o.id));

    const nextHangars = prune(selectedHangarIds, hangarAvail);
    if (nextHangars.length !== selectedHangarIds.length) setSelectedHangarIds(nextHangars);

    const nextOperators = prune(filterOperatorIds, operatorAvail);
    if (nextOperators.length !== filterOperatorIds.length) setFilterOperatorIds(nextOperators);

    const nextTypes = prune(filterAircraftTypeIds, typeAvail);
    if (nextTypes.length !== filterAircraftTypeIds.length) setFilterAircraftTypeIds(nextTypes);

    const nextAircraft = prune(filterAircraftIds, aircraftAvail);
    if (nextAircraft.length !== filterAircraftIds.length) setFilterAircraftIds(nextAircraft);

    const nextEventTypes = prune(filterEventTypeIds, eventTypeAvail);
    if (nextEventTypes.length !== filterEventTypeIds.length) setFilterEventTypeIds(nextEventTypes);

    const nextWorkshops = prune(filterWorkshopIds, workshopAvail);
    if (nextWorkshops.length !== filterWorkshopIds.length) setFilterWorkshopIds(nextWorkshops);

    const nextStatuses = prune(filterStatusIds, statusAvail);
    if (nextStatuses.length !== filterStatusIds.length) setFilterStatusIds(nextStatuses);

    const nextPlanning = filterPlanningKinds.filter((k) => smartFilterOptions.planningKinds.has(k));
    if (nextPlanning.length !== filterPlanningKinds.length) setFilterPlanningKinds(nextPlanning);

    const nextLineBases = filterLineBases.filter((k) => smartFilterOptions.lineBases.has(k));
    if (nextLineBases.length !== filterLineBases.length) setFilterLineBases(nextLineBases);
  }, [
    smartFilterOptions,
    selectedHangarIds,
    filterOperatorIds,
    filterAircraftTypeIds,
    filterAircraftIds,
    filterEventTypeIds,
    filterWorkshopIds,
    filterStatusIds,
    filterPlanningKinds,
    filterLineBases
  ]);

  const fixedDayWidth = ZOOM_PX_PER_DAY[minorScale];
  const dayWidth = useMemo(() => {
    if (!fitWidth || timelineViewportWidth <= 0 || days <= 0) return fixedDayWidth;
    return Math.max(MIN_FIT_DAY_WIDTH, timelineViewportWidth / days);
  }, [fitWidth, timelineViewportWidth, days, fixedDayWidth]);
  // Всегда через dayWidth: при выходе из «по ширине» ширина гарантированно возвращается к зуму.
  const canvasWidth = useMemo(() => Math.max(1, Math.round(days * dayWidth)), [days, dayWidth]);

  publishGanttHoverRef.current = (clientX, clientY) => {
    const ports = [headerViewportRef.current, bodyScrollRef.current, histogramViewportRef.current];
    let x: number | null = null;
    for (const port of ports) {
      if (!port) continue;
      const rect = port.getBoundingClientRect();
      if (clientY < rect.top || clientY > rect.bottom) continue;
      if (clientX < rect.left || clientX > rect.right) continue;
      const next = clientX - rect.left + port.scrollLeft;
      if (!Number.isFinite(next) || next < -0.5 || next > canvasWidth + 0.5) break;
      x = next;
      break;
    }
    if (x == null) return;
    ganttHoverXRef.current = x;
    const label = formatGanttCursor(timelineInstant(timelineMsAtX(from, x, dayWidth), timelineTimeMode));
    setHoverCursorLabel((prev) => (prev === label ? prev : label));
  };

  const onGanttTimelinePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    ganttHoverClientXRef.current = e.clientX;
    ganttHoverClientYRef.current = e.clientY;
    publishGanttHoverRef.current(e.clientX, e.clientY);
  };

  const clearGanttHover = () => {
    ganttHoverXRef.current = null;
    ganttHoverClientXRef.current = null;
    ganttHoverClientYRef.current = null;
    setHoverCursorLabel((prev) => (prev ? "" : prev));
  };

  const onGanttTimelinePointerLeave = (e: React.PointerEvent<HTMLElement>) => {
    const next = e.relatedTarget;
    if (next instanceof Element && next.closest(".ganttHeaderRightViewport, .ganttRightCol, .ganttSlotHistogramViewport")) return;
    clearGanttHover();
  };

  useEffect(() => {
    if (panelView === "DIAGRAM") return;
    ganttHoverXRef.current = null;
    ganttHoverClientXRef.current = null;
    ganttHoverClientYRef.current = null;
    ganttRowPointerRef.current = null;
    setHoverCursorLabel("");
  }, [panelView]);

  useEffect(() => {
    const isTypingTarget = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      return Boolean(el.isContentEditable);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "KeyR" && e.code !== "KeyF") return;
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (isTypingTarget(e.target)) return;
      if (panelView !== "DIAGRAM") return;
      if (e.code === "KeyF") {
        const pt = ganttRowPointerRef.current;
        if (!pt) return;
        const key = ganttRowKeyFromPoint(pt.x, pt.y);
        if (!key) return;
        e.preventDefault();
        setMarkedGanttRowKeys((prev) => {
          const next = new Set(prev);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          return next;
        });
        return;
      }
      const clientX = ganttHoverClientXRef.current;
      const clientY = ganttHoverClientYRef.current;
      if (clientX == null || clientY == null) return;
      publishGanttHoverRef.current(clientX, clientY);
      const x = ganttHoverXRef.current;
      if (x == null) return;
      e.preventDefault();
      const nextMs = timelineMsAtX(from, x, dayWidth);
      setMarkerAtMs((prev) => {
        if (prev == null) return nextMs;
        const prevX = timelineInstant(prev, timelineTimeMode).diff(from, "day", true) * dayWidth;
        if (Math.abs(prevX - x) <= 8) return null;
        return nextMs;
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panelView, from, dayWidth, canvasWidth, timelineTimeMode]);
  // Эпоха только при смене fit — remount внутренних слоёв скролла (Chromium иначе
  // не обновляет scrollWidth), без remount на каждый canvasWidth (это дёргало скролл).
  const [fitLayoutEpoch, setFitLayoutEpoch] = useState(0);
  const ganttBarBandHeight = ganttDisplayMode === "PLAN_FACT" ? 56 : 44;
  const ticks = useMemo(() => buildGanttTicks(from, to, majorScale, minorScale), [from, to, majorScale, minorScale]);
  const showSlotHistogram = groupMode === "HANGAR_STAND";
  const ganttLabelColStyle = useMemo(() => ({ width: ganttLabelWidth, flexBasis: ganttLabelWidth }), [ganttLabelWidth]);
  const ganttLeftColRef = useRef<HTMLDivElement | null>(null);
  const [axisLabelWidth, setAxisLabelWidth] = useState(ganttLabelWidth);
  useLayoutEffect(() => {
    setAxisLabelWidth(ganttLabelWidth);
    const el = ganttLeftColRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (typeof w === "number" && Number.isFinite(w) && w > 0) setAxisLabelWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ganttLabelWidth, panelView]);
  const preferAxisCodes = axisLabelWidth < AXIS_CODES_BELOW_WIDTH;
  const hangarMetaById = useMemo(() => {
    const m = new Map<string, { name: string; code: string; station?: string; isApron?: boolean }>();
    for (const h of hangarsQ.data ?? []) {
      m.set(h.id, { name: h.name, code: h.code ?? "", station: h.station ?? "", isApron: h.isApron === true });
    }
    return m;
  }, [hangarsQ.data]);
  const apronHangarIds = useMemo(() => {
    const ids = new Set<string>();
    for (const h of hangarsQ.data ?? []) if (h.isApron) ids.add(h.id);
    return ids;
  }, [hangarsQ.data]);
  const majorSegments = useMemo(() => {
    const out: Array<{ key: string; label: string; left: number; width: number; alt: boolean }> = [];
    for (let i = 0; i < ticks.length; i++) {
      const tick = ticks[i]!;
      if (out.some((s) => s.key === tick.majorKey)) continue;
      const start = startOfScale(tick.at, majorScale);
      const end = addScale(start, majorScale);
      const left = Math.max(0, start.diff(from, "day", true) * dayWidth);
      const right = Math.min(canvasWidth, end.diff(from, "day", true) * dayWidth);
      if (right <= 0 || left >= canvasWidth) continue;
      out.push({
        key: tick.majorKey,
        label: majorLabelForScale(start, majorScale),
        left,
        width: Math.max(1, right - left),
        alt: out.length % 2 === 1
      });
    }
    return out;
  }, [canvasWidth, dayWidth, from, majorScale, ticks]);

  const [ganttVirt, setGanttVirt] = useState<GanttVirtState>(EMPTY_GANTT_VIRT);
  const ganttVirtRef = useRef(ganttVirt);
  ganttVirtRef.current = ganttVirt;
  const virtMeasureRafRef = useRef<number | null>(null);
  const virtInputRef = useRef({ canvasWidth: 1, rowCount: 0, rowHeight: 44, rowOffsets: [0] as number[], enabled: true });
  const scheduleGanttVirtRef = useRef<() => void>(() => {});

  useEffect(() => {
    // Высота закреплённого блока фильтров — для sticky шкалы Гантта и высоты таблицы.
    const el = ganttFiltersStickyRef.current;
    if (!el) return;
    const apply = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      document.documentElement.style.setProperty("--gantt-filters-sticky-height", `${h}px`);
    };
    apply();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(apply) : null;
    ro?.observe(el);
    window.addEventListener("resize", apply);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", apply);
      document.documentElement.style.removeProperty("--gantt-filters-sticky-height");
    };
  }, []);

  useEffect(() => {
    // Ширину viewport меряем только для «по ширине» — иначе ResizeObserver
    // даёт лишние ререндеры и дёрганый горизонтальный скролл.
    if (!fitWidth) return;
    const el = bodyScrollRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.floor(el.clientWidth);
      setTimelineViewportWidth((prev) => (prev === w ? prev : w));
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [panelView, ganttLabelWidth, fitWidth]);

  useEffect(() => {
    if (!timelineScaleMenu) return;
    const onDoc = (e: MouseEvent) => {
      // ПКМ / auxclick не должны сразу закрывать только что открытое меню
      if (e.button !== 0) return;
      if (timelineScaleMenuRef.current && e.target instanceof Node && !timelineScaleMenuRef.current.contains(e.target)) {
        setTimelineScaleMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTimelineScaleMenu(null);
    };
    // откладываем подписку, чтобы тот же ПКМ не закрыл меню до отрисовки
    const timer = window.setTimeout(() => {
      document.addEventListener("mousedown", onDoc);
      document.addEventListener("keydown", onKey);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [timelineScaleMenu]);

  useEffect(() => {
    if (!axisSortMenu) return;
    const onDoc = (e: MouseEvent) => {
      if (e.button !== 0) return;
      if (axisSortMenuRef.current && e.target instanceof Node && !axisSortMenuRef.current.contains(e.target)) {
        setAxisSortMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAxisSortMenu(null);
    };
    const timer = window.setTimeout(() => {
      document.addEventListener("mousedown", onDoc);
      document.addEventListener("keydown", onKey);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [axisSortMenu]);

  const startGanttLabelResize = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = ganttLabelWidth;
    const maxByViewport = Math.max(
      MAX_GANTT_LABEL_WIDTH,
      Math.floor((typeof window !== "undefined" ? window.innerWidth : MAX_GANTT_LABEL_WIDTH) * 0.55)
    );
    const onMove = (ev: PointerEvent) => {
      setGanttLabelWidth(clamp(startWidth + ev.clientX - startX, MIN_GANTT_LABEL_WIDTH, maxByViewport));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
  }, [ganttLabelWidth]);

  useEffect(() => {
    const update = () => setCurrentMinute(dayjs().utcOffset(timelineTimeMode === "UTC" ? 0 : MSK_OFFSET_MINUTES).second(0).millisecond(0));
    update();
    const timer = window.setInterval(update, 60_000);
    return () => window.clearInterval(timer);
  }, [timelineTimeMode]);

  useEffect(() => {
    // при изменении диапазона/ширины синхронизируем заголовок с текущим scrollLeft тела
    const h = headerViewportRef.current;
    const b = bodyScrollRef.current;
    const g = histogramViewportRef.current;
    const s = bottomScrollRef.current;
    if (!h || !b) return;
    h.scrollLeft = b.scrollLeft;
    if (g) g.scrollLeft = b.scrollLeft;
    if (s) s.scrollLeft = b.scrollLeft;
  }, [days, canvasWidth]);

  // Блокировка обратной связи + coalesce через rAF — иначе связка body/header/bottom дёргается.
  const scrollSyncLockRef = useRef(false);
  const scrollRafRef = useRef<number | null>(null);
  const pendingScrollRef = useRef<{ left: number; source: "body" | "bottom" } | null>(null);

  const applyGanttScrollLeft = useCallback((scrollLeft: number, source?: "body" | "bottom") => {
    const h = headerViewportRef.current;
    const b = bodyScrollRef.current;
    const g = histogramViewportRef.current;
    const s = bottomScrollRef.current;

    scrollSyncLockRef.current = true;
    if (h && h.scrollLeft !== scrollLeft) h.scrollLeft = scrollLeft;
    if (b && source !== "body" && b.scrollLeft !== scrollLeft) b.scrollLeft = scrollLeft;
    if (g && g.scrollLeft !== scrollLeft) g.scrollLeft = scrollLeft;
    if (s && source !== "bottom" && s.scrollLeft !== scrollLeft) s.scrollLeft = scrollLeft;
    if (ganttHoverClientXRef.current != null && ganttHoverClientYRef.current != null) {
      publishGanttHoverRef.current(ganttHoverClientXRef.current, ganttHoverClientYRef.current);
    }
    requestAnimationFrame(() => {
      scrollSyncLockRef.current = false;
    });
    scheduleGanttVirtRef.current();
  }, []);

  const flushGanttVirt = useCallback((fromScratch = false) => {
    virtMeasureRafRef.current = null;
    const input = virtInputRef.current;
    if (!input.enabled) return;
    const body = bodyScrollRef.current;
    const displayed = ganttVirtRef.current;
    if (fromScratch) ganttVirtRef.current = EMPTY_GANTT_VIRT;
    const y = measureGanttVisibleY({
      main: ganttPageMainRef.current,
      body,
      headerH: ganttHeaderRowRef.current?.getBoundingClientRect().height ?? 0,
      footerH: ganttStickyFooterRef.current?.getBoundingClientRect().height ?? 0
    });
    const next = nextGanttVirtState(ganttVirtRef.current, {
      scrollLeft: body?.scrollLeft ?? 0,
      viewportW: body?.clientWidth ?? 0,
      firstVisibleY: y.firstVisibleY,
      viewportH: y.viewportH,
      canvasWidth: input.canvasWidth,
      rowCount: input.rowCount,
      rowHeight: input.rowHeight,
      rowOffsets: input.rowOffsets
    });
    if (sameGanttVirtState(next, displayed)) {
      ganttVirtRef.current = displayed;
      return;
    }
    ganttVirtRef.current = next;
    setGanttVirt(next);
  }, []);

  const scheduleGanttVirt = useCallback(() => {
    if (virtMeasureRafRef.current != null) return;
    virtMeasureRafRef.current = requestAnimationFrame(() => flushGanttVirt());
  }, [flushGanttVirt]);
  scheduleGanttVirtRef.current = scheduleGanttVirt;

  const syncGanttScrollLeft = useCallback(
    (scrollLeft: number, source?: "body" | "bottom") => {
      // DnD auto-scroll и явные сбросы — сразу; пользовательский скролл — через rAF.
      if (!source) {
        applyGanttScrollLeft(scrollLeft);
        return;
      }
      pendingScrollRef.current = { left: scrollLeft, source };
      if (scrollRafRef.current != null) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const pending = pendingScrollRef.current;
        pendingScrollRef.current = null;
        if (!pending) return;
        applyGanttScrollLeft(pending.left, pending.source);
      });
    },
    [applyGanttScrollLeft]
  );

  useEffect(() => {
    return () => {
      if (scrollRafRef.current != null) cancelAnimationFrame(scrollRafRef.current);
      if (virtMeasureRafRef.current != null) cancelAnimationFrame(virtMeasureRafRef.current);
    };
  }, []);

  useEffect(() => {
    if (panelView !== "DIAGRAM") return;
    const body = bodyScrollRef.current;
    const main = ganttPageMainRef.current;
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => scheduleGanttVirt()) : null;
    if (body) ro?.observe(body);
    if (main) ro?.observe(main);
    window.addEventListener("resize", scheduleGanttVirt);
    scheduleGanttVirt();
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", scheduleGanttVirt);
    };
  }, [panelView, scheduleGanttVirt, fitLayoutEpoch]);

  // Только при переключении «по ширине»: remount слоёв скролла + принудительный пересчёт overflow.
  const prevFitWidthRef = useRef(fitWidth);
  useEffect(() => {
    if (prevFitWidthRef.current === fitWidth) return;
    prevFitWidthRef.current = fitWidth;
    setFitLayoutEpoch((n) => n + 1);
    const bumpOverflow = (el: HTMLElement | null) => {
      if (!el) return;
      const prev = el.style.overflowX;
      el.style.overflowX = "hidden";
      void el.offsetWidth;
      el.style.overflowX = prev || "";
      void el.scrollWidth;
    };
    const raf = window.requestAnimationFrame(() => {
      bumpOverflow(bodyScrollRef.current);
      bumpOverflow(bottomScrollRef.current);
      bumpOverflow(headerViewportRef.current);
      bumpOverflow(histogramViewportRef.current);
      applyGanttScrollLeft(0);
      requestAnimationFrame(() => {
        bumpOverflow(bodyScrollRef.current);
        bumpOverflow(bottomScrollRef.current);
        applyGanttScrollLeft(0);
      });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [fitWidth, applyGanttScrollLeft]);

  const onBodyScroll = () => {
    if (scrollSyncLockRef.current) return;
    const b = bodyScrollRef.current;
    if (!b) return;
    syncGanttScrollLeft(b.scrollLeft, "body");
  };

  const onBottomScroll = () => {
    if (scrollSyncLockRef.current) return;
    const s = bottomScrollRef.current;
    if (!s) return;
    syncGanttScrollLeft(s.scrollLeft, "bottom");
  };

  // Pan без setState (ререндер mid-drag ломал capture/клики).
  // Ghost-click после pan глушим одноразовым listener'ом с авто-снятием.
  const spacePanRef = useRef(false);
  const panSessionRef = useRef<null | {
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  }>(null);
  const panWinCleanupRef = useRef<null | (() => void)>(null);
  const panGhostCleanupRef = useRef<null | (() => void)>(null);

  const setGanttPanClass = useCallback((kind: "ready" | "panning", on: boolean) => {
    const el = bodyScrollRef.current;
    if (!el) return;
    el.classList.toggle(kind === "ready" ? "ganttPanReady" : "ganttPanning", on);
  }, []);

  const clearGanttPanDom = useCallback(() => {
    document.body.style.removeProperty("user-select");
    document.body.style.removeProperty("-webkit-user-select");
    document.body.style.removeProperty("cursor");
    setGanttPanClass("panning", false);
  }, [setGanttPanClass]);

  const swallowGhostClickOnce = useCallback(() => {
    panGhostCleanupRef.current?.();
    let done = false;
    const handler = (e: Event) => {
      if (done) return;
      done = true;
      e.preventDefault();
      e.stopPropagation();
      (e as MouseEvent).stopImmediatePropagation?.();
      cleanup();
    };
    const cleanup = () => {
      document.removeEventListener("click", handler, true);
      document.removeEventListener("auxclick", handler, true);
      window.clearTimeout(timer);
      if (panGhostCleanupRef.current === cleanup) panGhostCleanupRef.current = null;
    };
    document.addEventListener("click", handler, true);
    document.addEventListener("auxclick", handler, true);
    // Ghost-click приходит сразу после pointerup; дольше не держим — иначе «залипание».
    const timer = window.setTimeout(cleanup, 80);
    panGhostCleanupRef.current = cleanup;
  }, []);

  const endGanttPanSession = useCallback(() => {
    const session = panSessionRef.current;
    if (!session) return;
    const didMove = session.moved;
    panSessionRef.current = null;
    panWinCleanupRef.current?.();
    panWinCleanupRef.current = null;
    clearGanttPanDom();
    if (didMove) swallowGhostClickOnce();
  }, [clearGanttPanDom, swallowGhostClickOnce]);

  useEffect(() => {
    const isTypingTarget = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      return Boolean(el.isContentEditable);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" && e.key !== " ") return;
      if (e.repeat) return;
      if (isTypingTarget(e.target)) return;
      spacePanRef.current = true;
      setGanttPanClass("ready", true);
      e.preventDefault();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space" && e.key !== " ") return;
      spacePanRef.current = false;
      setGanttPanClass("ready", false);
    };
    const clearSpace = () => {
      spacePanRef.current = false;
      setGanttPanClass("ready", false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", clearSpace);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", clearSpace);
      panWinCleanupRef.current?.();
      panGhostCleanupRef.current?.();
      clearGanttPanDom();
    };
  }, [setGanttPanClass, clearGanttPanDom]);

  useEffect(() => {
    const onSelectStart = (e: Event) => {
      if (panSessionRef.current) e.preventDefault();
    };
    document.addEventListener("selectstart", onSelectStart, true);
    return () => document.removeEventListener("selectstart", onSelectStart, true);
  }, []);

  const onGanttPanPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (panelView !== "DIAGRAM") return;
      if (ptrDragRef.current?.started) return;
      if (panSessionRef.current) return;

      const isMMB = e.button === 1;
      const isLMB = e.button === 0;
      if (!isMMB && !isLMB) return;

      const target = e.target as HTMLElement | null;
      if (target?.closest?.("button, a, input, textarea, select, label, .ganttAxisResizeHandle")) return;

      const onBar = Boolean(target?.closest?.(".bar, .factBar, [data-dnd-bar='1']"));
      const spaceHeld = spacePanRef.current;
      if (isLMB && onBar && !spaceHeld) return;

      const immediate = isMMB || spaceHeld;
      if (immediate) {
        e.preventDefault();
        e.stopPropagation();
      }

      document.body.style.userSelect = "none";
      document.body.style.setProperty("-webkit-user-select", "none");

      panSessionRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        moved: immediate
      };

      if (immediate) {
        setGanttPanClass("panning", true);
        document.body.style.cursor = "grabbing";
      }

      const onMove = (ev: PointerEvent) => {
        const s = panSessionRef.current;
        if (!s || s.pointerId !== ev.pointerId) return;
        const dx = ev.clientX - s.lastX;
        const dy = ev.clientY - s.lastY;
        if (!s.moved) {
          if (Math.hypot(ev.clientX - s.startX, ev.clientY - s.startY) < 4) return;
          s.moved = true;
          setGanttPanClass("panning", true);
          document.body.style.cursor = "grabbing";
        }
        s.lastX = ev.clientX;
        s.lastY = ev.clientY;

        const body = bodyScrollRef.current;
        if (body && dx !== 0) {
          const max = Math.max(0, body.scrollWidth - body.clientWidth);
          const next = Math.max(0, Math.min(max, body.scrollLeft - dx));
          if (next !== body.scrollLeft) {
            body.scrollLeft = next;
            syncGanttScrollLeft(next, "body");
          }
        }
        if (dy !== 0) {
          const main = ganttPageMainRef.current;
          if (main) main.scrollTop -= dy;
          else window.scrollBy(0, -dy);
          scheduleGanttVirt();
        }
        ev.preventDefault();
      };

      const onUp = (ev: PointerEvent) => {
        const s = panSessionRef.current;
        if (!s || s.pointerId !== ev.pointerId) return;
        endGanttPanSession();
      };

      panWinCleanupRef.current?.();
      window.addEventListener("pointermove", onMove, { passive: false });
      window.addEventListener("pointerup", onUp, true);
      window.addEventListener("pointercancel", onUp, true);
      panWinCleanupRef.current = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp, true);
        window.removeEventListener("pointercancel", onUp, true);
      };
    },
    [panelView, syncGanttScrollLeft, scheduleGanttVirt, setGanttPanClass, endGanttPanSession]
  );

  // редактор
  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState<EditorDraft | null>(null);
  const [remoteHint, setRemoteHint] = useState(false);
  const [original, setOriginal] = useState<EditorDraft | null>(null);
  const [parkedSessions, setParkedSessions] = useState<ParkedEditorSession[]>([]);
  const [activeSessionKey, setActiveSessionKey] = useState<string | null>(null);
  const [laborRestoreDraft, setLaborRestoreDraft] = useState<LaborDraftMap | null>(null);
  const [sessionSaveError, setSessionSaveError] = useState<string | null>(null);
  const parkedSessionsRef = useRef(parkedSessions);
  parkedSessionsRef.current = parkedSessions;
  const editorOpenRef = useRef(editorOpen);
  editorOpenRef.current = editorOpen;
  const activeSessionKeyRef = useRef(activeSessionKey);
  activeSessionKeyRef.current = activeSessionKey;
  const editorNonceRef = useRef(0);
  const restoringEditorRef = useRef(false);
  const parkActiveEditorRef = useRef<() => boolean>(() => false);
  const restoreParkedEditorRef = useRef<(key: string) => boolean>(() => false);
  const closeActiveEditorRef = useRef<() => void>(() => {});
  const originalRef = useRef<EditorDraft | null>(null);
  // режим копирования: когда включён, клик по событию открывает редактор с предзаполненной
  // копией, а сохранение создаёт НОВОЕ событие (draft.id остаётся пустым)
  const [copySelectMode, setCopySelectMode] = useState(false);

  const [copyFromTitle, setCopyFromTitle] = useState<string | null>(null);
  const [shareHint, setShareHint] = useState<string | null>(null);

  const shareCurrentEvent = async () => {
    if (!draft?.id) return;
    const url = buildEventShareUrl({
      eventId: draft.id,
      sandboxId: activeSandboxId
    });
    const ok = await copyTextToClipboard(url);
    setShareHint(ok ? "Ссылка скопирована" : "Не удалось скопировать ссылку");
    window.setTimeout(() => setShareHint(null), 2200);
  };

  // ESC — отмена режима выбора копирования
  useEffect(() => {
    if (!copySelectMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCopySelectMode(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [copySelectMode]);

  const selectedAircraft = useMemo(() => {
    const id = draft?.aircraftId ?? "";
    if (!id) return null;
    return (aircraftQ.data ?? []).find((a) => a.id === id) ?? null;
  }, [draft?.aircraftId, aircraftQ.data]);
  const virtDraft = draft?.aircraftId === VIRTUAL_AIRCRAFT_OPTION_ID;
  const occupancyDraft = (eventTypesQ.data ?? []).some((type) => type.id === draft?.eventTypeId && type.kind === "OCCUPANCY");
  const draftEventType = (eventTypesQ.data ?? []).find((type) => type.id === draft?.eventTypeId);
  const aircraftSelectOptions = useMemo(() => {
    const virt = { id: VIRTUAL_AIRCRAFT_OPTION_ID, label: `${VIRTUAL_AIRCRAFT_LABEL} — борт ещё не назначен` };
    const selectedId = draft?.aircraftId ?? "";
    const opts = (aircraftQ.data ?? []).map((a) => ({ id: a.id, label: a.tailNumber }));
    if (!selectedId || selectedId === VIRTUAL_AIRCRAFT_OPTION_ID) return [virt, ...opts];
    const selected = opts.filter((o) => o.id === selectedId);
    const rest = opts.filter((o) => o.id !== selectedId);
    return [...selected, virt, ...rest];
  }, [aircraftQ.data, draft?.aircraftId]);
  /** В статусе «Завершено» нельзя менять даты, тип планирования/события, ангар и буксировки. */
  const scheduleLockedByDone = draft?.status === "DONE";
  const selectedDraftEvent = useMemo(() => {
    if (!draft?.id) return null;
    return events.find((ev) => ev.id === draft.id) ?? null;
  }, [draft?.id, events]);
  const draftIsCCheck = isCCheckType(draftEventType ?? selectedDraftEvent?.eventType);

  const editorSummary = useMemo(() => {
    if (!draft) return "";
    const typeName =
      (eventTypesQ.data ?? []).find((t) => t.id === draft.eventTypeId)?.name ??
      selectedDraftEvent?.eventType?.name ??
      "Тип не указан";
    const aircraftLabel =
      draft.aircraftId === VIRTUAL_AIRCRAFT_OPTION_ID
        ? VIRTUAL_AIRCRAFT_LABEL
        : selectedAircraft?.tailNumber ??
          selectedDraftEvent?.aircraft?.tailNumber ??
          (selectedDraftEvent?.virtualAircraft ? virtualAircraftDisplayLabel() : null) ??
          "Борт не указан";
    const title = draft.title?.trim() || "Без названия";
    const fmt = (v: string) => {
      if (!v) return "—";
      const d = dayjs(v);
      return d.isValid() ? d.format("DD.MM.YYYY HH:mm") : v;
    };
    return `${typeName} · ${aircraftLabel} · ${title} · ${fmt(draft.startAtLocal)} – ${fmt(draft.endAtLocal)}`;
  }, [draft, eventTypesQ.data, selectedAircraft, selectedDraftEvent]);

  const selectedVirtualAircraft = selectedDraftEvent?.virtualAircraft ?? null;
  const virtualNeedsRealAircraft = virtDraft;
  const aircraftFieldEditable =
    draft?.status != null &&
    (AIRCRAFT_EDITABLE_STATUSES.has(draft.status) || virtualNeedsRealAircraft);
  const selectedVirtualTypeId = virtDraft ? draft?.virtualTypeId ?? "" : selectedVirtualAircraft?.aircraftTypeId ?? "";
  const selectedAircraftTypeId = virtDraft ? selectedVirtualTypeId : (selectedAircraft?.typeId ?? "");
  const aircraftFieldLabel =
    selectedAircraft?.tailNumber ??
    (virtualNeedsRealAircraft ? VIRTUAL_AIRCRAFT_LABEL : "—");

  // подтверждение изменения
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const pendingEditorSectionRef = useRef<EditorSection | null>(null);
  const cardSectionsUserRef = useRef<string | null>(null);
  const [openSections, setOpenSections] = useState<EditorSection[]>(() => readCardSections(typeof me?.id === "string" ? me.id : undefined));
  useEffect(() => {
    const userId = typeof me?.id === "string" ? me.id : "";
    if (!userId || cardSectionsUserRef.current === userId) return;
    cardSectionsUserRef.current = userId;
    setOpenSections(readCardSections(userId));
  }, [me?.id]);
  const rememberSections = (next: EditorSection[]) => {
    writeCardSections(typeof me?.id === "string" ? me.id : undefined, next);
    return next;
  };
  const toggleSection = (id: EditorSection) => {
    setOpenSections((prev) => rememberSections(prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };
  const revealSection = (id: EditorSection) => {
    setOpenSections((prev) => (prev.includes(id) ? prev : rememberSections([...prev, id])));
    window.setTimeout(() => {
      document.getElementById(`ev-section-${id}`)?.scrollIntoView({ block: "nearest" });
    }, 0);
  };
  const takeEditorSection = () => {
    const extra = pendingEditorSectionRef.current;
    pendingEditorSectionRef.current = null;
    if (!extra) return;
    revealSection(extra);
  };
  const [pendingSave, setPendingSave] = useState<"event" | "dndMove" | "bulkStatus" | null>(null);
  const [changeReason, setChangeReason] = useState("");
  const [changeReasonIds, setChangeReasonIds] = useState<string[]>([]);
  const [reasonFixAuditId, setReasonFixAuditId] = useState<string | null>(null);
  const [reasonFixIds, setReasonFixIds] = useState<string[]>([]);
  const [reasonFixComment, setReasonFixComment] = useState("");
  const changeReasonRef = useRef(changeReason);
  changeReasonRef.current = changeReason;
  const changeReasonsQ = useChangeReasons();
  const activeChangeReasonCount = (changeReasonsQ.data ?? []).filter((row) => row.isActive).length;
  const laborRef = useRef<LaborMetricsHandle | null>(null);
  const [laborDirty, setLaborDirty] = useState(false);
  const [laborPinnedId, setLaborPinnedId] = useState<string | null>(null);
  const [towRows, setTowRows] = useState<TowDraftRow[]>([]);
  const [towBaseline, setTowBaseline] = useState<TowDraftRow[]>([]);
  const towLockRef = useRef<string | null>(null);
  const towRowsRef = useRef(towRows);
  const towBaselineRef = useRef(towBaseline);
  towRowsRef.current = towRows;
  towBaselineRef.current = towBaseline;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  originalRef.current = original;
  const laborDirtyRef = useRef(laborDirty);
  laborDirtyRef.current = laborDirty;
  const laborRestoreDraftRef = useRef(laborRestoreDraft);
  laborRestoreDraftRef.current = laborRestoreDraft;
  const sessionSaveErrorRef = useRef(sessionSaveError);
  sessionSaveErrorRef.current = sessionSaveError;
  const remoteHintRef = useRef(remoteHint);
  remoteHintRef.current = remoteHint;
  const copyFromTitleRef = useRef(copyFromTitle);
  copyFromTitleRef.current = copyFromTitle;
  const changeReasonIdsRef = useRef(changeReasonIds);
  changeReasonIdsRef.current = changeReasonIds;
  const confirmOpenRef = useRef(false);
  confirmOpenRef.current = confirmOpen;
  const editorSummaryRef = useRef("");
  editorSummaryRef.current = editorSummary;
  useEffect(() => {
    const parkedId = parkedSessions.find((session) => session.eventId && session.unsavedCount > 0)?.eventId;
    if (editorOpen) {
      reportPresenceAction(draft?.id ? `event:${draft.id}` : "event:", "gantt");
      return;
    }
    if (parkedId) reportPresenceAction(`event:${parkedId}`, "gantt");
  }, [editorOpen, draft?.id, parkedSessions]);
  useEffect(() => {
    const ids = [
      ...(editorOpen && draft?.id ? [draft.id] : []),
      ...parkedEventIds(parkedSessions)
    ];
    setLiveOpenEventIds(ids);
    return () => setLiveOpenEventIds([]);
  }, [editorOpen, draft?.id, parkedSessions]);
  useEffect(() => {
    const onLive = (event: Event) => {
      const signal = (event as CustomEvent<LiveSignal>).detail;
      const userId = me?.id as string | undefined;
      if (!signal || !userId) return;
      const viewer = { sandboxId: getActiveSandboxId(), userId };
      const id = draftRef.current?.id;
      if (id && draftTouchedBySignal(signal, id, viewer)) setRemoteHint(true);
      setParkedSessions((current) => {
        let next = current;
        for (const session of current) {
          if (session.eventId && draftTouchedBySignal(signal, session.eventId, viewer)) {
            next = markParkedRemoteHint(next, session.eventId);
          }
        }
        return next;
      });
    };
    window.addEventListener(LIVE_EVENT, onLive);
    return () => window.removeEventListener(LIVE_EVENT, onLive);
  }, [me?.id]);
  const [towStartLocal, setTowStartLocal] = useState(() =>
    dayjs().utcOffset(MSK_OFFSET_MINUTES).minute(0).second(0).millisecond(0).format("YYYY-MM-DDTHH:mm")
  );
  const [towEndLocal, setTowEndLocal] = useState(() =>
    dayjs().utcOffset(MSK_OFFSET_MINUTES).add(30, "minute").minute(0).second(0).millisecond(0).format("YYYY-MM-DDTHH:mm")
  );
  const [towKind, setTowKind] = useState<TowKind>("IN");
  const [towPlacementId, setTowPlacementId] = useState("");
  const [editingTowId, setEditingTowId] = useState<string | null>(null);
  const [edgeTowNotice, setEdgeTowNotice] = useState("");
  const [towFormError, setTowFormError] = useState("");
  const towDirty = useMemo(() => towDraftDirty(towRows, towBaseline), [towRows, towBaseline]);
  const seedTowRows = (rows: TowServerRow[]) => {
    const next = towRowsFromServer(rows);
    setEditingTowId(null);
    setEdgeTowNotice("");
    setTowFormError("");
    setTowBaseline(next);
    setTowRows(next);
  };
  const onLaborDirtyChange = useCallback((dirty: boolean) => setLaborDirty(dirty), []);
  useEffect(() => {
    if (restoringEditorRef.current) {
      restoringEditorRef.current = false;
      return;
    }
    setLaborPinnedId(null);
    setLaborDirty(false);
    setLaborRestoreDraft(null);
  }, [draft?.id]);
  useEffect(() => {
    if (draft?.id && openSections.includes("labor")) setLaborPinnedId(draft.id);
  }, [draft?.id, openSections]);
  /** Сброс ошибок/статуса мутаций карточки при открытии другой / закрытии */
  const [editorFeedbackEpoch, setEditorFeedbackEpoch] = useState(0);
  const bumpEditorFeedbackReset = () => setEditorFeedbackEpoch((n) => n + 1);

  const nextLocalSessionKey = (kind: "new" | "copy") => {
    editorNonceRef.current += 1;
    return localEditorSessionKey(kind, editorNonceRef.current);
  };

  const openEditorForNew = (seed?: {
    startAtLocal?: string;
    endAtLocal?: string;
    hangarId?: string;
    layoutId?: string;
    standId?: string;
    aircraftId?: string;
  }) => {
    if (!canEditEventsEffective) return;
    const parkedNew = findParkedNewSession(parkedSessionsRef.current);
    if (!seed && parkedNew && !editorOpenRef.current) {
      restoreParkedEditorRef.current(parkedNew.key);
      return;
    }
    takeEditorSection();
    towLockRef.current = null;
    seedTowRows([]);
    bumpEditorFeedbackReset();
    const defaultAircraft = seed?.aircraftId || aircraftQ.data?.[0]?.id || "";
    const defaultEventType = eventTypesQ.data?.[0]?.id ?? "";
    const mskNow = dayjs().utcOffset(MSK_OFFSET_MINUTES);
    const defaultStart = seed?.startAtLocal || mskNow.add(1, "day").hour(9).minute(0).second(0).millisecond(0).format("YYYY-MM-DDTHH:mm");
    const defaultEnd = seed?.endAtLocal || mskNow.add(3, "day").hour(18).minute(0).second(0).millisecond(0).format("YYYY-MM-DDTHH:mm");
    const hangarId = seed?.hangarId ?? "";
    const layoutId = seed?.layoutId ?? "";
    const standId = seed?.standId ?? "";
    const d: EditorDraft = {
      title: "ТО",
      level: "OPERATIONAL",
      status: DEFAULT_EVENT_STATUS,
      planningKind: "PLANNED",
      aircraftId: defaultAircraft,
      virtualOperatorId: "",
      virtualTypeId: "",
      eventTypeId: defaultEventType,
      normalizedFormDetail: "",
      startAtLocal: defaultStart,
      endAtLocal: defaultEnd,
      budgetStartAtLocal: defaultStart,
      budgetEndAtLocal: defaultEnd,
      actualStartAtLocal: "",
      actualEndAtLocal: "",
      notes: "",
      comment: "",
      towInfo: "",
      hangarId,
      workshopId: "",
      layoutId,
      standId,
      allowOverlap: false,
      lineBase: "",
      deadlineAtLocal: "",
      multiPlacement: false,
      autoFillGapPlacements: true,
      placements: [
        ensurePlacementClientKey({
          origin: "MANUAL",
          startAtLocal: defaultStart,
          endAtLocal: defaultEnd,
          budgetStartAtLocal: defaultStart,
          budgetEndAtLocal: defaultEnd,
          actualStartAtLocal: "",
          actualEndAtLocal: "",
          hangarId,
          layoutId,
          standId
        })
      ]
    };
    setDraft(d);
    setOriginal(d);
    setChangeReason("");
      setChangeReasonIds([]);
    setCopyFromTitle(null);
    setEditorOpen(true);
    setRemoteHint(false);
    setSessionSaveError(null);
    setLaborRestoreDraft(null);
    setActiveSessionKey(nextLocalSessionKey("new"));
  };

  const openEditorForExisting = (ev: EventRow, opts?: { reload?: boolean }) => {
    if (!opts?.reload && editorOpenRef.current && draftRef.current?.id === ev.id) {
      takeEditorSection();
      return;
    }
    if (!opts?.reload) {
      const parked = findParkedByEventId(parkedSessionsRef.current, ev.id);
      if (parked) {
        restoreParkedEditorRef.current(parked.key);
        return;
      }
    }
    takeEditorSection();
    towLockRef.current = null;
    seedTowRows(ev.towSegments ?? []);
    bumpEditorFeedbackReset();
    const startAtLocal = toInputLocal(ev.startAt);
    const endAtLocal = toInputLocal(ev.endAt);
    const placements = placementDraftFromEvent(ev);
    const cardHangar = eventCardHangarFields(ev);
    const d: EditorDraft = {
      id: ev.id,
      title: ev.title,
      level: ev.level,
      status: (ev.status as any) ?? DEFAULT_EVENT_STATUS,
      planningKind: eventPlanningKind(ev),
      ...aircraftDraftFromEvent(ev),
      eventTypeId: (ev.eventType as any)?.id ?? (ev as any)?.eventTypeId ?? "",
      normalizedFormDetail: ev.normalizedFormDetail ?? "",
      startAtLocal,
      endAtLocal,
      budgetStartAtLocal: toInputLocal(ev.budgetStartAt),
      budgetEndAtLocal: toInputLocal(ev.budgetEndAt),
      actualStartAtLocal: toInputLocal(ev.actualStartAt),
      actualEndAtLocal: toInputLocal(ev.actualEndAt),
      notes: ev.notes ?? "",
      comment: ev.comment ?? "",
      towInfo: ev.towRegistryPosition ?? "",
      hangarId: cardHangar.hangarId,
      workshopId: (ev.workshop as any)?.id ?? (ev as any).workshopId ?? "",
      layoutId: cardHangar.layoutId,
      standId: cardHangar.standId,
      allowOverlap: eventAllowsOverlap(ev, events),
      lineBase:
        eventLineBase(ev) ||
        lineBaseAfterWorkshopChange(
          String((ev.workshop as any)?.id ?? (ev as any).workshopId ?? ""),
          workshopsQ.data ?? [],
          ""
        ),
      deadlineAtLocal: toInputMskDate(ev.deadlineAt),
      multiPlacement: placements.length > 1,
      autoFillGapPlacements: true,
      placements,
      baseUpdatedAt: ev.updatedAt
    };
    setDraft(d);
    setOriginal(d);
    setChangeReason("");
      setChangeReasonIds([]);
    setCopyFromTitle(null);
    setEditorOpen(true);
    setRemoteHint(false);
    setSessionSaveError(null);
    setLaborRestoreDraft(null);
    setActiveSessionKey(eventEditorSessionKey(ev.id));
  };

  // Открыть редактор в режиме копирования выбранного события:
  // все данные переносятся, id НЕ копируется (draft.id = undefined),
  // статус сбрасывается в PLANNED, к названию добавляется « (копия)»
  const openEditorForCopy = (ev: EventRow) => {
    takeEditorSection();
    towLockRef.current = null;
    seedTowRows(ev.towSegments ?? []);
    bumpEditorFeedbackReset();
    const startAtLocal = toInputLocal(ev.startAt);
    const endAtLocal = toInputLocal(ev.endAt);
    const placements = placementDraftFromEvent(ev).map((p) =>
      ensurePlacementClientKey({ ...p, id: undefined, actualStartAtLocal: "", actualEndAtLocal: "" })
    );
    const cardHangar = eventCardHangarFields(ev);
    const d: EditorDraft = {
      title: `${ev.title} (копия)`,
      level: ev.level,
      status: DEFAULT_EVENT_STATUS,
      planningKind: eventPlanningKind(ev),
      ...aircraftDraftFromEvent(ev),
      eventTypeId: (ev.eventType as any)?.id ?? (ev as any)?.eventTypeId ?? "",
      normalizedFormDetail: ev.normalizedFormDetail ?? "",
      startAtLocal,
      endAtLocal,
      budgetStartAtLocal: toInputLocal(ev.budgetStartAt),
      budgetEndAtLocal: toInputLocal(ev.budgetEndAt),
      actualStartAtLocal: "",
      actualEndAtLocal: "",
      notes: ev.notes ?? "",
      comment: ev.comment ?? "",
      towInfo: ev.towRegistryPosition ?? "",
      hangarId: cardHangar.hangarId,
      workshopId: (ev.workshop as any)?.id ?? (ev as any).workshopId ?? "",
      layoutId: cardHangar.layoutId,
      standId: cardHangar.standId,
      allowOverlap: false,
      lineBase:
        eventLineBase(ev) ||
        lineBaseAfterWorkshopChange(
          String((ev.workshop as any)?.id ?? (ev as any).workshopId ?? ""),
          workshopsQ.data ?? [],
          ""
        ),
      deadlineAtLocal: toInputMskDate(ev.deadlineAt),
      multiPlacement: placements.length > 1,
      autoFillGapPlacements: true,
      placements
    };
    setDraft(d);
    setOriginal(d);
    setChangeReason("");
      setChangeReasonIds([]);
    setCopyFromTitle(ev.title);
    setCopySelectMode(false);
    setRemoteHint(false);
    setEditorOpen(true);
    setSessionSaveError(null);
    setLaborRestoreDraft(null);
    setActiveSessionKey(nextLocalSessionKey("copy"));
  };

  // Унифицированный выбор события: в обычном режиме — редактирование,
  // в режиме копирования — открытие мастера копии.
  const pickEvent = (ev: EventRow) => {
    const fullEvent = events.find((candidate) => candidate.id === ev.id) ?? ev;
    if (copySelectMode) openEditorForCopy(fullEvent);
    else openEditorForExisting(fullEvent);
  };

  const openEventOnSection = (ev: EventRow, section: EditorSection) => {
    if (editorOpen && draft?.id === ev.id) {
      revealSection(section);
      return;
    }
    pendingEditorSectionRef.current = section;
    pickEvent(ev);
  };

  // Открытие карточки из уведомления / shared-ссылки — без смены периода на Гантте
  const [pendingOpenEventId, setPendingOpenEventId] = useState<string | null>(null);

  useEffect(() => {
    const consumeStorage = () => {
      try {
        const eventId = sessionStorage.getItem("hangarPlanning:openEventId");
        if (!eventId) return false;
        // Не чистим storage здесь: в Strict Mode эффект монтируется дважды,
        // и ранняя очистка теряет запрос на открытие карточки.
        setPendingOpenEventId(eventId);
        return true;
      } catch {
        return false;
      }
    };

    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ eventId?: string }>).detail;
      if (!detail?.eventId) return;
      setPendingOpenEventId(detail.eventId);
    };

    consumeStorage();
    window.addEventListener("hangarPlanning:openEventFromNotification", onOpen);
    return () => window.removeEventListener("hangarPlanning:openEventFromNotification", onOpen);
  }, []);

  // После смены контура/песочницы снова пробуем открыть событие из sessionStorage
  useEffect(() => {
    try {
      const eventId = sessionStorage.getItem("hangarPlanning:openEventId");
      if (!eventId) return;
      setPendingOpenEventId(eventId);
    } catch {
      // ignore
    }
  }, [activeSandboxId]);

  useEffect(() => {
    if (!pendingOpenEventId) return;
    let cancelled = false;
    (async () => {
      try {
        const ev = await apiGet<EventRow>(`/api/events/${encodeURIComponent(pendingOpenEventId)}`);
        if (cancelled || !ev?.id) return;
        try {
          sessionStorage.removeItem("hangarPlanning:openEventId");
          sessionStorage.removeItem("hangarPlanning:openEventStartAt");
          sessionStorage.removeItem("hangarPlanning:openEventEndAt");
          sessionStorage.removeItem("hangarPlanning:openEventSandboxId");
        } catch {
          // ignore
        }
        setPendingOpenEventId(null);
        openEditorForExisting(ev);
      } catch {
        if (!cancelled) {
          try {
            sessionStorage.removeItem("hangarPlanning:openEventId");
            sessionStorage.removeItem("hangarPlanning:openEventStartAt");
            sessionStorage.removeItem("hangarPlanning:openEventEndAt");
            sessionStorage.removeItem("hangarPlanning:openEventSandboxId");
          } catch {
            // ignore
          }
          setPendingOpenEventId(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pendingOpenEventId, activeSandboxId]);

  const layoutsForEditorQ = useQuery({
    queryKey: ["ref", "layouts", "editor", draft?.hangarId ?? "", selectedAircraftTypeId],
    queryFn: () =>
      apiGet<Layout[]>(
        `/api/ref/layouts?hangarId=${encodeURIComponent(draft!.hangarId)}&activeOnly=1${
          selectedAircraftTypeId ? `&aircraftTypeId=${encodeURIComponent(selectedAircraftTypeId)}` : ""
        }`
      ),
    enabled: !!draft?.hangarId
  });

  const allLayoutsQ = useQuery({
    queryKey: ["ref", "layouts", "all", selectedAircraftTypeId],
    queryFn: () =>
      apiGet<Layout[]>(
        `/api/ref/layouts?activeOnly=1${selectedAircraftTypeId ? `&aircraftTypeId=${encodeURIComponent(selectedAircraftTypeId)}` : ""}`
      )
  });

  const standsForEditorQ = useQuery({
    queryKey: ["ref", "stands", "editor", draft?.layoutId ?? "", selectedAircraftTypeId],
    queryFn: () =>
      apiGet<Stand[]>(
        `/api/ref/stands?layoutId=${encodeURIComponent(draft!.layoutId)}&activeOnly=1${
          selectedAircraftTypeId ? `&aircraftTypeId=${encodeURIComponent(selectedAircraftTypeId)}` : ""
        }`
      ),
    enabled: !!draft?.layoutId
  });

  const allStandsQ = useQuery({
    queryKey: ["ref", "stands", "all", selectedAircraftTypeId],
    queryFn: () =>
      apiGet<Stand[]>(
        `/api/ref/stands?activeOnly=1${selectedAircraftTypeId ? `&aircraftTypeId=${encodeURIComponent(selectedAircraftTypeId)}` : ""}`
      )
  });

  // Полные справочники без фильтра по типу ВС — чтобы diff в «Подтверждении» резолвил и старые layout/stand.
  const historyLayoutsQ = useQuery({
    queryKey: ["ref", "layouts", "history-labels"],
    queryFn: () => apiGet<Layout[]>("/api/ref/layouts"),
    staleTime: 60_000
  });
  const historyStandsQ = useQuery({
    queryKey: ["ref", "stands", "history-labels"],
    queryFn: () => apiGet<Stand[]>("/api/ref/stands"),
    staleTime: 60_000
  });

  const historyRefMaps = useMemo<HistoryRefMaps>(() => {
    const hangars = new Map((hangarsQ.data ?? []).map((h) => [h.id, h.name] as const));
    const layouts = new Map<string, string>();
    const addLayout = (l: Layout) => {
      if (layouts.has(l.id)) return;
      const hangarName = hangars.get(l.hangarId);
      layouts.set(l.id, hangarName ? `${hangarName} / ${l.name}` : l.name);
    };
    for (const l of historyLayoutsQ.data ?? []) addLayout(l);
    for (const l of allLayoutsQ.data ?? []) addLayout(l);
    for (const l of layoutsForEditorQ.data ?? []) addLayout(l);

    const stands = new Map<string, string>();
    const addStand = (s: Stand) => {
      if (stands.has(s.id)) return;
      stands.set(s.id, s.code?.trim() ? s.code : s.name);
    };
    for (const s of historyStandsQ.data ?? []) addStand(s);
    for (const s of allStandsQ.data ?? []) addStand(s);
    for (const s of standsForEditorQ.data ?? []) addStand(s);

    return {
      hangars,
      layouts,
      stands,
      aircraft: new Map((aircraftQ.data ?? []).map((a) => [a.id, a.tailNumber] as const)),
      aircraftTypes: new Map(
        (aircraftTypesQ.data ?? []).map((t) => [t.id, t.icaoType ? `${t.icaoType} · ${t.name}` : t.name] as const)
      ),
      operators: new Map((operatorsQ.data ?? []).map((operator) => [operator.id, operator.name] as const)),
      eventTypes: new Map((eventTypesQ.data ?? []).map((t) => [t.id, t.name] as const)),
      workshops: new Map((workshopsQ.data ?? []).map((w) => [w.id, w.name] as const)),
      statuses: new Map(statusCatalog.map((s) => [s.code, s.name] as const))
    };
  }, [
    hangarsQ.data,
    historyLayoutsQ.data,
    allLayoutsQ.data,
    layoutsForEditorQ.data,
    historyStandsQ.data,
    allStandsQ.data,
    standsForEditorQ.data,
    aircraftQ.data,
    aircraftTypesQ.data,
    operatorsQ.data,
    eventTypesQ.data,
    workshopsQ.data,
    statusCatalog
  ]);

  const historyQ = useQuery({
    queryKey: ["event-history", draft?.id ?? ""],
    queryFn: () => apiGet<EventAudit[]>(`/api/events/${draft!.id}/history`),
    enabled: !!draft?.id && editorOpen && openSections.includes("history")
  });

  const historyByDay = useMemo(() => {
    const items = historyQ.data ?? [];
    const groups: Array<{ dayKey: string; label: string; items: EventAudit[] }> = [];
    const buckets = new Map<string, EventAudit[]>();
    const todayKey = dayjs().format("YYYY-MM-DD");
    const yesterdayKey = dayjs().subtract(1, "day").format("YYYY-MM-DD");
    for (const h of items) {
      const dayKey = dayjs(h.createdAt).format("YYYY-MM-DD");
      let bucket = buckets.get(dayKey);
      if (!bucket) {
        bucket = [];
        buckets.set(dayKey, bucket);
        const label =
          dayKey === todayKey ? "Сегодня" : dayKey === yesterdayKey ? "Вчера" : dayjs(dayKey).format("DD.MM.YYYY");
        groups.push({ dayKey, label, items: bucket });
      }
      bucket.push(h);
    }
    return groups;
  }, [historyQ.data]);

  const reasonFixOptional = Boolean(activeSandbox);
  const openReasonFix = (audit: EventAudit) => {
    const rootId = historyCorrectionRootId(audit);
    const current = effectiveChangeReason(historyQ.data ?? [], rootId);
    const activeIds = new Set((changeReasonsQ.data ?? []).filter((row) => row.isActive).map((row) => row.id));
    setReasonFixAuditId(audit.id);
    setReasonFixIds((current?.changeReasonIds ?? []).filter((id) => activeIds.has(id)));
    setReasonFixComment(current?.changeReasonComment ?? "");
  };
  const closeReasonFix = () => {
    setReasonFixAuditId(null);
    setReasonFixIds([]);
    setReasonFixComment("");
  };
  const reasonFixM = useMutation({
    mutationFn: async () => {
      if (!draft?.id || !reasonFixAuditId) throw new Error("Нет записи истории");
      return await apiPost(`/api/events/${draft.id}/history/${reasonFixAuditId}/reason`, {
        ...changeReasonRequest(reasonFixIds, reasonFixComment)
      });
    },
    onSuccess: () => {
      closeReasonFix();
      if (draft?.id) void qc.invalidateQueries({ queryKey: ["event-history", draft.id] });
      void qc.invalidateQueries({ queryKey: ["analytics", "tat-variance"] });
    }
  });

  const cardWarnings = useMemo(() => {
    if (!draft) return [] as EventWarning[];
    const liveTows = towRows.filter((row) => !row.deleted);
    const hasTows = !draft.id
      ? liveTows.length > 0
        ? true
        : null
      : liveTows.length > 0;
    const lines = eventWarningLines({
      workshop: draft.workshopId ? "цех" : null,
      maintenanceType: draft.eventTypeId ? "тип" : null,
      deadlineFilled: Boolean(draft.deadlineAtLocal),
      hasTows,
      status: draft.status,
      actualPeriodFilled: Boolean(draft.actualStartAtLocal && draft.actualEndAtLocal),
      labor: selectedDraftEvent?.laborPresence ?? null,
      statusSortOrder: statusCatalog.find((item) => item.code === draft.status)?.sortOrder,
      inProgressSortOrder: statusCatalog.find((item) => item.code === "IN_PROGRESS")?.sortOrder,
      inHangar: draftPlacedInHangar(draft),
      allowOverlap: Boolean(draft.allowOverlap) || (selectedDraftEvent ? eventHasSlotOverlap(selectedDraftEvent, events) : false),
      slotAfterDeadline: slotStartAfterDeadline(draft.startAtLocal, draft.deadlineAtLocal),
      cCheck: draftIsCCheck,
      occupancy: occupancyDraft
    });
    if (!draft.multiPlacement) return lines;
    const stage = placementWarnings({
      placements: draft.placements,
      eventStartAtLocal: draft.startAtLocal,
      eventEndAtLocal: draft.endAtLocal,
      autoFillGapPlacements: draft.autoFillGapPlacements
    }).map((text, index): EventWarning => ({ id: `stage-${index}`, text, section: "place" }));
    return [...lines, ...stage];
  }, [draft, towRows, towDirty, selectedDraftEvent, statusCatalog, events, occupancyDraft, draftIsCCheck]);

  const editorNav: Array<{ id: EditorSection; label: string; count: number }> = [
    { id: "warnings", label: "Замечания", count: cardWarnings.length },
    { id: "main", label: "Основное", count: 0 },
    { id: "periods", label: "Периоды и TAT", count: 0 },
    { id: "place", label: "Ангар и место", count: 0 },
    { id: "tows", label: "Буксировки", count: 0 },
    { id: "notes", label: "Примечание", count: 0 },
    { id: "labor", label: "Трудоёмкость", count: 0 },
    { id: "history", label: "История", count: draft?.id ? (historyQ.data ?? []).length : 0 }
  ];

  const computeDraftDiff = (a: EditorDraft | null, b: EditorDraft | null) => {
    if (!a || !b) return [];
    const normalizePlacementsForDiff = (items: PlacementDraft[]) =>
      items.map((p) => ({
        origin: p.origin ?? "MANUAL",
        startAtLocal: p.startAtLocal,
        endAtLocal: p.endAtLocal,
        budgetStartAtLocal: p.budgetStartAtLocal,
        budgetEndAtLocal: p.budgetEndAtLocal,
        actualStartAtLocal: p.actualStartAtLocal,
        actualEndAtLocal: p.actualEndAtLocal,
        hangarId: p.hangarId,
        layoutId: p.layoutId,
        standId: p.standId
      }));
    const keys: Array<keyof EditorDraft> = [
      "title",
      "level",
      "status",
      "planningKind",
      "aircraftId",
      "virtualOperatorId",
      "virtualTypeId",
      "eventTypeId",
      "normalizedFormDetail",
      "startAtLocal",
      "endAtLocal",
      "budgetStartAtLocal",
      "budgetEndAtLocal",
      "actualStartAtLocal",
      "actualEndAtLocal",
      "notes",
      "comment",
      "towInfo",
      "hangarId",
      "workshopId",
      "lineBase",
      "deadlineAtLocal",
      "layoutId",
      "standId",
      "allowOverlap",
      "multiPlacement",
      "autoFillGapPlacements"
    ];
    const diffs = keys
      .filter((k) => (a[k] ?? "") !== (b[k] ?? ""))
      .map((k) => ({ field: String(k), from: a[k] ?? "", to: b[k] ?? "" }));
    if (JSON.stringify(normalizePlacementsForDiff(a.placements)) !== JSON.stringify(normalizePlacementsForDiff(b.placements))) {
      const placementSummary = (items: PlacementDraft[]) => {
        const auto = items.filter((placement) => placement.origin === "AUTO_GAP");
        const minutes = auto.reduce(
          (total, placement) =>
            total + Math.max(0, dayjs(placement.endAtLocal).diff(dayjs(placement.startAtLocal), "minute")),
          0
        );
        return `${items.length} этапов · авто без ангара: ${auto.length} (${Number((minutes / 60).toFixed(1))} ч)`;
      };
      diffs.push({ field: "placements", from: placementSummary(a.placements), to: placementSummary(b.placements) });
    }
    return diffs;
  };

  const eventUnsavedCount = computeDraftDiff(original, draft).length;
  const cardUnsavedCount = unsavedEditorCount({
    eventDiffCount: eventUnsavedCount,
    laborDirty,
    towDirty,
    hasEventId: Boolean(draft?.id)
  });
  const canSaveCard = canEditEventsEffective || Boolean(draft?.id && canPlanLabor);

  const requestSaveWithReason = () => {
    const diffs = computeDraftDiff(original, draft);
    if (diffs.length === 0 && !towDirty) {
      if (laborRef.current?.isDirty()) saveEventM.mutate();
      return;
    }
    const virtualStatusError = occupancyDraft
      ? null
      : virtualAircraftStatusError({
          status: draft?.status,
          aircraftId: draft?.aircraftId,
          hasVirtualAircraft: virtDraft || Boolean(selectedVirtualAircraft)
        });
    if (virtualStatusError) {
      saveEventM.mutate();
      return;
    }
    const eventNeedsReason = Boolean(original && draft && eventDraftNeedsChangeReason(original, draft));
    if (activeSandbox || !eventNeedsReason) {
      saveEventM.mutate();
      return;
    }
    setPendingSave("event");
    setConfirmOpen(true);
  };

  const buildTowWritePayload = (kind: "add" | "edit", towId?: string): PendingTowWrite => {
    if (!draft) throw new Error("Нет данных формы");
    const startAt = fromInputMskOptional(towStartLocal);
    const endAt = fromInputMskOptional(towEndLocal);
    if (!startAt || !endAt) throw new Error("Укажите время буксировки");
    if (dayjs(endAt).valueOf() <= dayjs(startAt).valueOf()) throw new Error("Окончание буксировки должно быть позже начала");
    const eventStart = fromInputMskOptional(draft.startAtLocal);
    if (!eventStart || !fromInputMskOptional(draft.endAtLocal)) throw new Error("Заполните даты оперативного периода");
    if (dayjs(startAt).valueOf() < dayjs(eventStart).valueOf()) {
      throw new Error("Начало буксировки не может быть раньше начала события");
    }
    const stages = manualPlacements(draft.placements);
    if (draft.multiPlacement && stages.length > 0 && !towPlacementId) {
      throw new Error("Выберите этап размещения для буксировки");
    }
    const target = stages.find((p) => (p.id || p.clientKey) === towPlacementId);
    const targetIdx = target ? stages.findIndex((p) => (p.id || p.clientKey) === (target.id || target.clientKey)) : -1;
    const previous = targetIdx > 0 ? stages[targetIdx - 1] : undefined;
    const synthetic: PlacementDraft | undefined = draft.standId
      ? {
          clientKey: "legacy",
          startAtLocal: draft.startAtLocal,
          endAtLocal: draft.endAtLocal,
          budgetStartAtLocal: "",
          budgetEndAtLocal: "",
          actualStartAtLocal: "",
          actualEndAtLocal: "",
          hangarId: draft.hangarId,
          layoutId: draft.layoutId,
          standId: draft.standId
        }
      : undefined;
    const labels = towLabelsForKind(towKind, target ?? synthetic, previous, standsByLayout);
    return {
      kind,
      towId,
      startAt,
      endAt,
      placementId: target ? target.id || target.clientKey : null,
      fromLabel: labels.fromLabel,
      toLabel: labels.toLabel
    };
  };

  const lockTowDraft = () => {
    towLockRef.current = draft?.id ?? "new";
  };

  const applyTowAdd = () => {
    const payload = buildTowWritePayload("add");
    const row: TowDraftRow = {
      key: newTowDraftKey(),
      serverId: null,
      deleted: false,
      startAt: payload.startAt,
      endAt: payload.endAt,
      fromLabel: payload.fromLabel,
      toLabel: payload.toLabel,
      placementId: payload.placementId
    };
    lockTowDraft();
    setTowRows((rows) => [...rows, row]);
    setTowFormError("");
    setEdgeTowNotice("");
  };

  const applyTowEdit = () => {
    if (!editingTowId) throw new Error("Выберите буксировку для изменения");
    const payload = buildTowWritePayload("edit", editingTowId);
    lockTowDraft();
    setTowRows((rows) =>
      rows.map((row) =>
        row.key === editingTowId
          ? {
              ...row,
              startAt: payload.startAt,
              endAt: payload.endAt,
              fromLabel: payload.fromLabel,
              toLabel: payload.toLabel,
              placementId: payload.placementId
            }
          : row
      )
    );
    setEditingTowId(null);
    setTowKind("IN");
    setTowFormError("");
    setEdgeTowNotice("");
  };

  const applyTowDelete = (key: string) => {
    lockTowDraft();
    setTowRows((rows) =>
      rows.flatMap((row) => {
        if (row.key !== key) return [row];
        if (!row.serverId) return [];
        return [{ ...row, deleted: true }];
      })
    );
    if (editingTowId === key) {
      setEditingTowId(null);
      setTowKind("IN");
    }
    setTowFormError("");
  };

  const placementLinksFromEditor = (current: EditorDraft): PlacementLink[] => {
    const links: PlacementLink[] = [];
    const push = (
      key: string,
      origin: "MANUAL" | "AUTO_GAP",
      standId: string,
      hangarId: string,
      startAt: string,
      endAt: string
    ) => {
      const startMs = new Date(startAt).getTime();
      const endMs = new Date(endAt).getTime();
      if (!key || !Number.isFinite(startMs) || !Number.isFinite(endMs)) return;
      links.push({ key, origin, standId, hangarId, startMs, endMs });
    };
    if (!current.multiPlacement) {
      const startAt = fromInputMskOptional(current.startAtLocal);
      const endAt = fromInputMskOptional(current.endAtLocal);
      const row = current.placements[0];
      if (startAt && endAt) {
        push(row?.id || row?.clientKey || "legacy", "MANUAL", current.standId, current.hangarId, startAt, endAt);
        if (row?.clientKey) push(row.clientKey, "MANUAL", current.standId, current.hangarId, startAt, endAt);
        if (row?.id) push(row.id, "MANUAL", current.standId, current.hangarId, startAt, endAt);
      }
      return links;
    }
    for (const placement of normalizePlacementDraftGaps(current.placements, current.autoFillGapPlacements)) {
      const startAt = fromInputMskOptional(placement.startAtLocal);
      const endAt = fromInputMskOptional(placement.endAtLocal);
      if (!startAt || !endAt) continue;
      const origin = placement.origin === "AUTO_GAP" ? "AUTO_GAP" : "MANUAL";
      if (placement.clientKey) push(placement.clientKey, origin, placement.standId, placement.hangarId, startAt, endAt);
      if (placement.id) push(placement.id, origin, placement.standId, placement.hangarId, startAt, endAt);
    }
    return links;
  };

  const savedPlacementLinks = (rows: EventPlacementRow[] | null | undefined): SavedPlacementLink[] | null => {
    if (!rows?.length) return null;
    return rows.map((placement) => ({
      id: placement.id,
      origin: placement.origin ?? "MANUAL",
      standId: placement.standId ?? placement.stand?.id ?? null,
      hangarId: placement.hangarId ?? placement.hangar?.id ?? null,
      startAt: placement.startAt,
      endAt: placement.endAt
    }));
  };

  const persistTowDraft = async (eventId: string, replaced: SavedPlacementLink[] | null) => {
    const current = draftRef.current;
    if (!current) return;
    const reason = changeReasonRef.current.trim();
    const before = placementLinksFromEditor(current);
    const mapPlacement = (placementId: string | null) => resolveTowPlacementId(placementId, before, replaced);
    let rows = towRowsRef.current.map((row) => ({ ...row }));
    let baseline = towBaselineRef.current.map((row) => ({ ...row }));
    if (replaced) {
      const remapRow = (row: TowDraftRow): TowDraftRow => ({ ...row, placementId: mapPlacement(row.placementId) });
      rows = rows.map(remapRow);
      baseline = baseline.map(remapRow);
    }
    const plan = towMutationPlan(rows, baseline);
    const remember = () => {
      towRowsRef.current = rows;
      towBaselineRef.current = baseline;
      setTowRows(rows);
      setTowBaseline(baseline);
    };
    if (plan.deleteIds.length + plan.update.length + plan.create.length === 0) {
      if (replaced) remember();
      return;
    }
    try {
      for (const id of plan.deleteIds) {
        const q = reason ? `?changeReason=${encodeURIComponent(reason)}` : "";
        await apiDelete(`/api/events/${eventId}/tows/${id}${q}`);
        rows = rows.filter((row) => row.serverId !== id);
        baseline = baseline.filter((row) => row.serverId !== id);
        remember();
      }
      for (const row of plan.update) {
        const prev = baseline.find((item) => item.serverId === row.serverId);
        const startChanged = !prev || new Date(prev.startAt).getTime() !== new Date(row.startAt).getTime();
        const placementId = mapPlacement(row.placementId);
        const savedTow = await apiPatch<TowServerRow>(`/api/events/${eventId}/tows/${row.serverId}`, {
          startAt: row.startAt,
          endAt: row.endAt,
          placementId,
          fromLabel: row.fromLabel || null,
          toLabel: row.toLabel || null,
          ...(row.updatedAt ? { baseUpdatedAt: row.updatedAt } : {}),
          ...(reason ? { changeReason: reason } : {}),
          ...(startChanged ? { startChangeReason: reason || "Буксировка" } : {})
        });
        const saved = { ...row, placementId, ...(savedTow.updatedAt ? { updatedAt: savedTow.updatedAt } : {}) };
        rows = rows.map((item) => (item.key === row.key ? saved : item));
        baseline = baseline.map((item) => (item.serverId === row.serverId ? { ...saved, deleted: false } : item));
        remember();
      }
      for (const row of plan.create) {
        const placementId = mapPlacement(row.placementId);
        const created = await apiPost<TowServerRow>(`/api/events/${eventId}/tows`, {
          startAt: row.startAt,
          endAt: row.endAt,
          placementId,
          fromLabel: row.fromLabel || null,
          toLabel: row.toLabel || null,
          ...(reason ? { changeReason: reason } : {})
        });
        const saved = towRowsFromServer([
          {
            id: created.id,
            startAt: String(created.startAt),
            endAt: String(created.endAt),
            fromLabel: created.fromLabel,
            toLabel: created.toLabel,
            placementId: created.placementId
          }
        ])[0];
        if (!saved) continue;
        rows = rows.map((item) => (item.key === row.key ? saved : item));
        baseline = [...baseline.filter((item) => item.serverId !== saved.serverId), saved];
        remember();
      }
      towLockRef.current = eventId;
    } catch (error) {
      remember();
      throw error;
    }
  };

  const saveEventM = useMutation({
    mutationFn: async () => {
      if (!draft) throw new Error("Нет данных формы");
      const persistLabor = async () => {
        if (!laborRef.current?.isDirty()) return;
        await laborRef.current.save();
      };
      if (draft.id && original && computeDraftDiff(original, draft).length === 0) {
        await persistLabor();
        await persistTowDraft(draft.id, null);
        return draft;
      }
      if (
        draft.id &&
        original &&
        !activeSandbox &&
        eventDraftNeedsChangeReason(original, draft) &&
        changeReasonBlocksSave({
          optional: false,
          loading: changeReasonsQ.isPending && !changeReasonsQ.data,
          activeCount: activeChangeReasonCount,
          selectedCount: changeReasonIds.length
        })
      ) {
        throw new Error(CHANGE_REASON_REQUIRED_MESSAGE);
      }
      if (!draft.eventTypeId) throw new Error("Заполните тип события");
      const occupancy = (eventTypesQ.data ?? []).some((type) => type.id === draft.eventTypeId && type.kind === "OCCUPANCY");
      if (occupancy && !draft.hangarId) throw new Error("Для занятости укажите ангар");
      if (!occupancy && draft.aircraftId === VIRTUAL_AIRCRAFT_OPTION_ID) {
        if (!draft.virtualOperatorId || !draft.virtualTypeId) throw new Error("Для борта VIRT укажите оператора и тип ВС");
      } else if (!occupancy && !draft.aircraftId) throw new Error("Заполните борт");
      const virtualStatusError = occupancy
        ? null
        : virtualAircraftStatusError({
            status: draft.status,
            aircraftId: draft.aircraftId,
            hasVirtualAircraft: draft.aircraftId === VIRTUAL_AIRCRAFT_OPTION_ID
          });
      if (virtualStatusError) throw new Error(virtualStatusError);
      const startAt = fromInputMskOptional(draft.startAtLocal);
      const endAt = fromInputMskOptional(draft.endAtLocal);
      if (!startAt || !endAt) throw new Error("Заполните даты оперативного периода");
      if (dayjs(endAt).valueOf() <= dayjs(startAt).valueOf()) throw new Error("Дата окончания должна быть позже начала");
      const budgetStartAt = fromInputLocalOptional(draft.budgetStartAtLocal);
      const budgetEndAt = fromInputLocalOptional(draft.budgetEndAtLocal);
      if ((budgetStartAt && !budgetEndAt) || (!budgetStartAt && budgetEndAt)) throw new Error("Заполните обе даты бюджетного периода");
      if (budgetStartAt && budgetEndAt && dayjs(budgetEndAt).valueOf() <= dayjs(budgetStartAt).valueOf()) {
        throw new Error("Окончание бюджетного периода должно быть позже начала");
      }
      const actualStartAt = fromInputLocalOptional(draft.actualStartAtLocal);
      const actualEndAt = fromInputLocalOptional(draft.actualEndAtLocal);
      if ((actualStartAt && !actualEndAt) || (!actualStartAt && actualEndAt)) throw new Error("Заполните обе даты фактического периода");
      if (actualStartAt && actualEndAt && dayjs(actualEndAt).valueOf() <= dayjs(actualStartAt).valueOf()) {
        throw new Error("Окончание фактического периода должно быть позже начала");
      }
      const normalizedBudgetStartAt = draft.planningKind === "UNPLANNED" ? null : budgetStartAt ?? startAt;
      const normalizedBudgetEndAt = draft.planningKind === "UNPLANNED" ? null : budgetEndAt ?? endAt;
      if (draft.multiPlacement) {
        const issues = placementWarnings({
          placements: draft.placements,
          eventStartAtLocal: draft.startAtLocal,
          eventEndAtLocal: draft.endAtLocal,
          autoFillGapPlacements: draft.autoFillGapPlacements
        });
        if (issues.length) throw new Error(issues[0]);
      }
      const placementsPayload = draft.multiPlacement
        ? placementApiPayload(
            normalizePlacementDraftGaps(
              draft.placements.map((p) =>
                p.origin === "AUTO_GAP"
                  ? {
                      ...p,
                      budgetStartAtLocal: "",
                      budgetEndAtLocal: "",
                      actualStartAtLocal: "",
                      actualEndAtLocal: ""
                    }
                  : draft.planningKind === "UNPLANNED"
                  ? { ...p, budgetStartAtLocal: "", budgetEndAtLocal: "" }
                  : {
                      ...p,
                      budgetStartAtLocal: p.budgetStartAtLocal || p.startAtLocal,
                      budgetEndAtLocal: p.budgetEndAtLocal || p.endAtLocal
                    }
              ),
              draft.autoFillGapPlacements
            )
          )
        : placementApiPayload([
            ensurePlacementClientKey({
              origin: "MANUAL",
              startAtLocal: draft.startAtLocal,
              endAtLocal: draft.endAtLocal,
              budgetStartAtLocal: normalizedBudgetStartAt ? draft.budgetStartAtLocal || draft.startAtLocal : "",
              budgetEndAtLocal: normalizedBudgetEndAt ? draft.budgetEndAtLocal || draft.endAtLocal : "",
              actualStartAtLocal: draft.actualStartAtLocal,
              actualEndAtLocal: draft.actualEndAtLocal,
              hangarId: draft.hangarId,
              layoutId: draft.layoutId,
              standId: draft.standId
            })
          ]);

      const payload = {
        level: draft.level,
        status: draft.status,
        planningKind: draft.planningKind,
        title: draft.title,
        ...(occupancy
          ? draft.aircraftId && draft.aircraftId !== VIRTUAL_AIRCRAFT_OPTION_ID
            ? { aircraftId: draft.aircraftId }
            : draft.id
              ? { aircraftId: null }
              : {}
          : draft.aircraftId === VIRTUAL_AIRCRAFT_OPTION_ID
          ? { virtualAircraft: { operatorId: draft.virtualOperatorId, aircraftTypeId: draft.virtualTypeId, label: VIRTUAL_AIRCRAFT_LABEL } }
          : draft.aircraftId
            ? { aircraftId: draft.aircraftId }
            : {}),
        eventTypeId: draft.eventTypeId,
        normalizedFormDetail: draft.normalizedFormDetail.trim() ? draft.normalizedFormDetail.trim() : null,
        startAt,
        endAt,
        budgetStartAt: normalizedBudgetStartAt,
        budgetEndAt: normalizedBudgetEndAt,
        actualStartAt,
        actualEndAt,
        hangarId: draft.hangarId || null,
        workshopId: draft.workshopId || null,
        lineBase: parseLineBase(draft.lineBase),
        deadlineAt: fromInputMskDate(draft.deadlineAtLocal),
        layoutId: draft.layoutId || null,
        placements: placementsPayload,
        notes: draft.notes?.trim() ? draft.notes : null,
        comment: draft.comment?.trim() ? draft.comment : null,
        towRegistryPosition: draft.towInfo.trim() ? draft.towInfo : null,
        ...(canAllowOverlap ? { allowOverlap: draft.allowOverlap } : {}),
        autoFillGapPlacements: draft.multiPlacement && draft.autoFillGapPlacements,
        ...changeReasonRequest(changeReasonIds, changeReason),
        ...(draft.id && draft.baseUpdatedAt ? { baseUpdatedAt: draft.baseUpdatedAt } : {})
      };

      if (!draft.id) {
        const created = await apiPost<EventRow>("/api/events", payload);
        await persistTowDraft(created.id, savedPlacementLinks(created.placements));
        return created;
      }
      const updated = await apiPatch<EventRow>(`/api/events/${draft.id}`, payload);
      await persistLabor();
      await persistTowDraft(draft.id, savedPlacementLinks(updated.placements));
      return updated;
    },
    onSuccess: (data) => {
      const savedEvent = data && typeof data === "object" && "eventType" in data ? (data as EventRow) : null;
      const savedId = savedEvent?.id ?? draft?.id ?? null;
      const nextDraft =
        draft && savedId
          ? {
              ...draft,
              id: savedId,
              ...(savedEvent?.updatedAt ? { baseUpdatedAt: savedEvent.updatedAt } : {}),
              ...(savedEvent?.placements?.length ? { placements: placementDraftFromEvent(savedEvent) } : {})
            }
          : draft;
      if (nextDraft) setDraft(nextDraft);
      if (nextDraft) setOriginal(nextDraft);
      setConfirmOpen(false);
      setPendingSave(null);
      setChangeReason("");
      setChangeReasonIds([]);
      setCopyFromTitle(null);
      setSessionSaveError(null);
      if (savedId) setActiveSessionKey(eventEditorSessionKey(savedId));
      void qc.invalidateQueries({ queryKey: ["events", from.toISOString(), to.toISOString()] });
      void qc.invalidateQueries({ queryKey: ["analytics", "primary-table"] });
      void qc.invalidateQueries({ queryKey: ["tows-plan"] });
      void qc.invalidateQueries({ queryKey: ["tows-report"] });
      const histId = nextDraft?.id;
      if (histId) {
        void qc.invalidateQueries({ queryKey: ["event-history", histId] });
        void qc.invalidateQueries({ queryKey: ["event-tows", histId] });
      }
    },
    onError: (err) => {
      const coded = err as { message?: string; code?: string };
      if (coded.code === "STALE_WRITE") {
        setRemoteHint(true);
        return;
      }
      const message = String(coded.message ?? "");
      setSessionSaveError(message || "Не удалось сохранить событие");
      if (isChangeReasonError(message)) {
        setPendingSave("event");
        setConfirmOpen(true);
      }
    }
  });

  const deleteEventM = useMutation({
    mutationFn: async () => {
      if (!draft?.id) throw new Error("Нет события");
      return await apiDelete(`/api/events/${draft.id}`);
    },
    onSuccess: () => {
      closeActiveEditorRef.current();
      void qc.invalidateQueries({ queryKey: ["events", from.toISOString(), to.toISOString()] });
      void qc.invalidateQueries({ queryKey: ["space-holds"] });
      void qc.invalidateQueries({ queryKey: ["sandboxes"] });
      void qc.invalidateQueries({ queryKey: ["admin", "sandboxes"] });
    }
  });

  const closeActiveEditor = () => {
    bumpEditorFeedbackReset();
    setEditorOpen(false);
    setDraft(null);
    setOriginal(null);
    setCopyFromTitle(null);
    setShareHint(null);
    setChangeReason("");
    setChangeReasonIds([]);
    setRemoteHint(false);
    setSessionSaveError(null);
    setLaborRestoreDraft(null);
    setActiveSessionKey(null);
    setLaborDirty(false);
    setLaborPinnedId(null);
  };
  closeActiveEditorRef.current = closeActiveEditor;

  const captureActiveSession = (): ParkedEditorSession | null => {
    const currentDraft = draftRef.current;
    const currentOriginal = originalRef.current;
    const key = activeSessionKeyRef.current;
    if (!currentDraft || !currentOriginal || !key || !editorOpenRef.current) return null;
    const laborDraft = laborRef.current?.getDraft() ?? laborRestoreDraftRef.current;
    const laborIsDirty = laborRef.current ? laborRef.current.isDirty() : laborDirtyRef.current;
    const saveError =
      (saveEventM.error ? String((saveEventM.error as { message?: string }).message ?? "") : "") ||
      sessionSaveErrorRef.current;
    return {
      key,
      eventId: currentDraft.id ?? null,
      draft: currentDraft,
      original: currentOriginal,
      towRows: towRowsRef.current,
      towBaseline: towBaselineRef.current,
      changeReason: changeReasonRef.current,
      changeReasonIds: changeReasonIdsRef.current,
      copyFromTitle: copyFromTitleRef.current,
      remoteHint: remoteHintRef.current,
      saveError: saveError || null,
      laborDraft,
      laborDirty: laborIsDirty,
      unsavedCount: unsavedEditorCount({
        eventDiffCount: computeDraftDiff(currentOriginal, currentDraft).length,
        laborDirty: laborIsDirty,
        towDirty: towDraftDirty(towRowsRef.current, towBaselineRef.current),
        hasEventId: Boolean(currentDraft.id)
      }),
      summary: editorSummaryRef.current || "Карточка события"
    };
  };

  const parkActiveEditor = () => {
    if (confirmOpenRef.current) return false;
    const session = captureActiveSession();
    if (!session) return false;
    setParkedSessions((current) => parkEditorSession(current, session));
    closeActiveEditor();
    return true;
  };
  parkActiveEditorRef.current = parkActiveEditor;

  const applyParkedSession = (session: ParkedEditorSession) => {
    restoringEditorRef.current = true;
    towLockRef.current = session.eventId ?? "new";
    setDraft(session.draft);
    setOriginal(session.original);
    setTowRows(session.towRows);
    setTowBaseline(session.towBaseline);
    setEditingTowId(null);
    setEdgeTowNotice("");
    setTowFormError("");
    setChangeReason(session.changeReason);
    setChangeReasonIds(session.changeReasonIds);
    setCopyFromTitle(session.copyFromTitle);
    setRemoteHint(session.remoteHint);
    setSessionSaveError(session.saveError);
    setLaborRestoreDraft(session.laborDraft);
    setLaborDirty(session.laborDirty);
    setLaborPinnedId(session.eventId && openSections.includes("labor") ? session.eventId : null);
    setActiveSessionKey(session.key);
    setEditorOpen(true);
    bumpEditorFeedbackReset();
  };

  const restoreParkedEditor = (key: string) => {
    const taken = takeParkedSession(parkedSessionsRef.current, key);
    if (!taken.session) return false;
    const current = editorOpenRef.current ? captureActiveSession() : null;
    setParkedSessions(current ? parkEditorSession(taken.parked, current) : taken.parked);
    applyParkedSession(taken.session);
    return true;
  };
  restoreParkedEditorRef.current = restoreParkedEditor;

  const closeParkedEditor = (key: string) => {
    const session = parkedSessionsRef.current.find((item) => item.key === key);
    if (!session) return;
    if (session.unsavedCount > 0 && !window.confirm(closeParkedConfirmMessage(session.summary, session.unsavedCount))) {
      return;
    }
    setParkedSessions((current) => current.filter((item) => item.key !== key));
  };

  const dirtyEditorSessionCount = () => {
    const parkedDirty = parkedSessionsRef.current.filter((item) => item.unsavedCount > 0).length;
    const current = editorOpenRef.current ? captureActiveSession() : null;
    return parkedDirty + (current && current.unsavedCount > 0 ? 1 : 0);
  };

  const clearAllEditorSessions = () => {
    setParkedSessions([]);
    closeActiveEditor();
  };

  const towNormsQ = useQuery({
    queryKey: ["ref", "tow-norms"],
    queryFn: () => apiGet<Array<{ code: string; name: string; minutes: number; isActive: boolean }>>("/api/ref/tow-norms"),
    enabled: editorOpen,
    staleTime: 60_000
  });
  const edgeTowNorm = (towNormsQ.data ?? []).find((row) => row.code === "EDGE_TOW_MINUTES" && row.isActive && row.minutes > 0);

  const towStageKeys = manualPlacements(draft?.placements ?? [])
    .map((placement) => placement.id || placement.clientKey)
    .join(",");
  useEffect(() => {
    const keys = towStageKeys.split(",").filter(Boolean);
    const multi = Boolean(draft?.multiPlacement);
    setTowPlacementId((cur) => {
      if (cur && keys.includes(cur)) return cur;
      if (multi) return keys[0] ?? "";
      return "";
    });
  }, [draft?.id, draft?.multiPlacement, towStageKeys]);

  const [pendingDnd, setPendingDnd] = useState<(DndMoveRequest | DndPlaceRequest | DndBatchPlaceRequest) | null>(null);
  const dndCommitRef = useRef<(payload: DndMoveRequest | DndPlaceRequest | DndBatchPlaceRequest) => void>(() => {});
  const [, setDraggingEventId] = useState<string | null>(null);
  const [dndHoverKey, setDndHoverKey] = useState<string | null>(null);
  const [dndHoverBarIds, setDndHoverBarIds] = useState<string[]>([]);
  const [dndHoverIntent, setDndHoverIntent] = useState<"move" | "bump" | null>(null);
  const [dndNotice, setDndNotice] = useState<string | null>(null);
  const [dndBlockedReason, setDndBlockedReason] = useState<string | null>(null);

  // Надёжный DnD на pointer events + предпросмотр по времени.
  const [ptrDrag, setPtrDrag] = useState<null | DndPtrDrag>(null);
  const [ptrPreview, setPtrPreview] = useState<null | DndPtrPreview>(null);
  const [ptrTarget, setPtrTarget] = useState<null | DndPtrTarget>(null);

  // При смене песочницы/контура сбрасываем DnD, чтобы «Применить» и фильтры не ломали чужой контекст.
  const prevSandboxIdRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const prev = prevSandboxIdRef.current;
    prevSandboxIdRef.current = activeSandboxId;
    if (prev === undefined) return;
    if (prev === activeSandboxId) return;
    const dirtyCount = dirtyEditorSessionCount();
    if (dirtyCount > 0 && !window.confirm(sandboxSwitchConfirmMessage(dirtyCount))) {
      prevSandboxIdRef.current = prev;
      setActiveSandboxId(prev ?? null);
      return;
    }
    clearAllEditorSessions();
    setDndEnabled(false);
    setDndZoneOnly(false);
    setDndCatalogMode("all");
    setDndProbeAircraftTypeId("");
    setDndHangarIds([]);
    setDndLayoutIds([]);
    setSelectedDndEventIds([]);
    setPtrDrag(null);
    setPtrPreview(null);
    setPtrTarget(null);
    setPendingDnd(null);
    setDndNotice(null);
    setDndBlockedReason(null);
    setDraggingEventId(null);
    setDndHoverKey(null);
    setDndHoverBarIds([]);
    setDndHoverIntent(null);
  }, [activeSandboxId]);

  const findDndLayoutLock = useCallback((
    target: { hangarId: string; rowKey: string },
    drag: Pick<DndPtrDrag, "eventId" | "eventIds" | "origStartMs" | "items">,
    preview: { startAt: string }
  ) => {
    const row = (hangarStandRowsRef.current ?? []).find((item) => item?.key === target.rowKey);
    const targetLayoutId = String(row?.layoutId ?? "");
    const targetHangarId = String(row?.hangarId ?? target.hangarId ?? "");
    if (!targetLayoutId || !targetHangarId) return null;
    const stand = row?.standId ? dndStandById.get(String(row.standId)) : undefined;
    const targetLayoutName = stand?.layoutName || String(row?.subLabel || "");
    const deltaMs = Date.parse(preview.startAt) - drag.origStartMs;
    const items = drag.items.length > 0 ? drag.items : [{ eventId: drag.eventId, origStartMs: drag.origStartMs, origEndMs: drag.origStartMs }];
    const windows = items.map((item) => ({ startMs: item.origStartMs + deltaMs, endMs: item.origEndMs + deltaMs }));
    const occupants = [];
    for (const ev of events) {
      if (ev.status === "CANCELLED" || ev.status === "DELETED") continue;
      const placements = ev.placements ?? [];
      const slots =
        placements.length > 0
          ? placements.flatMap((placement) => {
              const layoutId = String(placement.layoutId ?? placement.layout?.id ?? "");
              const hangarId = String(placement.hangarId ?? placement.hangar?.id ?? placement.layout?.hangarId ?? "");
              if (!layoutId || !hangarId) return [];
              return [
                {
                  layoutId,
                  hangarId,
                  layoutName: placement.layout?.name || (layoutId === ev.layout?.id ? ev.layout?.name : "") || "",
                  startMs: Date.parse(placement.startAt),
                  endMs: Date.parse(placement.endAt)
                }
              ];
            })
          : ev.layout?.id
            ? [
                {
                  layoutId: ev.layout.id,
                  hangarId: String(ev.hangar?.id ?? ev.layout.hangarId ?? ""),
                  layoutName: ev.layout.name || "",
                  startMs: Date.parse(ev.startAt),
                  endMs: Date.parse(ev.endAt)
                }
              ]
            : [];
      for (const slot of slots) {
        if (!slot.hangarId) continue;
        occupants.push({
          eventId: ev.id,
          label: `${eventAircraftLabel(ev)} · ${ev.title}`,
          ...slot
        });
      }
    }
    return planDndLayoutLock({
      draggedEventIds: drag.eventIds.length > 0 ? drag.eventIds : [drag.eventId],
      targetHangarId,
      targetLayoutId,
      targetLayoutName,
      windows,
      occupants
    });
  }, [dndStandById, events]);

  useEffect(() => {
    ptrPreviewRef.current = ptrPreview;
  }, [ptrPreview]);
  useEffect(() => {
    ptrTargetRef.current = ptrTarget;
  }, [ptrTarget]);
  useEffect(() => {
    ptrDragRef.current = ptrDrag;
  }, [ptrDrag]);

  const dndRangeLabel = useMemo(() => {
    const live = ptrDrag?.started && ptrPreview
      ? { startAt: ptrPreview.envelopeStartAt, endAt: ptrPreview.envelopeEndAt }
      : null;
    if (live) return formatDndRangeLabel(live.startAt, live.endAt, timelineTimeMode);
    if (selectedDndEventIds.length === 0) return null;
    const selected = events.filter((e) => selectedDndEventIds.includes(e.id));
    if (selected.length === 0) return null;
    const startMs = Math.min(...selected.map((e) => dayjs(e.startAt).valueOf()));
    const endMs = Math.max(...selected.map((e) => dayjs(e.endAt).valueOf()));
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
    return formatDndRangeLabel(new Date(startMs).toISOString(), new Date(endMs).toISOString(), timelineTimeMode);
  }, [ptrDrag?.started, ptrPreview, selectedDndEventIds, events, timelineTimeMode]);

  const resolveDropTargetAtPoint = useCallback((clientX: number, clientY: number, fallback?: { hangarId: string; rowKey: string } | null) => {
    const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    const barEl = (el?.closest?.("[data-dnd-bar='1']") as HTMLElement | null) ?? null;
    const dropEl =
      (el?.closest?.("[data-dnd-drop='1']") as HTMLElement | null) ??
      (barEl?.closest?.("[data-dnd-drop='1']") as HTMLElement | null) ??
      null;
    if (dropEl?.dataset?.hangarId && dropEl?.dataset?.rowKey) {
      return { hangarId: dropEl.dataset.hangarId, rowKey: dropEl.dataset.rowKey, intent: "move" as const };
    }

    // Fallback по Y: найти ближайшую drop-строку по вертикали (когда курсор над баром/gap).
    const right = bodyScrollRef.current;
    const rows = hangarStandRowsRef.current ?? [];
    if (right && rows.length > 0) {
      const rect = right.getBoundingClientRect();
      const y = clientY - rect.top + right.scrollTop;
      const offsets = ganttRowOffsetsRef.current;
      const rowIdx = Math.max(0, Math.min(rows.length - 1, ganttRowIndexAtY(offsets, y)));
      for (let dist = 0; dist < rows.length; dist++) {
        for (const idx of [rowIdx - dist, rowIdx + dist]) {
          if (idx < 0 || idx >= rows.length) continue;
          const row = rows[idx] as any;
          if (row?.kind === "stand" && row.hangarId) {
            return { hangarId: String(row.hangarId), rowKey: String(row.key), intent: "move" as const };
          }
        }
        if (dist === 0) continue;
      }
    }
    if (fallback?.hangarId && fallback.rowKey) {
      return { hangarId: fallback.hangarId, rowKey: fallback.rowKey, intent: "move" as const };
    }
    return null;
  }, []);

  const computePreviewAtClientX = useCallback(
    (clientX: number, d: NonNullable<typeof ptrDrag>): DndPtrPreview | null => {
      const right = bodyScrollRef.current;
      const rect = right?.getBoundingClientRect();
      if (!rect || !right) return null;
      // rect скроллера не сдвигается при scrollLeft. rect содержимого уже включает прокрутку,
      // поэтому прибавлять scrollLeft к нему нельзя — контур уезжает на ширину прокрутки.
      const px = pointerContentOffset(clientX, rect.left, right.scrollLeft);
      const msPerPx = (24 * 60 * 60 * 1000) / dayWidth;
      const snapMs = 15 * 60 * 1000;
      const snap = (ms: number) => Math.round(ms / snapMs) * snapMs;

      const newLeftPx = px - d.grabOffsetPx;
      const startMs = snap(from.valueOf() + newLeftPx * msPerPx);
      const endMs = startMs + (d.origEndMs - d.origStartMs);
      const deltaMs = startMs - d.origStartMs;
      const geomParams = { from, dayWidth, canvasWidth, timeMode: timelineTimeMode };
      const leader = dndPreviewBarGeom({ startMs, endMs, ...geomParams });
      const items = d.items.length > 0 ? d.items : [{ eventId: d.eventId, origStartMs: d.origStartMs, origEndMs: d.origEndMs }];
      const bars = items.map((item) =>
        dndPreviewBarGeom({ startMs: item.origStartMs + deltaMs, endMs: item.origEndMs + deltaMs, ...geomParams })
      );
      const envelopeStartMs = Math.min(...items.map((item) => item.origStartMs + deltaMs));
      const envelopeEndMs = Math.max(...items.map((item) => item.origEndMs + deltaMs));
      const envelope = dndPreviewBarGeom({ startMs: envelopeStartMs, endMs: envelopeEndMs, ...geomParams });

      return {
        ...leader,
        envelopeStartAt: envelope.startAt,
        envelopeEndAt: envelope.endAt,
        envelopeX: envelope.x,
        envelopeW: envelope.w,
        bars
      };
    },
    [from, dayWidth, canvasWidth, timelineTimeMode]
  );

  const eventsForReasonRef = useRef(events);
  eventsForReasonRef.current = events;

  useEffect(() => {
    if (!dndActive) {
      setPtrDrag(null);
      setPtrTarget(null);
      ptrDragRef.current = null;
      if (autoScrollRafRef.current != null) {
        cancelAnimationFrame(autoScrollRafRef.current);
        autoScrollRafRef.current = null;
      }
      return;
    }
    if (!ptrDrag) return;

    const EDGE_PX = 48;
    const MAX_SCROLL_SPEED = 28;
    const edgeSpeed = (t: number) => Math.ceil(MAX_SCROLL_SPEED * Math.min(1, Math.max(0.15, t)));
    const verticalScrollEdges = () => {
      const main = ganttPageMainRef.current;
      const mainCanScroll = !!main && main.scrollHeight - main.clientHeight > 1;
      if (main && mainCanScroll) {
        const headerH = ganttHeaderRowRef.current?.getBoundingClientRect().height ?? 0;
        const footerH = ganttStickyFooterRef.current?.getBoundingClientRect().height ?? 0;
        const rect = main.getBoundingClientRect();
        const top = rect.top + headerH;
        const bottom = rect.bottom - footerH;
        if (bottom > top) return { top, bottom };
      }
      return { top: 0, bottom: window.innerHeight };
    };
    const scrollChartByY = (dy: number) => {
      const main = ganttPageMainRef.current;
      if (main && main.scrollHeight - main.clientHeight > 1) {
        const prev = main.scrollTop;
        const next = Math.max(0, Math.min(main.scrollHeight - main.clientHeight, prev + dy));
        if (next === prev) return false;
        main.scrollTop = next;
        return true;
      }
      const prev = window.scrollY;
      window.scrollBy(0, dy);
      return window.scrollY !== prev;
    };

    const targetWithDisplace = (
      raw: { hangarId: string; rowKey: string },
      drag: DndPtrDrag,
      preview: DndPtrPreview | null
    ): DndPtrTarget => {
      const base: DndPtrTarget = { hangarId: raw.hangarId, rowKey: raw.rowKey, intent: "move" };
      if (!preview) return base;
      const rows = hangarStandRowsRef.current ?? [];
      const row = rows.find((item) => item?.key === raw.rowKey);
      const standId = row?.standId ? String(row.standId) : undefined;
      const layoutId = row?.layoutId ? String(row.layoutId) : undefined;
      const seen = new Set<string>();
      const occupants: DndStandOccupant[] = [];
      for (const item of rows) {
        if (!standId || String(item?.standId ?? "") !== standId) continue;
        for (const placed of item?.events ?? []) {
          const ev = placed?.ev as EventRow | undefined;
          if (!ev?.id || seen.has(ev.id)) continue;
          seen.add(ev.id);
          occupants.push({
            eventId: ev.id,
            label: `${eventAircraftLabel(ev)} · ${ev.title}`,
            startMs: Date.parse(ev.startAt),
            endMs: Date.parse(ev.endAt),
            placementCount: ev.placementCount ?? 1,
            status: String(ev.status ?? "")
          });
        }
      }
      const plan: DndDisplacePlan = planDndDisplace({
        draggedEventIds: drag.eventIds.length > 0 ? drag.eventIds : [drag.eventId],
        previewStartMs: Date.parse(preview.startAt),
        previewEndMs: Date.parse(preview.endAt),
        standId,
        layoutId,
        occupants
      });
      if (plan.kind === "blocked") {
        return {
          ...base,
          intent: "bump",
          bumpedEventIds: [plan.eventId],
          displaceBlockedLabel: plan.label
        };
      }
      if (plan.kind === "none" && standId && layoutId) {
        return { ...base, standId, layoutId };
      }
      if (plan.kind === "confirm") {
        const targetStand = dndStandById.get(plan.standId);
        const targetPlace =
          placeFromGanttRow(row) ||
          (targetStand ? `${targetStand.hangarName} / ${targetStand.code}` : "Выбранное место");
        let movedEv: EventRow | undefined;
        for (const item of rows) {
          for (const placed of item?.events ?? []) {
            const ev = placed?.ev as EventRow | undefined;
            if (ev?.id === drag.eventId) movedEv = ev;
          }
        }
        const occupantById = new Map(occupants.map((occupant) => [occupant.eventId, occupant]));
        const movedStartAt = new Date(drag.origStartMs).toISOString();
        const movedEndAt = new Date(drag.origEndMs).toISOString();
        const movedStatus = String(movedEv?.status ?? "");
        const originPlace = placeFromGanttRow(rows.find((item) => item?.key === drag.originRowKey));
        const displaceChanges: DndDisplaceChange[] = [
          {
            eventId: drag.eventId,
            label: movedEv ? `${eventAircraftLabel(movedEv)} · ${movedEv.title}` : "Переносимое событие",
            role: "move",
            currentPlace: originPlace || eventCurrentPlace(movedEv),
            nextPlace: targetPlace,
            currentStartAt: movedStartAt,
            currentEndAt: movedEndAt,
            nextStartAt: preview.startAt,
            nextEndAt: preview.endAt,
            currentStatus: movedStatus,
            nextStatus: movedStatus
          },
          ...plan.events.map((event) => {
            const occupant = occupantById.get(event.eventId);
            const startAt = occupant ? new Date(occupant.startMs).toISOString() : "";
            const endAt = occupant ? new Date(occupant.endMs).toISOString() : "";
            return {
              eventId: event.eventId,
              label: event.label,
              role: "displace" as const,
              currentPlace: targetPlace,
              nextPlace: "Без ангара и места",
              currentStartAt: startAt,
              currentEndAt: endAt,
              nextStartAt: startAt,
              nextEndAt: endAt,
              currentStatus: occupant?.status ?? "",
              nextStatus: "PENDING_EXECUTOR_APPROVAL"
            };
          })
        ];
        return {
          ...base,
          intent: "bump",
          standId: plan.standId,
          layoutId: plan.layoutId,
          bumpedEventIds: plan.events.map((event) => event.eventId),
          bumpedEventLabels: plan.events.map((event) => event.label),
          displaceChanges
        };
      }
      return base;
    };

    const applyMoveAt = (clientX: number, clientY: number) => {
      const d = ptrDragRef.current;
      if (!d) return;
      lastPointerClientRef.current = { x: clientX, y: clientY };

      const dx = clientX - d.startClientX;
      const dy = clientY - d.startClientY;
      const startedNow = d.started || Math.hypot(dx, dy) >= 3;
      if (startedNow && !d.started) {
        const next = { ...d, started: true };
        ptrDragRef.current = next;
        setPtrDrag(next);
      }
      if (!startedNow && !d.started) return;

      const pv = computePreviewAtClientX(clientX, d);
      if (pv) {
        ptrPreviewRef.current = pv;
        setPtrPreview(pv);
      }

      const fallback = d.originHangarId && d.originRowKey ? { hangarId: d.originHangarId, rowKey: d.originRowKey } : null;
      const raw = resolveDropTargetAtPoint(clientX, clientY, fallback);
      let nextTarget = raw ? targetWithDisplace(raw, d, pv) : ptrTargetRef.current;
      if (nextTarget && pv) {
        const lock = findDndLayoutLock(nextTarget, d, pv);
        if (lock) {
          nextTarget = {
            hangarId: nextTarget.hangarId,
            rowKey: nextTarget.rowKey,
            intent: "move",
            layoutBlockedReason: lock.message
          };
        }
      }
      if (nextTarget) {
        ptrTargetRef.current = nextTarget;
        setPtrTarget(nextTarget);
        setDndHoverKey(nextTarget.rowKey);
        setDndHoverIntent(nextTarget.layoutBlockedReason ? null : nextTarget.intent);
        setDndHoverBarIds(nextTarget.layoutBlockedReason ? [] : (nextTarget.bumpedEventIds ?? []));
      }
      if (nextTarget?.layoutBlockedReason) {
        setDndBlockedReason(nextTarget.layoutBlockedReason);
      } else if (nextTarget?.displaceBlockedLabel) {
        setDndBlockedReason(
          `Нельзя сместить «${nextTarget.displaceBlockedLabel}»: событие завершено или состоит из нескольких этапов. Отпустите на свободное место.`
        );
      } else if (dndBlockedReason) {
        setDndBlockedReason(null);
      }
    };

    const stopAutoScroll = () => {
      if (autoScrollRafRef.current != null) {
        cancelAnimationFrame(autoScrollRafRef.current);
        autoScrollRafRef.current = null;
      }
    };

    const tickAutoScroll = () => {
      autoScrollRafRef.current = null;
      const right = bodyScrollRef.current;
      const ptr = lastPointerClientRef.current;
      const d = ptrDragRef.current;
      if (!right || !ptr || !d?.started) return;

      const rect = right.getBoundingClientRect();
      let dx = 0;
      if (ptr.x < rect.left + EDGE_PX) {
        dx = -edgeSpeed((rect.left + EDGE_PX - ptr.x) / EDGE_PX);
      } else if (ptr.x > rect.right - EDGE_PX) {
        dx = edgeSpeed((ptr.x - (rect.right - EDGE_PX)) / EDGE_PX);
      }

      const yEdges = verticalScrollEdges();
      let dy = 0;
      if (ptr.y < yEdges.top + EDGE_PX) {
        dy = -edgeSpeed((yEdges.top + EDGE_PX - ptr.y) / EDGE_PX);
      } else if (ptr.y > yEdges.bottom - EDGE_PX) {
        dy = edgeSpeed((ptr.y - (yEdges.bottom - EDGE_PX)) / EDGE_PX);
      }

      let moved = false;
      if (dx !== 0) {
        const prev = right.scrollLeft;
        const next = Math.max(0, Math.min(right.scrollWidth - right.clientWidth, prev + dx));
        if (next !== prev) {
          right.scrollLeft = next;
          syncGanttScrollLeft(next, "body");
          moved = true;
        }
      }
      if (dy !== 0 && scrollChartByY(dy)) moved = true;
      if (moved) applyMoveAt(ptr.x, ptr.y);
      if (dx !== 0 || dy !== 0) autoScrollRafRef.current = requestAnimationFrame(tickAutoScroll);
    };

    const onMove = (e: PointerEvent) => {
      applyMoveAt(e.clientX, e.clientY);
      const right = bodyScrollRef.current;
      if (!right || !ptrDragRef.current?.started) {
        stopAutoScroll();
        return;
      }
      const rect = right.getBoundingClientRect();
      const yEdges = verticalScrollEdges();
      const nearEdge =
        e.clientX < rect.left + EDGE_PX ||
        e.clientX > rect.right - EDGE_PX ||
        e.clientY < yEdges.top + EDGE_PX ||
        e.clientY > yEdges.bottom - EDGE_PX;
      if (nearEdge && autoScrollRafRef.current == null) {
        autoScrollRafRef.current = requestAnimationFrame(tickAutoScroll);
      } else if (!nearEdge) {
        stopAutoScroll();
      }
    };

    const onUp = (e: PointerEvent) => {
      stopAutoScroll();
      if (ptrDragRef.current?.started) applyMoveAt(e.clientX, e.clientY);
      const d = ptrDragRef.current;
      const t = ptrTargetRef.current;
      const preview = ptrPreviewRef.current;
      ptrDragRef.current = null;
      ptrPreviewRef.current = null;
      ptrTargetRef.current = null;
      lastPointerClientRef.current = null;
      setPtrDrag(null);
      setDraggingEventId(null);
      setPtrPreview(null);
      setPtrTarget(null);
      setDndHoverKey(null);
      setDndHoverBarIds([]);
      setDndHoverIntent(null);

      if (!d?.started || !t || !preview) {
        setDndBlockedReason(null);
        return;
      }
      if (t.layoutBlockedReason) {
        setDndBlockedReason(t.layoutBlockedReason);
        setDndNotice(null);
        return;
      }
      setDndBlockedReason(null);

      if (t.displaceBlockedLabel) {
        setDndNotice(`Перенос отменён: «${t.displaceBlockedLabel}» нельзя сместить с места.`);
        return;
      }

      const eventIds = d.eventIds.length > 0 ? d.eventIds : [d.eventId];
      const sourceEvents = eventsForReasonRef.current;
      const versionOf = (id: string) => sourceEvents.find((row) => row.id === id)?.updatedAt ?? "";
      const displace =
        eventIds.length === 1 &&
        t.intent === "bump" &&
        Boolean(t.layoutId && t.standId && (t.bumpedEventLabels?.length ?? 0) > 0);
      const leader = sourceEvents.find((row) => row.id === d.eventId);
      const leaderShift =
        leader && preview.startAt ? new Date(preview.startAt).getTime() - new Date(leader.startAt).getTime() : 0;
      const shiftMs = Number.isFinite(leaderShift) ? leaderShift : 0;
      const shiftedBound = (value: string) => new Date(new Date(value).getTime() + shiftMs).toISOString();
      const chartRows = hangarStandRowsRef.current ?? [];
      const dropRow = chartRows.find((item) => item?.key === t.rowKey);
      const originPlace = placeFromGanttRow(chartRows.find((item) => item?.key === d.originRowKey));
      const specificStand = eventIds.length === 1 && Boolean(t.layoutId && t.standId);
      const toPlace = dndDropPlaceLabel(dropRow, specificStand);
      const reasonPreview: DndReasonPreviewInput[] = displace
        ? (t.displaceChanges ?? []).map((row) => ({
            eventId: row.eventId,
            label: row.label,
            note: row.role === "move" ? "Перенос" : "Смещение с места",
            fromStart: row.currentStartAt,
            fromEnd: row.currentEndAt,
            toStart: row.nextStartAt,
            toEnd: row.nextEndAt,
            fromPlace: row.currentPlace,
            toPlace: row.nextPlace,
            fromStatus: row.currentStatus,
            toStatus: row.nextStatus
          }))
        : eventIds.map((id) => {
            const ev = sourceEvents.find((row) => row.id === id);
            return {
              eventId: id,
              label: ev ? `${eventAircraftLabel(ev)} · ${ev.title}` : "Событие",
              fromStart: ev?.startAt ?? "",
              fromEnd: ev?.endAt ?? "",
              toStart: ev && id !== d.eventId ? shiftedBound(ev.startAt) : preview.startAt,
              toEnd: ev && id !== d.eventId ? shiftedBound(ev.endAt) : preview.endAt,
              fromPlace: id === d.eventId && originPlace ? originPlace : eventCurrentPlace(ev),
              toPlace
            };
          });
      const dndPayload = displace
        ? ({
            eventId: d.eventId,
            hangarId: t.hangarId,
            layoutId: t.layoutId,
            standId: t.standId,
            bumpOnConflict: true,
            baseUpdatedAt: versionOf(d.eventId),
            bumpedEventLabels: t.bumpedEventLabels,
            displaceChanges: t.displaceChanges,
            reasonPreview,
            startAt: preview.startAt,
            endAt: preview.endAt
          } as DndPlaceRequest)
        : eventIds.length > 1
          ? {
              eventIds,
              hangarId: t.hangarId,
              startAt: preview.startAt,
              endAt: preview.endAt,
              versions: eventIds.map((eventId) => ({ eventId, baseUpdatedAt: versionOf(eventId) })),
              reasonPreview
            }
          : ({
              eventId: d.eventId,
              hangarId: t.hangarId,
              ...(t.layoutId && t.standId ? { layoutId: t.layoutId, standId: t.standId } : {}),
              baseUpdatedAt: versionOf(d.eventId),
              bumpOnConflict: false,
              reasonPreview,
              startAt: preview.startAt,
              endAt: preview.endAt
            } as DndPlaceRequest);
      const needsReason =
        displace ||
        eventIds.some((id) => {
          const ev = sourceEvents.find((row) => row.id === id);
          if (!ev) return true;
          return moveNeedsChangeReason({
            fromStart: ev.startAt,
            fromEnd: ev.endAt,
            toStart: id === d.eventId ? preview.startAt : shiftedBound(ev.startAt),
            toEnd: id === d.eventId ? preview.endAt : shiftedBound(ev.endAt),
            fromHangarId: (ev.hangar as { id?: string } | null)?.id ?? null,
            toHangarId: t.hangarId ?? null
          });
        });
      setPendingDnd(dndPayload);
      setPendingSave("dndMove");
      setDndNotice(null);
      setChangeReason("");
      setChangeReasonIds([]);
      if (displace || (!activeSandbox && needsReason)) {
        setConfirmOpen(true);
      } else {
        dndCommitRef.current(dndPayload);
      }
    };

    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);

    return () => {
      stopAutoScroll();
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener("pointermove", onMove as any);
      window.removeEventListener("pointerup", onUp as any);
      window.removeEventListener("pointercancel", onUp as any);
    };
  }, [
    dndActive,
    ptrDrag,
    resolveDropTargetAtPoint,
    computePreviewAtClientX,
    syncGanttScrollLeft,
    dndBlockedReason,
    findDndLayoutLock,
    activeSandbox
  ]);

  const dndSlotContext = useMemo(() => {
    if (!dndActive) return null;
    return {
      stands: dndSlotStands(dndStandsQ.data),
      occupants: eventSlotOccupants(events),
      eventById: new Map(events.map((ev) => [ev.id, ev]))
    };
  }, [dndActive, dndStandsQ.data, events]);

  const dndSingleSlotPaint = useMemo(() => {
    if (!dndSlotContext || !ptrDrag?.started || ptrDrag.eventIds.length > 1) return null;
    const dragged = new Set(ptrDrag.eventIds.length > 0 ? ptrDrag.eventIds : [ptrDrag.eventId]);
    const ev = dndSlotContext.eventById.get(ptrDrag.eventId);
    const slots = singleEventFreeSlots({
      drag: {
        aircraftTypeId: ev ? eventAircraftTypeId(ev) : "",
        durationMs: ptrDrag.origEndMs - ptrDrag.origStartMs,
        actualStartMs: slotMs(ev?.actualStartAt),
        actualEndMs: slotMs(ev?.actualEndAt)
      },
      stands: dndSlotContext.stands,
      occupants: dndSlotContext.occupants.filter((occupant) => !dragged.has(occupant.eventId)),
      viewStartMs: from.valueOf(),
      viewEndMs: to.valueOf()
    });
    return {
      pack: false,
      byStandId: new Map(slots.map((row) => [row.standId, row.intervals]))
    };
  }, [dndSlotContext, ptrDrag, from, to]);

  const dndPackSlotPaint = useMemo(() => {
    if (!dndSlotContext || !ptrDrag?.started || ptrDrag.eventIds.length <= 1 || !ptrPreview || !ptrTarget?.hangarId) return null;
    const dragged = new Set(ptrDrag.eventIds);
    const delta = Date.parse(ptrPreview.startAt) - ptrDrag.origStartMs;
    if (!Number.isFinite(delta)) return null;
    const members = ptrDrag.items
      .filter((item) => dragged.has(item.eventId))
      .map((item) => {
        const ev = dndSlotContext.eventById.get(item.eventId);
        return {
          eventId: item.eventId,
          aircraftTypeId: ev ? eventAircraftTypeId(ev) : "",
          startMs: item.origStartMs + delta,
          endMs: item.origEndMs + delta,
          actualStartMs: slotMs(ev?.actualStartAt),
          actualEndMs: slotMs(ev?.actualEndAt)
        };
      });
    const slots = packFreeSlots({
      hangarId: ptrTarget.hangarId,
      members,
      stands: dndSlotContext.stands,
      occupants: dndSlotContext.occupants.filter((occupant) => !dragged.has(occupant.eventId))
    });
    return {
      pack: true,
      byStandId: new Map(slots.map((row) => [row.standId, row.intervals]))
    };
  }, [dndSlotContext, ptrDrag, ptrPreview, ptrTarget?.hangarId]);

  const dndSlotPaint = dndSingleSlotPaint ?? dndPackSlotPaint;

  const applyEdgeTows = () => {
    if (!draft || !edgeTowNorm) return;
    const placements: EdgePlacement[] = [];
    if (!draft.multiPlacement) {
      const startAt = fromInputMskOptional(draft.startAtLocal);
      const endAt = fromInputMskOptional(draft.endAtLocal);
      const row = draft.placements[0];
      if (startAt && endAt) {
        placements.push({
          id: row?.id || row?.clientKey || "legacy",
          origin: "MANUAL",
          startAt: new Date(startAt),
          endAt: new Date(endAt),
          standCode: standCodeForLayout(draft.standId, draft.layoutId, standsByLayout) || null
        });
      }
    } else {
      for (const placement of normalizePlacementDraftGaps(draft.placements, draft.autoFillGapPlacements)) {
        const startAt = fromInputMskOptional(placement.startAtLocal);
        const endAt = fromInputMskOptional(placement.endAtLocal);
        if (!startAt || !endAt) continue;
        placements.push({
          id: placement.id || placement.clientKey,
          origin: placement.origin === "AUTO_GAP" ? "AUTO_GAP" : "MANUAL",
          startAt: new Date(startAt),
          endAt: new Date(endAt),
          standCode: standCodeForLayout(placement.standId, placement.layoutId, standsByLayout) || null
        });
      }
    }
    if (placements.length === 0) {
      setEdgeTowNotice("Заполните даты оперативного периода");
      return;
    }
    const plan = planEdgeTows({
      minutes: edgeTowNorm.minutes,
      placements,
      existing: towRowsRef.current
        .filter((row) => !row.deleted)
        .map((row) => ({ startAt: new Date(row.startAt), endAt: new Date(row.endAt) }))
    });
    const created: TowDraftRow[] = plan.create.map((tow) => ({
      key: newTowDraftKey(),
      serverId: null,
      deleted: false,
      startAt: tow.startAt.toISOString(),
      endAt: tow.endAt.toISOString(),
      fromLabel: tow.fromLabel,
      toLabel: tow.toLabel,
      placementId: tow.placementId
    }));
    lockTowDraft();
    if (created.length > 0) setTowRows((rows) => [...rows, ...created]);
    const parts: string[] = [];
    if (plan.create.length > 0) parts.push(`В карточку добавлено ${plan.create.length}`);
    if (plan.kept > 0) parts.push(`уже заполнено ${plan.kept}`);
    if (plan.skipped.length > 0) parts.push(plan.skipped.map((item) => `${item.label}: ${item.reason}`).join("; "));
    if (parts.length === 0) parts.push("Пустых краёв нет");
    setEdgeTowNotice(parts.join(". "));
    setTowFormError("");
  };

  const dndMoveM = useMutation({
    mutationFn: async (
      override: (DndMoveRequest | DndPlaceRequest | DndBatchPlaceRequest) | null = null
    ) => {
      const data = override ?? pendingDnd;
      if (!data) throw new Error("Нет данных переноса");
      const reasonPayload = changeReasonRequest(changeReasonIds, changeReason);
      const batchIds = (data as DndBatchPlaceRequest).eventIds;
      if (Array.isArray(batchIds) && batchIds.length > 1) {
        return await apiPost<{
          ok: boolean;
          moved: number;
          placements?: Array<{ layoutName?: string; standCode?: string }>;
          errors?: Array<{ eventId: string; message: string }>;
        }>("/api/reservations/dnd-place-hangar/batch", {
          eventIds: batchIds,
          hangarId: (data as DndBatchPlaceRequest).hangarId,
          startAt: (data as DndBatchPlaceRequest).startAt,
          endAt: (data as DndBatchPlaceRequest).endAt,
          versions: (data as DndBatchPlaceRequest).versions,
          ...reasonPayload
        });
      }
      const body = data as DndPlaceRequest;
      const hasTime = Boolean(body.startAt && body.endAt);
      const specificStand = Boolean(body.layoutId && body.standId && hasTime);
      const path = specificStand
        ? "/api/reservations/dnd-place"
        : hasTime
          ? "/api/reservations/dnd-place-hangar"
          : "/api/reservations/dnd-move";
      return await apiPost<{ ok: boolean; bumpedEventIds: string[]; placement?: { layoutName?: string; standCode?: string } }>(path, {
        eventId: body.eventId,
        hangarId: body.hangarId,
        ...(body.layoutId ? { layoutId: body.layoutId } : {}),
        ...(body.standId ? { standId: body.standId } : {}),
        ...(body.startAt ? { startAt: body.startAt } : {}),
        ...(body.endAt ? { endAt: body.endAt } : {}),
        ...(body.bumpedEventId ? { bumpedEventId: body.bumpedEventId } : {}),
        bumpOnConflict: Boolean(body.bumpOnConflict),
        baseUpdatedAt: body.baseUpdatedAt,
        ...reasonPayload
      });
    },
    onSuccess: (res: any) => {
      setConfirmOpen(false);
      setPendingSave(null);
      setPendingDnd(null);
      setDraggingEventId(null);
      setDndHoverKey(null);
      setDndHoverBarIds([]);
      setDndHoverIntent(null);
      setSelectedDndEventIds([]);
      const moved = res?.moved ?? 1;
      const errList = (res?.errors ?? []) as Array<{ eventId?: string; message?: string }>;
      const errCount = errList.length;
      const bumped = (res?.bumpedEventIds ?? []).length;
      const autoPlace = res?.placement
        ? ` Схема: ${res.placement.layoutName ?? "—"}, место: ${res.placement.standCode ?? "—"}.`
        : res?.placements?.[0]
          ? ` Схема: ${res.placements[0].layoutName ?? "—"}, место: ${res.placements[0].standCode ?? "—"}.`
          : "";
      const errDetails =
        errCount > 0
          ? ` ${errList
              .map((e) => String(e?.message ?? "").trim())
              .filter(Boolean)
              .slice(0, 5)
              .join(" · ")}${errCount > 5 ? ` …ещё ${errCount - 5}` : ""}`
          : "";
      const batchMsg =
        moved > 1 || errCount > 0
          ? `Перенесено событий: ${moved}${errCount ? `, ошибок: ${errCount}.` : "."}${autoPlace}${errDetails}`
          : bumped
            ? `Перенос выполнен. Смещено с места: ${bumped}.${autoPlace}`
            : `Перенос выполнен.${autoPlace}`;
      setDndNotice(batchMsg);
      setChangeReason("");
      setChangeReasonIds([]);
      void qc.invalidateQueries({ queryKey: ["events", from.toISOString(), to.toISOString()] });
      if (draft?.id) void qc.invalidateQueries({ queryKey: ["event-history", draft.id] });
      for (const id of res?.bumpedEventIds ?? []) {
        void qc.invalidateQueries({ queryKey: ["event-history", String(id)] });
      }
    },
    onError: (err: unknown) => {
      setConfirmOpen(false);
      setPendingSave(null);
      setPendingDnd(null);
      const message = err instanceof Error ? err.message : String(err ?? "");
      setDndBlockedReason(message.trim() || "Перенос не выполнен");
      setDndNotice(null);
    }
  });
  dndCommitRef.current = (payload) => {
    dndMoveM.mutate(payload);
  };

  type BulkStatusBatchResult = {
    ok: true;
    requested: EventStatusCode;
    updated: Array<{ eventId: string; from: EventStatusCode; to: EventStatusCode }>;
    skipped: Array<{ eventId: string; reason: "not_found" | "unchanged" | "terminal" | "deleted" }>;
    failed: Array<{ eventId: string; message: string }>;
  };

  const bulkStatusM = useMutation({
    mutationFn: async () => {
      const ids = selectedTableEventIds;
      if (ids.length === 0) throw new Error("Не выбраны события");
      if (ids.length > BULK_STATUS_MAX) throw new Error(`За один раз можно изменить не больше ${BULK_STATUS_MAX} событий`);
      if (
        !activeSandbox &&
        bulkStatusTarget === "CANCELLED" &&
        changeReasonBlocksSave({
          optional: false,
          loading: changeReasonsQ.isPending && !changeReasonsQ.data,
          activeCount: activeChangeReasonCount,
          selectedCount: changeReasonIds.length
        })
      ) {
        throw new Error(CHANGE_REASON_REQUIRED_MESSAGE);
      }
      return apiPost<BulkStatusBatchResult>("/api/events/status/batch", {
        eventIds: ids,
        status: bulkStatusTarget,
        ...changeReasonRequest(changeReasonIds, changeReason)
      });
    },
    onSuccess: (res) => {
      const skippedTerminal = res.skipped.filter((s) => s.reason === "terminal" || s.reason === "deleted").length;
      const skippedUnchanged = res.skipped.filter((s) => s.reason === "unchanged").length;
      const reconciled = res.updated.filter((row) => row.to !== res.requested).length;
      const errDetails =
        res.failed.length > 0
          ? ` ${res.failed
              .map((e) => String(e.message ?? "").trim())
              .filter(Boolean)
              .slice(0, 5)
              .join(" · ")}${res.failed.length > 5 ? ` …ещё ${res.failed.length - 5}` : ""}`
          : "";
      const parts = [`Обновлено: ${res.updated.length}`];
      if (skippedTerminal) parts.push(`пропущено завершённых/отменённых: ${skippedTerminal}`);
      if (skippedUnchanged) parts.push(`без изменений: ${skippedUnchanged}`);
      if (reconciled) parts.push(`из них с автостатусом: ${reconciled}`);
      if (res.failed.length) parts.push(`ошибок: ${res.failed.length}.${errDetails}`);
      setBulkStatusNotice(parts.join(", ") + ".");
      setSelectedTableEventIds([]);
      setConfirmOpen(false);
      setPendingSave(null);
      setChangeReason("");
      setChangeReasonIds([]);
      void qc.invalidateQueries({ queryKey: ["events", from.toISOString(), to.toISOString()] });
      void qc.invalidateQueries({ queryKey: ["analytics", "primary-table", "gantt-rows"] });
    },
    onError: (e: any) => {
      setBulkStatusNotice(String(e?.message ?? e));
    }
  });

  const requestBulkStatus = () => {
    if (!canEditEventsEffective || selectedTableEventIds.length === 0) return;
    if (selectedTableEventIds.length > BULK_STATUS_MAX) {
      setBulkStatusNotice(`За один раз можно изменить не больше ${BULK_STATUS_MAX} событий.`);
      return;
    }
    setBulkStatusNotice(null);
    bulkStatusM.reset();
    if (!statusAllowsVirtualAircraft(bulkStatusTarget)) {
      const blocked = selectedTableEventIds.filter((id) => {
        const ev = events.find((row) => row.id === id);
        return Boolean(ev && !ev.aircraft?.id && ev.virtualAircraft);
      }).length;
      if (blocked > 0) {
        setBulkStatusNotice(
          `${VIRTUAL_AIRCRAFT_NEEDS_REAL_MESSAGE} Затронуто событий: ${blocked}.`
        );
        return;
      }
    }
    setPendingSave("bulkStatus");
    setChangeReason("");
      setChangeReasonIds([]);
    if (activeSandbox || bulkStatusTarget !== "CANCELLED") {
      bulkStatusM.mutate();
      return;
    }
    setConfirmOpen(true);
  };

  useEffect(() => {
    if (editorFeedbackEpoch === 0) return;
    saveEventM.reset();
    deleteEventM.reset();
  }, [editorFeedbackEpoch]);

  // подсказка при активном pointer-drag
  useEffect(() => {
    if (!dndActive) return;
    if (!ptrDrag) return;
    setDraggingEventId(ptrDrag.eventId);
  }, [dndActive, ptrDrag]);

  // В режиме "Ангар/Место" строки строим ТОЛЬКО по фактическим событиям:
  // - "Без ангара/места" (если есть такие события)
  // - "<Ангар> / Без места" (если есть события с ангаром, но без резерва)
  // - "<Ангар> / <код места>" (если есть резервы на этом месте)
  // При узкой левой оси ангар/схема показываются кодами вместо наименований.
  const hangarStandRows = useMemo(() => {
    if (groupMode !== "HANGAR_STAND") return [];

    const getHangarId = (e: EventRow) => eventPrimaryHangarId(e);
    const getHangarName = (e: EventRow) => (e.hangar as any)?.name ?? "Ангар";
    const getStandId = (e: EventRow) => (e.reservation?.stand as any)?.id ?? "";
    const getStandCode = (e: EventRow) => (e.reservation?.stand as any)?.code ?? "";
    const hangarLabelFor = (hangarId: string | undefined, fallbackName: string) => {
      const meta = hangarId ? hangarMetaById.get(hangarId) : undefined;
      return hangarAxisLabel({ name: meta?.name ?? fallbackName, code: meta?.code }, preferAxisCodes);
    };
    const hangarTitleFor = (hangarId: string | undefined, fallbackName: string) => {
      const meta = hangarId ? hangarMetaById.get(hangarId) : undefined;
      return hangarAxisLabel({ name: meta?.name ?? fallbackName, code: meta?.code }, false);
    };

    const visible = events
      .filter((e) => {
        if (!eventPassesExtraFilters(e)) return false;
        if (
          dndProbeHangarIds &&
          eventMatchesGanttFilters(e, ganttFilters, "hangarIds") &&
          eventHangarIds(e).some((hangarId) => dndProbeHangarIds.has(hangarId))
        ) {
          return true;
        }
        if (eventMatchesGanttFilters(e, ganttFilters)) return true;
        return (
          dndActive &&
          dndIncludeUnassigned &&
          eventHangarIds(e).length === 0 &&
          eventMatchesGanttFilters(e, ganttFilters, "hangarIds")
        );
      })
      .flatMap(eventSegmentsForHangarRows);
    const activeVisible = visible.filter((e) => e.status !== "CANCELLED");
    const cancelledVisible = visible.filter((e) => e.status === "CANCELLED");

    const unassigned = activeVisible.filter((e) => !getHangarId(e) && !e.reservation?.stand);

    const noStandByHangar = new Map<string, { hangarId: string; hangarName: string; events: EventRow[] }>();
    const byStandId = new Map<
      string,
      {
        standId: string;
        layoutId: string;
        hangarId: string;
        hangarName: string;
        standCode: string;
        layoutSortName: string;
        label: string;
        title: string;
        subLabel?: string;
        events: EventRow[];
      }
    >();

    for (const e of activeVisible) {
      const hid = getHangarId(e);
      const hname = getHangarName(e);

      if (hid && !e.reservation?.stand) {
        const key = hid;
        const rec = noStandByHangar.get(key) ?? { hangarId: hid, hangarName: hname, events: [] as EventRow[] };
        rec.events.push(e);
        noStandByHangar.set(key, rec);
        continue;
      }

      const sid = getStandId(e);
      const scode = getStandCode(e);
      if (hid && sid) {
        const meta = dndStandById.get(sid);
        const layoutId = meta?.layoutId ?? String((e.layout as any)?.id ?? "");
        const hangarId = meta?.hangarId ?? hid;
        const hangarName = meta?.hangarName ?? hname;
        const standCode = meta?.code ?? scode;
        const layoutName = meta?.layoutName ?? String((e.layout as any)?.name ?? "");
        const layoutCode = meta?.layoutCode ?? String((e.layout as any)?.code ?? "");
        const label = formatHangarStandAxisLabel(hangarLabelFor(hangarId, hangarName), standCode);
        const title = formatHangarStandAxisLabel(hangarTitleFor(hangarId, hangarName), standCode);
        const subLabel = layoutAxisLabel({ name: layoutName, code: layoutCode }, preferAxisCodes);
        const rec = byStandId.get(sid) ?? {
          standId: sid,
          layoutId,
          hangarId,
          hangarName,
          standCode,
          layoutSortName: hangarStandLayoutSortKey(layoutName, layoutCode),
          label,
          title,
          subLabel,
          events: [] as EventRow[]
        };
        rec.events.push(e);
        byStandId.set(sid, rec);
      }
    }

    type Row = {
      key: string;
      label: string;
      title?: string;
      subLabel?: string;
      kind: "unassigned" | "hangarNoStand" | "hangar" | "stand" | "cancelled";
      hangarId?: string;
      layoutId?: string;
      standId?: string;
      events: EventRow[];
    };

    const rows: Row[] = [];

    if (unassigned.length > 0) {
      rows.push({
        key: "unassigned",
        label: "Без ангара/места",
        title: "Без ангара/места",
        kind: "unassigned",
        events: unassigned
      });
    }

    // «Без места» остаётся отдельным блоком по ангарам; места сортируются выбранным порядком полос.
    const hangarList = Array.from(noStandByHangar.entries())
      .map(([hid, v]) => ({
        hid,
        hangarName: v.hangarName,
        hangarIsApron: hangarMetaById.get(hid)?.isApron === true,
        events: v.events
      }))
      .sort((a, b) => compareHangarAxisNames(a.hangarName, b.hangarName, a.hangarIsApron, b.hangarIsApron));

    for (const h of hangarList) {
      const label = `${hangarLabelFor(h.hid, h.hangarName)} / Без места`;
      const title = `${hangarTitleFor(h.hid, h.hangarName)} / Без места`;
      rows.push({
        key: `hangar:${h.hid}:no-stand`,
        label,
        title,
        kind: "hangarNoStand",
        hangarId: h.hid,
        events: h.events
      });
    }

    // Пустые стоянки — drop-зоны. «Только текущие» их не добавляет.
    // «Под тип ВС» добавляет места, куда встаёт выбранный тип; занятые строки не трогает.
    if (dndActive) {
      for (const s of dndStandsQ.data ?? []) {
        if (dndCatalogHangarScopeExplicit && !dndCatalogHangarScopeIds.includes(s.hangarId)) continue;
        if (dndLayoutIds.length > 0 && !dndLayoutIds.includes(s.layoutId)) continue;
        if (
          !dndStandIsDropZone({
            mode: dndCatalogMode,
            aircraftTypeId: dndProbeAircraftTypeId,
            allowedAircraftTypeIds: standAllowedAircraftTypeIds(s.allowedAircraftTypes)
          })
        ) {
          continue;
        }
        if (!byStandId.has(s.id)) {
          byStandId.set(s.id, {
            standId: s.id,
            layoutId: s.layoutId,
            hangarId: s.hangarId,
            hangarName: s.hangarName,
            standCode: s.code,
            layoutSortName: hangarStandLayoutSortKey(s.layoutName, s.layoutCode),
            label: formatHangarStandAxisLabel(hangarLabelFor(s.hangarId, s.hangarName), s.code),
            title: formatHangarStandAxisLabel(hangarTitleFor(s.hangarId, s.hangarName), s.code),
            subLabel: layoutAxisLabel({ name: s.layoutName, code: s.layoutCode }, preferAxisCodes),
            events: []
          });
        }
      }
    }

    // Режим «только зона DnD»: скрываем строки вне выбранных ангаров/схем
    if (dndActive && dndZoneOnly) {
      for (const [sid, rec] of Array.from(byStandId.entries())) {
        if (dndCatalogHangarScopeExplicit && !dndCatalogHangarScopeIds.includes(rec.hangarId)) {
          byStandId.delete(sid);
          continue;
        }
        if (dndLayoutIds.length > 0 && rec.layoutId && !dndLayoutIds.includes(rec.layoutId)) {
          byStandId.delete(sid);
        }
      }
    }

    const standList = Array.from(byStandId.values()).sort((a, b) =>
      compareHangarStandRows(
        {
          hangarName: a.hangarName,
          hangarIsApron: hangarMetaById.get(a.hangarId)?.isApron === true,
          standCode: compactStandLabel(a.standCode),
          layoutName: a.layoutSortName
        },
        {
          hangarName: b.hangarName,
          hangarIsApron: hangarMetaById.get(b.hangarId)?.isApron === true,
          standCode: compactStandLabel(b.standCode),
          layoutName: b.layoutSortName
        },
        hangarStandSort
      )
    );
    for (const s of standList) {
      rows.push({
        key: `stand:${s.hangarId}|${s.standId}`,
        label: s.label,
        title: s.title,
        subLabel: s.subLabel,
        kind: "stand",
        hangarId: s.hangarId,
        layoutId: s.layoutId,
        standId: s.standId,
        events: s.events
      });
    }

    const spaceHolds = spaceHoldsQ.data?.holds ?? [];
    const knownStandIds = new Set(rows.filter((row) => row.standId).map((row) => String(row.standId)));
    const knownHangarIds = new Set(rows.filter((row) => row.hangarId).map((row) => String(row.hangarId)));
    for (const hold of spaceHolds) {
      if (
        selectedHangarIds.length > 0 &&
        !selectedHangarIds.includes(hold.hangarId) &&
        !dndProbeHangarIds?.has(hold.hangarId)
      ) {
        continue;
      }
      if (dndActive && dndZoneOnly && dndCatalogHangarScopeExplicit && !dndCatalogHangarScopeIds.includes(hold.hangarId)) continue;
      if (hold.standId && !knownStandIds.has(hold.standId)) {
        rows.push({
          key: `stand:${hold.hangarId}|${hold.standId}`,
          label: `${hold.hangarName} / ${hold.standCode ?? "место"}`,
          title: `${hold.hangarName} / ${hold.standCode ?? "место"}`,
          kind: "stand",
          hangarId: hold.hangarId,
          layoutId: hold.layoutId ?? "",
          standId: hold.standId,
          events: []
        });
        knownStandIds.add(hold.standId);
        knownHangarIds.add(hold.hangarId);
      }
      if (!hold.standId && !knownHangarIds.has(hold.hangarId)) {
        rows.push({
          key: `hangar:${hold.hangarId}:hold`,
          label: `${hold.hangarName} / занят`,
          title: `${hold.hangarName} занят целиком`,
          kind: "hangarNoStand",
          hangarId: hold.hangarId,
          events: []
        });
        knownHangarIds.add(hold.hangarId);
      }
    }

    // Перрон и площадка «без ангара» любой станции — после остальных ангаров, перед «Отменено».
    const hangarPadGoesLastRow = (row: Row) => {
      const meta = row.hangarId ? hangarMetaById.get(row.hangarId) : undefined;
      const name = meta?.name || String(row.title ?? row.label ?? "").split(" / ")[0] || "";
      return hangarPadGoesLast(name, meta?.isApron);
    };
    const orderedRows = [
      ...rows.filter((row) => row.kind === "unassigned"),
      ...rows.filter((row) => row.kind !== "unassigned" && !hangarPadGoesLastRow(row)),
      ...rows.filter((row) => row.kind !== "unassigned" && hangarPadGoesLastRow(row))
    ];
    rows.length = 0;
    rows.push(...orderedRows);

    // Раскладка нахлёстов по тому же интервалу, что рисуется на шкале
    // (в CURRENT с фактом иначе бары «наезжают» при непересекающемся оперативе).
    const packRange = (ev: EventRow) =>
      dndActive
        ? { startMs: Date.parse(ev.startAt), endMs: Date.parse(ev.endAt) }
        : eventPackRangeMs(ev, ganttDisplayMode);

    type LaneRow = {
      key: string;
      label: string;
      title?: string;
      subLabel?: string;
      kind: Row["kind"];
      hangarId?: string;
      layoutId?: string;
      standId?: string;
      events: PlacedEvent[];
    };

    const pushLanes = (source: Row[], target: LaneRow[]) => {
      for (const r of source) {
        if (r.events.length === 0) {
          target.push({
            key: `${r.key}:lane:0`,
            label: r.label,
            title: r.title,
            subLabel: r.subLabel,
            kind: r.kind,
            hangarId: r.hangarId,
            layoutId: r.layoutId,
            standId: r.standId,
            events: []
          });
          continue;
        }
        const lanes = packOverlapsIntoLanes(r.events, packRange);
        for (let i = 0; i < lanes.length; i++) {
          const baseTitle = r.title ?? r.label;
          target.push({
            key: `${r.key}:lane:${i}`,
            label: overlapLaneAxisLabel(r.label, i),
            title: overlapLaneAxisTitle(baseTitle, i),
            subLabel: r.subLabel,
            kind: r.kind,
            hangarId: r.hangarId,
            layoutId: r.layoutId,
            standId: r.standId,
            events: lanes[i]!
          });
        }
      }
    };

    // В режиме зоны DnD не показываем unassigned / no-stand / cancelled — только рабочие drop-строки
    if (dndActive && dndZoneOnly) {
      const laneRows: LaneRow[] = [];
      pushLanes(
        rows.filter((r) => r.kind === "stand" || (dndIncludeUnassigned && r.kind === "unassigned")),
        laneRows
      );
      return laneRows;
    }

    const laneRows: LaneRow[] = [];
    pushLanes(rows, laneRows);

    if (showCancelledOnGantt && cancelledVisible.length > 0) {
      const cancelledLanes = packOverlapsIntoLanes(cancelledVisible, packRange);
      for (let i = 0; i < cancelledLanes.length; i++) {
        laneRows.push({
          key: `cancelled:lane:${i}`,
          label: overlapLaneAxisLabel("Отменено", i),
          title: overlapLaneAxisTitle("Отменено", i),
          kind: "cancelled",
          events: cancelledLanes[i]!
        });
      }
    }

    return laneRows;
  }, [
    groupMode,
    ganttFilters,
    events,
    dndActive,
    dndStandsQ.data,
    dndStandById,
    dndHangarScopeIds,
    dndHangarScopeExplicit,
    dndCatalogHangarScopeIds,
    dndCatalogHangarScopeExplicit,
    dndProbeAllHangars,
    dndProbeHangarIds,
    dndIncludeUnassigned,
    dndLayoutIds,
    dndZoneOnly,
    dndCatalogMode,
    dndProbeAircraftTypeId,
    hangarMetaById,
    preferAxisCodes,
    ganttDisplayMode,
    hangarStandSort,
    showCancelledOnGantt,
    spaceHoldsQ.data,
    selectedHangarIds,
    eventPassesExtraFilters
  ]);

  // чтобы DnD-логика могла читать строки без "used before declaration"
  useEffect(() => {
    hangarStandRowsRef.current = hangarStandRows as any[];
  }, [hangarStandRows]);

  const isHangarBoundaryRow = useCallback(
    (rowIdx: number) => {
      if (groupMode !== "HANGAR_STAND" || rowIdx <= 0) return false;
      const current = hangarStandRows[rowIdx] as any;
      const previous = hangarStandRows[rowIdx - 1] as any;
      const currentHangarId = String(current?.hangarId ?? "");
      const previousHangarId = String(previous?.hangarId ?? "");
      return Boolean(currentHangarId && currentHangarId !== previousHangarId);
    },
    [groupMode, hangarStandRows]
  );

  const placementLinks = useMemo(() => {
    if (groupMode !== "HANGAR_STAND") return [];
    const bySegmentKey = new Map<string, { rowIdx: number; ev: EventRow }>();
    hangarStandRows.forEach((row, rowIdx) => {
      row.events.forEach((p) => {
        if (p.ev.segmentKey) bySegmentKey.set(p.ev.segmentKey, { rowIdx, ev: p.ev });
      });
    });
    const links: Array<{
      key: string;
      eventId: string;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      color: string;
      d: string;
    }> = [];
    const hangarOffsets = buildGanttRowOffsets(
      hangarStandRows.map((row) =>
        ganttBarBandHeight + (showGanttNotes && rowHasGanttNotes(row.events ?? []) ? GANTT_NOTES_BAND : 0)
      )
    );
    for (const ev of events) {
      const placements = ev.placements ?? [];
      if (placements.length < 2) continue;
      const sorted = sortEventPlacements(placements);
      for (let i = 0; i < sorted.length - 1; i++) {
        const a = sorted[i]!;
        const b = sorted[i + 1]!;
        const ak = placementSegmentKey(ev.id, a, i);
        const bk = placementSegmentKey(ev.id, b, i + 1);
        const ar = bySegmentKey.get(ak);
        const br = bySegmentKey.get(bk);
        if (!ar || !br) continue;
        const ag = calcBarXW({ startAt: a.startAt, endAt: a.endAt, from, dayWidth, canvasWidth, timeMode: timelineTimeMode });
        const bg = calcBarXW({ startAt: b.startAt, endAt: b.endAt, from, dayWidth, canvasWidth, timeMode: timelineTimeMode });
        if (!ag || !bg) continue;
        const x1 = ag.x + ag.w;
        const y1 = (hangarOffsets[ar.rowIdx] ?? 0) + ganttBarBandHeight / 2;
        const x2 = bg.x;
        const y2 = (hangarOffsets[br.rowIdx] ?? 0) + ganttBarBandHeight / 2;
        links.push({
          key: `${ak}->${bk}`,
          eventId: ev.id,
          x1,
          y1,
          x2,
          y2,
          d: placementLinkPath(x1, y1, x2, y2),
          color: placementLinkColor(aircraftTypeMarkColor(ev, aircraftPaletteMap))
        });
      }
    }
    return links;
  }, [groupMode, hangarStandRows, events, from, dayWidth, canvasWidth, aircraftPaletteMap, ganttBarBandHeight, showGanttNotes, timelineTimeMode]);

  /** Выбранное событие для связок: открытая карточка с id. */
  const selectedPlacementEventId = editorOpen && draft?.id ? draft.id : null;
  const parkedDirtyIds = useMemo(() => new Set(parkedDirtyEventIds(parkedSessions)), [parkedSessions]);

  const visiblePlacementLinks = useMemo(() => {
    if (showAllPlacementLinks) return placementLinks;
    if (!selectedPlacementEventId) return [];
    return placementLinks.filter((l) => l.eventId === selectedPlacementEventId);
  }, [placementLinks, selectedPlacementEventId, showAllPlacementLinks]);

  /** Idle-маркеры разрыва: next/prev label по segmentKey. */
  const placementBridgeBySegmentKey = useMemo(() => {
    const m = new Map<string, { nextLabel?: string; prevLabel?: string }>();
    if (groupMode !== "HANGAR_STAND") return m;
    for (const ev of events) {
      const placements = ev.placements ?? [];
      if (placements.length < 2) continue;
      const sorted = sortEventPlacements(placements);
      for (let i = 0; i < sorted.length; i++) {
        const cur = sorted[i]!;
        const key = placementSegmentKey(ev.id, cur, i);
        const prev = i > 0 ? sorted[i - 1] : null;
        const next = i < sorted.length - 1 ? sorted[i + 1] : null;
        m.set(key, {
          prevLabel: prev ? formatPlacementBridgeLabel(prev, hangarMetaById) : undefined,
          nextLabel: next ? formatPlacementBridgeLabel(next, hangarMetaById) : undefined
        });
      }
    }
    return m;
  }, [groupMode, events, hangarMetaById]);

  const extraOptionsByKey = useMemo(() => {
    const options = new Map<string, Array<{ id: string; label: string }>>();
    for (const ef of extraFilters) {
      if (extraKindByKey.get(ef.key) !== "list") continue;
      const values = new Set<string>();
      for (const ev of events) {
        if (!eventPassesExtraFilters(ev, ef.key)) continue;
        if (!eventMatchesGanttFilters(ev, ganttFilters)) continue;
        const text = displayFieldValue(eventFieldRaw(ev, ef.key, primaryByEventId), "text");
        if (text) values.add(text);
      }
      options.set(
        ef.key,
        Array.from(values)
          .sort((a, b) => a.localeCompare(b, "ru"))
          .map((value) => ({ id: value, label: value }))
      );
    }
    return options;
  }, [extraFilters, extraKindByKey, events, ganttFilters, primaryByEventId, eventPassesExtraFilters]);

  useEffect(() => {
    // Пока значения каталога не загрузились, не сбрасываем уже выбранное.
    if (extraPrimaryKeys.length > 0 && !primaryQ.data) return;
    if (events.length === 0) return;
    setExtraFilters((arr) => {
      let changed = false;
      const next = arr.map((ef) => {
        if (extraKindByKey.get(ef.key) !== "list" || ef.selected.length === 0) return ef;
        const available = new Set((extraOptionsByKey.get(ef.key) ?? []).map((option) => option.id));
        const selected = ef.selected.filter((value) => available.has(value));
        if (selected.length === ef.selected.length) return ef;
        changed = true;
        return { ...ef, selected };
      });
      return changed ? next : arr;
    });
  }, [events.length, extraKindByKey, extraOptionsByKey, extraPrimaryKeys.length, primaryQ.data]);

  const exportEvents = useMemo(() => {
    return events.filter((e) => eventMatchesGanttFilters(e, ganttFilters) && eventPassesExtraFilters(e));
  }, [events, ganttFilters, eventPassesExtraFilters]);

  useEffect(() => {
    const visible = new Set(exportEvents.map((e) => e.id));
    setSelectedTableEventIds((ids) => {
      const next = ids.filter((id) => visible.has(id));
      return next.length === ids.length ? ids : next;
    });
  }, [exportEvents]);

  const visibleEvents = useMemo(() => exportEvents.filter((e) => e.status !== "CANCELLED"), [exportEvents]);

  const slotHistogram = useMemo(() => {
    if (groupMode !== "HANGAR_STAND") return [];

    const buckets: Array<{ key: string; label: string; left: number; width: number; occupied: number; start: dayjs.Dayjs; end: dayjs.Dayjs }> = [];
    const eventIntervals = visibleEvents.map((ev) => drawnBarIntervals(ev, ganttDisplayMode, dndActive));
    let cursor = startOfScale(from, minorScale);
    const limit = to;

    while (cursor.valueOf() < limit.valueOf()) {
      const bucketStart = cursor;
      const bucketEnd = addScale(cursor, minorScale);
      const visibleStart = bucketStart.valueOf() < from.valueOf() ? from : bucketStart;
      const visibleEnd = bucketEnd.valueOf() > to.valueOf() ? to : bucketEnd;
      let occupied = 0;
      const bucketStartMs = visibleStart.valueOf();
      const bucketEndMs = visibleEnd.valueOf();

      for (const intervals of eventIntervals) {
        const overlapsBucket = intervals.some((interval) => {
          const startMs = timelineDate(interval.startAt, timelineTimeMode).valueOf();
          const endMs = timelineDate(interval.endAt, timelineTimeMode).valueOf();
          return Number.isFinite(startMs) && Number.isFinite(endMs) && startMs < bucketEndMs && endMs > bucketStartMs;
        });
        if (overlapsBucket) occupied += 1;
      }

      const left = Math.max(0, visibleStart.diff(from, "day", true) * dayWidth);
      const width = Math.max(1, visibleEnd.diff(visibleStart, "day", true) * dayWidth);
      buckets.push({
        key: bucketStart.toISOString(),
        label: histogramLabelForScale(bucketStart, minorScale),
        left,
        width,
        occupied,
        start: bucketStart,
        end: bucketEnd
      });
      cursor = bucketEnd;
    }
    return buckets;
  }, [groupMode, minorScale, visibleEvents, from, to, dayWidth, timelineTimeMode, ganttDisplayMode, dndActive]);

  const slotHistogramMaxOccupied = useMemo(
    () => Math.max(1, ...slotHistogram.map((bucket) => bucket.occupied)),
    [slotHistogram]
  );

  const hasEdgeTimeLabelCollision = useCallback(
    (rowEvents: PlacedEvent[], current: EventRow, targetStartAt: string, targetEndAt: string, labelLeft: number, labelRight: number) => {
      for (const item of rowEvents) {
        const ev = item.ev;
        const displayPeriod = dndActive ? { startAt: ev.startAt, endAt: ev.endAt, source: "Опер." as const } : displayPeriodForMode(ev, ganttDisplayMode);
        const intervals = [displayPeriod];
        if (!dndActive && ganttDisplayMode === "PLAN_FACT" && ev.actualStartAt && ev.actualEndAt) {
          intervals.push({ startAt: ev.actualStartAt, endAt: ev.actualEndAt, source: "Факт" as const });
        }

        for (const interval of intervals) {
          const isTarget =
            (ev.segmentKey ?? ev.id) === (current.segmentKey ?? current.id) &&
            interval.startAt === targetStartAt &&
            interval.endAt === targetEndAt;
          if (isTarget) continue;
          const seg = calcBarXW({ startAt: interval.startAt, endAt: interval.endAt, from, dayWidth, canvasWidth, timeMode: timelineTimeMode });
          if (!seg) continue;
          if (labelRight > seg.x - 2 && labelLeft < seg.x + seg.w + 2) return true;
        }
      }
      return false;
    },
    [canvasWidth, dayWidth, dndActive, from, ganttDisplayMode, timelineTimeMode]
  );

  const renderExitTimeLabel = useCallback(
    (rowEvents: PlacedEvent[], ev: EventRow, seg: { x: number; w: number }, targetStartAt: string, targetEndAt: string, targetIsFact: boolean) => {
      if (!canShowBarEdgeTimeLabel(minorScale)) return null;
      const labelLeft = seg.x + seg.w + EXIT_TIME_LABEL_GAP;
      const labelRight = labelLeft + EXIT_TIME_LABEL_WIDTH;
      if (labelRight > canvasWidth - 2) return null;
      if (hasEdgeTimeLabelCollision(rowEvents, ev, targetStartAt, targetEndAt, labelLeft, labelRight)) return null;
      const top = ganttDisplayMode === "PLAN_FACT" ? (targetIsFact ? 34 : 8) : 14;
      return (
        <span
          className={`exitTimeLabel${targetIsFact ? " exitTimeLabelFact" : ""}`}
          style={{ left: labelLeft - paneLeftRef.current, top, width: EXIT_TIME_LABEL_WIDTH }}
          title={exitTimeTitle(ev, timelineTimeMode)}
        >
          {exitTimeLabel(ev, timelineTimeMode)}
        </span>
      );
    },
    [canvasWidth, ganttDisplayMode, hasEdgeTimeLabelCollision, minorScale, timelineTimeMode]
  );

  const renderEntryTimeLabel = useCallback(
    (rowEvents: PlacedEvent[], ev: EventRow, seg: { x: number; w: number }, targetStartAt: string, targetEndAt: string, targetIsFact: boolean) => {
      if (!canShowBarEdgeTimeLabel(minorScale)) return null;
      const labelRight = seg.x - ENTRY_TIME_LABEL_GAP;
      const labelLeft = labelRight - ENTRY_TIME_LABEL_WIDTH;
      if (labelLeft < 2) return null;
      if (hasEdgeTimeLabelCollision(rowEvents, ev, targetStartAt, targetEndAt, labelLeft, labelRight)) return null;
      const top = ganttDisplayMode === "PLAN_FACT" ? (targetIsFact ? 34 : 8) : 14;
      return (
        <span
          className={`entryTimeLabel${targetIsFact ? " entryTimeLabelFact" : ""}`}
          style={{ left: labelLeft - paneLeftRef.current, top, width: ENTRY_TIME_LABEL_WIDTH }}
          title={entryTimeTitle(ev, timelineTimeMode)}
        >
          {entryTimeLabel(ev, timelineTimeMode)}
        </span>
      );
    },
    [ganttDisplayMode, hasEdgeTimeLabelCollision, minorScale, timelineTimeMode]
  );

  const cancelledAircraftRows = useMemo(() => {
    if (groupMode !== "AIRCRAFT" || !showCancelledOnGantt) return [];
    const cancelled = exportEvents.filter((e) => e.status === "CANCELLED");
    return packOverlapsIntoLanes(cancelled, (ev) => eventPackRangeMs(ev, ganttDisplayMode)).map((events, i) => ({
      key: `cancelled-aircraft:lane:${i}`,
      label: overlapLaneAxisLabel("Отменено", i),
      title: overlapLaneAxisTitle("Отменено", i),
      subLabel: "Не участвует в рабочем размещении",
      events
    }));
  }, [groupMode, exportEvents, ganttDisplayMode, showCancelledOnGantt]);

  const aircraftRows = useMemo(() => {
    const hangarSortMetaById = new Map(
      [...hangarMetaById.entries()].map(([id, meta]) => [id, { name: meta.name, isApron: apronHangarIds.has(id) }])
    );
    const orderedEvents =
      aircraftRowSort === "hangar-stand"
        ? sortAircraftEventsByHangarStand(visibleEvents, (ev) =>
            aircraftRowSortKey(ev, hangarMetaById, hangarSortMetaById)
          )
        : visibleEvents;
    return [
      ...orderedEvents.map((ev) => {
        const segments = eventSegmentsForHangarRows(ev);
        const fullSub = aircraftAxisSubLabel(ev, false, hangarMetaById) || formatRowLabel(ev) || ev.title;
        const axisSub = aircraftAxisSubLabel(ev, preferAxisCodes, hangarMetaById) || formatRowLabel(ev) || ev.title;
        return {
          key: ev.id,
          label: eventAircraftLabel(ev),
          subLabel: axisSub,
          title: preferAxisCodes ? `${eventAircraftLabel(ev)} • ${fullSub}` : undefined,
          events: segments.map((segment) => ({ ev: segment } as PlacedEvent))
        };
      }),
      ...cancelledAircraftRows
    ];
  }, [visibleEvents, cancelledAircraftRows, hangarMetaById, apronHangarIds, preferAxisCodes, aircraftRowSort]);

  const ganttDiagramRows = groupMode === "AIRCRAFT" ? aircraftRows : hangarStandRows;

  const onGanttDiagramContextMenu = (e: ReactMouseEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setTimelineScaleMenu(null);
    setAxisSortMenu(null);
    if (!canEditEventsEffective || copySelectMode) return;

    const target = e.target as HTMLElement | null;
    const right = bodyScrollRef.current;
    const rect = right?.getBoundingClientRect();
    const onTimeline = Boolean(rect && e.clientX >= rect.left && e.clientX <= rect.right);
    let startAtLocal: string | undefined;
    let endAtLocal: string | undefined;
    let startMs: number | null = null;
    if (onTimeline && rect && right) {
      const px = pointerContentOffset(e.clientX, rect.left, right.scrollLeft);
      const snapMs = 15 * 60 * 1000;
      startMs = Math.round(timelineMsAtX(from, px, dayWidth) / snapMs) * snapMs;
      startAtLocal = toInputLocal(new Date(startMs));
      endAtLocal = toInputLocal(new Date(startMs + GANTT_MS_PER_DAY));
    }

    const rowKey = target?.closest?.("[data-gantt-row]")?.getAttribute("data-gantt-row") ?? "";
    const row = rowKey ? ganttDiagramRows.find((item) => item.key === rowKey) : undefined;
    const hangarRow = row && "kind" in row ? row : null;
    const clickedEventId = target?.closest?.("[data-event-id]")?.getAttribute("data-event-id") ?? "";
    const clickedEv = clickedEventId ? events.find((ev) => ev.id === clickedEventId) : undefined;
    const rowEvent =
      groupMode === "AIRCRAFT" && rowKey
        ? events.find((ev) => ev.id === rowKey) ??
          ((row?.events?.[0] as { ev?: EventRow } | undefined)?.ev as EventRow | undefined)
        : undefined;
    const sourceEv = clickedEv ?? rowEvent;
    const placeFromRow: GanttCreatePlace = {
      hangarId: String(hangarRow?.hangarId ?? ""),
      layoutId: String(hangarRow?.layoutId ?? ""),
      standId: String(hangarRow?.standId ?? "")
    };
    const placeFromEvent = sourceEv ? ganttCreatePlaceAtMs(sourceEv, startMs) : { hangarId: "", layoutId: "", standId: "" };
    const hangarId = placeFromRow.hangarId || placeFromEvent.hangarId;
    const layoutId = placeFromRow.hangarId ? placeFromRow.layoutId : placeFromEvent.layoutId;
    const standId = placeFromRow.hangarId ? placeFromRow.standId : placeFromEvent.standId;
    const aircraftId = String(sourceEv?.aircraft?.id ?? "");

    openEditorForNew({
      startAtLocal,
      endAtLocal,
      hangarId,
      layoutId,
      standId,
      aircraftId
    });
  };
  const ganttRowHeights = useMemo(
    () =>
      ganttDiagramRows.map((row) =>
        ganttBarBandHeight + (showGanttNotes && rowHasGanttNotes(row.events ?? []) ? GANTT_NOTES_BAND : 0)
      ),
    [ganttDiagramRows, ganttBarBandHeight, showGanttNotes]
  );
  const ganttRowOffsets = useMemo(() => buildGanttRowOffsets(ganttRowHeights), [ganttRowHeights]);
  ganttRowOffsetsRef.current = ganttRowOffsets;
  virtInputRef.current = {
    canvasWidth,
    rowCount: ganttDiagramRows.length,
    rowHeight: ganttBarBandHeight,
    rowOffsets: ganttRowOffsets,
    enabled: panelView === "DIAGRAM"
  };

  useLayoutEffect(() => {
    virtInputRef.current = {
      canvasWidth,
      rowCount: ganttDiagramRows.length,
      rowHeight: ganttBarBandHeight,
      rowOffsets: ganttRowOffsets,
      enabled: panelView === "DIAGRAM"
    };
    flushGanttVirt(true);
  }, [canvasWidth, ganttBarBandHeight, ganttRowOffsets, ganttDiagramRows.length, panelView, fitLayoutEpoch, groupMode, showGanttNotes, flushGanttVirt]);

  const aircraftTypeById = useMemo(() => {
    const m = new Map<string, AircraftTypeRef>();
    for (const t of aircraftTypesQ.data ?? []) m.set(t.id, t);
    return m;
  }, [aircraftTypesQ.data]);

  const operatorNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const o of operatorsQ.data ?? []) {
      if (o.id && !m.has(o.id)) m.set(o.id, o.name);
    }
    for (const a of aircraftQ.data ?? []) {
      if (a.operator?.id && !m.has(a.operator.id)) m.set(a.operator.id, a.operator.name);
    }
    return m;
  }, [aircraftQ.data, operatorsQ.data]);

  const reportRows = useMemo(() => {
    return [...exportEvents]
      .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt) || a.title.localeCompare(b.title, "ru"))
      .map((ev) => {
        const start = dayjs(ev.startAt);
        const end = dayjs(ev.endAt);
        const durationHours = Math.max(0, end.diff(start, "minute")) / 60;
        const rangeStartMs = Math.max(start.valueOf(), from.valueOf());
        const rangeEndMs = Math.min(end.valueOf(), to.valueOf());
        const rangeDurationHours =
          start.isValid() && end.isValid() && rangeEndMs > rangeStartMs ? (rangeEndMs - rangeStartMs) / (60 * 60 * 1000) : 0;
        const rangeStart = dayjs(rangeStartMs);
        const rangeEnd = dayjs(rangeEndMs);
        const budgetHours = tatHours(ev.budgetStartAt, ev.budgetEndAt);
        const actualHours = tatHours(ev.actualStartAt, ev.actualEndAt);
        const towSegments = ev.towSegments ?? [];
        const placements = ev.placements ?? [];
        return {
          "Название": ev.title,
          "Борт": eventAircraftLabel(ev),
          "Оператор": eventOperatorLabel(ev, operatorNameById),
          "Тип ВС": eventAircraftTypeLabel(ev, aircraftTypeById),
          "Тип события": ev.eventType?.name ?? "—",
          "Уровень": LEVEL_LABEL[ev.level] ?? ev.level,
          "Статус": statusCatalogLabel(ev.status, statusCatalog),
          "Тип планирования": PLANNING_KIND_LABEL[eventPlanningKind(ev)] ?? eventPlanningKind(ev),
          "Начало": toExcelDate(ev.startAt),
          "Окончание": toExcelDate(ev.endAt),
          "DeadLine": toExcelDeadline(ev.deadlineAt),
          "Оперативный TAT, часов": Number(durationHours.toFixed(2)),
          "Оперативный TAT, дней": Number((durationHours / 24).toFixed(2)),
          "Начало в выбранном периоде": rangeDurationHours > 0 ? rangeStart.toDate() : "",
          "Окончание в выбранном периоде": rangeDurationHours > 0 ? rangeEnd.toDate() : "",
          "TAT в выбранном периоде, часов": Number(rangeDurationHours.toFixed(2)),
          "TAT в выбранном периоде, дней": Number((rangeDurationHours / 24).toFixed(2)),
          "Бюджетное начало": toExcelDate(ev.budgetStartAt),
          "Бюджетное окончание": toExcelDate(ev.budgetEndAt),
          "Бюджетный TAT, часов": budgetHours == null ? "" : Number(budgetHours.toFixed(2)),
          "Фактическое начало": toExcelDate(ev.actualStartAt),
          "Фактическое окончание": toExcelDate(ev.actualEndAt),
          "Фактический TAT, часов": actualHours == null ? "" : Number(actualHours.toFixed(2)),
          "Отклонение факт/оператив, часов": actualHours == null ? "" : Number((actualHours - durationHours).toFixed(2)),
          "Отклонение факт/бюджет, часов": actualHours == null || budgetHours == null ? "" : Number((actualHours - budgetHours).toFixed(2)),
          "Год начала": start.isValid() ? start.format("YYYY") : "—",
          "Квартал начала": start.isValid() ? `Q${Math.floor(start.month() / 3) + 1}` : "—",
          "Месяц начала": start.isValid() ? start.format("YYYY-MM") : "—",
          "Ангар": ev.hangar?.name ?? "—",
          "Вариант размещения": ev.layout?.name ?? "—",
          "Место": ev.reservation?.stand?.code ?? "—",
          "Место назначено": ev.reservation?.stand ? "Да" : "Нет",
          "Этапов размещения": placements.length || 1,
          "Интервалы размещения": placements
            .map((p, idx) => {
              const place = p.origin === "AUTO_GAP" ? "без ангара (авто)" : p.stand?.code ?? p.layout?.name ?? p.hangar?.name ?? "без места";
              return `${idx + 1}. ${formatExportDate(p.startAt)} – ${formatExportDate(p.endAt)} · ${place}`;
            })
            .join("; "),
          "Буксировок": towSegments.length,
          "Интервалы буксировок": towSegments
            .map((t) => `${formatExportDate(t.startAt)} – ${formatExportDate(t.endAt)}`)
            .join("; "),
          "Примечание": String(ev.notes ?? ""),
          "Комментарий": String(ev.comment ?? ""),
          "ID события": ev.id
        };
      });
  }, [exportEvents, aircraftTypeById, operatorNameById, from, to]);

  const exportBaseName = `gantt-${rangeFromApplied}-${rangeToApplied}`;
  const reportMeta = [
    `Период: ${timelineDate(rangeFromApplied, timelineTimeMode).format("DD.MM.YYYY")} – ${timelineDate(rangeToApplied, timelineTimeMode).format("DD.MM.YYYY")}`,
    `Шкала: ${ZOOM_LABEL[majorScale]} / ${ZOOM_LABEL[minorScale]}${fitWidth ? " (по ширине)" : ""}`,
    `Время: ${timelineTimeMode}`,
    `Вид: ${ganttDisplayMode === "CURRENT" ? "Текущий график" : "План-факт"}`,
    `Группировка: ${groupMode === "AIRCRAFT" ? "Борт / событие" : "Ангар / место"}`,
    `Контур: ${activeSandbox ? `песочница «${activeSandbox.name}»` : "рабочий контур"}`,
    `Событий: ${reportRows.length}`
  ];

  const exportTableXlsx = () => {
    if (reportRows.length === 0) return;
    const ws = XLSX.utils.json_to_sheet(reportRows, { cellDates: true });
    const columns = Object.keys(reportRows[0] ?? {});
    ws["!cols"] = columns.map((key) => ({
      wch: Math.min(42, Math.max(12, key.length + 4))
    }));
    const dateColumns = new Set([
      "Начало",
      "Окончание",
      "DeadLine",
      "Начало в выбранном периоде",
      "Окончание в выбранном периоде",
      "Бюджетное начало",
      "Бюджетное окончание",
      "Фактическое начало",
      "Фактическое окончание"
    ]);
    const range = ws["!ref"] ? XLSX.utils.decode_range(ws["!ref"]) : null;
    if (range) {
      for (const [idx, key] of columns.entries()) {
        if (!dateColumns.has(key)) continue;
        for (let row = range.s.r + 1; row <= range.e.r; row++) {
          const cell = ws[XLSX.utils.encode_cell({ r: row, c: idx })];
          if (cell && cell.t === "d") cell.z = key === "DeadLine" ? "dd.mm.yyyy" : "dd.mm.yyyy hh:mm";
        }
      }
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "События");
    XLSX.writeFile(wb, `${exportBaseName}-events.xlsx`);
  };

  const exportTablePdf = () => {
    if (reportRows.length === 0) return;
    const columns = Object.keys(reportRows[0] ?? {});
    const header = columns.map((c) => `<th>${htmlEscape(c)}</th>`).join("");
    const body = reportRows
      .map((row) => `<tr>${columns.map((c) => `<td>${htmlEscape(formatReportCell((row as any)[c], c))}</td>`).join("")}</tr>`)
      .join("");
    openPrintableDocument(
      "Отчёт по событиям Гантта",
      `<h1>Отчёт по событиям Гантта</h1>
       <div class="meta">${reportMeta.map(htmlEscape).join(" · ")}</div>
       <table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table>
       <div class="hint">Для сохранения выберите в диалоге печати «Сохранить в PDF».</div>`
    );
  };

  const exportGanttPdf = () => {
    const rows = groupMode === "AIRCRAFT" ? aircraftRows : hangarStandRows;
    const rowsWithEvents = rows.filter((r) => r.events.length > 0);
    if (rowsWithEvents.length === 0) return;

    const labelW = 210;
    const chartW = 1180;
    const rowH = ganttDisplayMode === "PLAN_FACT" ? 58 : 30;
    const headerH = 58;
    const height = headerH + rowsWithEvents.length * rowH + 22;
    const width = labelW + chartW + 24;
    const rangeMs = Math.max(1, to.valueOf() - from.valueOf());
    const xFor = (v: string) => labelW + ((timelineDate(v, timelineTimeMode).valueOf() - from.valueOf()) / rangeMs) * chartW;
    const tickStep = Math.max(1, Math.ceil(ticks.length / 18));

    const grid = ticks
      .filter((_t, idx) => idx % tickStep === 0)
      .map((t) => {
        const x = labelW + ((t.at.valueOf() - from.valueOf()) / rangeMs) * chartW;
        const line = showGanttGrid
          ? `<line x1="${x.toFixed(1)}" y1="36" x2="${x.toFixed(1)}" y2="${height - 14}" stroke="#e2e8f0" />`
          : "";
        return `${line}
          <text x="${(x + 3).toFixed(1)}" y="28" font-size="9" fill="#64748b">${htmlEscape(t.minorLabel)}</text>`;
      })
      .join("");

    const rowSvg = rowsWithEvents
      .map((r, idx) => {
        const y = headerH + idx * rowH;
        const bars = r.events
          .map(({ ev }) => {
            const displayPeriod = displayPeriodForMode(ev, ganttDisplayMode);
            const x = clamp(xFor(displayPeriod.startAt), labelW, labelW + chartW);
            const right = clamp(xFor(displayPeriod.endAt), labelW, labelW + chartW);
            const w = Math.max(2, right - x);
            const outsideHangar = groupMode === "AIRCRAFT" && eventBarOutsideHangar(withApronHangarFlag(ev, apronHangarIds));
            const fill =
              ev.status === "CANCELLED"
                ? "#94a3b8"
                : occupancyEventBarColor(ev) ??
                  ganttAircraftBarColor(ev.status, outsideHangar, aircraftTypeMarkColor(ev, aircraftPaletteMap));
            const labelFill = outsideHangar && ev.status !== "CANCELLED" && ev.status !== "DELETED" ? "#0f172a" : "#ffffff";
            const stroke = "#000000";
            const stripe = ganttStatusStripeColor(ev.status, statusCatalog);
            const label = compactBarLabel(ev);
            const actualSvg =
              ganttDisplayMode === "PLAN_FACT" && ev.actualStartAt && ev.actualEndAt
                ? (() => {
                    const ax = clamp(xFor(ev.actualStartAt), labelW, labelW + chartW);
                    const ar = clamp(xFor(ev.actualEndAt), labelW, labelW + chartW);
                    const aw = Math.max(2, ar - ax);
                    const tone = factTone(ev);
                    const factFill = tone === "bad" ? "#dc2626" : tone === "warn" ? "#f97316" : "#16a34a";
                    const tatLabel = factTatLabel(ev);
                    const overrunText =
                      tatLabel && aw > 72
                        ? `<text x="${(ax + 4).toFixed(1)}" y="${y + 44}" font-size="8" font-weight="700" fill="#ffffff">${htmlEscape(tatLabel)}</text>`
                        : "";
                    return `<rect x="${ax.toFixed(1)}" y="${y + 29}" width="${aw.toFixed(1)}" height="22" rx="8" fill="${factFill}" opacity="0.95" />${overrunText}`;
                  })()
                : "";
            const barY = ganttDisplayMode === "PLAN_FACT" ? y + 5 : y + 6;
            const barH = ganttDisplayMode === "PLAN_FACT" ? 22 : 18;
            const stripeSvg = stripe
              ? `<rect x="${x.toFixed(1)}" y="${(barY + barH - 3).toFixed(1)}" width="${w.toFixed(1)}" height="3" fill="${htmlEscape(stripe)}" />`
              : "";
            return `<rect x="${x.toFixed(1)}" y="${barY}" width="${w.toFixed(1)}" height="${barH}" rx="5" fill="${htmlEscape(fill)}" stroke="${stroke}" stroke-width="2" opacity="${ev.status === "CANCELLED" ? "0.55" : "0.88"}" />
              ${stripeSvg}
              ${actualSvg}
              ${w > 80 ? `<text x="${(x + 6).toFixed(1)}" y="${ganttDisplayMode === "PLAN_FACT" ? y + 15 : y + 19}" font-size="9" fill="${labelFill}">${htmlEscape(label.slice(0, 58))}</text>` : ""}`;
          })
          .join("");
        const label = `${(r as any).label ?? "—"}${(r as any).subLabel ? ` · ${(r as any).subLabel}` : ""}`;
        return `<rect x="0" y="${y}" width="${width}" height="${rowH}" fill="${idx % 2 ? "#f8fafc" : "#ffffff"}" />
          <text x="10" y="${y + 19}" font-size="10" fill="#0f172a">${htmlEscape(label.slice(0, 42))}</text>
          <line x1="${labelW}" y1="${y}" x2="${labelW}" y2="${y + rowH}" stroke="#cbd5e1" />
          ${bars}`;
      })
      .join("");

    const svg = `<svg class="ganttSvg" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${width}" height="${height}" fill="#ffffff" />
      <text x="10" y="18" font-size="15" font-weight="700" fill="#0f172a">Диаграмма Гантта</text>
      <text x="10" y="36" font-size="10" fill="#475569">${htmlEscape(reportMeta.join(" · "))}</text>
      <line x1="${labelW}" y1="36" x2="${labelW + chartW}" y2="36" stroke="#cbd5e1" />
      ${grid}
      ${rowSvg}
    </svg>`;

    openPrintableDocument(
      "Диаграмма Гантта",
      `<h1>Диаграмма Гантта</h1>
       <div class="meta">${reportMeta.map(htmlEscape).join(" · ")}</div>
       ${svg}
       <div class="hint">Для сохранения выберите в диалоге печати «Сохранить в PDF».</div>`
    );
  };

  const applyRangePreset = (direction: "past" | "future", daysCount: number) => {
    const today = dayjs();
    if (direction === "past") {
      const rf = today.subtract(daysCount, "day").format("YYYY-MM-DD");
      setRangeFromInput(rf);
      setRangeFromApplied(rf);
    } else {
      const rt = today.add(daysCount, "day").format("YYYY-MM-DD");
      setRangeToInput(rt);
      setRangeToApplied(rt);
    }
    setRangeError(null);
  };

  const applyManualRange = () => {
    if (!isValidDateInput(rangeFromInput) || !isValidDateInput(rangeToInput)) {
      setRangeError("Укажите корректный период.");
      return;
    }
    if (dayjs(rangeFromInput).isAfter(dayjs(rangeToInput))) {
      setRangeError("Дата начала не может быть позже даты окончания.");
      return;
    }
    setRangeFromApplied(rangeFromInput);
    setRangeToApplied(rangeToInput);
    setRangeError(null);
  };

  const pastRangePresets = [
    { label: "-7 дн", days: 7 },
    { label: "-30 дн", days: 30 },
    { label: "-3 мес", days: 90 },
    { label: "-год", days: 365 }
  ];
  const futureRangePresets = [
    { label: "+7 дн", days: 7 },
    { label: "+30 дн", days: 30 },
    { label: "+3 мес", days: 90 },
    { label: "+год", days: 365 }
  ];

  const periodChipLabel = `${dayjs.utc(rangeFromApplied).format("DD.MM.YY")} – ${dayjs.utc(rangeToApplied).format("DD.MM.YY")}`;

  const iconFilterCount =
    filterPlanningKinds.length +
    filterLineBases.length +
    (showCancelledOnGantt ? 0 : 1) +
    (showGanttNotes ? 1 : 0);

  const tileLabel = (id: string) => {
    const labels: Record<string, string> = {
      reset: "Сброс",
      copy: "Копия",
      create: "Создать",
      dnd: "DnD",
      view: "Вид",
      inds: "Иконки",
      period: "Период",
      hangar: "Ангар",
      "aircraft-type": "Тип ВС",
      aircraft: "Борт",
      "event-type": "Тип события",
      workshop: "Цех",
      status: "Статус",
      cursor: "Курсор",
      "add-field": "+ Поле"
    };
    if (labels[id]) return labels[id];
    if (id.startsWith("extra:")) return catalogFieldTitle(fieldByKey.get(id.slice(6)), id.slice(6));
    return "Фильтр";
  };

  const toolbarContentFloor = () => {
    const toolbar = toolbarRef.current;
    return toolbar ? toolbarContentBottom(toolbar, false, 8) : 60;
  };

  const setTileDropTarget = (row: number, index: number) => {
    const current = tileDropRef.current;
    if (current?.row === row && current.index === index) return;
    const next = { row, index };
    tileDropRef.current = next;
    setTileDrop(next);
  };

  const tileDropAt = (clientX: number, clientY: number, dragId: string) => {
    const toolbar = toolbarRef.current;
    if (!toolbar) return null;
    const rows = Array.from(toolbar.querySelectorAll<HTMLElement>(".ganttToolbarRow")).filter(
      (el) => getComputedStyle(el).display !== "none"
    );
    if (!rows.length) return { row: 0, index: 0 };
    const lastRect = rows[rows.length - 1].getBoundingClientRect();
    // Ниже последней строки — новая строка, даже если на текущих строках ещё есть место.
    if (clientY > lastRect.bottom + 8) {
      const lastHasTiles = Boolean(rows[rows.length - 1].querySelector(":scope > [data-tile]"));
      return { row: lastHasTiles ? rows.length : rows.length - 1, index: 0 };
    }
    const rowEl = rows.find((el) => {
      const rect = el.getBoundingClientRect();
      return clientY >= rect.top - 12 && clientY <= rect.bottom + 12;
    }) ?? rows[clientY < (rows[0]?.getBoundingClientRect().bottom ?? 0) ? 0 : rows.length - 1];
    if (!rowEl) return null;
    const row = Math.max(0, rows.indexOf(rowEl));
    const tiles = Array.from(rowEl.querySelectorAll<HTMLElement>(":scope > [data-tile]"))
      .filter((el) => el.dataset.tile !== dragId);
    const line = tiles.filter((el) => {
      const rect = el.getBoundingClientRect();
      return clientY >= rect.top - 8 && clientY <= rect.bottom + 8;
    });
    const candidates = line.length ? line : tiles;
    let localIndex = candidates.length;
    for (let i = 0; i < candidates.length; i++) {
      const rect = candidates[i].getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2) {
        localIndex = i;
        break;
      }
    }
    const target = candidates[Math.min(localIndex, Math.max(candidates.length - 1, 0))];
    const index = !target ? 0 : tiles.indexOf(target) + (localIndex === candidates.length ? 1 : 0);
    return { row, index };
  };

  const finishTileDrag = (commit: boolean) => {
    const drag = tileDragRef.current;
    const target = tileDropRef.current;
    tileDragRef.current = null;
    tileDropRef.current = null;
    setDraggingTileId(null);
    setTileDrop(null);
    setTileGhost(null);
    if (commit && drag?.active && target) {
      setTileRows((rows) => moveToolbarTile(rows, drag.id, target.row, target.index));
    }
  };

  const onTilePointerDown = (id: string) => (e: ReactPointerEvent<HTMLElement>) => {
    if (!toolbarEditing || e.button !== 0) return;
    const handle = e.currentTarget;
    const target = e.target as HTMLElement;
    const interactive = target.closest("button, input, select, textarea, a, .msdRoot, .ssdRoot");
    if (interactive && interactive !== handle) return;
    tileDragRef.current = { id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, active: false };
    handle.setPointerCapture(e.pointerId);
  };

  const onTilePointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = tileDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const moved = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
    if (!drag.active && moved < 5) return;
    if (!drag.active) {
      drag.active = true;
      setDraggingTileId(drag.id);
    }
    e.preventDefault();
    setTileGhost({ x: e.clientX + 14, y: e.clientY + 16, label: tileLabel(drag.id) });
    const target = tileDropAt(e.clientX, e.clientY, drag.id);
    if (target) setTileDropTarget(target.row, target.index);
  };

  const onTilePointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = tileDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (drag.active) e.preventDefault();
    finishTileDrag(true);
  };

  const tileProps = (id: string) =>
    toolbarEditing
      ? {
          onPointerDown: onTilePointerDown(id),
          onPointerMove: onTilePointerMove,
          onPointerUp: onTilePointerUp,
          onPointerCancel: () => finishTileDrag(false)
        }
      : {};

  const onResizePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!toolbarEditing || !toolbarRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const startH = toolbarRef.current.getBoundingClientRect().height;
    toolbarResizeRef.current = { startY, startH };
    const onMove = (ev: PointerEvent) => {
      const start = toolbarResizeRef.current;
      if (!start) return;
      ev.preventDefault();
      const requested = Math.round(start.startH + ev.clientY - start.startY);
      const floor = toolbarContentFloor();
      const maxH = MAX_TOOLBAR_ROWS * TOOLBAR_ROW_HEIGHT + 24;
      const shrinking = ev.clientY <= start.startY;
      const next = shrinking
        ? Math.min(start.startH, Math.max(Math.min(floor, start.startH), requested))
        : Math.min(maxH, Math.max(floor, requested));
      setTileRows((rows) => {
        if (shrinking) return ensureTrailingDropRow(trimEmptyTileRows(rows));
        const occupied = occupiedTileRows(rows);
        const rowCount = Math.max(occupied + 1, Math.min(MAX_TOOLBAR_ROWS, Math.round(next / TOOLBAR_ROW_HEIGHT)));
        return rows.length === rowCount ? rows : resizeTileRows(rows, rowCount);
      });
      setToolbarHeight(next);
    };
    const onUp = () => {
      toolbarResizeRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const toolbar = toolbarRef.current;
      if (!toolbar) return;
      setToolbarHeight(toolbarContentBottom(toolbar, true));
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const activeFilterSummaryParts = useMemo(() => {
    const pick = (title: string, ids: string[], options: Array<{ id: string; label: string }>, maxNames = 2) => {
      if (!ids.length) return null;
      const byId = new Map(options.map((o) => [o.id, o.label] as const));
      const names = ids.map((id) => byId.get(id) ?? id);
      const text =
        names.length <= maxNames ? names.join(", ") : `${names.slice(0, maxNames).join(", ")} +${names.length - maxNames}`;
      return `${title}: ${text}`;
    };
    return [
      pick("Ангар", selectedHangarIds, smartFilterOptions.hangars),
      pick("Оператор", filterOperatorIds, smartFilterOptions.operators),
      pick("Тип ВС", filterAircraftTypeIds, smartFilterOptions.aircraftTypes),
      pick("Борт", filterAircraftIds, smartFilterOptions.aircraft),
      pick("Тип события", filterEventTypeIds, smartFilterOptions.eventTypes),
      pick("Цех", filterWorkshopIds, smartFilterOptions.workshops),
      pick("Статус", filterStatusIds, smartFilterOptions.statuses),
      filterPlanningKinds.length
        ? `Планирование: ${filterPlanningKinds.map((k) => (k === "PLANNED" ? "плановые" : "внеплановые")).join(", ")}`
        : null,
      filterLineBases.length ? `L/B: ${filterLineBases.map((k) => LINE_BASE_LABEL[k]).join(", ")}` : null,
      ...extraFilters.flatMap((ef) => {
        const kind = extraKindByKey.get(ef.key) ?? "text";
        if (!extraFilterActive(kind, ef)) return [];
        const title = catalogFieldTitle(fieldByKey.get(ef.key), ef.key);
        if (kind === "list") return [`${title}: ${ef.selected.slice(0, 2).join(", ")}${ef.selected.length > 2 ? ` +${ef.selected.length - 2}` : ""}`];
        if (kind === "bool") return [`${title}: ${ef.bool.join(", ")}`];
        if (kind === "text") return [`${title}: ${ef.text.trim()}`];
        const bits = [ef.from ? `от ${ef.from}` : "", ef.to ? `до ${ef.to}` : ""].filter(Boolean);
        return [`${title}: ${bits.join(" ")}`];
      }),
      showCancelledOnGantt ? null : "без отмененных"
    ].filter((x): x is string => Boolean(x));
  }, [
    selectedHangarIds,
    filterOperatorIds,
    filterAircraftTypeIds,
    filterAircraftIds,
    filterEventTypeIds,
    filterWorkshopIds,
    filterStatusIds,
    filterPlanningKinds,
    filterLineBases,
    smartFilterOptions,
    extraFilters,
    extraKindByKey,
    fieldByKey,
    showCancelledOnGantt
  ]);

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (selectedHangarIds.length) n += 1;
    if (filterOperatorIds.length) n += 1;
    if (filterAircraftTypeIds.length) n += 1;
    if (filterAircraftIds.length) n += 1;
    if (filterEventTypeIds.length) n += 1;
    if (filterWorkshopIds.length) n += 1;
    if (filterStatusIds.length) n += 1;
    if (filterPlanningKinds.length) n += 1;
    if (filterLineBases.length) n += 1;
    n += extraFilters.filter((ef) => extraFilterActive(extraKindByKey.get(ef.key) ?? "text", ef)).length;
    return n;
  }, [
    selectedHangarIds,
    filterOperatorIds,
    filterAircraftTypeIds,
    filterAircraftIds,
    filterEventTypeIds,
    filterWorkshopIds,
    filterStatusIds,
    filterPlanningKinds,
    filterLineBases,
    extraFilters,
    extraKindByKey
  ]);

  const ganttHeaderMetaParts = useMemo(() => {
    const parts = [
      `${dayjs.utc(rangeFromApplied).format("DD.MM.YYYY")} – ${dayjs.utc(rangeToApplied).format("DD.MM.YYYY")}`,
      `${ZOOM_LABEL[majorScale]} / ${ZOOM_LABEL[minorScale]}${fitWidth ? " · по ширине" : ""}`,
      ganttDisplayMode === "CURRENT" ? "Текущий график" : "План-факт",
      panelView === "TABLE" ? "Таблица" : groupMode === "AIRCRAFT" ? "Борт / событие" : "Ангар / место",
      ...activeFilterSummaryParts
    ];
    return parts;
  }, [
    rangeFromApplied,
    rangeToApplied,
    majorScale,
    minorScale,
    fitWidth,
    ganttDisplayMode,
    panelView,
    groupMode,
    activeFilterSummaryParts
  ]);

  const layoutsByHangar = useMemo(() => {
    const m = new Map<string, Layout[]>();
    const add = (layout: Layout | null | undefined) => {
      if (!layout?.id || !layout.hangarId) return;
      const arr = m.get(layout.hangarId) ?? [];
      if (arr.some((item) => item.id === layout.id)) return;
      arr.push(layout);
      m.set(layout.hangarId, arr);
    };
    for (const layout of allLayoutsQ.data ?? []) add(layout);
    if (selectedDraftEvent?.layout) add(selectedDraftEvent.layout as Layout);
    for (const placement of selectedDraftEvent?.placements ?? []) add(placement.layout as Layout | undefined);
    return m;
  }, [allLayoutsQ.data, selectedDraftEvent]);

  const standsByLayout = useMemo(() => {
    const m = new Map<string, Stand[]>();
    const add = (stand: Stand | null | undefined) => {
      if (!stand?.id || !stand.layoutId) return;
      const arr = m.get(stand.layoutId) ?? [];
      if (arr.some((item) => item.id === stand.id)) return;
      arr.push(stand);
      m.set(stand.layoutId, arr);
    };
    for (const stand of allStandsQ.data ?? []) add(stand);
    for (const placement of selectedDraftEvent?.placements ?? []) {
      const stand = placement.stand;
      if (!stand?.id) continue;
      add({
        id: stand.id,
        layoutId: placement.layoutId || placement.layout?.id || "",
        code: stand.code,
        name: stand.name || stand.code
      });
    }
    const reserved = selectedDraftEvent?.reservation?.stand;
    if (reserved?.id && draft?.layoutId) {
      add({ id: reserved.id, layoutId: draft.layoutId, code: reserved.code, name: reserved.code });
    }
    return m;
  }, [allStandsQ.data, selectedDraftEvent, draft?.layoutId]);

  const draftHangarAllowsPlacement = hangarAllowsStandPlacement(
    (hangarsQ.data ?? []).find((hangar) => hangar.id === draft?.hangarId) ?? { isPhysical: true }
  );

  const layoutSelectOptions = useMemo(() => {
    if (!draft || !draftHangarAllowsPlacement) return [];
    const source = layoutsForEditorQ.data ?? (allLayoutsQ.data ?? []).filter((layout) => layout.hangarId === draft.hangarId);
    const options = source.map((layout) => ({
      id: layout.id,
      label: `${layout.name}${layout.isCompatible === false ? " — недоступно для типа ВС" : ""}`,
      description: layout.standsSummary || undefined,
      disabled: layout.isCompatible === false
    }));
    if (draft.layoutId && !options.some((option) => option.id === draft.layoutId)) {
      const known =
        (selectedDraftEvent?.layout?.id === draft.layoutId ? selectedDraftEvent.layout.name : null) ||
        selectedDraftEvent?.placements?.find((placement) => placement.layout?.id === draft.layoutId)?.layout?.name ||
        "Схема";
      options.unshift({ id: draft.layoutId, label: known, description: undefined, disabled: false });
    }
    return options;
  }, [draft, draftHangarAllowsPlacement, layoutsForEditorQ.data, allLayoutsQ.data, selectedDraftEvent]);

  const standSelectOptions = useMemo(() => {
    if (!draft || !draftHangarAllowsPlacement) return [];
    const source = standsForEditorQ.data ?? (allStandsQ.data ?? []).filter((stand) => stand.layoutId === draft.layoutId);
    const options = source.map((stand) => ({
      id: stand.id,
      label: `${stand.name?.trim() || stand.code}${stand.isCompatible === false ? " — недоступно для типа ВС" : ""}`,
      disabled: stand.isCompatible === false
    }));
    if (draft.standId && !options.some((option) => option.id === draft.standId)) {
      const fromPlacement = selectedDraftEvent?.placements?.find((placement) => placement.stand?.id === draft.standId)?.stand;
      const reserved = selectedDraftEvent?.reservation?.stand;
      const known = fromPlacement?.name?.trim() || fromPlacement?.code || (reserved?.id === draft.standId ? reserved.code : "") || "Место";
      options.unshift({ id: draft.standId, label: known, disabled: false });
    }
    return options;
  }, [draft, draftHangarAllowsPlacement, standsForEditorQ.data, allStandsQ.data, selectedDraftEvent]);

  const setDraftPlacement = (clientKey: string, patch: Partial<PlacementDraft>) => {
    setDraft((d) => {
      if (!d) return d;
      return withDraftDisplayHangar(
        {
          ...d,
          placements: d.placements.map((p) =>
            p.clientKey === clientKey && p.origin !== "AUTO_GAP" ? { ...p, ...patch } : p
          )
        },
        hangarsQ.data ?? []
      );
    });
  };

  const setMultiPlacementMode = (enabled: boolean) => {
    setDraft((d) => {
      if (!d) return d;
      if (enabled) {
        const first = d.placements.find((placement) => placement.origin !== "AUTO_GAP") ?? {
          origin: "MANUAL" as const,
          startAtLocal: d.startAtLocal,
          endAtLocal: d.endAtLocal,
          budgetStartAtLocal: d.budgetStartAtLocal,
          budgetEndAtLocal: d.budgetEndAtLocal,
          actualStartAtLocal: d.actualStartAtLocal,
          actualEndAtLocal: d.actualEndAtLocal,
          hangarId: d.hangarId,
          layoutId: d.layoutId,
          standId: d.standId
        };
        return withDraftDisplayHangar(
          {
            ...d,
            multiPlacement: true,
            placements: [
              ensurePlacementClientKey({
                ...first,
                origin: "MANUAL",
                startAtLocal: d.startAtLocal,
                endAtLocal: d.endAtLocal,
                budgetStartAtLocal: d.budgetStartAtLocal,
                budgetEndAtLocal: d.budgetEndAtLocal,
                actualStartAtLocal: d.actualStartAtLocal,
                actualEndAtLocal: d.actualEndAtLocal
              })
            ]
          },
          hangarsQ.data ?? []
        );
      }
      const first = d.placements.find((placement) => placement.origin !== "AUTO_GAP");
      const display = draftDisplayHangarFields(d.placements, hangarsQ.data ?? []);
      const hangarId = display?.hangarId || first?.hangarId || d.hangarId;
      const layoutId = display?.layoutId || first?.layoutId || d.layoutId;
      const standId = display?.standId || first?.standId || d.standId;
      return {
        ...d,
        multiPlacement: false,
        hangarId,
        layoutId,
        standId,
        placements: [
          ensurePlacementClientKey({
            origin: "MANUAL",
            startAtLocal: d.startAtLocal,
            endAtLocal: d.endAtLocal,
            budgetStartAtLocal: first?.budgetStartAtLocal ?? d.budgetStartAtLocal,
            budgetEndAtLocal: first?.budgetEndAtLocal ?? d.budgetEndAtLocal,
            actualStartAtLocal: first?.actualStartAtLocal ?? d.actualStartAtLocal,
            actualEndAtLocal: first?.actualEndAtLocal ?? d.actualEndAtLocal,
            hangarId,
            layoutId,
            standId
          })
        ]
      };
    });
  };

  const addPlacementDraft = () => {
    setDraft((d) => {
      if (!d) return d;
      const manuals = manualPlacements(d.placements);
      const prev = manuals[manuals.length - 1];
      const startAtLocal = prev?.endAtLocal || d.startAtLocal;
      const endAtLocal =
        isValidDateTimeLocal(startAtLocal) && isValidDateTimeLocal(d.endAtLocal) && dayjs(d.endAtLocal).isAfter(dayjs(startAtLocal))
          ? d.endAtLocal
          : "";
      return withDraftDisplayHangar(
        {
          ...d,
          multiPlacement: true,
          placements: [
            ...manuals,
            ensurePlacementClientKey({
              origin: "MANUAL",
              startAtLocal,
              endAtLocal,
              budgetStartAtLocal: "",
              budgetEndAtLocal: "",
              actualStartAtLocal: "",
              actualEndAtLocal: "",
              hangarId: "",
              layoutId: "",
              standId: ""
            })
          ]
        },
        hangarsQ.data ?? []
      );
    });
  };

  const removePlacementDraft = (clientKey: string) => {
    setDraft((d) => {
      if (!d) return d;
      const next = d.placements.filter((placement) => placement.clientKey !== clientKey && placement.origin !== "AUTO_GAP");
      const manuals = manualPlacements(next);
      return withDraftDisplayHangar(
        {
          ...d,
          placements: manuals.length ? manuals : d.placements
        },
        hangarsQ.data ?? []
      );
    });
  };

  const setAutoFillGapPlacements = (autoFillGapPlacements: boolean) => {
    setDraft((d) =>
      d
        ? withDraftDisplayHangar(
            { ...d, autoFillGapPlacements, placements: manualPlacements(d.placements) },
            hangarsQ.data ?? []
          )
        : d
    );
  };

  const alignPlacementsToEvent = () => {
    setDraft((d) => {
      if (!d) return d;
      const manuals = manualPlacements(d.placements);
      if (!manuals.length) return d;
      return withDraftDisplayHangar(
        {
          ...d,
          placements: manuals.map((placement, idx) => {
            const patch: Partial<PlacementDraft> = {};
            if (idx === 0) patch.startAtLocal = d.startAtLocal;
            if (idx === manuals.length - 1) patch.endAtLocal = d.endAtLocal;
            return { ...placement, ...patch };
          })
        },
        hangarsQ.data ?? []
      );
    });
  };

  useEffect(() => {
    setDraft((current) => (current ? withDraftDisplayHangar(current, hangarsQ.data ?? []) : current));
  }, [hangarsQ.data, draft?.id, draft?.multiPlacement, draft?.placements, draft?.autoFillGapPlacements]);

  const markerAt = markerAtMs == null ? null : timelineInstant(markerAtMs, timelineTimeMode);
  const markerLabel = markerAt?.isValid() ? formatGanttCursor(markerAt) : "";
  const diagramStamp = useMemo(() => {
    diagramStampRef.current += 1;
    return diagramStampRef.current;
  }, [
    ganttDiagramRows,
    ganttVirt,
    ticks,
    majorSegments,
    slotHistogram,
    slotHistogramMaxOccupied,
    visiblePlacementLinks,
    dayWidth,
    canvasWidth,
    from,
    to,
    panelView,
    groupMode,
    ganttDisplayMode,
    showGanttGrid,
    showGanttNotes,
    editorOpen,
    draft?.id,
    parkedSessions,
    dndActive,
    dndHoverKey,
    ptrDrag,
    markerAtMs,
    hoverCursorLabel,
    fitLayoutEpoch,
    ganttLabelWidth,
    ganttLabelColStyle,
    timelineTimeMode,
    copySelectMode,
    ganttToolbarOpen,
    selectedTableEventIds,
    tableSettingsOpen,
    aircraftPaletteMap,
    statusCatalog,
    exportEvents,
    bulkStatusPanelOpen,
    bulkStatusTarget,
    bulkStatusNotice,
    rangeError
  ]);

  const dndDisplaceLabels =
    pendingSave === "dndMove" && Array.isArray((pendingDnd as DndPlaceRequest | null)?.bumpedEventLabels)
      ? ((pendingDnd as DndPlaceRequest).bumpedEventLabels ?? [])
      : [];
  const dndDisplaceConfirm = dndDisplaceLabels.length > 0;
  const confirmReasonOptional = Boolean(activeSandbox && dndDisplaceConfirm);
  const dndReasonPreview = useMemo(() => {
    if (pendingSave !== "dndMove" || !pendingDnd) return [];
    const raw = (pendingDnd as { reasonPreview?: DndReasonPreviewInput[] }).reasonPreview ?? [];
    return buildDndReasonPreview(
      raw,
      (start, end) =>
        start && end ? `${formatTimelineDate(start, timelineTimeMode)} – ${formatTimelineDate(end, timelineTimeMode)}` : "—",
      (code) => statusCatalogLabel(code, statusCatalog)
    );
  }, [pendingSave, pendingDnd, timelineTimeMode, statusCatalog]);

  const pullRemoteDraft = async () => {
    const id = draft?.id;
    if (!id) return;
    const ev = await apiGet<EventRow>(`/api/events/${encodeURIComponent(id)}`);
    openEditorForExisting(ev, { reload: true });
    setRemoteHint(false);
    setSessionSaveError(null);
  };

  const tileSlot = (row: number, index: number) =>
    toolbarEditing && draggingTileId && tileDrop?.row === row && tileDrop.index === index ? (
      <div className="ganttTileSlot" aria-hidden="true">
        <span>Сюда</span>
      </div>
    ) : null;

  const renderOrderedTiles = (row: number, ids: string[]) => {
    const nodes: ReactNode[] = [];
    if (!ids.length) {
      if (!toolbarEditing) return nodes;
      nodes.push(<Fragment key={`${row}-slot-end`}>{tileSlot(row, 0)}</Fragment>);
      return nodes;
    }
    let visibleIndex = 0;
    for (const id of ids) {
      const node = tileById.get(id);
      if (!node) continue;
      nodes.push(<Fragment key={`${row}-slot-${visibleIndex}`}>{tileSlot(row, visibleIndex)}</Fragment>);
      nodes.push(<Fragment key={id}>{node}</Fragment>);
      visibleIndex += 1;
    }
    nodes.push(<Fragment key={`${row}-slot-end`}>{tileSlot(row, visibleIndex)}</Fragment>);
    return nodes;
  };

  const tileById = new Map<string, ReactNode>([
    ["reset", (
      <button
        data-tile="reset"
        {...tileProps("reset")}
        className={`btn ganttIconBtn${draggingTileId === "reset" ? " ganttTileDragging" : ""}`}
        onClick={resetFilters}
        title="Очистить фильтры и сбросить период"
        aria-label="Сбросить фильтры и период"
      >
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 10a6 6 0 0 1 10.2-4.3" />
          <path d="M14 2v4h-4" />
          <path d="M16 10a6 6 0 0 1-10.2 4.3" />
          <path d="M6 18v-4h4" />
        </svg>
      </button>
    )],
    ["copy", (
      <button
        type="button"
        data-tile="copy"
        {...tileProps("copy")}
        className={`btn ganttIconBtn${copySelectMode ? " btnCopyActive" : ""}${draggingTileId === "copy" ? " ganttTileDragging" : ""}`}
        onClick={() => setCopySelectMode((v) => !v)}
        disabled={!canEditEventsEffective || panelView !== "DIAGRAM"}
        title={
          !canEditEventsEffective
            ? "Просмотрщик может смотреть события, но не создавать копии"
            : panelView !== "DIAGRAM"
            ? "Копирование доступно в режиме диаграммы"
            : copySelectMode
            ? "Нажмите на событие в диаграмме. Esc — отмена."
            : "Выбрать существующее событие и создать его копию"
        }
        aria-pressed={copySelectMode}
        aria-label={copySelectMode ? "Отменить копирование события" : "Скопировать событие"}
      >
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="10" height="12" rx="2" />
          <path d="M7 17h8a2 2 0 0 0 2-2V7" />
        </svg>
      </button>
    )],
    ["create", (
      <button
        data-tile="create"
        {...tileProps("create")}
        className={`btn btnPrimary ganttIconBtn${draggingTileId === "create" ? " ganttTileDragging" : ""}`}
        onClick={() => openEditorForNew()}
        disabled={!canEditEventsEffective}
        title={!canEditEventsEffective ? "Недостаточно прав для создания события" : undefined}
        aria-label="Создать событие"
      >
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M10 4v12" />
          <path d="M4 10h12" />
        </svg>
      </button>
    )],
    ["dnd", (
      <button
        type="button"
        data-tile="dnd"
        {...tileProps("dnd")}
        className={`btn ganttIconBtn${dndEnabled ? " ganttIconBtnDndActive" : ""}${draggingTileId === "dnd" ? " ganttTileDragging" : ""}`}
        aria-pressed={dndEnabled}
        aria-label={dndEnabled ? "Drag&Drop включён" : "Drag&Drop выключен"}
        title={
          !canDnd
            ? activeSandbox
              ? "Drag&Drop доступен владельцу или редактору песочницы"
              : "Drag&Drop доступен только ADMIN / PLANNER"
            : dndEnabled
            ? "Drag&Drop включён — нажмите, чтобы заблокировать перетаскивание"
            : "Включить Drag&Drop"
        }
        disabled={!canDnd}
        onClick={() => {
          if (!canDnd) return;
          const v = !dndEnabled;
          setDndEnabled(v);
          if (v) {
            setPanelView("DIAGRAM");
            if (groupMode !== "HANGAR_STAND") setGroupMode("HANGAR_STAND");
          } else {
            setSelectedDndEventIds([]);
            setPtrDrag(null);
          }
        }}
      >
        {dndEnabled ? (
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="4" y="10" width="12" height="8" rx="2" />
            <path d="M7 10V7a3 3 0 0 1 6 0" />
          </svg>
        ) : (
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="4" y="10" width="12" height="8" rx="2" />
            <path d="M7 10V7a3 3 0 0 1 6 0v3" />
          </svg>
        )}
      </button>
    )],
    ["view", (
      <div data-tile="view" {...tileProps("view")} className={draggingTileId === "view" ? "ganttTileDragging" : undefined}>
        <div className="ganttViewToggle" role="group" aria-label="Режим отображения плана">
          <button
            type="button"
            className={`ganttViewToggleBtn${panelView === "DIAGRAM" ? " ganttViewToggleBtnActive" : ""}`}
            aria-pressed={panelView === "DIAGRAM"}
            onClick={() => setPanelView("DIAGRAM")}
          >
            Диаграмма
          </button>
          <button
            type="button"
            className={`ganttViewToggleBtn${panelView === "TABLE" ? " ganttViewToggleBtnActive" : ""}`}
            aria-pressed={panelView === "TABLE"}
            onClick={() => {
              setCopySelectMode(false);
              setPanelView("TABLE");
            }}
          >
            Таблица
          </button>
        </div>
      </div>
    )],
    ["inds", (
      <div data-tile="inds" {...tileProps("inds")} className={`indsBlock${draggingTileId === "inds" ? " ganttTileDragging" : ""}`}>
        <div className={`tgIndicatorRow${indsOpen ? "" : " indsRowHidden"}`} aria-label="Быстрые фильтры планирования и L/B">
          <div className="tgIndicatorCluster">
            <div className="tgIndicatorGroup" role="group" aria-label="Вид планирования">
              <FilterIndicator
                label="П"
                title={PLANNING_KIND_LABEL.PLANNED}
                tone="plan"
                active={filterPlanningKinds.includes("PLANNED")}
                disabled={events.length > 0 && !smartFilterOptions.planningKinds.has("PLANNED") && !filterPlanningKinds.includes("PLANNED")}
                onClick={() => setFilterPlanningKinds((list) => toggleIncluded(list, "PLANNED"))}
              />
              <FilterIndicator
                label="В"
                title={PLANNING_KIND_LABEL.UNPLANNED}
                tone="unplan"
                active={filterPlanningKinds.includes("UNPLANNED")}
                disabled={events.length > 0 && !smartFilterOptions.planningKinds.has("UNPLANNED") && !filterPlanningKinds.includes("UNPLANNED")}
                onClick={() => setFilterPlanningKinds((list) => toggleIncluded(list, "UNPLANNED"))}
              />
            </div>
          </div>
          <div className="tgIndicatorCluster">
            <div className="tgIndicatorGroup" role="group" aria-label="Контур L/B">
              <FilterIndicator
                label="L"
                title={LINE_BASE_LABEL.LINE}
                tone="line"
                active={filterLineBases.includes("LINE")}
                disabled={events.length > 0 && !smartFilterOptions.lineBases.has("LINE") && !filterLineBases.includes("LINE")}
                onClick={() => setFilterLineBases((list) => toggleIncluded(list, "LINE"))}
              />
              <FilterIndicator
                label="B"
                title={LINE_BASE_LABEL.BASE}
                tone="base"
                active={filterLineBases.includes("BASE")}
                disabled={events.length > 0 && !smartFilterOptions.lineBases.has("BASE") && !filterLineBases.includes("BASE")}
                onClick={() => setFilterLineBases((list) => toggleIncluded(list, "BASE"))}
              />
            </div>
          </div>
          {panelView === "DIAGRAM" ? (
            <>
              <div className="tgIndicatorCluster">
                <div className="tgIndicatorGroup" role="group" aria-label="Группировка строк">
                  <FilterIndicator
                    icon={<IndicatorGlyph name="aircraft" />}
                    title="Группировка: борт / событие"
                    tone="aircraft"
                    active={groupMode === "AIRCRAFT"}
                    onClick={() => {
                      if (groupMode === "AIRCRAFT") return;
                      setGroupMode("AIRCRAFT");
                      setSelectedDndEventIds([]);
                      setPtrDrag(null);
                    }}
                  />
                  <FilterIndicator
                    icon={<IndicatorGlyph name="hangar" />}
                    title="Группировка: ангар / место"
                    tone="hangar"
                    active={groupMode === "HANGAR_STAND"}
                    onClick={() => {
                      if (groupMode === "HANGAR_STAND") return;
                      setGroupMode("HANGAR_STAND");
                    }}
                  />
                </div>
              </div>
              {groupMode === "AIRCRAFT" ? (
                <div className="tgIndicatorCluster">
                  <div className="tgIndicatorGroup" role="group" aria-label="Порядок строк борт / событие">
                    <FilterIndicator
                      icon={<IndicatorGlyph name="standsort" />}
                      title="Порядок: ангар, место стоянки, затем дата и время начала ТО"
                      tone="standsort"
                      active={aircraftRowSort === "hangar-stand"}
                      onClick={() => setAircraftRowSort("hangar-stand")}
                    />
                    <FilterIndicator
                      icon={<IndicatorGlyph name="timesort" />}
                      title="Порядок: по дате и времени начала ТО"
                      tone="timesort"
                      active={aircraftRowSort === "time"}
                      onClick={() => setAircraftRowSort("time")}
                    />
                  </div>
                </div>
              ) : null}
              <div className="tgIndicatorCluster">
                <div className="tgIndicatorGroup" role="group" aria-label="Отображение графика">
                  <FilterIndicator
                    icon={<IndicatorGlyph name="current" />}
                    title="Текущий график: факт подменяет план, если факт заполнен"
                    tone="current"
                    active={ganttDisplayMode === "CURRENT"}
                    onClick={() => setGanttDisplayMode("CURRENT")}
                  />
                  <FilterIndicator
                    icon={<IndicatorGlyph name="planfact" />}
                    title="План-факт: план и факт двумя полосами"
                    tone="planfact"
                    active={ganttDisplayMode === "PLAN_FACT"}
                    onClick={() => setGanttDisplayMode("PLAN_FACT")}
                  />
                </div>
              </div>
              <div className="tgIndicatorCluster">
                <div className="tgIndicatorGroup" role="group" aria-label="Отмененные события">
                  <FilterIndicator
                    icon={<IndicatorGlyph name="cancelled" />}
                    title="Отмененные события выводятся отдельной строкой «Отменено»"
                    tone="cancelled"
                    active={showCancelledOnGantt}
                    onClick={() => setShowCancelledOnGantt((shown) => !shown)}
                  />
                </div>
              </div>
              <div className="tgIndicatorCluster">
                <div className="tgIndicatorGroup" role="group" aria-label="Примечание на диаграмме">
                  <FilterIndicator
                    icon={<IndicatorGlyph name="notes" />}
                    title="Показать примечание под баром для событий, которые ещё не завершены и не отменены"
                    tone="notes"
                    active={showGanttNotes}
                    onClick={() => setShowGanttNotes((shown) => !shown)}
                  />
                </div>
              </div>
            </>
          ) : null}
        </div>
        <button
          type="button"
          className={`indsToggle${indsOpen ? "" : " closed"}`}
          aria-expanded={indsOpen}
          aria-label={indsOpen ? "Скрыть фильтры-иконки" : "Показать фильтры-иконки"}
          onClick={() => setIndsOpen((v) => !v)}
        >
          <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 5l5 5-5 5"/></svg>
          {!indsOpen && iconFilterCount > 0 ? <span className="indsBadge">{iconFilterCount}</span> : null}
        </button>
      </div>
    )],
    ["period", (
      <div data-tile="period" {...tileProps("period")} className={`ganttPeriodTile${draggingTileId === "period" ? " ganttTileDragging" : ""}`}>
        <span className="tgFieldLabel">период</span>
        <ToolbarPopover label={periodChipLabel} title="Период диаграммы" panelClassName="tbPopoverPeriod">
          <div className="tbPopoverPeriodBody">
            <div className="tgPresets" role="group" aria-label="Быстрый выбор прошедшего периода">
              {pastRangePresets.map((p) => (
                <button key={p.label} className="btn btnGhost" type="button"
                  onClick={() => applyRangePreset("past", p.days)} title={`${p.label} к дате «с»`}>{p.label}</button>
              ))}
            </div>
            <div className="tbPopoverPeriodDates">
              <label className="tgField"><span className="tgFieldLabel">c</span>
                <input type="date" value={rangeFromInput} onChange={(e) => setRangeFromInput(e.target.value)}
                  onBlur={applyManualRange} onKeyDown={(e) => { if (e.key === "Enter") applyManualRange(); }} style={{ width: 150 }} />
              </label>
              <label className="tgField"><span className="tgFieldLabel">по</span>
                <input type="date" value={rangeToInput} onChange={(e) => setRangeToInput(e.target.value)}
                  onBlur={applyManualRange} onKeyDown={(e) => { if (e.key === "Enter") applyManualRange(); }} style={{ width: 150 }} />
              </label>
            </div>
            <div className="tgPresets tgPresetsFuture" role="group" aria-label="Быстрый выбор будущего периода">
              {futureRangePresets.map((p) => (
                <button key={p.label} className="btn btnGhost" type="button"
                  onClick={() => applyRangePreset("future", p.days)} title={`${p.label} к дате «по»`}>{p.label}</button>
              ))}
            </div>
          </div>
        </ToolbarPopover>
      </div>
    )],
    ...(
      [
        ["hangar", "Ангар", smartFilterOptions.hangars, selectedHangarIds, setSelectedHangarIds, "Найти ангар"],
        ["aircraft-type", "Тип ВС", smartFilterOptions.aircraftTypes, filterAircraftTypeIds, setFilterAircraftTypeIds, "Найти тип ВС"],
        ["aircraft", "Борт", smartFilterOptions.aircraft, filterAircraftIds, setFilterAircraftIds, "Найти борт"],
        ["event-type", "Тип события", smartFilterOptions.eventTypes, filterEventTypeIds, setFilterEventTypeIds, "Найти тип события"],
        ["workshop", "Цех", smartFilterOptions.workshops, filterWorkshopIds, setFilterWorkshopIds, "Найти цех"],
        ["status", "Статус", smartFilterOptions.statuses, filterStatusIds, setFilterStatusIds, "Найти статус"]
      ] as const
    ).map(([id, title, options, value, onChange, searchPlaceholder]) => [
      id,
      (
        <label
          data-tile={id}
          {...tileProps(id)}
          className={`tgField ganttPinnedField${value.length ? " tgFieldActive" : ""}${draggingTileId === id ? " ganttTileDragging" : ""}`}
        >
          <span className="tgFieldLabel">{title}</span>
          <MultiSelectDropdown options={options} value={value}
            onChange={onChange} placeholder="все" width={128} maxHeight={320} searchable
            searchPlaceholder={searchPlaceholder} compact portal containIn={toolbarRef.current} />
        </label>
      )
    ] as const),
    ["cursor", panelView === "DIAGRAM" ? (
      <div
        data-tile="cursor"
        {...tileProps("cursor")}
        className={`ganttCursorReadoutGroup${draggingTileId === "cursor" ? " ganttTileDragging" : ""}`}
        title="Точка курсора на диаграмме. Клавиша R ставит синюю линию в эту точку; повторное R рядом с линией убирает её.">
        <output className={`ganttCursorReadout${hoverCursorLabel ? " ganttCursorReadoutLive" : ""}`}>
          {hoverCursorLabel || "—"}
        </output>
        {markerLabel ? (
          <button type="button" className="ganttCursorMarkBtn"
            title={`Убрать синюю линию (${markerLabel}). Либо нажмите R рядом с ней.`}
            aria-label="Убрать синюю линию" onClick={() => setMarkerAtMs(null)}>R ×</button>
        ) : null}
      </div>
    ) : null],
    ["add-field", (
      <div {...tileProps("add-field")} data-tile="add-field" className={`ganttExtraField ganttAddField${draggingTileId === "add-field" ? " ganttTileDragging" : ""}`}>
        <span className="ganttExtraFieldLabel">доп</span>
        <button type="button" className="ganttAddFieldBtn" ref={addFieldBtnRef}
          title="Добавить фильтр по любому реквизиту"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setPickerOpen((v) => !v)}>+ Поле</button>
        {pickerOpen ? (
          <FieldPicker
            fields={pickerFields}
            pinnedKeys={PINNED_FILTER_KEYS}
            extraKeys={extraFilters.map((x) => x.key)}
            onToggle={(key, isPinned) => {
              if (isPinned) { setPickerOpen(false); return; }
              setExtraFilters((arr) => {
                const exists = arr.some((x) => x.key === key);
                if (exists) return arr.filter((x) => x.key !== key);
                return [...arr, { key, selected: [], from: "", to: "", text: "", bool: [] }];
              });
            }}
            onClose={() => setPickerOpen(false)}
            anchorEl={addFieldBtnRef.current}
            containIn={toolbarRef.current}
          />
        ) : null}
      </div>
    )],
    ...extraFilters.map((ef) => {
      const field = fieldByKey.get(ef.key);
      const label = catalogFieldTitle(field, ef.key);
      const kind = extraKindByKey.get(ef.key) ?? "text";
      const isActive = extraFilterActive(kind, ef);
      const key = ef.key;
      const drag = tileProps(`extra:${key}`);
      const remove = (
        <button type="button" className="ganttExtraFieldRemove" title="Убрать поле"
          onClick={() => setExtraFilters((arr) => arr.filter((x) => x.key !== key))}>×</button>
      );
      let node: ReactNode;
      if (kind === "bool") {
        node = (
          <div {...drag} data-tile={`extra:${key}`} className={`ganttExtraField${isActive ? " tgFieldActive" : ""}${draggingTileId === `extra:${key}` ? " ganttTileDragging" : ""}`}>
            <span className="ganttExtraFieldLabel"><span>{label}</span>{remove}</span>
            <div className="ganttExtraFieldBools">
              {["Да", "Нет"].map((v) => (
                <FilterIndicator key={v}
                  label={v === "Да" ? "Д" : "Н"}
                  title={v}
                  tone={v === "Да" ? "line" : "plan"}
                  active={ef.bool.includes(v)}
                  onClick={() => setExtraFilters((arr) => arr.map((x) => x.key === key
                    ? { ...x, bool: x.bool.includes(v) ? x.bool.filter((b) => b !== v) : x.bool.concat(v) }
                    : x))}
                />
              ))}
            </div>
          </div>
        );
      } else if (kind === "number" || kind === "date") {
        const date = kind === "date";
        node = (
          <div {...drag} data-tile={`extra:${key}`} className={`ganttExtraField${isActive ? " tgFieldActive" : ""}${draggingTileId === `extra:${key}` ? " ganttTileDragging" : ""}`}>
            <span className="ganttExtraFieldLabel"><span>{label}</span>{remove}</span>
            <div className="ganttExtraFieldRange">
              <input type={date ? "date" : "number"}
                placeholder={date ? "с" : "от"} value={ef.from}
                onChange={(e) => setExtraFilters((arr) => arr.map((x) => x.key === key ? { ...x, from: e.target.value } : x))} />
              <input type={date ? "date" : "number"}
                placeholder={date ? "по" : "до"} value={ef.to}
                onChange={(e) => setExtraFilters((arr) => arr.map((x) => x.key === key ? { ...x, to: e.target.value } : x))} />
            </div>
          </div>
        );
      } else if (kind === "list") {
        node = (
          <div {...drag} data-tile={`extra:${key}`} className={`ganttExtraField${isActive ? " tgFieldActive" : ""}${draggingTileId === `extra:${key}` ? " ganttTileDragging" : ""}`}>
            <span className="ganttExtraFieldLabel"><span>{label}</span>{remove}</span>
            <MultiSelectDropdown
              options={extraOptionsByKey.get(key) ?? []}
              value={ef.selected}
              onChange={(selected) => setExtraFilters((arr) => arr.map((x) => x.key === key ? { ...x, selected } : x))}
              placeholder="все"
              width={128}
              maxHeight={320}
              searchable
              searchPlaceholder="Найти"
              compact
              portal
              containIn={toolbarRef.current}
            />
          </div>
        );
      } else {
        node = (
          <div {...drag} data-tile={`extra:${key}`} className={`ganttExtraField${isActive ? " tgFieldActive" : ""}${draggingTileId === `extra:${key}` ? " ganttTileDragging" : ""}`}>
            <span className="ganttExtraFieldLabel"><span>{label}</span>{remove}</span>
            <input className="ganttExtraFieldText" type="text" placeholder="содержит" value={ef.text}
              onChange={(e) => setExtraFilters((arr) => arr.map((x) => x.key === key ? { ...x, text: e.target.value } : x))} />
          </div>
        );
      }
      return [`extra:${key}`, node] as const;
    })
  ]);

  return (
    <div className="ganttPage">
      <div className="card ganttPanel" ref={ganttFiltersStickyRef}>
        <div className="ganttPanelHeader">
          <div className="ganttPanelTitle">
            <strong>План</strong>
            <span className="muted ganttPanelPeriod">
              {ganttHeaderMetaParts.map((part, idx) => (
                <Fragment key={`${idx}-${part}`}>
                  {idx > 0 ? <span className="ganttPanelDot" aria-hidden="true">·</span> : null}
                  <span>{part}</span>
                </Fragment>
              ))}
            </span>
          </div>
          <div className="ganttPanelActions">
            <button
              type="button"
              className={`btn ganttIconBtn ganttToolbarCollapseBtn${ganttToolbarOpen ? "" : " ganttToolbarCollapseBtnClosed"}`}
              aria-pressed={!ganttToolbarOpen}
              aria-expanded={ganttToolbarOpen}
              title={ganttToolbarOpen ? "Скрыть панель настроек" : "Показать панель настроек"}
              aria-label={ganttToolbarOpen ? "Скрыть панель настроек" : "Показать панель настроек"}
              onClick={() => setGanttToolbarOpen((v) => !v)}
            >
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 8l5 5 5-5" />
              </svg>
              {!ganttToolbarOpen && activeFilterCount > 0 ? (
                <span className="tgFiltersToggleBadge ganttToolbarCollapseBadge">{activeFilterCount}</span>
              ) : null}
            </button>
            {panelView === "TABLE" ? (
              <button
                type="button"
                className="btn ganttTableSettingsBtn"
                onClick={() => setTableSettingsOpen(true)}
                title="Настройки таблицы: набор реквизитов и заготовки"
                aria-label="Настройки таблицы"
              >
                Настройки
              </button>
            ) : null}
            <button
              type="button"
              className="btn ganttIconBtn"
              onClick={() => setLegendOpen(true)}
              title="Легенда диаграммы"
              aria-label="Открыть легенду диаграммы"
            >
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <rect x="3" y="3.5" width="4" height="4" rx="1" fill="#38bdf8" />
                <rect x="3" y="8.5" width="4" height="4" rx="1" fill="#a78bfa" />
                <rect x="3" y="13.5" width="4" height="3" rx="1" fill="#f59e0b" />
                <path d="M9 5.5h8M9 10.5h8M9 15h5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              </svg>
            </button>
            <button
              type="button"
              className={`btn ganttLayoutLockBtn${toolbarEditing ? " unlocked" : ""}`}
              onClick={() => setToolbarEditing((v) => !v)}
              title={toolbarEditing ? "Заблокировать компоновку" : "Разблокировать изменение компоновки"}
              aria-label={toolbarEditing ? "Заблокировать компоновку" : "Разблокировать изменение компоновки"}
            >
              {toolbarEditing ? (
                <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7"><rect x="3.5" y="9" width="13" height="9" rx="1.5"/><path d="M6.5 9V6a3.5 3.5 0 0 1 7 0v3"/><circle cx="10" cy="13" r="1.2"/></svg>
              ) : (
                <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7"><rect x="3.5" y="9" width="13" height="9" rx="1.5"/><path d="M6.5 9V6a3.5 3.5 0 0 1 7 0"/><circle cx="10" cy="13" r="1.2"/><path d="M10 14.2v2.3"/></svg>
              )}
            </button>
            <button
              type="button"
              className="btn ganttIconBtn"
              onClick={exportTableXlsx}
              disabled={reportRows.length === 0}
              title="Скачать плоскую таблицу событий по текущим фильтрам в XLSX"
              aria-label="Скачать XLSX отчёт"
            >
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 2h7l4 4v12H5z" />
                <path d="M12 2v4h4" />
                <path d="M7 14l2-4" />
                <path d="M11 14l-2-4" />
                <path d="M12.5 14h2.5" />
                <path d="M12.5 10h2.5" />
              </svg>
            </button>
            <button
              type="button"
              className="btn ganttIconBtn"
              onClick={exportTablePdf}
              disabled={reportRows.length === 0}
              title="Открыть печатную версию плоской таблицы для сохранения в PDF"
              aria-label="Сохранить табличный отчёт в PDF"
            >
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 2h7l4 4v12H5z" />
                <path d="M12 2v4h4" />
                <path d="M7 10h2a1.5 1.5 0 0 1 0 3H7v-3z" />
                <path d="M11.5 13v-3h1.2a1.5 1.5 0 0 1 0 3h-1.2z" />
                <path d="M15 13v-3h2" />
                <path d="M15 11.5h1.5" />
              </svg>
            </button>
            <button
              type="button"
              className="btn ganttIconBtn"
              onClick={exportGanttPdf}
              disabled={reportRows.length === 0}
              title="Открыть печатную визуализацию диаграммы для сохранения в PDF"
              aria-label="Сохранить диаграмму Гантта в PDF"
            >
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 3v14h13" />
                <rect x="6" y="6" width="7" height="2.5" rx="1" />
                <rect x="9" y="10" width="7" height="2.5" rx="1" />
                <rect x="6" y="14" width="5" height="2.5" rx="1" />
              </svg>
            </button>
          </div>
        </div>

        {ganttToolbarOpen ? (
        <div
          ref={toolbarRef}
          className={`ganttToolbar${dndEnabled ? " ganttToolbarDnd" : ""}${toolbarEditing ? " ganttToolbarEditing" : ""}${draggingTileId ? " ganttToolbarDragging" : ""}${toolbarHeight != null ? " ganttToolbarSized" : ""}`}
          style={toolbarHeight != null ? { height: toolbarHeight, minHeight: toolbarHeight } : undefined}
        >
          {(toolbarEditing ? ensureTrailingDropRow(tileRows) : tileRows).map((ids, index, shownRows) => (
            <div
              key={toolbarRowId(index)}
              className={`ganttToolbarRow${index === shownRows.length - 1 ? " ganttToolbarRowLast" : ""}${!ids.length ? " ganttToolbarRowDrop" : ""}`}
            >
              {renderOrderedTiles(index, ids)}
              {!ids.length && toolbarEditing ? (
                <span className="ganttToolbarRowHint">Перетащите фильтр на эту строку</span>
              ) : null}
            </div>
          ))}
          {tileGhost ? createPortal(
            <div className="ganttTileGhost" style={{ left: tileGhost.x, top: tileGhost.y }}>{tileGhost.label}</div>,
            document.body
          ) : null}
          <div
            className="ganttToolbarResizeEdge"
            title="Изменить высоту области тулбара"
            onPointerDown={onResizePointerDown}
          />
          <div
            className="ganttToolbarResizeHandle"
            title="Изменить размер области тулбара"
            onPointerDown={onResizePointerDown}
          />
        </div>
        ) : null}

        {panelView === "TABLE" && canEditEventsEffective ? (
          <div className="ganttBulkStatusBar">
            <button
              type="button"
              className="ganttBulkStatusToggle"
              aria-expanded={bulkStatusPanelOpen}
              onClick={() => setBulkStatusPanelOpen((open) => !open)}
            >
              <span className="ganttBulkStatusTitle">Массовая смена статуса</span>
              {selectedTableEventIds.length > 0 ? (
                <span className="ganttBulkStatusBadge">{selectedTableEventIds.length}</span>
              ) : (
                <span className="muted ganttBulkStatusHint">выберите строки в таблице</span>
              )}
              <span className={`evCardChevron${bulkStatusPanelOpen ? " evStagesChevronOpen" : ""}`} aria-hidden="true" />
            </button>
            {bulkStatusPanelOpen ? (
              <div className="ganttBulkStatusBody">
                <span className="ganttBulkStatusCount">
                  Выбрано: {selectedTableEventIds.length} из {exportEvents.length}
                </span>
                <button
                  type="button"
                  className="btn"
                  disabled={exportEvents.length === 0}
                  onClick={() => setSelectedTableEventIds(exportEvents.map((e) => e.id))}
                >
                  Выбрать все отфильтрованные
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={selectedTableEventIds.length === 0}
                  onClick={() => setSelectedTableEventIds([])}
                >
                  Снять
                </button>
                <label className="tgField">
                  <span className="tgFieldLabel">Новый статус</span>
                  <SingleSelectDropdown
                    searchable
                    allowEmpty={false}
                    searchPlaceholder="Найти статус"
                    options={selectableStatusOptions}
                    value={bulkStatusTarget}
                    onChange={(status) => setBulkStatusTarget(status as EventStatusCode)}
                    width={260}
                    compact
                  />
                </label>
                <button
                  type="button"
                  className="btn btnPrimary"
                  disabled={
                    selectedTableEventIds.length === 0 ||
                    selectedTableEventIds.length > BULK_STATUS_MAX ||
                    bulkStatusM.isPending
                  }
                  title={
                    selectedTableEventIds.length > BULK_STATUS_MAX
                      ? `За один раз можно изменить не больше ${BULK_STATUS_MAX} событий`
                      : undefined
                  }
                  onClick={requestBulkStatus}
                >
                  {bulkStatusM.isPending ? "Применяем…" : "Применить"}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {panelView === "DIAGRAM" && dndActive ? (
          <div className="ganttDndBar">
            <span className="tgLabel">DnD</span>
            <button
              type="button"
              className={`btn${dndZoneOnly ? " btnPrimary" : ""}`}
              aria-pressed={dndZoneOnly}
              title="Показать только строки выбранных ангаров и схем"
              onClick={() => setDndZoneOnly((v) => !v)}
            >
              Применить
            </button>
            <ToolbarPopover
              label={dndHangarIds.length ? `Ангар · ${dndHangarIds.length}` : "Ангар DnD"}
              title="Ангары для drop-зон"
              active={dndHangarIds.length > 0}
              panelClassName="tbPopoverNarrow"
            >
              <label className="tgField">
                <span className="tgFieldLabel">Ангар DnD</span>
                <MultiSelectDropdown
                  options={[
                    { id: NO_HANGAR_FILTER_ID, label: "Без ангара" },
                    ...(hangarsQ.data ?? [])
                      .filter((h) => hangarAllowsStandPlacement(h))
                      .map((h) => ({ id: h.id, label: h.name }))
                  ]}
                  value={dndHangarIds}
                  onChange={setDndHangarIds}
                  placeholder="как в фильтре"
                  width={220}
                  maxHeight={280}
                  searchable
                  searchPlaceholder="Найти ангар"
                  compact
                />
              </label>
            </ToolbarPopover>
            <ToolbarPopover
              label={dndLayoutIds.length ? `Схемы · ${dndLayoutIds.length}` : "Схемы"}
              title="Схемы расстановки для drop-зон"
              active={dndLayoutIds.length > 0}
              panelClassName="tbPopoverNarrow"
            >
              <label className="tgField">
                <span className="tgFieldLabel">Схемы</span>
                <MultiSelectDropdown
                  options={dndVisibleLayoutOptions}
                  value={dndLayoutIds}
                  onChange={setDndLayoutIds}
                  placeholder={dndCatalogMode === "aircraft" && dndProbeAircraftTypeId ? "совместимые" : "все активные"}
                  width={240}
                  maxHeight={280}
                  searchable
                  searchPlaceholder="Найти схему"
                  compact
                />
              </label>
            </ToolbarPopover>
            <div className="ganttViewToggle" role="group" aria-label="Какие схемы показывать">
              <button
                type="button"
                className={`ganttViewToggleBtn${dndCatalogMode === "all" ? " ganttViewToggleBtnActive" : ""}`}
                aria-pressed={dndCatalogMode === "all"}
                title="Пустые места всех активных схем"
                onClick={() => setDndCatalogMode("all")}
              >
                Все схемы
              </button>
              <button
                type="button"
                className={`ganttViewToggleBtn${dndCatalogMode === "current" ? " ganttViewToggleBtnActive" : ""}`}
                aria-pressed={dndCatalogMode === "current"}
                title="Только схемы, на которых уже стоят события — как без режима DnD"
                onClick={() => setDndCatalogMode("current")}
              >
                Только текущие
              </button>
              <button
                type="button"
                className={`ganttViewToggleBtn${dndCatalogMode === "aircraft" ? " ganttViewToggleBtnActive" : ""}`}
                aria-pressed={dndCatalogMode === "aircraft"}
                title="Пустые ангары, схемы и места под выбранный тип. Уже расставленные события остаются. Пустой «Ангар DnD» показывает все ангары, заполненный — только выбранные"
                onClick={() => setDndCatalogMode("aircraft")}
              >
                Под тип ВС
              </button>
            </div>
            {dndCatalogMode === "aircraft" ? (
              <ToolbarPopover
                label={
                  dndProbeTypeOptions.find((option) => option.id === dndProbeAircraftTypeId)?.label ?? "Тип ВС"
                }
                title="Места под выбранный тип. Уже расставленные события остаются"
                active={Boolean(dndProbeAircraftTypeId)}
                panelClassName="tbPopoverNarrow"
              >
                <label className="tgField">
                  <span className="tgFieldLabel">Тип для мест</span>
                  <SingleSelectDropdown
                    searchable
                    allowEmpty
                    emptyLabel="не выбран"
                    options={dndProbeTypeOptions}
                    value={dndProbeAircraftTypeId}
                    onChange={setDndProbeAircraftTypeId}
                    placeholder="выберите тип"
                    width={220}
                    maxHeight={320}
                    searchPlaceholder="Найти тип ВС"
                    compact
                  />
                </label>
              </ToolbarPopover>
            ) : null}
            {selectedDndEventIds.length > 0 ? (
              <button
                type="button"
                className="btn"
                onClick={() => setSelectedDndEventIds([])}
                title="Снять выделение событий"
              >
                Выбрано: {selectedDndEventIds.length} ✕
              </button>
            ) : (
              <span className="muted ganttDndHint">Ctrl+клик - выбрать несколько</span>
            )}
            {dndBlockedReason ? (
              <span className="gpChip gpChipError ganttDndInlineNotice" title={dndBlockedReason}>
                {dndBlockedReason}
              </span>
            ) : dndNotice ? (
              <span className="gpChip ganttDndInlineNotice" title={dndNotice}>
                {dndNotice}
              </span>
            ) : selectedDndEventIds.length > 0 ? (
              <span className="gpChip gpChipInfo ganttDndInlineNotice" title="Тяните любое из выделенных — перенесутся все">
                Выделено: {selectedDndEventIds.length}. Тяните любое — перенесутся все.
              </span>
            ) : null}
            {dndRangeLabel ? (
              <span
                className={`ganttDndRange${ptrDrag?.started ? " ganttDndRangeLive" : ""}`}
                title={ptrDrag?.started ? "Новые даты при переносе" : "Диапазон выбранных событий"}
              >
                {dndRangeLabel}
              </span>
            ) : null}
            {ptrDrag?.started && dndSlotPaint ? (
              <span
                className={`gpChip${dndSlotPaint.byStandId.size > 0 ? " gpChipFree" : ""}`}
                title={
                  dndSlotPaint.pack
                    ? "Пачка садится одной схемой ангара под курсором. Зелёные окна — места, куда она встаёт без сдвига чужих бортов."
                    : "Зелёное окно длиннее переносимого события. Стоянка в нём пуста, тип ВС подходит, и схема не спорит с уже стоящими бортами."
                }
              >
                {dndSlotPaint.byStandId.size > 0
                  ? dndSlotPaint.pack
                    ? "Зелёным — схема под всю пачку"
                    : "Зелёным — свободные места"
                  : dndSlotPaint.pack
                    ? "Нет схемы под всю пачку"
                    : "Нет свободного места в зоне"}
              </span>
            ) : null}
          </div>
        ) : null}

        {copySelectMode || (dndEnabled && !dndActive) || bulkStatusNotice || rangeError || q.isFetching || q.error ? (
          <div className="ganttNotices">
            {copySelectMode ? (
              <span className="gpChip gpChipCopy">
                Режим копирования: выберите событие на диаграмме. <kbd>Esc</kbd> — отмена.
              </span>
            ) : null}
            {q.isFetching ? <span className="gpChip gpChipInfo">Загрузка…</span> : null}
            {dndEnabled && !dndActive ? (
              <span className="gpChip">
                Drag&amp;Drop активен только в режиме «Ангар / место» — будет включён автоматически.
              </span>
            ) : null}
            {bulkStatusNotice ? <span className="gpChip gpChipInfo">{bulkStatusNotice}</span> : null}
            {rangeError ? <span className="gpChip gpChipError">{rangeError}</span> : null}
            {q.error ? <span className="gpChip gpChipError">{String((q.error as any).message || q.error)}</span> : null}
          </div>
        ) : null}

      </div>

      <GanttDiagramSlot
        stamp={diagramStamp}
        render={() => {
  const ganttRowCount = ganttDiagramRows.length;
  const virtRowStart = Math.max(0, Math.min(ganttVirt.rows.startIdx, ganttRowCount));
  const virtRowEnd = Math.max(virtRowStart, Math.min(ganttVirt.rows.endIdx, ganttRowCount));
  const visibleDiagramRows = ganttDiagramRows.slice(virtRowStart, virtRowEnd);
  const paneLeft = ganttVirt.x.left;
  const paneWidth = Math.max(1, ganttVirt.x.width);
  const paneRight = paneLeft + paneWidth;
  paneLeftRef.current = paneLeft;
  const ganttBodyHeight = ganttRowOffsets[ganttRowCount] ?? 0;
  const virtPaneTop = ganttRowOffsets[virtRowStart] ?? 0;
  const virtPaneHeight = Math.max(0, (ganttRowOffsets[virtRowEnd] ?? ganttBodyHeight) - virtPaneTop);
  const rowHAt = (idx: number) => ganttRowHeights[idx] ?? ganttBarBandHeight;
  const rowNotesAt = (idx: number) => Boolean(showGanttNotes && (ganttRowHeights[idx] ?? 0) > ganttBarBandHeight);
  const barInPane = (x: number, w: number) =>
    rangesOverlap(x, x + w, paneLeft - GANTT_BAR_SLOP_PX, paneRight + GANTT_BAR_SLOP_PX);
  const toPaneX = (x: number) => x - paneLeft;
  const visibleTickCells = ticks.flatMap((t, i) => {
    const nextAt = ticks[i + 1]?.at ?? to;
    const leftRaw = t.at.diff(from, "day", true) * dayWidth;
    const rightRaw = nextAt.diff(from, "day", true) * dayWidth;
    const cellLeft = Math.max(0, leftRaw);
    const cellWidth = Math.max(1, rightRaw - cellLeft);
    if (!rangesOverlap(cellLeft, cellLeft + cellWidth, paneLeft, paneRight)) return [];
    const majorIdx = majorSegments.findIndex((candidate) => candidate.key === t.majorKey);
    return [{ t, i, left: cellLeft, width: cellWidth, majorIdx }];
  });
  const visibleMajorCells = majorSegments.flatMap((m) => {
    const clipped = clipRange(m.left, m.width, paneLeft, paneWidth);
    if (!clipped) return [];
    return [{ ...m, paneLeft: clipped.left, paneWidth: clipped.width }];
  });
  const visibleHistogramBuckets = slotHistogram.flatMap((b) => {
    const clipped = clipRange(b.left, Math.max(2, b.width - 1), paneLeft, paneWidth);
    if (!clipped) return [];
    return [{ ...b, paneLeft: clipped.left, paneWidth: clipped.width }];
  });
  const scaleMajorLefts: number[] = [];
  for (const segment of majorSegments) {
    const start = timelineInstant(dayjs(segment.key).valueOf(), timelineTimeMode);
    const raw = start.diff(from, "day", true) * dayWidth;
    if (raw < paneLeft - 1 || raw > paneRight + 1) continue;
    scaleMajorLefts.push(raw - paneLeft);
  }
  const scaleMinorLefts: number[] = [];
  for (const cell of visibleTickCells) {
    const x = cell.t.at.diff(from, "day", true) * dayWidth - paneLeft;
    if (x < -1 || x > paneWidth + 1) continue;
    if (scaleMajorLefts.some((majorX) => Math.abs(majorX - x) < 0.8)) continue;
    scaleMinorLefts.push(x);
  }
  const scaleGuideMajorLefts = spacedGuideLefts(scaleMajorLefts, 8);
  const scaleGuideMinorLefts = spacedGuideLefts(scaleMinorLefts, 8);
  const markerAt = markerAtMs == null ? null : timelineInstant(markerAtMs, timelineTimeMode);
  const markerLabel = markerAt?.isValid() ? formatGanttCursor(markerAt) : "";
  let markerPaneX: number | null = null;
  if (markerAt?.isValid() && markerAt.valueOf() >= from.valueOf() && markerAt.valueOf() < to.valueOf()) {
    const markerX = markerAt.diff(from, "day", true) * dayWidth;
    if (markerX >= paneLeft - 2 && markerX <= paneRight + 2) markerPaneX = markerX - paneLeft;
  }
  const visiblePaneLinks = visiblePlacementLinks.filter(
    (l) =>
      rangesOverlap(Math.min(l.x1, l.x2), Math.max(l.x1, l.x2), paneLeft - 24, paneRight + 24) &&
      rangesOverlap(Math.min(l.y1, l.y2), Math.max(l.y1, l.y2), virtPaneTop - 8, virtPaneTop + virtPaneHeight + 8)
  );
        return (
      <div className="ganttPageMain" ref={ganttPageMainRef} onScroll={scheduleGanttVirt}>
      {panelView === "TABLE" ? (
        <div className="card ganttTableCard">
            <GanttEventsTable
            events={exportEvents}
            canEdit={canEditEventsEffective}
            canAllowOverlap={canAllowOverlap}
            allowColumnReorder
            settingsOpen={tableSettingsOpen}
            onSettingsOpenChange={setTableSettingsOpen}
            selectedIds={selectedTableEventIds}
            onSelectedIdsChange={setSelectedTableEventIds}
            eventsQueryFromISO={from.toISOString()}
            eventsQueryToISO={to.toISOString()}
            aircraft={Array.isArray(aircraftQ.data) ? aircraftQ.data : []}
            eventTypes={Array.isArray(eventTypesQ.data) ? eventTypesQ.data : []}
            workshops={Array.isArray(workshopsQ.data) ? workshopsQ.data : []}
            hangars={Array.isArray(hangarsQ.data) ? hangarsQ.data : []}
            aircraftTypes={Array.isArray(aircraftTypesQ.data) ? aircraftTypesQ.data : []}
            operators={(Array.isArray(operatorsQ.data) ? operatorsQ.data : []).map((o) => ({ id: o.id, code: o.code, name: o.name }))}
            parkedDirtyEventIds={parkedDirtyIds}
            onOpenEvent={(eventId) => {
              const ev = events.find((e) => e.id === eventId);
              if (ev) openEditorForExisting(ev);
            }}
          />
        </div>
      ) : (
      <div className={`ganttGrid${copySelectMode ? " ganttPickMode" : ""}`}>
        <div className="ganttHeaderRow" ref={ganttHeaderRowRef}>
          <div
            className={`ganttLabel ganttAxisLabel${groupMode === "HANGAR_STAND" ? " ganttAxisHasSort" : ""}`}
            style={ganttLabelColStyle}
            title={
              groupMode === "HANGAR_STAND"
                ? preferAxisCodes
                  ? "Компактный режим: коды. Расширьте ось, чтобы видеть наименования. ПКМ — порядок полос."
                  : "Наименования. Сузьте ось, чтобы переключить на коды. ПКМ — порядок полос."
                : preferAxisCodes
                  ? aircraftRowSort === "hangar-stand"
                    ? "Компактный режим: коды. Расширьте ось, чтобы видеть наименования. Порядок: ангар, место, начало ТО."
                    : "Компактный режим: коды. Расширьте ось, чтобы видеть наименования. Порядок: по началу ТО."
                  : aircraftRowSort === "hangar-stand"
                    ? "Наименования. Сузьте ось, чтобы переключить на коды. Порядок: ангар, место, начало ТО."
                    : "Наименования. Сузьте ось, чтобы переключить на коды. Порядок: по началу ТО."
            }
            onContextMenu={
              groupMode === "HANGAR_STAND"
                ? (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setTimelineScaleMenu(null);
                    setAxisSortMenu({ x: e.clientX, y: e.clientY });
                  }
                : undefined
            }
          >
            <strong>{groupMode === "AIRCRAFT" ? "Борт / событие" : preferAxisCodes ? "Код / место" : "Ангар / место"}</strong>
            <button
              type="button"
              className="ganttAxisResizeHandle"
              onPointerDown={startGanttLabelResize}
              title="Потяните, чтобы изменить ширину левой оси"
              aria-label="Изменить ширину левой оси"
            />
          </div>
          <div className="ganttHeaderRightViewport" ref={headerViewportRef}>
            <div
              key={`gantt-header-${fitLayoutEpoch}`}
              className="ganttCanvas"
              style={{ width: canvasWidth, height: 44 }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setAxisSortMenu(null);
                setTimelineScaleMenu({ x: e.clientX, y: e.clientY });
              }}
              onPointerMove={onGanttTimelinePointerMove}
              onPointerLeave={onGanttTimelinePointerLeave}
              title="ПКМ — шкала времени (Major / Minor / сетка / по ширине). R — синяя линия в точке курсора."
            >
              <div className="ganttVirtPane" style={{ left: paneLeft, width: paneWidth, top: 0, height: 44 }}>
              <GanttMarkerLine head left={markerPaneX} title={markerLabel ? `Метка R: ${markerLabel}` : ""} />
              <TodayLine
                from={from}
                to={to}
                canvasWidth={canvasWidth}
                currentMinute={currentMinute}
                timeMode={timelineTimeMode}
                offsetX={paneLeft}
                paneWidth={paneWidth}
              />
              <div className="ganttTimelineMinorRow">
                {visibleTickCells.map((cell) => (
                    <div
                      key={cell.i}
                      style={{
                        position: "absolute",
                        left: toPaneX(cell.left),
                        width: cell.width,
                        top: 0,
                        bottom: 0,
                        borderRight: "1px solid rgba(148,163,184,0.18)",
                        background: cell.majorIdx % 2 ? "rgba(148, 163, 184, 0.08)" : "transparent",
                        padding: minorScale === "hour" ? "2px 1px" : "2px 4px",
                        overflow: "hidden",
                        boxSizing: "border-box"
                      }}
                      title={`${majorLabelForScale(startOfScale(cell.t.at, majorScale), majorScale)} • ${cell.t.minorLabel}`}
                    >
                      <div
                        style={{
                          fontSize: minorScale === "hour" ? 10 : 12,
                          lineHeight: "18px",
                          color: "#64748b",
                          whiteSpace: "nowrap",
                          textAlign: minorScale === "hour" ? "center" : "left"
                        }}
                      >
                        {cell.t.minorLabel}
                      </div>
                    </div>
                ))}
              </div>
              <div className="ganttTimelineMajorRow">
                {visibleMajorCells.map((m) => (
                  <div
                    key={m.key}
                    className={`ganttTimelineMajorCell${m.alt ? " ganttTimelineMajorCellAlt" : ""}`}
                    style={{ left: m.paneLeft, width: m.paneWidth }}
                    title={m.label}
                  >
                    {m.label}
                  </div>
                ))}
              </div>
              </div>
            </div>
          </div>
        </div>

        {timelineScaleMenu && typeof document !== "undefined"
          ? createPortal(
              <div
                ref={timelineScaleMenuRef}
                className="ganttTimelineScaleMenu"
                style={{ left: timelineScaleMenu.x, top: timelineScaleMenu.y }}
                role="dialog"
                aria-label="Шкала времени"
                onContextMenu={(e) => e.preventDefault()}
              >
                <div className="ganttTimelineScaleMenuTitle">Шкала времени</div>
                <div className="tbPopoverGrid tbPopoverGridCompact">
                  <label className="tgField" title="Крупные блоки шкалы времени">
                    <span className="tgFieldLabel">Major</span>
                    <select value={majorScale} onChange={(e) => setMajorScale(e.target.value as TimeScale)}>
                      {ZOOM_ORDER.filter((z) => ZOOM_ORDER.indexOf(z) > ZOOM_ORDER.indexOf(minorScale) || (minorScale === "year" && z === "year")).map((z) => (
                        <option key={z} value={z}>
                          {ZOOM_LABEL[z]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="tgField" title="Мелкие деления сетки, ширина канваса и шаг гистограммы">
                    <span className="tgFieldLabel">Minor</span>
                    <select
                      value={minorScale}
                      onChange={(e) => {
                        const next = e.target.value as TimeScale;
                        setMinorScale(next);
                        if (fitWidth) setFitWidth(false);
                        const nextIdx = ZOOM_ORDER.indexOf(next);
                        const majorIdx = ZOOM_ORDER.indexOf(majorScale);
                        if (majorIdx <= nextIdx && next !== "year") {
                          setMajorScale(ZOOM_ORDER[Math.min(nextIdx + 1, ZOOM_ORDER.length - 1)]!);
                        }
                      }}
                    >
                      {ZOOM_ORDER.map((z) => (
                        <option key={z} value={z}>
                          {ZOOM_LABEL[z]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="tgField" title="Часовой режим отображения таймлайна">
                    <span className="tgFieldLabel">Время</span>
                    <select value={timelineTimeMode} onChange={(e) => setTimelineTimeMode(e.target.value as TimelineTimeMode)}>
                      <option value="LOCAL">Local (MSK)</option>
                      <option value="UTC">UTC</option>
                    </select>
                  </label>
                  <div
                    className="tgField"
                    style={{ gridColumn: "1 / -1" }}
                    title="Вертикальные линии Major и Minor на диаграмме и гистограмме"
                  >
                    <span className="tgFieldLabel">Сетка</span>
                    <SwitchToggle
                      compact
                      checked={showGanttGrid}
                      onChange={setShowGanttGrid}
                      label="Показать сетку"
                      hint="Линии Major и Minor"
                    />
                  </div>
                  <div
                    className="tgField"
                    style={{ gridColumn: "1 / -1" }}
                    title="Показывать S-кривые между этапами всех разорванных событий"
                  >
                    <span className="tgFieldLabel">Связи этапов</span>
                    <SwitchToggle
                      compact
                      checked={showAllPlacementLinks}
                      onChange={setShowAllPlacementLinks}
                      label="Показать все связи"
                      hint="Иначе — только у выбранного события"
                    />
                  </div>
                  <div className="tbPopoverActions">
                    <button
                      type="button"
                      className={`btn${fitWidth ? " btnPrimary" : ""}`}
                      aria-pressed={fitWidth}
                      title="Растянуть выбранный диапазон дат на всю ширину панели"
                      onClick={() => setFitWidth((v) => !v)}
                    >
                      По ширине
                    </button>
                  </div>
                </div>
              </div>,
              document.body
            )
          : null}

        {axisSortMenu && groupMode === "HANGAR_STAND" && typeof document !== "undefined"
          ? createPortal(
              <div
                ref={axisSortMenuRef}
                className="ganttTimelineScaleMenu ganttAxisSortMenu"
                style={{ left: axisSortMenu.x, top: axisSortMenu.y }}
                role="menu"
                aria-label="Порядок полос"
                onContextMenu={(e) => e.preventDefault()}
              >
                <div className="ganttTimelineScaleMenuTitle">Порядок полос</div>
                <div className="ganttAxisSortList">
                  {HANGAR_STAND_SORT_OPTIONS.map((option) => {
                    const active = hangarStandSort === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        className={`ganttAxisSortItem${active ? " ganttAxisSortItemActive" : ""}`}
                        onClick={() => {
                          setHangarStandSort(option.id);
                          setAxisSortMenu(null);
                        }}
                      >
                        <span className="ganttAxisSortMark" aria-hidden="true" />
                        <span>{option.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>,
              document.body
            )
          : null}

        <div
          className="ganttBody"
          onPointerMove={(e) => {
            ganttRowPointerRef.current = { x: e.clientX, y: e.clientY };
          }}
          onPointerLeave={() => {
            ganttRowPointerRef.current = null;
          }}
        >
          <div className="ganttLeftCol" style={ganttLabelColStyle} ref={ganttLeftColRef} onContextMenu={onGanttDiagramContextMenu}>
            {virtRowStart > 0 ? <div className="ganttVirtSpacer" style={{ height: virtPaneTop }} aria-hidden="true" /> : null}
            {visibleDiagramRows.map((r, i) => {
              const rowIdx = virtRowStart + i;
              const hangarBoundary = groupMode !== "AIRCRAFT" && isHangarBoundaryRow(rowIdx);
              return (
                <div
                  className={`ganttLabel${rowIdx % 2 ? " ganttRowAlt" : ""}${hangarBoundary ? " ganttHangarBoundary" : ""}${
                    "standId" in r && r.standId && dndProbeStandIds?.has(String(r.standId)) ? " ganttStandFitsType" : ""
                  }${markedGanttRowKeys.has(r.key) ? " ganttRowMark" : ""}`}
                  data-gantt-row={r.key}
                  key={r.key}
                  style={{ height: rowHAt(rowIdx) }}
                  title={
                    groupMode === "AIRCRAFT"
                      ? (r as any).title || undefined
                      : (r as any).title && (r as any).title !== r.label
                        ? (r as any).title
                        : undefined
                  }
                >
                  <div>
                    <strong>{r.label}</strong>
                  </div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {groupMode === "AIRCRAFT" ? r.subLabel : ((r as any).subLabel ?? "")}
                  </div>
                </div>
              );
            })}
            {virtRowEnd < ganttRowCount ? (
              <div className="ganttVirtSpacer" style={{ height: ganttBodyHeight - (ganttRowOffsets[virtRowEnd] ?? ganttBodyHeight) }} aria-hidden="true" />
            ) : null}
          </div>

          <div className="ganttRightCol">
            <div className="ganttRightScroll" ref={bodyScrollRef} onScroll={onBodyScroll}>
              <div
                key={`gantt-inner-${fitLayoutEpoch}`}
                className={`ganttRightInner${showGanttNotes ? " ganttNotesUnderBars" : ""}${ganttDisplayMode === "PLAN_FACT" ? " ganttNotesPlanFact" : ""}`}
                style={{ width: canvasWidth, minWidth: canvasWidth, height: ganttBodyHeight }}
                onPointerDown={onGanttPanPointerDown}
                onPointerMove={onGanttTimelinePointerMove}
                onPointerLeave={onGanttTimelinePointerLeave}
                onContextMenu={onGanttDiagramContextMenu}
                onDragStart={(e) => e.preventDefault()}
                onAuxClick={(e) => {
                  if (e.button === 1) e.preventDefault();
                }}
              >
                {groupMode === "HANGAR_STAND" && visiblePaneLinks.length > 0 ? (
                  <svg
                    className="placementLinkLayer placementLinkLayerActive"
                    width={paneWidth}
                    height={Math.max(ganttBarBandHeight, virtPaneHeight)}
                    viewBox={`${paneLeft} ${virtPaneTop} ${paneWidth} ${Math.max(ganttBarBandHeight, virtPaneHeight)}`}
                    style={{ left: paneLeft, top: virtPaneTop, width: paneWidth, height: Math.max(ganttBarBandHeight, virtPaneHeight) }}
                    aria-hidden="true"
                  >
                    {visiblePaneLinks.map((l) => (
                      <g key={l.key} className="placementLink">
                        <path d={l.d} className="placementLinkHalo" />
                        <path d={l.d} className="placementLinkStroke" stroke={l.color} />
                        <circle cx={l.x1} cy={l.y1} r={1.75} className="placementLinkDot" fill={l.color} />
                        <circle cx={l.x2} cy={l.y2} r={1.75} className="placementLinkDot" fill={l.color} />
                      </g>
                    ))}
                  </svg>
                ) : null}
                <div className="ganttVirtPane" style={{ left: paneLeft, top: virtPaneTop, width: paneWidth, height: virtPaneHeight }}>
                {showGanttGrid ? <GanttScaleGuides minorLefts={scaleGuideMinorLefts} majorLefts={scaleGuideMajorLefts} /> : null}
                <GanttMarkerLine left={markerPaneX} title={markerLabel ? `Метка R: ${markerLabel}` : ""} />
                <TodayLine
                  from={from}
                  to={to}
                  canvasWidth={canvasWidth}
                  currentMinute={currentMinute}
                  timeMode={timelineTimeMode}
                  offsetX={paneLeft}
                  paneWidth={paneWidth}
                />
                {groupMode === "AIRCRAFT"
                  ? aircraftRows.slice(virtRowStart, virtRowEnd).map((r, i) => {
                      const rowIdx = virtRowStart + i;
                      return (
                      <div className={`ganttCanvas${rowIdx % 2 ? " ganttRowAlt" : ""}${rowNotesAt(rowIdx) ? " ganttRowWithNotes" : ""}${markedGanttRowKeys.has(r.key) ? " ganttRowMark" : ""}`} data-gantt-row={r.key} key={r.key} style={{ width: paneWidth, height: rowHAt(rowIdx), minHeight: rowHAt(rowIdx) }}>
                        {r.events.map((p) => {
                          const ev = p.ev;
                          const displayPeriod = dndActive ? { startAt: ev.startAt, endAt: ev.endAt, source: "Опер." as const } : displayPeriodForMode(ev, ganttDisplayMode);
                          const g = calcBarXW({ startAt: displayPeriod.startAt, endAt: displayPeriod.endAt, from, dayWidth, canvasWidth, timeMode: timelineTimeMode });
                          if (!g) return null;
                          const actualSeg =
                            ganttDisplayMode === "PLAN_FACT" && ev.actualStartAt && ev.actualEndAt
                              ? calcBarXW({ startAt: ev.actualStartAt, endAt: ev.actualEndAt, from, dayWidth, canvasWidth, timeMode: timelineTimeMode })
                              : null;
                          if (!barInPane(g.x, g.w) && !(actualSeg && barInPane(actualSeg.x, actualSeg.w))) return null;
                          const { x, w } = g;
                          const outsideHangar = eventBarOutsideHangar(withApronHangarFlag(ev, apronHangarIds));
                          const color =
                            occupancyEventBarColor(ev) ??
                            ganttAircraftBarColor(ev.status, outsideHangar, aircraftTypeMarkColor(ev, aircraftPaletteMap));
                          const visual = barVisualStyle(ev.status, color);
                          const actualTone = factTone(ev);
                          const overrunLabel = factTatLabel(ev);
                          const exitTargetIsFact = Boolean(actualSeg) || displayPeriod.source === "Факт";
                          const exitTargetSeg = actualSeg ?? g;
                          const exitTargetStartAt = exitTargetIsFact && ev.actualStartAt ? ev.actualStartAt : displayPeriod.startAt;
                          const exitTargetEndAt = exitTargetIsFact && ev.actualEndAt ? ev.actualEndAt : displayPeriod.endAt;
                          const isEditorFocused = editorOpen && Boolean(draft?.id) && draft!.id === ev.id;
                          const isParkedDirty = parkedDirtyIds.has(ev.id);
                          const warnTexts = barWarningTexts(ev, statusCatalog, overlapEventIds.has(ev.id));
                          const openWarnings = (event: ReactMouseEvent<HTMLSpanElement>) => {
                            event.stopPropagation();
                            openEventOnSection(ev, "warnings");
                          };

                          return (
                            <Fragment key={ev.segmentKey ?? ev.id}>
                              <div
                                className={`bar${ganttDisplayMode === "PLAN_FACT" ? " barPlanFactPlan" : ""}${displayPeriod.source === "Факт" ? " barCurrentFact" : ""}${outsideHangar ? " barOutsideHangar" : ""}${isEditorFocused ? " barEditing" : ""}${isParkedDirty ? " barParkedDirty" : ""}`}
                                style={{
                                  left: toPaneX(x),
                                  width: w,
                                  cursor: "pointer",
                                  ...visual,
                                  ...barPaddingStyle(w)
                                }}
                                data-event-id={ev.id}
                                onClick={() => pickEvent(ev)}
                                title={`${eventTooltip(ev, timelineTimeMode, statusCatalog, overlapEventIds.has(ev.id), aircraftTypeById)}\n${
                                  copySelectMode
                                    ? "Нажмите, чтобы создать копию"
                                    : canEditEventsEffective
                                    ? "Нажмите, чтобы редактировать"
                                    : "Нажмите, чтобы открыть"
                                }`}
                              >
                                {displayPeriod.source === "Опер."
                                  ? renderTowBreaks({
                                      ev,
                                      barW: w,
                                      barStartAt: displayPeriod.startAt,
                                      barEndAt: displayPeriod.endAt,
                                      barLeftPx: g.leftRaw,
                                      barRightPx: g.rightRaw,
                                      canvasWidth,
                                      dayWidth,
                                      timeMode: timelineTimeMode
                                    })
                                  : null}
                                {displayPeriod.source === "Опер." ? renderPlacementBreaks({ ev, barX: x, barW: w, from, dayWidth, canvasWidth, timeMode: timelineTimeMode }) : null}
                                {canShowBarTitle(w) ? (
                                  <span style={{ position: "relative", zIndex: 5, pointerEvents: "none" }}>
                                    <BarLabel {...ganttBarText(ev, ganttDisplayMode)} warnings={warnTexts} onWarnClick={openWarnings} />
                                  </span>
                                ) : (
                                  <BarWarnMark warnings={warnTexts} onClick={openWarnings} />
                                )}
                                <BarStatusStripe status={ev.status} catalog={statusCatalog} />
                              </div>
                              {actualSeg ? (
                                <div
                                  className={`factBar factBar${actualTone[0].toUpperCase()}${actualTone.slice(1)}${isEditorFocused ? " factBarEditing" : ""}`}
                                  style={{ left: toPaneX(actualSeg.x), width: actualSeg.w }}
                                  title={`${factToneLabel(actualTone)}: ${formatTimelineDate(ev.actualStartAt, timelineTimeMode)} – ${formatTimelineDate(ev.actualEndAt, timelineTimeMode)}${
                                    overrunLabel ? `\n${overrunLabel}` : ""
                                  }`}
                                >
                                  {overrunLabel && canShowBarTitle(actualSeg.w) ? (
                                    <span className="factBarLabel">{overrunLabel}</span>
                                  ) : null}
                                </div>
                              ) : null}
                              {renderEntryTimeLabel(r.events, ev, exitTargetSeg, exitTargetStartAt, exitTargetEndAt, exitTargetIsFact)}
                              {renderExitTimeLabel(r.events, ev, exitTargetSeg, exitTargetStartAt, exitTargetEndAt, exitTargetIsFact)}
                              {showGanttNotes ? (
                                <GanttBarNotes text={ganttBarNotesText(ev)} left={toPaneX(x)} width={w} onClick={() => pickEvent(ev)} />
                              ) : null}
                            </Fragment>
                          );
                        })}
                      </div>
                    );
                    })
                  : hangarStandRows.slice(virtRowStart, virtRowEnd).map((r, i) => {
                      const rowIdx = virtRowStart + i;
                      return (
                      <div
                        className={`ganttCanvas${rowIdx % 2 ? " ganttRowAlt" : ""}${isHangarBoundaryRow(rowIdx) ? " ganttHangarBoundary" : ""}${rowNotesAt(rowIdx) ? " ganttRowWithNotes" : ""}${
                          r.standId && dndProbeStandIds?.has(String(r.standId)) ? " ganttStandFitsType" : ""
                        }${markedGanttRowKeys.has(r.key) ? " ganttRowMark" : ""}`}
                        data-gantt-row={r.key}
                        key={r.key}
                        style={{
                          width: paneWidth,
                          height: rowHAt(rowIdx),
                          minHeight: rowHAt(rowIdx),
                          outline:
                            dndActive && dndHoverKey === r.key && dndHoverIntent === "move"
                              ? "2px solid rgba(37, 99, 235, 0.55)"
                              : undefined,
                          outlineOffset: -2
                        }}
                        data-dnd-drop={dndActive && r.kind === "stand" && r.hangarId ? "1" : undefined}
                        data-row-key={r.key}
                        data-hangar-id={r.hangarId ?? ""}
                      >
                        {String(r.key).endsWith(":lane:0")
                          ? [
                              ...(spaceHoldsQ.data?.holds ?? [])
                                .filter((hold) => {
                                  if (!r.hangarId || hold.hangarId !== r.hangarId) return false;
                                  if (r.kind === "stand" && r.standId) {
                                    if (!hold.standId) return true;
                                    if (hold.standId === r.standId) return true;
                                    return Boolean(hold.layoutId && r.layoutId && hold.layoutId !== r.layoutId);
                                  }
                                  return r.kind === "hangarNoStand" && !hold.standId;
                                })
                                .map((hold) => {
                                  const geom = calcBarXW({
                                    startAt: hold.startAt,
                                    endAt: hold.endAt,
                                    from,
                                    dayWidth,
                                    canvasWidth,
                                    timeMode: timelineTimeMode
                                  });
                                  if (!geom || !barInPane(geom.x, geom.w)) return null;
                                  const where = !hold.standId ? "Ангар целиком" : `Место ${hold.standCode ?? ""}`.trim();
                                  return (
                                    <div
                                      key={hold.id}
                                      className="barHold"
                                      style={{ left: toPaneX(geom.x), width: geom.w, background: occupancyHoldBackground(), outline: SLOT_FRAME_BORDER, outlineOffset: 0 }}
                                      title={`${hold.title}\n${where}\n${formatMskDateTime(hold.startAt)} — ${formatMskDateTime(hold.endAt)}`}
                                    >
                                      {hold.title}
                                    </div>
                                  );
                                }),
                              ...events
                                .filter((ev) => {
                                  const hangarId = ev.hangar?.id ?? ev.layout?.hangarId;
                                  if (ev.eventType?.kind !== "OCCUPANCY" || !r.hangarId || hangarId !== r.hangarId) return false;
                                  if (ev.reservation?.stand?.id) return false;
                                  if (ev.status === "CANCELLED" || ev.status === "DELETED") return false;
                                  if (r.kind === "stand" && r.standId) return true;
                                  return r.kind === "hangarNoStand";
                                })
                                .map((ev) => {
                                  const geom = calcBarXW({
                                    startAt: ev.startAt,
                                    endAt: ev.endAt,
                                    from,
                                    dayWidth,
                                    canvasWidth,
                                    timeMode: timelineTimeMode
                                  });
                                  if (!geom || !barInPane(geom.x, geom.w)) return null;
                                  return (
                                    <div
                                      key={`occ-${ev.id}`}
                                      className="barHold"
                                      style={{
                                        left: toPaneX(geom.x),
                                        width: geom.w,
                                        background: occupancyHoldBackground(ev.eventType?.color),
                                        outline: SLOT_FRAME_BORDER,
                                        outlineOffset: 0
                                      }}
                                      title={`${ev.title || "Занятость"}\nАнгар целиком\n${formatMskDateTime(ev.startAt)} — ${formatMskDateTime(ev.endAt)}`}
                                      data-event-id={ev.id}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        pickEvent(ev);
                                      }}
                                    >
                                      {ev.title || "Занятость"}
                                    </div>
                                  );
                                })
                            ]
                          : null}
                        {dndSlotPaint && r.kind === "stand" && r.standId && String(r.key).endsWith(":lane:0")
                          ? (dndSlotPaint.byStandId.get(String(r.standId)) ?? []).map((slot) => {
                              const geom = calcBarXW({
                                startAt: new Date(slot.startMs).toISOString(),
                                endAt: new Date(slot.endMs).toISOString(),
                                from,
                                dayWidth,
                                canvasWidth,
                                timeMode: timelineTimeMode
                              });
                              if (!geom || !barInPane(geom.x, geom.w)) return null;
                              return (
                                <div
                                  key={`${slot.startMs}-${slot.endMs}`}
                                  className="ganttDndSlot"
                                  style={{ left: toPaneX(geom.x), width: geom.w }}
                                  title={
                                    dndSlotPaint.pack
                                      ? "Схема вмещает всю пачку без сдвига чужих бортов"
                                      : "Свободно для переносимого события"
                                  }
                                />
                              );
                            })
                          : null}
                        {dndActive && ptrPreview && ptrTarget?.rowKey === r.key ? (
                          <div className="ganttDndGhostLayer" aria-hidden="true">
                            {(ptrPreview.bars.length > 1 ? ptrPreview.bars : []).map((bar, idx) => (
                              <div
                                key={`${bar.startAt}-${bar.endAt}-${idx}`}
                                className="ganttDndGhostItem"
                                style={{ left: toPaneX(bar.x), width: bar.w }}
                              />
                            ))}
                            <div
                              className="ganttDndGhostEnvelope"
                              style={{ left: toPaneX(ptrPreview.envelopeX), width: ptrPreview.envelopeW }}
                              title={`Предпросмотр: ${formatTimelineDate(ptrPreview.envelopeStartAt, timelineTimeMode)} – ${formatTimelineDate(
                                ptrPreview.envelopeEndAt,
                                timelineTimeMode
                              )}${(ptrDrag?.eventIds?.length ?? 0) > 1 ? ` · ${ptrDrag!.eventIds.length} событий` : ""}`}
                            >
                              <span className="ganttDndGhostLabel">
                                {formatTimelineDate(ptrPreview.envelopeStartAt, timelineTimeMode)}
                                {" – "}
                                {formatTimelineDate(ptrPreview.envelopeEndAt, timelineTimeMode)}
                                {(ptrDrag?.eventIds?.length ?? 0) > 1 ? ` · ×${ptrDrag!.eventIds.length}` : ""}
                              </span>
                            </div>
                          </div>
                        ) : null}
                        {r.events.map((p) => {
                          const ev = p.ev;
                          const displayPeriod = dndActive ? { startAt: ev.startAt, endAt: ev.endAt, source: "Опер." as const } : displayPeriodForMode(ev, ganttDisplayMode);
                          const g = calcBarXW({ startAt: displayPeriod.startAt, endAt: displayPeriod.endAt, from, dayWidth, canvasWidth, timeMode: timelineTimeMode });
                          if (!g) return null;
                          const actualSeg =
                            ganttDisplayMode === "PLAN_FACT" && ev.actualStartAt && ev.actualEndAt
                              ? calcBarXW({ startAt: ev.actualStartAt, endAt: ev.actualEndAt, from, dayWidth, canvasWidth, timeMode: timelineTimeMode })
                              : null;
                          if (!barInPane(g.x, g.w) && !(actualSeg && barInPane(actualSeg.x, actualSeg.w))) return null;
                          const { x, w } = g;
                          const color = occupancyEventBarColor(ev) ?? aircraftTypeMarkColor(ev, aircraftPaletteMap);
                          const visual = barVisualStyle(ev.status, color);
                          const actualTone = factTone(ev);
                          const overrunLabel = factTatLabel(ev);
                          const exitTargetIsFact = Boolean(actualSeg) || displayPeriod.source === "Факт";
                          const exitTargetSeg = actualSeg ?? g;
                          const exitTargetStartAt = exitTargetIsFact && ev.actualStartAt ? ev.actualStartAt : displayPeriod.startAt;
                          const exitTargetEndAt = exitTargetIsFact && ev.actualEndAt ? ev.actualEndAt : displayPeriod.endAt;
                          const isEditorFocused = editorOpen && Boolean(draft?.id) && draft!.id === ev.id;
                          const isParkedDirty = parkedDirtyIds.has(ev.id);
                          const isPlacementDimmed = Boolean(selectedPlacementEventId) && ev.id !== selectedPlacementEventId;
                          const isDndSelected = dndActive && selectedDndEventIds.includes(ev.id);
                          const isDndBumpHover = dndActive && dndHoverBarIds.includes(ev.id) && dndHoverIntent === "bump";
                          const isMultiPlacementDndBlocked = (ev.placementCount ?? 1) > 1;
                          const bridge = ev.segmentKey ? placementBridgeBySegmentKey.get(ev.segmentKey) : undefined;
                          const bridgeMarkTop = ganttDisplayMode === "PLAN_FACT" ? 16 : 22;
                          const bridgeTitleBits = [
                            bridge?.prevLabel ? `Ранее: ${bridge.prevLabel}` : "",
                            bridge?.nextLabel ? `Далее: ${bridge.nextLabel}` : ""
                          ]
                            .filter(Boolean)
                            .join("\n");
                          const warnTexts = barWarningTexts(ev, statusCatalog, overlapEventIds.has(ev.id));
                          const openWarnings = (event: ReactMouseEvent<HTMLSpanElement>) => {
                            event.stopPropagation();
                            if (dndActive) return;
                            openEventOnSection(ev, "warnings");
                          };

                          return (
                            <Fragment key={ev.segmentKey ?? ev.id}>
                              <div
                              className={`bar${ganttDisplayMode === "PLAN_FACT" ? " barPlanFactPlan" : ""}${displayPeriod.source === "Факт" ? " barCurrentFact" : ""}${ev.placementOrigin === "AUTO_GAP" ? " barAutoGap" : ""}${isEditorFocused ? " barEditing" : ""}${isParkedDirty ? " barParkedDirty" : ""}${isPlacementDimmed ? " barDimmed" : ""}`}
                              style={{
                                left: toPaneX(x),
                                width: w,
                                cursor: dndActive ? (isMultiPlacementDndBlocked ? "not-allowed" : "grab") : "pointer",
                                ...visual,
                                ...barPaddingStyle(w),
                                boxShadow: isDndSelected
                                  ? "0 0 0 2px rgba(14, 165, 233, 0.95), 0 0 0 5px rgba(14, 165, 233, 0.25)"
                                  : isDndBumpHover
                                    ? "0 0 0 2px rgba(239, 68, 68, 0.95)"
                                    : undefined
                              }}
                              data-dnd-bar={dndActive && !isMultiPlacementDndBlocked ? "1" : undefined}
                              data-event-id={ev.id}
                              onPointerDown={(e) => {
                                if (!dndActive) return;
                                if (isMultiPlacementDndBlocked) {
                                  setDndNotice("Многоэтапное событие изменяется только в карточке — Drag&Drop отключён.");
                                  return;
                                }
                                if (e.button !== 0) return;
                                if (spacePanRef.current) return; // Space = pan, не DnD
                                // Ctrl/Cmd/Shift — мультивыбор без старта drag
                                if (e.metaKey || e.ctrlKey || e.shiftKey) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setSelectedDndEventIds((prev) =>
                                    prev.includes(ev.id) ? prev.filter((id) => id !== ev.id) : [...prev, ev.id]
                                  );
                                  return;
                                }
                                e.preventDefault();
                                e.stopPropagation();
                                try {
                                  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
                                } catch {
                                  // ignore
                                }
                                setPtrTarget(null);
                                setDndHoverKey(null);
                                setDndHoverBarIds([]);
                                setDndHoverIntent(null);
                                const right = bodyScrollRef.current;
                                const rect = right?.getBoundingClientRect();
                                const px = rect && right ? pointerContentOffset(e.clientX, rect.left, right.scrollLeft) : x;

                                const selected =
                                  selectedDndEventIds.includes(ev.id) && selectedDndEventIds.length > 1
                                    ? [ev.id, ...selectedDndEventIds.filter((id) => id !== ev.id)]
                                    : [ev.id];
                                const items = dndItemsForSelection(selected, ev, events);
                                const dragState: DndPtrDrag = {
                                  eventId: ev.id,
                                  eventIds: items.map((item) => item.eventId),
                                  mode: "move",
                                  started: false,
                                  startClientX: e.clientX,
                                  startClientY: e.clientY,
                                  grabOffsetPx: Math.max(0, px - x),
                                  origStartMs: dayjs(ev.startAt).valueOf(),
                                  origEndMs: dayjs(ev.endAt).valueOf(),
                                  originHangarId: String(r.hangarId ?? ""),
                                  originRowKey: String(r.key),
                                  items
                                };
                                ptrPreviewRef.current = null;
                                setPtrPreview(null);
                                ptrDragRef.current = dragState;
                                setPtrDrag(dragState);
                                if (r.hangarId) {
                                  const t = { hangarId: String(r.hangarId), rowKey: String(r.key), intent: "move" as const };
                                  ptrTargetRef.current = t;
                                  setPtrTarget(t);
                                }
                              }}
                              onClick={() => {
                                // В режиме DnD клик не должен открывать карточку
                                if (dndActive) return;
                                pickEvent(ev);
                              }}
                              title={`${eventTooltip(ev, timelineTimeMode, statusCatalog, overlapEventIds.has(ev.id), aircraftTypeById)}${bridgeTitleBits ? `\n${bridgeTitleBits}` : ""}\n${
                                dndActive && isMultiPlacementDndBlocked
                                  ? "Многоэтапное событие изменяется только в карточке"
                                  : dndActive
                                  ? "Ctrl+клик - выбрать несколько · тяните для переноса"
                                  : copySelectMode
                                    ? "Нажмите, чтобы создать копию"
                                    : "Нажмите, чтобы редактировать"
                              }`}
                            >
                              {displayPeriod.source === "Опер."
                                ? renderTowBreaks({
                                    ev,
                                    barW: w,
                                    barStartAt: displayPeriod.startAt,
                                    barEndAt: displayPeriod.endAt,
                                    barLeftPx: g.leftRaw,
                                    barRightPx: g.rightRaw,
                                    canvasWidth,
                                    dayWidth,
                                    timeMode: timelineTimeMode
                                  })
                                : null}
                              {canShowBarTitle(w) ? (
                                <span style={{ position: "relative", zIndex: 5, pointerEvents: "none" }}>
                                  <BarLabel {...ganttBarText(ev, ganttDisplayMode)} warnings={warnTexts} onWarnClick={openWarnings} />
                                </span>
                              ) : (
                                <BarWarnMark warnings={warnTexts} onClick={openWarnings} />
                              )}
                              <BarStatusStripe status={ev.status} catalog={statusCatalog} />
                              </div>
                            {bridge?.prevLabel ? (
                              <div
                                className={`placementBridgeMark placementBridgeMarkIn${isPlacementDimmed ? " placementBridgeMarkDimmed" : ""}`}
                                style={{ left: toPaneX(x), top: bridgeMarkTop }}
                                aria-hidden="true"
                              />
                            ) : null}
                            {bridge?.nextLabel ? (
                              <div
                                className={`placementBridgeMark placementBridgeMarkOut${isPlacementDimmed ? " placementBridgeMarkDimmed" : ""}`}
                                style={{ left: toPaneX(x + w), top: bridgeMarkTop }}
                                aria-hidden="true"
                              />
                            ) : null}
                            {actualSeg ? (
                              <div
                                className={`factBar factBar${actualTone[0].toUpperCase()}${actualTone.slice(1)}${isEditorFocused ? " factBarEditing" : ""}${isPlacementDimmed ? " barDimmed" : ""}`}
                                style={{ left: toPaneX(actualSeg.x), width: actualSeg.w }}
                                title={`${factToneLabel(actualTone)}: ${formatTimelineDate(ev.actualStartAt, timelineTimeMode)} – ${formatTimelineDate(ev.actualEndAt, timelineTimeMode)}${
                                  overrunLabel ? `\n${overrunLabel}` : ""
                                }`}
                              >
                                {overrunLabel && canShowBarTitle(actualSeg.w) ? (
                                  <span className="factBarLabel">{overrunLabel}</span>
                                ) : null}
                              </div>
                            ) : null}
                            {renderEntryTimeLabel(r.events, ev, exitTargetSeg, exitTargetStartAt, exitTargetEndAt, exitTargetIsFact)}
                            {renderExitTimeLabel(r.events, ev, exitTargetSeg, exitTargetStartAt, exitTargetEndAt, exitTargetIsFact)}
                            {showGanttNotes ? (
                              <GanttBarNotes text={ganttBarNotesText(ev)} left={toPaneX(x)} width={w} onClick={() => { if (!dndActive) pickEvent(ev); }} />
                            ) : null}
                            </Fragment>
                          );
                        })}
                      </div>
                    );
                    })}
                </div>
              </div>
            </div>
          </div>
        </div>

        {q.isLoading ? (
          <div style={{ padding: 16 }} className="muted">
            Загрузка…
          </div>
        ) : null}
        {!q.isLoading && events.length === 0 ? (
          <div style={{ padding: 16 }} className="muted">
            Нет событий в выбранном диапазоне.
          </div>
        ) : null}
        <div className="ganttStickyFooter" ref={ganttStickyFooterRef} aria-label="Нижняя панель диаграммы">
          <div className="ganttBottomScrollRow" aria-hidden="true">
            <div className="ganttBottomScrollSpacer" style={ganttLabelColStyle} />
            <div className="ganttBottomScrollViewport" ref={bottomScrollRef} onScroll={onBottomScroll}>
              <div
                key={`gantt-bottom-${fitLayoutEpoch}`}
                className="ganttBottomScrollInner"
                style={{ width: canvasWidth, minWidth: canvasWidth }}
              />
            </div>
          </div>
          {showSlotHistogram ? (
            <div className="ganttSlotHistogramRow">
              <div className="ganttSlotHistogramLabel" style={ganttLabelColStyle}>
                <strong>События</strong>
                <span>кол-во в периоде</span>
              </div>
              <div className="ganttSlotHistogramViewport" ref={histogramViewportRef}>
                <div
                  key={`gantt-hist-${fitLayoutEpoch}`}
                  className="ganttSlotHistogramCanvas"
                  style={{ width: canvasWidth, minWidth: canvasWidth }}
                  onPointerMove={onGanttTimelinePointerMove}
                  onPointerLeave={onGanttTimelinePointerLeave}
                >
                  <div className="ganttVirtPane" style={{ left: paneLeft, width: paneWidth, top: 0, height: 76 }}>
                  {showGanttGrid ? <GanttScaleGuides minorLefts={scaleGuideMinorLefts} majorLefts={scaleGuideMajorLefts} /> : null}
                  <GanttMarkerLine left={markerPaneX} title={markerLabel ? `Метка R: ${markerLabel}` : ""} />
                  {slotHistogram.length > 0 ? (
                    visibleHistogramBuckets.map((b) => {
                      const occupiedPct = b.occupied > 0 ? (b.occupied / slotHistogramMaxOccupied) * 100 : 0;
                      return (
                        <div
                          className="slotBucket"
                          key={b.key}
                          style={{ left: b.paneLeft, width: b.paneWidth }}
                          title={`${b.label}: событий ${b.occupied}`}
                        >
                          <div className="slotBucketOccupied" style={{ height: `${occupiedPct}%` }} />
                          {b.occupied > 0 && b.paneWidth >= 22 ? (
                            <span className="slotBucketValue" style={{ bottom: `calc(${occupiedPct}% + 3px)` }}>
                              {b.occupied}
                            </span>
                          ) : null}
                        </div>
                      );
                    })
                  ) : (
                  <div className="slotHistogramEmpty">Нет событий в выбранном диапазоне</div>
                  )}
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
      )}
      </div>
        );
      }}
      />

      <ParkedEditorStack
        sessions={parkedSessions}
        beneathModal={confirmOpen || legendOpen || Boolean(reasonFixAuditId)}
        onRestore={(key) => {
          restoreParkedEditor(key);
        }}
        onClose={closeParkedEditor}
      />

      <FloatingEditorPanel
        open={editorOpen}
        collapsed={false}
        onCollapsedChange={(collapsed) => {
          if (collapsed) parkActiveEditor();
        }}
        title={
          !canEditEventsEffective
            ? "Просмотр события"
            : draft?.id
            ? "Редактирование события"
            : copyFromTitle
            ? "Копия события"
            : "Новое событие"
        }
        summary={editorSummary || "Карточка события"}
        beneathModal={confirmOpen || legendOpen || Boolean(reasonFixAuditId)}
        onClose={() => {
          closeActiveEditor();
        }}
        headerActions={
          draft?.id ? (
            <>
              {shareHint ? <span className="drawerShareHint" role="status">{shareHint}</span> : null}
              <EventWatchButton eventId={draft.id} variant="drawer" />
              <button
                className="drawerShareBtn"
                onClick={() => void shareCurrentEvent()}
                aria-label="Поделиться"
                title="Поделиться ссылкой на событие"
                type="button"
              >
                <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path
                    d="M10 2.5v9.5M10 2.5L6.5 6M10 2.5L13.5 6"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M4 11.5v3.2c0 .7.56 1.3 1.25 1.3h9.5c.69 0 1.25-.6 1.25-1.3v-3.2"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </>
          ) : null
        }
      >
        {!draft ? (
          <div className="muted">Нет данных формы.</div>
        ) : (
          <div className="evEditor">
            {remoteHint && draft.id ? (
              <div className="liveStaleBanner" role="status">
                <span>Событие изменилось. Поля карточки оставлены как есть.</span>
                <button type="button" className="btn" onClick={() => void pullRemoteDraft()}>
                  Подтянуть серверную версию
                </button>
              </div>
            ) : null}
            {copyFromTitle ? (
              <div className="copyNotice" role="alert">
                <span className="copyNoticeDot" aria-hidden="true" />
                <div>
                  <strong>Режим копирования.</strong> Сохранение создаст <strong>новое событие</strong> на
                  основе «{copyFromTitle}». При необходимости измените дату, статус и параметры.
                </div>
              </div>
            ) : null}

            {!canEditEventsEffective ? (
              <div className="contextNotice" role="status">
                <strong>Режим просмотра.</strong> У вашей роли нет прав на редактирование событий. Карточка
                доступна только для просмотра.
              </div>
            ) : null}

            <div className="evEditorStack">
              <nav className="evSectionNav" aria-label="Разделы карточки">
                {editorNav.map((item, index) => (
                  <SectionDigit
                    key={item.id}
                    index={index}
                    label={item.label}
                    warn={item.id === "warnings" && item.count > 0}
                    open={openSections.includes(item.id)}
                    onToggle={() => toggleSection(item.id)}
                  />
                ))}
              </nav>
              <div className="evEditorPane">
            <section id="ev-section-warnings" className="evCard" hidden={!openSections.includes("warnings")}>
              <header className="evCardHeader">
                <EvCardTitle
                  helpLabel="Замечания"
                  help={
                    <>
                      <p>То, на что планировщику стоит посмотреть в этом событии. Сохранение из-за замечания не блокируется.</p>
                      <ul>
                        <li>На диаграмме «!» перед TAT стоит за пустые буксировки, пустую трудоёмкость MPS, нахлёст, слот C-check позже DeadLine и пустой факт у завершённого. Наведите на знак, чтобы прочитать список.</li>
                        <li>Строка открывает соответствующий раздел карточки.</li>
                        <li>Пустые цех, вид ТО, дедлайн и трудоёмкость бюджета, а также буксировка при стоянке борта в ангаре, остаются жёлтым замечанием и на бар не выносятся. Слот позже DeadLine проверяется только у C-check.</li>
                      </ul>
                    </>
                  }
                >
                  Замечания
                </EvCardTitle>
              </header>
              <div className="evCardBody">
                {cardWarnings.length === 0 ? (
                  <div className="muted">Замечаний нет.</div>
                ) : (
                  <ul className="evWarningList">
                    {cardWarnings.map((warning) => (
                      <li key={warning.id}>
                        <button type="button" className="evWarningJump" onClick={() => revealSection(warning.section)}>
                          <span className="barWarnMark" aria-hidden="true">!</span>
                          <span>{warning.text}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
            <fieldset className="evReadonlyFieldset" disabled={!canEditEventsEffective}>
            <section id="ev-section-main" className="evCard" hidden={!openSections.includes("main")}>
              <header className="evCardHeader">
                <EvCardTitle
                  helpLabel="Основная информация"
                  help={
                    <>
                      <p>Идентификация события: название, статус, тип планирования, тип события, борт и ответственный цех.</p>
                      <ul>
                        <li>Для события из массового планирования борт сначала VIRT: выберите реальный из справочника до согласования или завершения.</li>
                        <li>Оператор и тип ВС подставляются из справочника по выбранному борту.</li>
                        <li>Новые события создаются как оперативные; уровень на форме не выбирается.</li>
                      </ul>
                    </>
                  }
                >
                  Основная информация
                </EvCardTitle>
              </header>
              <div className="evCardBody">
                <div className="evMainInfo">
                  <label className="evField evEventTitleField">
                    <input
                      className="evInput evEventTitleInput"
                      value={draft.title}
                      onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                      placeholder="Например: Техобслуживание А320"
                      aria-label="Название события"
                    />
                  </label>

                  <div className="evMainInfoGroup" aria-label="Параметры события">
                    <div className="evField">
                      <span className="evFieldLabel">Статус</span>
                      <SingleSelectDropdown
                        className="evSelect"
                        searchable
                        allowEmpty={false}
                        searchPlaceholder="Введите статус"
                        options={selectableStatusOptions}
                        value={draft.status}
                        onChange={(status) => setDraft({ ...draft, status: status as EditorDraft["status"] })}
                        width="100%"
                      />
                    </div>
                    <div className="evField">
                      <span className="evFieldLabel">Тип планирования</span>
                      <SingleSelectDropdown
                        className="evSelect"
                        searchable
                        allowEmpty={false}
                        searchPlaceholder="Введите тип планирования"
                        options={[
                          { id: "PLANNED", label: "Плановое" },
                          { id: "UNPLANNED", label: "Внеплановое" }
                        ]}
                        value={draft.planningKind}
                        disabled={scheduleLockedByDone}
                        onChange={(next) => {
                          const planningKind = next as EditorDraft["planningKind"];
                          setDraft({
                            ...draft,
                            planningKind,
                            budgetStartAtLocal: planningKind === "PLANNED" ? draft.budgetStartAtLocal || draft.startAtLocal : "",
                            budgetEndAtLocal: planningKind === "PLANNED" ? draft.budgetEndAtLocal || draft.endAtLocal : "",
                            placements: draft.placements.map((p) =>
                              planningKind === "PLANNED"
                                ? {
                                    ...p,
                                    budgetStartAtLocal: p.budgetStartAtLocal || p.startAtLocal,
                                    budgetEndAtLocal: p.budgetEndAtLocal || p.endAtLocal
                                  }
                                : { ...p, budgetStartAtLocal: "", budgetEndAtLocal: "" }
                            )
                          });
                        }}
                        width="100%"
                      />
                    </div>
                    <div className="evField">
                      <span className="evFieldLabel">Тип события</span>
                      <SingleSelectDropdown
                        className="evSelect"
                        searchable
                        searchPlaceholder="Введите тип события"
                        placeholder="— выберите —"
                        emptyLabel="— выберите —"
                        options={(eventTypesQ.data ?? []).map((type) => ({ id: type.id, label: type.name }))}
                        value={draft.eventTypeId}
                        disabled={scheduleLockedByDone}
                        onChange={(eventTypeId) => {
                          const nextType = (eventTypesQ.data ?? []).find((type) => type.id === eventTypeId);
                          const nextOccupancy = nextType?.kind === "OCCUPANCY";
                          setDraft({
                            ...draft,
                            eventTypeId,
                            ...(nextOccupancy
                              ? {
                                  aircraftId: "",
                                  virtualOperatorId: "",
                                  virtualTypeId: "",
                                  title: !draft.title.trim() || draft.title === "ТО" ? nextType?.name || "Занятость" : draft.title
                                }
                              : {})
                          });
                        }}
                        width="100%"
                        maxHeight={280}
                      />
                    </div>
                    <label className="evField">
                      <span className="evFieldLabel">Нормализованная форма (подробно)</span>
                      <input
                        className="evInput"
                        value={draft.normalizedFormDetail}
                        maxLength={300}
                        onChange={(e) => setDraft({ ...draft, normalizedFormDetail: e.target.value })}
                        placeholder="Уточнение формы ТО"
                      />
                    </label>
                  </div>

                  {occupancyDraft ? (
                    <p className="muted">Занятость без борта и типа ВС. Укажите ангар: без места закрыт весь ангар, с местом — только оно.</p>
                  ) : (
                  <div className="evMainInfoGroup" aria-label="Воздушное судно">
                    <div className={`evField${virtualNeedsRealAircraft ? " evFieldVirtualAircraft" : ""}`}>
                      <span className="evFieldLabel">Борт</span>
                      {!aircraftFieldEditable ? (
                        <input
                          className="evInput evInputReadonly"
                          value={aircraftFieldLabel}
                          readOnly
                          title="Борт можно менять только на согласовании, либо пока не выбран реальный борт вместо VIRT"
                        />
                      ) : (
                        <SingleSelectDropdown
                          className="evSelect"
                          searchable
                          searchPlaceholder="Найти борт"
                          placeholder={virtualNeedsRealAircraft ? `${VIRTUAL_AIRCRAFT_LABEL} — выберите из справочника` : "— выберите —"}
                          emptyLabel={virtualNeedsRealAircraft ? `${VIRTUAL_AIRCRAFT_LABEL} — выберите из справочника` : "— выберите —"}
                          options={aircraftSelectOptions}
                          value={draft.aircraftId}
                          onChange={(aircraftId) => {
                            if (aircraftId === VIRTUAL_AIRCRAFT_OPTION_ID) {
                              const current = (aircraftQ.data ?? []).find((item) => item.id === draft.aircraftId);
                              setDraft({
                                ...draft,
                                aircraftId,
                                virtualOperatorId: draft.virtualOperatorId || current?.operatorId || "",
                                virtualTypeId: draft.virtualTypeId || current?.typeId || ""
                              });
                              return;
                            }
                            setDraft({ ...draft, aircraftId });
                          }}
                          width="100%"
                          maxHeight={280}
                        />
                      )}
                    </div>
                    {virtDraft ? (
                      <div className="evField">
                        <span className="evFieldLabel">Оператор</span>
                        <SingleSelectDropdown
                          className="evSelect"
                          searchable
                          searchPlaceholder="Найти оператора"
                          placeholder="— выберите —"
                          emptyLabel="— выберите —"
                          options={(operatorsQ.data ?? []).map((operator) => ({ id: operator.id, label: operator.name }))}
                          value={draft.virtualOperatorId}
                          onChange={(virtualOperatorId) => setDraft({ ...draft, virtualOperatorId })}
                          width="100%"
                          maxHeight={280}
                        />
                      </div>
                    ) : (
                    <label className="evField">
                      <span className="evFieldLabel">Оператор</span>
                      <input
                        className="evInput evInputReadonly"
                        value={draft.aircraftId ? selectedAircraft?.operator?.name ?? "—" : "—"}
                        readOnly
                      />
                    </label>
                    )}
                    {virtDraft ? (
                      <div className="evField">
                        <span className="evFieldLabel">Тип ВС</span>
                        <SingleSelectDropdown
                          className="evSelect"
                          searchable
                          searchPlaceholder="Найти тип ВС"
                          placeholder="— выберите —"
                          emptyLabel="— выберите —"
                          options={(aircraftTypesQ.data ?? []).map((type) => ({
                            id: type.id,
                            label: type.icaoType ? `${type.icaoType} • ${type.name}` : type.name
                          }))}
                          value={draft.virtualTypeId}
                          onChange={(virtualTypeId) => setDraft({ ...draft, virtualTypeId })}
                          width="100%"
                          maxHeight={280}
                        />
                      </div>
                    ) : (
                    <label className="evField">
                      <span className="evFieldLabel">Тип ВС</span>
                      <input
                        className="evInput evInputReadonly"
                        value={
                          selectedAircraft?.type
                            ? `${selectedAircraft.type.icaoType ? `${selectedAircraft.type.icaoType} • ` : ""}${selectedAircraft.type.name}`
                            : "—"
                        }
                        readOnly
                      />
                    </label>
                    )}
                  </div>
                  )}

                  <div className="evMainInfoGroup" aria-label="Цех и контур">
                    <div className="evField">
                      <span className="evFieldLabel">Ответственный цех</span>
                      <SingleSelectDropdown
                        className="evSelect"
                        searchable
                        searchPlaceholder="Введите название цеха"
                        placeholder="— не задан —"
                        emptyLabel="— не задан —"
                        options={(workshopsQ.data ?? [])
                          .filter((workshop) => workshop.isActive !== false || workshop.id === draft.workshopId)
                          .map((workshop) => ({
                            id: workshop.id,
                            label: workshop.name
                          }))}
                        value={draft.workshopId}
                        onChange={(workshopId) =>
                          setDraft({
                            ...draft,
                            workshopId,
                            lineBase: lineBaseAfterWorkshopChange(workshopId, workshopsQ.data ?? [], draft.lineBase)
                          })
                        }
                        width="100%"
                        maxHeight={280}
                      />
                    </div>
                    <div className="evField">
                      <span className="evFieldLabel">L/B</span>
                      <SingleSelectDropdown
                        className="evSelect"
                        allowEmpty
                        placeholder="— не задан —"
                        emptyLabel="— не задан —"
                        options={[
                          { id: "LINE", label: LINE_BASE_LABEL.LINE },
                          { id: "BASE", label: LINE_BASE_LABEL.BASE }
                        ]}
                        value={draft.lineBase}
                        onChange={(lineBase) => setDraft({ ...draft, lineBase: parseLineBase(lineBase) ?? "" })}
                        width="100%"
                      />
                    </div>
                    <label className="evField evFieldDeadline">
                      <span className="evFieldLabel">DeadLine</span>
                      <input
                        className="evInput"
                        type="date"
                        value={draft.deadlineAtLocal}
                        disabled={scheduleLockedByDone}
                        title={
                          scheduleLockedByDone
                            ? "Нельзя менять DeadLine у завершённого события. Сначала смените статус."
                            : "DeadLine"
                        }
                        onChange={(e) => setDraft({ ...draft, deadlineAtLocal: e.target.value })}
                      />
                    </label>
                  </div>
                </div>
              </div>
            </section>
            </fieldset>
            <fieldset className="evReadonlyFieldset" disabled={!canEditEventsEffective}>
            <section id="ev-section-periods" className="evCard" hidden={!openSections.includes("periods")}>
              <header className="evCardHeader">
                <EvCardTitle
                  helpLabel="Периоды и TAT"
                  help={
                    <>
                      <p>Три периода события для планирования и сравнения.</p>
                      <ul>
                        <li>Оперативный период управляет полоской на Гантте и размещением в ангаре.</li>
                        <li>Если у C-check начало оперативного слота позже DeadLine, показывается подсказка. Сохранение при этом не блокируется.</li>
                        <li>Бюджетный период нужен для планового TAT; у внеплановых событий он скрыт.</li>
                        <li>Фактический период заполняется по ходу работы. Если факт совпадает с оперативным планом, сохранение не спрашивает причину изменения. Статус «Завершено» ставится автоматически, когда фактическое окончание уже наступило, и снимается, если эта дата ещё впереди.</li>
                      </ul>
                    </>
                  }
                >
                  Периоды и TAT
                </EvCardTitle>
              </header>
              <div className="evCardBody">
                <fieldset
                  className={`evReadonlyFieldset${scheduleLockedByDone ? " evLockedReadonly" : ""}`}
                  disabled={scheduleLockedByDone}
                >
                <div className="evPeriodGrid">
                  <div className="evPeriodName">Оперативный</div>
                  <label className="evField">
                    <span className="evFieldLabel">Дата начала</span>
                    <input
                      className="evInput"
                      type="datetime-local"
                      value={draft.startAtLocal}
                      onChange={(e) => setDraft({ ...draft, startAtLocal: e.target.value })}
                    />
                  </label>
                  <label className="evField">
                    <span className="evFieldLabel">Дата окончания</span>
                    <input
                      className="evInput"
                      type="datetime-local"
                      value={draft.endAtLocal}
                      onChange={(e) => setDraft({ ...draft, endAtLocal: e.target.value })}
                    />
                  </label>
                  <label className="evField">
                    <span className="evFieldLabel">TAT</span>
                    <input className="evInput evInputReadonly" value={formatTatDetailed(draft.startAtLocal, draft.endAtLocal)} readOnly />
                  </label>
                  {draftIsCCheck && slotStartAfterDeadline(draft.startAtLocal, draft.deadlineAtLocal) ? (
                    <div className="evDeadlineHint" role="status">
                      {DEADLINE_SLOT_HINT}
                    </div>
                  ) : null}

                  <div className="evPeriodName">Бюджетный</div>
                  <label className="evField">
                    <span className="evFieldLabel">Дата начала</span>
                    <input
                      className="evInput"
                      type="datetime-local"
                      value={draft.budgetStartAtLocal}
                      onChange={(e) => setDraft({ ...draft, budgetStartAtLocal: e.target.value })}
                      disabled={draft.planningKind === "UNPLANNED"}
                    />
                  </label>
                  <label className="evField">
                    <span className="evFieldLabel">Дата окончания</span>
                    <input
                      className="evInput"
                      type="datetime-local"
                      value={draft.budgetEndAtLocal}
                      onChange={(e) => setDraft({ ...draft, budgetEndAtLocal: e.target.value })}
                      disabled={draft.planningKind === "UNPLANNED"}
                    />
                  </label>
                  <label className="evField">
                    <span className="evFieldLabel">TAT</span>
                    <input className="evInput evInputReadonly" value={formatTatDetailed(draft.budgetStartAtLocal, draft.budgetEndAtLocal)} readOnly />
                  </label>

                  <div className="evPeriodName">Фактический</div>
                  <label className="evField">
                    <span className="evFieldLabel">Дата начала</span>
                    <input
                      className="evInput"
                      type="datetime-local"
                      value={draft.actualStartAtLocal}
                      onChange={(e) => setDraft({ ...draft, actualStartAtLocal: e.target.value })}
                    />
                  </label>
                  <label className="evField">
                    <span className="evFieldLabel">Дата окончания</span>
                    <input
                      className="evInput"
                      type="datetime-local"
                      value={draft.actualEndAtLocal}
                      onChange={(e) => setDraft({ ...draft, actualEndAtLocal: e.target.value })}
                    />
                  </label>
                  <label className="evField">
                    <span className="evFieldLabel">TAT</span>
                    <input className="evInput evInputReadonly" value={formatTatDetailed(draft.actualStartAtLocal, draft.actualEndAtLocal)} readOnly />
                  </label>
                </div>
                </fieldset>
              </div>
            </section>
            </fieldset>
            <fieldset className="evReadonlyFieldset" disabled={!canEditEventsEffective}>
            <section id="ev-section-place" className="evCard" hidden={!openSections.includes("place")}>
              <header className="evCardHeader">
                <EvCardTitle
                  helpLabel="Ангар и место"
                  help={
                    <>
                      <p>Где событие выполняется: ангар, вариант размещения и место.</p>
                      <ul>
                        <li>Ангар без схемы и места сохраняется как «Ангар / без места» и слот не занимает.</li>
                        <li>Место записывается вместе с событием и занимает слот только вместе со схемой.</li>
                        <li>Варианты размещения фильтруются по совместимости с типом ВС.</li>
                        <li>При нескольких размещениях этапы открываются компактным списком ниже.</li>
                        <li>Если слот начинается вне ангара, здесь показывается ангар и место этапа постановки в ангар. Более поздняя перестановка в другой ангар заменяет эти данные.</li>
                        <li>«Без ангара» остаётся только у бортов, которые в ангар не встают.</li>
                        <li>Первый этап начинается, а последний заканчивается вместе с оперативным периодом события.</li>
                        <li>
                          «Разрешить нахлёст» виден только при праве старшего планировщика. Без него занятое место или
                          другая схема в том же ангаре сохранение отклоняют. Факт, закрытый позже плана, тоже занимает
                          стоянку: сохранить его поверх уже занятого места нельзя.
                        </li>
                      </ul>
                    </>
                  }
                >
                  Ангар и место
                </EvCardTitle>
              </header>
              <div className="evCardBody">
                <fieldset
                  className={`evReadonlyFieldset${scheduleLockedByDone ? " evLockedReadonly" : ""}`}
                  disabled={scheduleLockedByDone}
                >
                <div className="evLocationGrid">
                  <div className="evField">
                    <span className="evFieldLabel">Ангар</span>
                    <SingleSelectDropdown
                      className="evSelect"
                      searchable
                      searchPlaceholder="Введите ангар"
                      placeholder="— не задан —"
                      emptyLabel="— не задан —"
                      options={(hangarsQ.data ?? []).map((hangar) => ({ id: hangar.id, label: hangarFilterLabel(hangar) }))}
                      value={draft.hangarId}
                      disabled={draft.multiPlacement}
                      onChange={(hangarId) => setDraft({ ...draft, hangarId, layoutId: "", standId: "" })}
                      width="100%"
                    />
                  </div>
                  <div className="evField">
                    <span className="evFieldLabel">Вариант размещения</span>
                    <SingleSelectDropdown
                      className="evSelect"
                      searchable
                      searchPlaceholder="Введите вариант размещения"
                      placeholder="— не задан —"
                      emptyLabel="— не задан —"
                      options={layoutSelectOptions}
                      value={draft.layoutId}
                      disabled={draft.multiPlacement || !draft.hangarId || !draftHangarAllowsPlacement}
                      onChange={(layoutId) => setDraft({ ...draft, layoutId, standId: "" })}
                      width="100%"
                    />
                  </div>
                  <div className="evField">
                    <span className="evFieldLabel">Место</span>
                    <SingleSelectDropdown
                      className="evSelect"
                      searchable
                      searchPlaceholder="Введите название места"
                      placeholder="— не выбрано —"
                      emptyLabel="— не выбрано —"
                      options={standSelectOptions}
                      value={draft.standId}
                      disabled={draft.multiPlacement || !draft.layoutId || !draftHangarAllowsPlacement}
                      onChange={(standId) => setDraft({ ...draft, standId })}
                      width="100%"
                    />
                  </div>
                </div>
                {occupancyDraft ? <p className="muted">Без выбранного места занят ангар целиком.</p> : null}
                {draft.hangarId && !draftHangarAllowsPlacement ? <p className="muted">{VIRTUAL_HANGAR_NO_PLACEMENT}</p> : null}
                {draft.multiPlacement ? (
                  <p className="muted">
                    При нескольких этапах ангар и место берутся из последней постановки в ангар. Если борт в ангар не встаёт, остаётся «без ангара».
                  </p>
                ) : null}
                <div className="evToggleStack">
                  <EvToggle
                    checked={draft.multiPlacement}
                    onChange={setMultiPlacementMode}
                    label="Событие в нескольких ангарах"
                    hint="Позволяет задать последовательность этапов размещения"
                  />
                  {canAllowOverlap ? (
                    <EvToggle
                      checked={draft.allowOverlap}
                      onChange={(allowOverlap) => setDraft({ ...draft, allowOverlap })}
                      label="Разрешить нахлёст при сохранении"
                      hint={
                        draft.allowOverlap
                          ? "Нахлёст уже разрешён для этого события и сохраняется при следующих изменениях"
                          : "При конфликте места сохранение будет отклонено"
                      }
                    />
                  ) : selectedDraftEvent?.allowOverlap ? (
                    <p className="muted">Нахлёст для этого события уже разрешён. Снять его может старший планировщик.</p>
                  ) : null}
                </div>
                {draft.multiPlacement ? (
                  <EventPlacementsEditor
                    placements={draft.placements}
                    autoFillGapPlacements={draft.autoFillGapPlacements}
                    eventStartAtLocal={draft.startAtLocal}
                    eventEndAtLocal={draft.endAtLocal}
                    planningKind={draft.planningKind}
                    hangars={hangarsQ.data ?? []}
                    layoutsByHangar={layoutsByHangar}
                    standsByLayout={standsByLayout}
                    disabled={scheduleLockedByDone}
                    onPatch={setDraftPlacement}
                    onAdd={addPlacementDraft}
                    onRemove={removePlacementDraft}
                    onAutoFillChange={setAutoFillGapPlacements}
                    onAlignToEvent={alignPlacementsToEvent}
                  />
                ) : null}
                </fieldset>
              </div>
            </section>
            </fieldset>
            <fieldset className="evReadonlyFieldset" disabled={!canEditEventsEffective}>
            <section id="ev-section-tows" className="evCard" hidden={!openSections.includes("tows")}>
              <header className="evCardHeader">
                <EvCardTitle
                  helpLabel="Буксировки"
                  help={
                    <>
                      <p>Интервалы закатки, выкатки и перестановки. Выкатку можно поставить на время окончания ТО и позже.</p>
                      <ul>
                        <li>Время буксировки — московское (MSK), как оперативный период и шкала Гантта в режиме Local (MSK).</li>
                        <li>Интервалы, в том числе с кнопки тягача, остаются в карточке и записываются только кнопкой «Сохранить изменения».</li>
                        <li>«Закатка и выкатка» ставит интервалы по нормативу справочника на края этапов и автоматического разрыва. Повтор заполняет только пустой край.</li>
                        <li>Закатка в начале ТО: «откуда» — МС, «куда» — место из карточки (или выбранного этапа).</li>
                        <li>На разделённом событии привяжите буксировку к этапу размещения.</li>
                        <li>Созданный интервал можно изменить — те же ограничения, что у расписания события (в статусе «Завершено» правки недоступны).</li>
                        <li>«Информация для буксировки ВС» — запасной текст для столбца «Позиция». Пока у буксировки нет своей записи, в реестре виден этот текст. Правка «Позиции» в строке реестра меняет только эту буксировку.</li>
                      </ul>
                    </>
                  }
                >
                  Буксировки
                </EvCardTitle>
              </header>
              <div className="evCardBody">
                  <label className="evField" htmlFor="event-tow-info">
                    <span className="evFieldLabel">Информация для буксировки ВС</span>
                    <textarea
                      id="event-tow-info"
                      className="evInput evTextarea"
                      rows={4}
                      value={draft.towInfo}
                      onChange={(e) => setDraft({ ...draft, towInfo: e.target.value })}
                      placeholder="Конфигурация и условия буксировки. Текст виден в реестре, пока у строки нет своей позиции."
                    />
                  </label>
                  <fieldset
                    className={`evReadonlyFieldset${scheduleLockedByDone ? " evLockedReadonly" : ""}`}
                    disabled={scheduleLockedByDone}
                  >
                  <div style={{ display: "grid", gap: 10 }}>
                    <div className={`evForm${editingTowId ? " evTowFormEditing" : ""}`}>
                      <label className="evField">
                        <span className="evFieldLabel">Начало буксировки (MSK)</span>
                        <input
                          className="evInput"
                          type="datetime-local"
                          value={towStartLocal}
                          onChange={(e) => setTowStartLocal(e.target.value)}
                        />
                      </label>
                      <label className="evField">
                        <span className="evFieldLabel">Окончание буксировки (MSK)</span>
                        <input
                          className="evInput"
                          type="datetime-local"
                          value={towEndLocal}
                          onChange={(e) => setTowEndLocal(e.target.value)}
                        />
                      </label>
                      <label className="evField">
                        <span className="evFieldLabel">Назначение</span>
                        <select className="evInput" value={towKind} onChange={(e) => setTowKind(e.target.value as TowKind)}>
                          <option value="IN">Закатка (с МС в ангар)</option>
                          <option value="OUT">Выкатка (из ангара на МС)</option>
                          <option value="TRANSFER">Перестановка между этапами</option>
                        </select>
                      </label>
                      <label className="evField">
                        <span className="evFieldLabel">Этап размещения</span>
                        <select
                          className="evInput"
                          value={towPlacementId}
                          onChange={(e) => {
                            if (e.target.value.startsWith("skip:")) return;
                            setTowPlacementId(e.target.value);
                          }}
                        >
                          {draft.multiPlacement ? null : <option value="">Авто (по времени)</option>}
                          {interleaveAutoGaps(draft.placements, draft.autoFillGapPlacements).map((item) => {
                            const stageNo = item.index + 1;
                            if (item.kind === "auto") {
                              return (
                                <option key={item.placement.clientKey} value={`skip:${item.placement.clientKey}`} disabled>
                                  Этап {stageNo} · без ангара
                                </option>
                              );
                            }
                            const placement = item.placement;
                            const hangarName = (hangarsQ.data ?? []).find((h) => h.id === placement.hangarId)?.name ?? "Ангар";
                            const standCode = standCodeForLayout(placement.standId, placement.layoutId, standsByLayout) || "без МС";
                            const stageKey = placement.id || placement.clientKey;
                            return (
                              <option key={stageKey} value={stageKey}>
                                Этап {stageNo} · {hangarName} · {standCode}
                              </option>
                            );
                          })}
                        </select>
                      </label>
                    </div>
                    <div className="evInlineActions">
                      <button
                        className="btn btnGhost refIconButton"
                        type="button"
                        onClick={() => {
                          try {
                            applyEdgeTows();
                          } catch (error) {
                            setTowFormError(error instanceof Error ? error.message : String(error));
                          }
                        }}
                        disabled={!edgeTowNorm}
                        title={
                          edgeTowNorm
                            ? `Закатка и выкатка, ${edgeTowNorm.minutes} мин`
                            : "Не задан норматив буксировки"
                        }
                        aria-label={
                          edgeTowNorm
                            ? `Закатка и выкатка, ${edgeTowNorm.minutes} мин`
                            : "Не задан норматив буксировки"
                        }
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M4 15h11l3-4h2" />
                          <circle cx="8" cy="17" r="1.6" />
                          <circle cx="16" cy="17" r="1.6" />
                          <path d="M4 15V9h7" />
                          <path d="M3 6h6l2 3" />
                        </svg>
                      </button>
                      {editingTowId ? (
                        <>
                          <button
                            className="btn btnPrimary refIconButton"
                            type="button"
                            title="Применить правку"
                            aria-label="Применить правку"
                            onClick={() => {
                              try {
                                applyTowEdit();
                              } catch (error) {
                                setTowFormError(error instanceof Error ? error.message : String(error));
                              }
                            }}
                            disabled={draft.multiPlacement && manualPlacements(draft.placements).length > 0 && !towPlacementId}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M5 12.5 10 17.5 19 7" />
                            </svg>
                          </button>
                          <button
                            className="btn btnGhost refIconButton"
                            type="button"
                            title="Отменить правку"
                            aria-label="Отменить правку"
                            onClick={() => {
                              setEditingTowId(null);
                              setTowKind("IN");
                            }}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M6 6l12 12M18 6 6 18" />
                            </svg>
                          </button>
                        </>
                      ) : (
                        <button
                          className="btn btnPrimary refIconButton"
                          type="button"
                          title="Добавить интервал"
                          aria-label="Добавить интервал"
                          onClick={() => {
                            try {
                              applyTowAdd();
                            } catch (error) {
                              setTowFormError(error instanceof Error ? error.message : String(error));
                            }
                          }}
                          disabled={draft.multiPlacement && manualPlacements(draft.placements).length > 0 && !towPlacementId}
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M12 5v14M5 12h14" />
                          </svg>
                        </button>
                      )}
                      {edgeTowNotice ? <span className="muted">{edgeTowNotice}</span> : null}
                      {towFormError ? <span className="error">{towFormError}</span> : null}
                    </div>

                    <div className="evTowList">
                      {towRows
                        .filter((row) => !row.deleted)
                        .slice()
                        .sort((a, b) => a.startAt.localeCompare(b.startAt) || a.key.localeCompare(b.key))
                        .map((t) => {
                          const linked =
                            draft.placements.find((placement) => placement.id === t.placementId || placement.clientKey === t.placementId) ??
                            (!draft.multiPlacement &&
                            (t.placementId === draft.placements[0]?.id ||
                              t.placementId === draft.placements[0]?.clientKey ||
                              t.placementId === "legacy")
                              ? draft.placements[0]
                              : undefined);
                          const hangarId = linked?.hangarId || (!draft.multiPlacement ? draft.hangarId : "");
                          const layoutId = linked?.layoutId || (!draft.multiPlacement ? draft.layoutId : "");
                          const standId = linked?.standId || (!draft.multiPlacement ? draft.standId : "");
                          const hangarName = (hangarsQ.data ?? []).find((hangar) => hangar.id === hangarId)?.name ?? "";
                          const standCode = standCodeForLayout(standId, layoutId, standsByLayout);
                          return (
                            <div key={t.key} className={`evTowItem${editingTowId === t.key ? " evTowItemActive" : ""}`}>
                              <div>
                                <strong>{formatMskDateTime(t.startAt)}</strong> – <strong>{formatMskDateTime(t.endAt)}</strong>
                                <div className="muted">
                                  {t.fromLabel || APRON_STAND_LABEL} → {t.toLabel || "—"}
                                  {hangarName ? ` · ${hangarName}${standCode ? ` / ${standCode}` : ""}` : ""}
                                </div>
                              </div>
                              <div className="evTowItemActions">
                                <button
                                  className={`btn btnGhost refIconButton${editingTowId === t.key ? " evTowIconBtnActive" : ""}`}
                                  type="button"
                                  title="Редактировать"
                                  aria-label="Редактировать"
                                  onClick={() => {
                                    setEditingTowId(t.key);
                                    setTowStartLocal(toInputMsk(t.startAt));
                                    setTowEndLocal(toInputMsk(t.endAt));
                                    setTowKind(towKindFromLabels(t.fromLabel, t.toLabel));
                                    setTowPlacementId(t.placementId ?? "");
                                  }}
                                >
                                  <svg viewBox="0 0 24 24" aria-hidden="true">
                                    <path d="M4 20h4.4L18.7 9.7a2.1 2.1 0 0 0 0-3L17.3 5.3a2.1 2.1 0 0 0-3 0L4 15.6V20Z" />
                                    <path d="m13.5 6.1 4.4 4.4" />
                                  </svg>
                                </button>
                                <button
                                  className="btn btnGhost refIconButton evTowIconBtnDanger"
                                  type="button"
                                  title="Удалить"
                                  aria-label="Удалить"
                                  onClick={() => applyTowDelete(t.key)}
                                >
                                  <svg viewBox="0 0 24 24" aria-hidden="true">
                                    <path d="M5 7h14" />
                                    <path d="M10 11v6M14 11v6" />
                                    <path d="M8 7l1-3h6l1 3" />
                                    <path d="M7 7l1 13h8l1-13" />
                                  </svg>
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      {towRows.filter((row) => !row.deleted).length === 0 ? <div className="muted">Буксировок пока нет.</div> : null}
                    </div>
                  </div>
                  </fieldset>
              </div>
            </section>
            </fieldset>
            <fieldset className="evReadonlyFieldset" disabled={!canEditEventsEffective}>
            <section id="ev-section-notes" className="evCard" hidden={!openSections.includes("notes")}>
              <header className="evCardHeader">
                <EvCardTitle
                  helpLabel="Примечание"
                  help={
                    <>
                      <p>Рабочая заметка по событию: нерешённые вопросы и согласования. На диаграмме плашка «Примечание» показывает этот текст только пока статус не «Завершено» и не «Отменено».</p>
                      <ul>
                        <li>Сюда удобно писать контекст, особенности работ и внешние согласования.</li>
                        <li>Текст виден всем, у кого есть доступ к карточке события.</li>
                        <li>Окно «Причина изменения» открывается только при смене дат слота, борта или переводе в «Отменено». Фактический период, совпадающий с оперативным планом, сохраняется без причины. DeadLine, ангар и этапы внутри слота сохраняются без причины. В нём выбирают одну или несколько причин из справочника, комментарий можно не заполнять.</li>
                      </ul>
                    </>
                  }
                >
                  Примечание
                </EvCardTitle>
              </header>
              <div className="evCardBody">
                <textarea
                  className="evInput evTextarea"
                  rows={4}
                  value={draft.notes}
                  onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                  placeholder="Опишите контекст, особенности, внешние согласования…"
                />
                <label className="evFieldLabel" style={{ display: "block", marginTop: 12 }} htmlFor="event-comment">
                  Комментарий
                </label>
                <textarea
                  id="event-comment"
                  className="evInput evTextarea"
                  rows={4}
                  value={draft.comment}
                  onChange={(e) => setDraft({ ...draft, comment: e.target.value })}
                  placeholder="Дополнительная информация…"
                />
              </div>
            </section>
            </fieldset>
            <section id="ev-section-labor" className="evCard" hidden={!openSections.includes("labor")}>
              <header className="evCardHeader">
                <EvCardTitle
                  helpLabel="Трудоёмкость"
                  help={
                    <>
                      <p>Таблица routine / ADD / NRC по квалификациям: бюджет, MPS и факт.</p>
                      <ul>
                        <li>Блок доступен после сохранения события и пишется общей кнопкой «Сохранить изменения».</li>
                        <li>Бюджет и MPS можно менять, пока статус не позже «В работе». После «Завершено» открыт только факт.</li>
                        <li>Значения пишутся в EventReportMetric и попадают в первичную таблицу.</li>
                        <li>SUM — по колонкам routine/ADD/NRC. TOTAL — сумма трёх колонок периода. TOTAL/TAT — TOTAL периода на TAT бюджета / MPS / факта.</li>
                      </ul>
                    </>
                  }
                >
                  Трудоёмкость
                </EvCardTitle>
              </header>
              <div className="evCardBody">
                {draft.id && laborPinnedId === draft.id ? (
                  <EventResourcesPanel
                    ref={laborRef}
                    eventId={draft.id}
                    status={draft.status}
                    statusSortOrder={statusCatalog.find((item) => item.code === draft.status)?.sortOrder}
                    inProgressSortOrder={statusCatalog.find((item) => item.code === "IN_PROGRESS")?.sortOrder}
                    readOnly={!canPlanLabor}
                    onDirtyChange={onLaborDirtyChange}
                    initialDraft={laborRestoreDraft}
                  />
                ) : (
                  <div className="muted">{draft.id ? "Загрузка…" : "Трудоёмкость появится после сохранения события."}</div>
                )}
              </div>
            </section>
            <section id="ev-section-history" className="evCard" hidden={!openSections.includes("history")}>
              <header className="evCardHeader">
                <EvCardTitle
                  helpLabel="История изменений"
                  help={
                    <>
                      <p>Журнал правок события: кто, когда и что изменил — включая автостатусы.</p>
                      <ul>
                        <li>Записи сгруппированы по дням. В таблице: реквизит, предыдущая версия и текущая. У первичной записи предыдущая версия пустая, комментарий к правке — отдельная строка.</li>
                        <li>В рабочем контуре причина указывается при смене дат слота, борта или переводе в «Отменено». Фактический период, совпадающий с оперативным планом, сохраняется без причины. DeadLine, ангар и этапы внутри слота сохраняются без причины.</li>
                        <li>Сохранённую причину можно исправить кнопкой «Исправить причину». Слот при этом не меняется, исходная запись остаётся, исправление пишется отдельной строкой.</li>
                        <li>Остальные правки, включая место, статус кроме отмены, примечание, комментарий и трудоёмкость, сохраняются сразу.</li>
                        <li>В песочнице причина не обязательна.</li>
                      </ul>
                    </>
                  }
                  badge={
                    draft.id && (historyQ.data ?? []).length > 0 ? (
                      <span className="evCardBadge">{(historyQ.data ?? []).length}</span>
                    ) : null
                  }
                >
                  История изменений
                </EvCardTitle>
              </header>
              <div className="evCardBody">
                {!draft.id ? (
                  <div className="muted">История появится после сохранения события.</div>
                ) : historyQ.error ? (
                  <div className="error">{String(historyQ.error.message || historyQ.error)}</div>
                ) : historyByDay.length === 0 ? (
                  <div className="muted">История пока пустая.</div>
                ) : (
                  <div className="evHistoryList">
                    {historyByDay.map((group, groupIdx) => (
                      <details key={group.dayKey} className="evHistoryDay" open={groupIdx === 0}>
                        <summary className="evHistoryDaySummary">
                          <span className="evHistoryDayLabel">{group.label}</span>
                          <span className="evHistoryDayCount muted">{group.items.length}</span>
                        </summary>
                        <div className="evHistoryDayItems">
                          {group.items.map((h) => {
                            const correction = isChangeReasonCorrection(h.changes);
                            const rows = [
                              ...extractDiffEntries(h.changes).flatMap((entry) => historyTableRows(entry, historyRefMaps)),
                              ...(correction ? [] : historyReasonRows(h))
                            ];
                            const rootId = historyCorrectionRootId(h);
                            const currentReason = correction
                              ? null
                              : effectiveChangeReason(historyQ.data ?? [], rootId);
                            const originalReason = correction ? null : formatEffectiveChangeReason(storedChangeReason(h));
                            const correctedReason = formatEffectiveChangeReason(currentReason);
                            const reasonWasCorrected = Boolean(
                              !correction && correctedReason && originalReason && correctedReason !== originalReason
                            );
                            const canFixReason = canEditEventsEffective && isCorrectableReasonAudit(h);
                            return (
                              <div key={h.id} className="evHistoryItem">
                                <div className="evHistoryHead">
                                  <strong>{formatActionLabel(h.action, h.changes)}</strong>
                                  <span className="muted">{dayjs(h.createdAt).format("HH:mm")}</span>
                                  <span className="muted">• {formatHistoryActor(h.actor)}</span>
                                  {canFixReason ? (
                                    <button
                                      className="btn btnSmall evHistoryFixBtn"
                                      type="button"
                                      onClick={() => openReasonFix(h)}
                                    >
                                      Исправить причину
                                    </button>
                                  ) : null}
                                </div>
                                {rows.length > 0 ? (
                                  <table className="evHistoryTable">
                                    <colgroup>
                                      <col className="evHistoryColField" />
                                      <col className="evHistoryColVersion" />
                                      <col className="evHistoryColVersion" />
                                    </colgroup>
                                    <thead>
                                      <tr>
                                        <th scope="col">Реквизит</th>
                                        <th scope="col">Предыдущая версия</th>
                                        <th scope="col">Текущая версия</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {rows.map((row, i) => (
                                        <tr key={`${h.id}-${i}`}>
                                          <td>{row.field}</td>
                                          <td>{row.previous}</td>
                                          <td>{row.current}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                ) : null}
                                {reasonWasCorrected ? (
                                  <div className="evHistoryCorrected muted">Актуальная причина: {correctedReason}</div>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      </details>
                    ))}
                  </div>
                )}
              </div>
            </section>
              </div>
            </div>

            <footer className="evFooter">
              <div className="evFooterInfo">
                {saveEventM.error || deleteEventM.error || sessionSaveError ? (
                  <span className="error">
                    {String((saveEventM.error ?? deleteEventM.error)?.message ?? sessionSaveError ?? "")}
                  </span>
                ) : saveEventM.isPending ? (
                  <span className="muted">Сохраняем…</span>
                ) : saveEventM.isSuccess && cardUnsavedCount === 0 ? (
                  <span className="muted">Сохранено.</span>
                ) : draft.id && cardUnsavedCount === 0 ? (
                  <span className="muted">Нет несохранённых изменений.</span>
                ) : draft.id ? (
                  <span className="muted">
                    Несохранённых изменений: {cardUnsavedCount}
                  </span>
                ) : (
                  <span className="muted">Новое событие будет создано после сохранения.</span>
                )}
              </div>
              <div className="evFooterActions">
                <button
                  className="btn"
                  onClick={() => {
                    closeActiveEditor();
                  }}
                  type="button"
                >
                  {canSaveCard ? "Отмена" : "Закрыть"}
                </button>
                {canEditEventsEffective && draft.id && (activeSandbox || occupancyDraft) ? (
                  <button
                    className="btn btnDanger"
                    onClick={() => {
                      const occupancy = occupancyDraft;
                      const message = activeSandbox
                        ? occupancy
                          ? `Удалить занятость «${draft.title}» из песочницы «${activeSandbox.name}»?`
                          : `Удалить событие «${draft.title}» из песочницы «${activeSandbox.name}»?`
                        : `Удалить занятость «${draft.title}»? Ангар или место снова станут свободны.`;
                      if (!confirm(message)) return;
                      deleteEventM.mutate();
                    }}
                    disabled={deleteEventM.isPending}
                    type="button"
                  >
                    {deleteEventM.isPending ? "Удаляем…" : occupancyDraft && !activeSandbox ? "Удалить занятость" : "Удалить из песочницы"}
                  </button>
                ) : null}
                {canSaveCard ? (
                <button
                  className="btn btnPrimary"
                  onClick={() => {
                    if (!draft.id) {
                      saveEventM.mutate();
                    } else {
                      requestSaveWithReason();
                    }
                  }}
                  disabled={
                    saveEventM.isPending ||
                    (!!draft.id && cardUnsavedCount === 0)
                  }
                  type="button"
                >
                  {draft.id ? "Сохранить изменения" : copyFromTitle ? "Создать копию" : "Создать событие"}
                </button>
                ) : null}
              </div>
            </footer>
          </div>
        )}
      </FloatingEditorPanel>

      <Drawer
        open={legendOpen}
        title="Легенда диаграммы"
        subtitle="Статусы, индикаторы, жёлтый участок вне ангара и цвета баров по правилу «оператор × тип ВС»."
        onClose={() => setLegendOpen(false)}
      >
        <div className="ganttLegendBody">
          <div className="legendSection">
            <div className="legendSectionTitle">Статусы событий</div>
            <div className="legendSectionGrid">
              {statusCatalog
                .filter((s) => s.code !== "DELETED")
                .map((s) => (
                  <LegendStatus
                    key={s.code}
                    status={s.code}
                    baseColor="#94a3b8"
                    label={s.name}
                    catalog={statusCatalog}
                  />
                ))}
            </div>
            <div className="legendHint muted">
              Цветная полоска внизу бара — статус из справочника «Статусы». У всех событий толстая сплошная чёрная рамка.
              Заливка — «оператор × тип ВС». Занятость красится цветом своего типа, по умолчанию ярко-красным. В группировке «Борт / событие» жёлтым закрашен участок вне ангара: всё событие без ангара, перрон или этап разрыва. Стоянка без места остаётся цветом типа ВС.
            </div>
          </div>

          <div className="legendSection">
            <div className="legendSectionTitle">Индикаторы</div>
            <div className="legendSectionGrid">
              <span className="ganttLegendItem">
                <span className="legendBar" style={{ background: OUTSIDE_HANGAR_BAR_COLOR, outline: SLOT_FRAME_BORDER, outlineOffset: 0, margin: 3 }} />
                Вне ангара, группировка «Борт / событие»
              </span>
              <span className="ganttLegendItem">
                <span className="legendBar" style={{ background: OCCUPANCY_BAR_COLOR, outline: SLOT_FRAME_BORDER, outlineOffset: 0, margin: 3 }} />
                Занятость: закрытие ангара или места
              </span>
              <span className="ganttLegendItem">
                <span
                  className="legendBar"
                  style={{
                    background: "rgba(239, 68, 68, 0.95)",
                    borderLeft: "2px solid rgba(255,255,255,0.9)",
                    borderRight: "2px solid rgba(255,255,255,0.9)",
                    borderTop: "none",
                    borderBottom: "none"
                  }}
                />
                Буксировка (разрыв внутри события)
              </span>
              <span className="ganttLegendItem">
                <span
                  className="legendBar"
                  style={{ background: "rgba(220, 38, 38, 0.35)", width: 4, borderRadius: 2 }}
                />
                Линия «сегодня»
              </span>
              <span className="ganttLegendItem">
                <span className="legendBar legendPlanFactSample" aria-hidden="true">
                  <span className="legendPlanFactPlan" />
                  <span className="legendPlanFactActual legendPlanFactActualGood" />
                </span>
                План-факт: верхний — оперативный план, нижний — факт
              </span>
              <span className="ganttLegendItem">
                <span className="legendBar legendFactGood" aria-hidden="true" />
                Факт в срок, TAT не больше плана
              </span>
              <span className="ganttLegendItem">
                <span className="legendBar legendFactWarn" aria-hidden="true" />
                Факт требует внимания
              </span>
              <span className="ganttLegendItem">
                <span className="legendBar legendFactBad" aria-hidden="true" />
                Факт позже плана, TAT больше
              </span>
            </div>
          </div>

          <div className="legendSection">
            <div className="legendSectionTitle">
              Цвет бара — оператор × тип ВС
              <span className="muted legendSectionMeta">
                {legendPaletteEntries.length > 0
                  ? `${legendPaletteEntries.length} записей в палитре`
                  : "палитра не настроена — используется запасная"}
              </span>
            </div>
            {legendPaletteEntries.length > 0 ? (
              <div className="legendPalette">
                {legendPaletteEntries.slice(0, 48).map((p) => (
                  <span className="legendPaletteItem" key={p.key} title={`${p.operator} × ${p.type}`}>
                    <span className="legendPaletteSwatch" style={{ background: p.color }} />
                    <span className="legendPaletteLabel">
                      <span className="legendPaletteOperator">{p.operator}</span>
                      <span className="legendPaletteType">{p.type}</span>
                    </span>
                  </span>
                ))}
                {legendPaletteEntries.length > 48 ? (
                  <span className="legendPaletteMore muted">и ещё {legendPaletteEntries.length - 48}…</span>
                ) : null}
              </div>
            ) : (
              <div className="legendPalette">
                {AIRCRAFT_MARK_PALETTE.map((c, i) => (
                  <span className="legendPaletteItem" key={i} title={c}>
                    <span className="legendPaletteSwatch" style={{ background: c }} />
                  </span>
                ))}
                <span className="legendHint muted">
                  Настроить соответствие оператора и типа ВС можно в Справочниках → Палитра ВС.
                </span>
              </div>
            )}
          </div>
        </div>
      </Drawer>

      <Drawer
        open={confirmOpen}
        title={dndDisplaceConfirm ? (dndDisplaceLabels.length > 1 ? "Сместить события?" : "Сместить событие?") : "Подтверждение изменения"}
        subtitle={
          dndDisplaceConfirm
            ? confirmReasonOptional
              ? "Перенос займёт чужое место. Подтвердите, что его нужно освободить."
              : "Перенос займёт чужое место. Подтвердите смещение. Можно выбрать несколько причин."
            : pendingSave === "bulkStatus"
              ? "Перевод в «Отменено». Можно выбрать несколько причин."
              : pendingSave === "dndMove"
                ? "Перенос меняет даты. Можно выбрать несколько причин."
                : "Можно выбрать несколько причин."
        }
        onClose={() => setConfirmOpen(false)}
      >
        <div className={dndReasonPreview.length > 1 ? "evConfirm evConfirmWide" : "evConfirm"}>
          <ChangeReasonFields
            ids={changeReasonIds}
            comment={changeReason}
            onIdsChange={setChangeReasonIds}
            onCommentChange={setChangeReason}
          />

          {(() => {
            const diffs =
              pendingSave === "event"
                ? computeDraftDiff(original, draft)
                : [];
            if (diffs.length === 0) return null;
            return (
              <div className="evDiff">
                <div className="evDiffTitle">Изменения</div>
                <div className="evDiffList">
                  {diffs.map((d) => (
                    <div key={d.field} className="evDiffItem">
                      <span className="evDiffField">{FIELD_LABEL[d.field] ?? d.field}</span>
                      <span className="evDiffValues">
                        <span className="evDiffFrom">{resolveHistoryValue(d.field, d.from, historyRefMaps)}</span>
                        <span className="evDiffArrow" aria-hidden="true">→</span>
                        <span className="evDiffTo">{resolveHistoryValue(d.field, d.to, historyRefMaps)}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}

          {pendingSave === "event" && towDirty ? (
            <div className="evDiff">
              <div className="evDiffTitle">Буксировки</div>
              <div className="muted">
                Интервалы из карточки, в том числе добавленные кнопкой тягача, запишутся вместе с событием. Сроки события
                от этого не меняются.
              </div>
            </div>
          ) : null}
          {pendingSave === "dndMove" ? (
            <div className="evDiff">
              <div className="evDiffTitle">Было → стало</div>
              {Array.isArray((pendingDnd as DndBatchPlaceRequest | null)?.eventIds) &&
              ((pendingDnd as DndBatchPlaceRequest).eventIds?.length ?? 0) > 1 ? (
                <div className="muted evDiffBatchNote">
                  Массовый перенос: {(pendingDnd as DndBatchPlaceRequest).eventIds.length} событий. Относительные сдвиги
                  сохраняются.
                </div>
              ) : null}
              {dndReasonPreview.length === 0 ? (
                <div className="muted">Период и место не меняются.</div>
              ) : (
                dndReasonPreview.map((item) => (
                  <div key={`${item.eventId}:${item.note ?? ""}`} className="evDiffEvent">
                    <div className="evDisplaceEvent">{item.label}</div>
                    {item.note ? <div className="muted">{item.note}</div> : null}
                    <div className="evDiffList evDiffValuesWrap">
                      {item.lines.map((line) => (
                        <div key={line.field} className="evDiffItem">
                          <span className="evDiffField">{line.field}</span>
                          <span className="evDiffValues">
                            <span className="evDiffFrom" title={line.from}>
                              {line.from}
                            </span>
                            <span className="evDiffArrow" aria-hidden="true">
                              →
                            </span>
                            <span className="evDiffTo" title={line.to}>
                              {line.to}
                            </span>
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : null}
          {pendingSave === "bulkStatus" ? (
            <div className="evDiff">
              <div className="evDiffTitle">Массовая смена статуса: {selectedTableEventIds.length} событий</div>
              <div className="muted">
                Новый статус: {statusCatalogLabel(bulkStatusTarget, statusCatalog)}. Завершённые и отменённые события
                будут пропущены
                {(() => {
                  const skip = exportEvents.filter(
                    (e) => selectedTableEventIds.includes(e.id) && BULK_STATUS_TERMINAL.has(e.status)
                  ).length;
                  return skip > 0 ? ` (${skip}).` : ".";
                })()}{" "}
                Этапы размещения не меняются.
              </div>
            </div>
          ) : null}

          <footer className="evFooter">
            <div className="evFooterInfo">
              {saveEventM.error || dndMoveM.error || bulkStatusM.error ? (
                <span className="error">
                  {String((saveEventM.error ?? dndMoveM.error ?? bulkStatusM.error)?.message ?? "")}
                </span>
              ) : saveEventM.isPending || dndMoveM.isPending || bulkStatusM.isPending ? (
                <span className="muted">Сохраняем…</span>
              ) : confirmReasonOptional ? (
                <span className="muted">В песочнице причина не обязательна.</span>
              ) : !changeReasonsQ.isPending && activeChangeReasonCount === 0 ? (
                <span className="muted">Справочник причин пуст, сохранение доступно без выбора.</span>
              ) : (
                <span className="muted">Выберите хотя бы одну причину.</span>
              )}
            </div>
            <div className="evFooterActions">
              <button className="btn" onClick={() => setConfirmOpen(false)} type="button">
                Отмена
              </button>
              <button
                className="btn btnPrimary"
                disabled={
                  changeReasonBlocksSave({
                    optional: confirmReasonOptional,
                    loading: changeReasonsQ.isPending && !changeReasonsQ.data,
                    activeCount: activeChangeReasonCount,
                    selectedCount: changeReasonIds.length
                  }) ||
                  saveEventM.isPending ||
                  dndMoveM.isPending ||
                  bulkStatusM.isPending
                }
                onClick={() => {
                  if (pendingSave === "event") saveEventM.mutate();
                  if (pendingSave === "dndMove") dndMoveM.mutate(null);
                  if (pendingSave === "bulkStatus") bulkStatusM.mutate();
                }}
                type="button"
              >
                {dndDisplaceConfirm ? "Да, сместить" : "Подтвердить и сохранить"}
              </button>
            </div>
          </footer>
        </div>
      </Drawer>

      <Drawer
        open={Boolean(reasonFixAuditId)}
        title="Исправить причину"
        subtitle="Слот остаётся как есть. Исправление запишется отдельной строкой истории."
        onClose={closeReasonFix}
      >
        <div className="evConfirm">
          <ChangeReasonFields
            ids={reasonFixIds}
            comment={reasonFixComment}
            onIdsChange={setReasonFixIds}
            onCommentChange={setReasonFixComment}
          />
          <footer className="evFooter">
            <div className="evFooterInfo">
              {reasonFixM.error ? (
                <span className="error">{String((reasonFixM.error as { message?: string }).message ?? reasonFixM.error)}</span>
              ) : reasonFixM.isPending ? (
                <span className="muted">Сохраняем…</span>
              ) : reasonFixOptional ? (
                <span className="muted">В песочнице причина не обязательна.</span>
              ) : !changeReasonsQ.isPending && activeChangeReasonCount === 0 ? (
                <span className="muted">Справочник причин пуст, сохранение доступно без выбора.</span>
              ) : (
                <span className="muted">Выберите хотя бы одну причину.</span>
              )}
            </div>
            <div className="evFooterActions">
              <button className="btn" onClick={closeReasonFix} type="button">
                Отмена
              </button>
              <button
                className="btn btnPrimary"
                disabled={
                  changeReasonBlocksSave({
                    optional: reasonFixOptional,
                    loading: changeReasonsQ.isPending && !changeReasonsQ.data,
                    activeCount: activeChangeReasonCount,
                    selectedCount: reasonFixIds.length
                  }) || reasonFixM.isPending
                }
                onClick={() => reasonFixM.mutate()}
                type="button"
              >
                Сохранить причину
              </button>
            </div>
          </footer>
        </div>
      </Drawer>
    </div>
  );
}

