import { isValidDateInput, isValidDateTimeLocal } from "./dateInput";
import { parseHashPage, writePageHashQuery } from "./eventDeepLink";
import { parseAircraftRowSort, type AircraftRowSort } from "./aircraftRowSort";
import { parseHangarStandSort, type HangarStandSort } from "./hangarStandSort";

const TIME_SCALES = ["hour", "day", "week", "month", "quarter", "year"] as const;
type TimeScale = (typeof TIME_SCALES)[number];

const VIEW_SHARE_KEYS = new Set([
  "from",
  "to",
  "group",
  "view",
  "pf",
  "maj",
  "min",
  "tz",
  "fit",
  "links",
  "cx",
  "notes",
  "grid",
  "f",
  "hangar",
  "op",
  "type",
  "ac",
  "et",
  "ws",
  "st",
  "pk",
  "lb",
  "mode",
  "at",
  "ly",
  "tab",
  "grain",
  "ca",
  "cb",
  "kind",
  "q",
  "layout",
  "hsort",
  "asort",
  "act",
  "xf"
]);

export type GanttViewShare = {
  rangeFromApplied: string;
  rangeToApplied: string;
  groupMode: "AIRCRAFT" | "HANGAR_STAND";
  panelView: "DIAGRAM" | "TABLE";
  ganttDisplayMode: "CURRENT" | "PLAN_FACT";
  majorScale: TimeScale;
  minorScale: TimeScale;
  timelineTimeMode: "LOCAL" | "UTC";
  selectedHangarIds: string[];
  filterAircraftTypeIds: string[];
  filterOperatorIds: string[];
  filterAircraftIds: string[];
  filterEventTypeIds: string[];
  filterWorkshopIds: string[];
  filterStatusIds: string[];
  filterPlanningKinds: Array<"PLANNED" | "UNPLANNED">;
  filterLineBases: Array<"LINE" | "BASE">;
  fitWidth: boolean;
  showAllPlacementLinks: boolean;
  showCancelledOnGantt: boolean;
  showGanttNotes: boolean;
  showGanttGrid: boolean;
  hangarStandSort: HangarStandSort;
  aircraftRowSort: AircraftRowSort;
  extraFilters: GanttExtraFilterShare[];
};

export type GanttExtraFilterShare = {
  key: string;
  selected: string[];
  from: string;
  to: string;
  text: string;
  bool: string[];
};

export type HangarViewShare = {
  fromDate: string;
  toDate: string;
  viewMode: "range" | "moment";
  minuteOffset: number;
  layoutIdByHangarId: Record<string, string>;
  filterHangarIds: string[];
  filterOperatorIds: string[];
  filterAircraftTypeIds: string[];
  filterAircraftIds: string[];
  filterEventTypeIds: string[];
};

export type AnalyticsViewShare = {
  tab: "tat" | "util" | "tows" | "compare" | "monthly" | "builder" | "occupancy";
  fromDate: string;
  toDate: string;
  compareA: string;
  compareB: string;
  efficiencyGrain: "day" | "week" | "month" | "period";
  occupancyGrain?: "day" | "week" | "month" | "year";
  occupancyGroupBy?: "aircraftType" | "operator";
  filterHangarIds: string[];
  filterOperatorIds: string[];
  filterAircraftTypeIds: string[];
  filterAircraftIds: string[];
  filterEventTypeIds: string[];
};

export type TowsViewShare = {
  fromDate: string;
  toDate: string;
  filterHangarIds: string[];
  filterOperatorIds: string[];
  filterAircraftTypeIds: string[];
  filterAircraftIds: string[];
  tab?: "plan" | "registry";
};

export function queryHasViewShare(query: URLSearchParams): boolean {
  for (const key of query.keys()) {
    if (VIEW_SHARE_KEYS.has(key) || key.startsWith("xf.")) return true;
  }
  return false;
}

const GANTT_FILTER_PARAMS = {
  h: "selectedHangarIds",
  o: "filterOperatorIds",
  t: "filterAircraftTypeIds",
  a: "filterAircraftIds",
  e: "filterEventTypeIds",
  w: "filterWorkshopIds",
  s: "filterStatusIds",
  p: "filterPlanningKinds",
  l: "filterLineBases"
} as const;
const LEGACY_GANTT_FILTER_PARAMS: Record<string, keyof typeof GANTT_FILTER_PARAMS> = {
  hangar: "h",
  op: "o",
  type: "t",
  ac: "a",
  et: "e",
  ws: "w",
  st: "s",
  pk: "p",
  lb: "l"
};

function readCompactFilters(query: URLSearchParams): Partial<Record<keyof typeof GANTT_FILTER_PARAMS, string[]>> {
  const out: Partial<Record<keyof typeof GANTT_FILTER_PARAMS, string[]>> = {};
  for (const token of splitExtraFilters(query.get("f") ?? "")) {
    const eq = token.indexOf("=");
    if (eq <= 0) continue;
    const key = token.slice(0, eq);
    if (!(key in GANTT_FILTER_PARAMS)) continue;
    out[key as keyof typeof GANTT_FILTER_PARAMS] = token.slice(eq + 1).split(",").map((item) => item.trim()).filter(Boolean);
  }
  for (const [legacy, key] of Object.entries(LEGACY_GANTT_FILTER_PARAMS)) {
    if (out[key]?.length) continue;
    const values = csv(query, legacy);
    if (values.length) out[key] = values;
  }
  return out;
}

function enumValues<T extends string>(values: string[] | undefined, allowed: readonly T[]): T[] {
  return (values ?? []).filter((value): value is T => allowed.includes(value as T));
}

function putCompactFilters(query: URLSearchParams, values: Partial<Record<keyof typeof GANTT_FILTER_PARAMS, string[]>>) {
  const tokens = Object.keys(GANTT_FILTER_PARAMS)
    .flatMap((key) => {
      const items = values[key as keyof typeof GANTT_FILTER_PARAMS] ?? [];
      return items.length ? [`${key}=${items.join(",")}`] : [];
    });
  if (tokens.length) query.set("f", tokens.join("|"));
}

function csv(query: URLSearchParams, key: string): string[] {
  const raw = query.get(key);
  if (!raw) return [];
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

function setCsv(query: URLSearchParams, key: string, ids: string[]) {
  if (ids.length) query.set(key, ids.join(","));
}

function setFlag(query: URLSearchParams, key: string, on: boolean) {
  if (on) query.set(key, "1");
}

function readDate(query: URLSearchParams, key: string): string | null {
  const raw = query.get(key)?.trim() ?? "";
  return isValidDateInput(raw) ? raw : null;
}

function readTowBoundary(query: URLSearchParams, key: string): string | null {
  const raw = query.get(key)?.trim() ?? "";
  if (isValidDateTimeLocal(raw)) return raw;
  return isValidDateInput(raw) ? raw : null;
}

function isTowBoundary(value: string): boolean {
  return isValidDateTimeLocal(value) || isValidDateInput(value);
}

function putSandbox(query: URLSearchParams, sandboxId: string | null | undefined) {
  query.set("sandbox", sandboxId ?? "");
}

function defaultGanttShare(): GanttViewShare {
  return {
    rangeFromApplied: "",
    rangeToApplied: "",
    groupMode: "AIRCRAFT",
    panelView: "DIAGRAM",
    ganttDisplayMode: "CURRENT",
    majorScale: "week",
    minorScale: "day",
    timelineTimeMode: "LOCAL",
    selectedHangarIds: [],
    filterAircraftTypeIds: [],
    filterOperatorIds: [],
    filterAircraftIds: [],
    filterEventTypeIds: [],
    filterWorkshopIds: [],
    filterStatusIds: [],
    filterPlanningKinds: [],
    filterLineBases: [],
    fitWidth: false,
    showAllPlacementLinks: false,
    showCancelledOnGantt: true,
    showGanttNotes: false,
    showGanttGrid: true,
    hangarStandSort: "stand-layout",
    aircraftRowSort: "hangar-stand",
    extraFilters: []
  };
}

const EXTRA_FILTER_KEY = /^[a-z][a-z0-9]*\.[a-z0-9][a-z0-9_-]*$/i;
const EXTRA_FILTER_PREFIX: Record<string, string> = { gantt: "g", primary: "p" };
const EXTRA_FILTER_PREFIX_BACK: Record<string, string> = { g: "gantt", p: "primary" };

function compactExtraKey(key: string): string {
  const dot = key.indexOf(".");
  if (dot <= 0) return key;
  const prefix = EXTRA_FILTER_PREFIX[key.slice(0, dot)];
  return prefix ? `${prefix}.${key.slice(dot + 1)}` : key;
}

function expandExtraKey(key: string): string {
  const dot = key.indexOf(".");
  if (dot <= 0) return key;
  const prefix = EXTRA_FILTER_PREFIX_BACK[key.slice(0, dot)];
  return prefix ? `${prefix}.${key.slice(dot + 1)}` : key;
}

function parseExtraFilterValue(raw: string): Omit<GanttExtraFilterShare, "key"> {
  const value: Omit<GanttExtraFilterShare, "key"> = { selected: [], from: "", to: "", text: "", bool: [] };
  if (!raw) return value;
  if (!raw.includes(":")) {
    value.selected = raw.split(",").map((item) => item.trim()).filter(Boolean);
    return value;
  }
  for (const part of raw.split(";")) {
    const eq = part.indexOf(":");
    if (eq <= 0) continue;
    const kind = part.slice(0, eq);
    const body = part.slice(eq + 1);
    if (kind === "i" || kind === "in") value.selected = body.split(",").map((item) => item.trim()).filter(Boolean);
    else if (kind === "f" || kind === "from") value.from = body.trim();
    else if (kind === "t" || kind === "to") value.to = body.trim();
    else if (kind === "q") value.text = body.trim();
    else if (kind === "b" || kind === "bool") value.bool = body.split(",").map((item) => item.trim()).filter(Boolean);
  }
  return value;
}

function serializeExtraFilterValue(filter: GanttExtraFilterShare): string {
  const parts: string[] = [];
  if (filter.selected.length) parts.push(filter.selected.join(","));
  if (filter.from.trim()) parts.push(`f:${filter.from.trim()}`);
  if (filter.to.trim()) parts.push(`t:${filter.to.trim()}`);
  if (filter.text.trim()) parts.push(`q:${filter.text.trim()}`);
  if (filter.bool.length) parts.push(`b:${filter.bool.join(",")}`);
  return parts.join(";");
}

function splitExtraFilters(raw: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of raw) {
    if (char === '"') {
      quoted = !quoted;
      current += char;
    } else if (char === "|" && !quoted) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts.filter(Boolean);
}

function parseExtraFilterToken(token: string): GanttExtraFilterShare | null {
  const quoted = token.match(/^([^=]+)="(.*)"$/);
  const eq = quoted ? quoted[1].length : token.indexOf("=");
  if (eq <= 0) return null;
  const compactKey = quoted ? quoted[1] : token.slice(0, eq);
  const raw = quoted ? quoted[2] : token.slice(eq + 1);
  const key = expandExtraKey(compactKey.trim());
  if (!EXTRA_FILTER_KEY.test(key)) return null;
  return { key, ...parseExtraFilterValue(raw) };
}

function parseExtraFilters(query: URLSearchParams): GanttExtraFilterShare[] {
  const filters: GanttExtraFilterShare[] = [];
  const seen = new Set<string>();
  const add = (filter: GanttExtraFilterShare | null) => {
    if (!filter || seen.has(filter.key)) return;
    seen.add(filter.key);
    filters.push(filter);
  };
  for (const token of splitExtraFilters(query.get("xf") ?? "")) add(parseExtraFilterToken(token));
  for (const [param, raw] of query) {
    if (!param.startsWith("xf.")) continue;
    add(parseExtraFilterToken(`${param.slice(3)}=${raw ?? ""}`));
  }
  return filters;
}

function putExtraFilters(query: URLSearchParams, filters: GanttExtraFilterShare[] | undefined) {
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const filter of filters ?? []) {
    const key = filter.key.trim();
    if (!EXTRA_FILTER_KEY.test(key) || seen.has(key)) continue;
    seen.add(key);
    tokens.push(`${compactExtraKey(key)}=${serializeExtraFilterValue(filter)}`);
  }
  if (tokens.length) query.set("xf", tokens.join("|"));
}

function parseTimeScale(raw: string | null, fallback: TimeScale): TimeScale {
  return raw && (TIME_SCALES as readonly string[]).includes(raw) ? (raw as TimeScale) : fallback;
}

export function parseGanttViewShare(query: URLSearchParams): GanttViewShare | null {
  if (!queryHasViewShare(query)) return null;
  const base = defaultGanttShare();
  const from = readDate(query, "from");
  const to = readDate(query, "to");
  const filters = readCompactFilters(query);
  const pk = enumValues(filters.p, ["PLANNED", "UNPLANNED"] as const);
  const lb = enumValues(filters.l, ["LINE", "BASE"] as const);
  return {
    ...base,
    rangeFromApplied: from ?? "",
    rangeToApplied: to ?? "",
    groupMode: query.get("group") === "h" ? "HANGAR_STAND" : "AIRCRAFT",
    panelView: query.get("view") === "t" ? "TABLE" : "DIAGRAM",
    ganttDisplayMode: query.get("pf") === "1" ? "PLAN_FACT" : "CURRENT",
    majorScale: parseTimeScale(query.get("maj"), "week"),
    minorScale: parseTimeScale(query.get("min"), "day"),
    timelineTimeMode: query.get("tz") === "utc" ? "UTC" : "LOCAL",
    selectedHangarIds: filters.h ?? [],
    filterAircraftTypeIds: filters.t ?? [],
    filterOperatorIds: filters.o ?? [],
    filterAircraftIds: filters.a ?? [],
    filterEventTypeIds: filters.e ?? [],
    filterWorkshopIds: filters.w ?? [],
    filterStatusIds: filters.s ?? [],
    filterPlanningKinds: pk,
    filterLineBases: lb,
    fitWidth: query.get("fit") === "1",
    showAllPlacementLinks: query.get("links") === "1",
    showCancelledOnGantt: query.get("cx") !== "0",
    showGanttNotes: query.get("notes") === "1",
    showGanttGrid: query.get("grid") !== "0",
    hangarStandSort: parseHangarStandSort(query.get("hsort") === "ly" ? "layout-stand" : undefined),
    aircraftRowSort: parseAircraftRowSort(query.get("asort") === "t" ? "time" : undefined),
    extraFilters: parseExtraFilters(query)
  };
}

export function serializeGanttViewShare(state: GanttViewShare & { sandboxId?: string | null }): URLSearchParams {
  const q = new URLSearchParams();
  if (isValidDateInput(state.rangeFromApplied)) q.set("from", state.rangeFromApplied);
  if (isValidDateInput(state.rangeToApplied)) q.set("to", state.rangeToApplied);
  if (state.groupMode === "HANGAR_STAND") q.set("group", "h");
  if (state.panelView === "TABLE") q.set("view", "t");
  if (state.ganttDisplayMode === "PLAN_FACT") q.set("pf", "1");
  if (state.minorScale !== "day") q.set("min", state.minorScale);
  if (state.majorScale !== "week") q.set("maj", state.majorScale);
  if (state.timelineTimeMode === "UTC") q.set("tz", "utc");
  setFlag(q, "fit", state.fitWidth);
  setFlag(q, "links", state.showAllPlacementLinks);
  if (!state.showCancelledOnGantt) q.set("cx", "0");
  setFlag(q, "notes", state.showGanttNotes);
  if (!state.showGanttGrid) q.set("grid", "0");
  if (state.hangarStandSort === "layout-stand") q.set("hsort", "ly");
  if (state.aircraftRowSort === "time") q.set("asort", "t");
  putCompactFilters(q, {
    h: state.selectedHangarIds,
    o: state.filterOperatorIds,
    t: state.filterAircraftTypeIds,
    a: state.filterAircraftIds,
    e: state.filterEventTypeIds,
    w: state.filterWorkshopIds,
    s: state.filterStatusIds,
    p: state.filterPlanningKinds,
    l: state.filterLineBases
  });
  putExtraFilters(q, state.extraFilters);
  putSandbox(q, state.sandboxId);
  return q;
}

export function syncGanttViewHash(state: GanttViewShare & { sandboxId?: string | null }) {
  if (typeof window === "undefined") return;
  const parsed = parseHashPage(location.hash);
  if (parsed.page !== "gantt") return;
  const q = serializeGanttViewShare(state);
  const eventId = parsed.query.get("event")?.trim();
  if (eventId) q.set("event", eventId);
  writePageHashQuery("gantt", q);
}

function parseLayouts(raw: string | null): Record<string, string> {
  if (!raw) return {};
  const out: Record<string, string> = {};
  for (const part of raw.split(",")) {
    const dot = part.indexOf(".");
    if (dot <= 0) continue;
    const hangarId = part.slice(0, dot).trim();
    const layoutId = part.slice(dot + 1).trim();
    if (hangarId && layoutId) out[hangarId] = layoutId;
  }
  return out;
}

function serializeLayouts(map: Record<string, string>): string {
  return Object.entries(map)
    .filter(([k, v]) => k && v)
    .map(([k, v]) => `${k}.${v}`)
    .join(",");
}

export function parseHangarViewShare(query: URLSearchParams): HangarViewShare | null {
  if (!queryHasViewShare(query)) return null;
  const from = readDate(query, "from");
  const to = readDate(query, "to");
  const atRaw = Number(query.get("at"));
  return {
    fromDate: from ?? "",
    toDate: to ?? "",
    viewMode: query.get("mode") === "moment" ? "moment" : "range",
    minuteOffset: Number.isFinite(atRaw) ? atRaw : 12 * 60,
    layoutIdByHangarId: parseLayouts(query.get("ly")),
    filterHangarIds: csv(query, "hangar"),
    filterOperatorIds: csv(query, "op"),
    filterAircraftTypeIds: csv(query, "type"),
    filterAircraftIds: csv(query, "ac"),
    filterEventTypeIds: csv(query, "et")
  };
}

export function serializeHangarViewShare(state: HangarViewShare & { sandboxId?: string | null }): URLSearchParams {
  const q = new URLSearchParams();
  if (isValidDateInput(state.fromDate)) q.set("from", state.fromDate);
  if (isValidDateInput(state.toDate)) q.set("to", state.toDate);
  if (state.viewMode === "moment") {
    q.set("mode", "moment");
    q.set("at", String(state.minuteOffset));
  }
  const ly = serializeLayouts(state.layoutIdByHangarId);
  if (ly) q.set("ly", ly);
  setCsv(q, "hangar", state.filterHangarIds);
  setCsv(q, "op", state.filterOperatorIds);
  setCsv(q, "type", state.filterAircraftTypeIds);
  setCsv(q, "ac", state.filterAircraftIds);
  setCsv(q, "et", state.filterEventTypeIds);
  putSandbox(q, state.sandboxId);
  return q;
}

export function syncHangarViewHash(state: HangarViewShare & { sandboxId?: string | null }) {
  if (typeof window === "undefined") return;
  const parsed = parseHashPage(location.hash);
  if (parsed.page !== "hangar") return;
  writePageHashQuery("hangar", serializeHangarViewShare(state));
}

const ANALYTICS_TABS = ["tat", "util", "tows", "compare", "monthly", "builder", "occupancy"] as const;
const ANALYTICS_GRAINS = ["day", "week", "month", "period"] as const;
const OCCUPANCY_GRAINS = ["day", "week", "month", "year"] as const;
const OCCUPANCY_GROUPS = ["aircraftType", "operator"] as const;

export function parseAnalyticsViewShare(query: URLSearchParams): AnalyticsViewShare | null {
  if (!queryHasViewShare(query)) return null;
  const from = readDate(query, "from");
  const to = readDate(query, "to");
  const tabRaw = query.get("tab") ?? "tat";
  const grainRaw = query.get("grain") ?? "week";
  const occupancyGrainRaw = query.get("ograin") ?? "month";
  const groupRaw = query.get("group") ?? "aircraftType";
  return {
    tab: (ANALYTICS_TABS as readonly string[]).includes(tabRaw) ? (tabRaw as AnalyticsViewShare["tab"]) : "tat",
    fromDate: from ?? "",
    toDate: to ?? "",
    compareA: query.get("ca")?.trim() || "prod",
    compareB: query.get("cb")?.trim() || "",
    efficiencyGrain: (ANALYTICS_GRAINS as readonly string[]).includes(grainRaw)
      ? (grainRaw as AnalyticsViewShare["efficiencyGrain"])
      : "week",
    occupancyGrain: (OCCUPANCY_GRAINS as readonly string[]).includes(occupancyGrainRaw)
      ? (occupancyGrainRaw as NonNullable<AnalyticsViewShare["occupancyGrain"]>)
      : "month",
    occupancyGroupBy: (OCCUPANCY_GROUPS as readonly string[]).includes(groupRaw)
      ? (groupRaw as NonNullable<AnalyticsViewShare["occupancyGroupBy"]>)
      : "aircraftType",
    filterHangarIds: csv(query, "hangar"),
    filterOperatorIds: csv(query, "op"),
    filterAircraftTypeIds: csv(query, "type"),
    filterAircraftIds: csv(query, "ac"),
    filterEventTypeIds: csv(query, "et")
  };
}

export function serializeAnalyticsViewShare(state: AnalyticsViewShare & { sandboxId?: string | null }): URLSearchParams {
  const q = new URLSearchParams();
  if (state.tab !== "tat") q.set("tab", state.tab);
  if (isValidDateInput(state.fromDate)) q.set("from", state.fromDate);
  if (isValidDateInput(state.toDate)) q.set("to", state.toDate);
  if (state.compareA && state.compareA !== "prod") q.set("ca", state.compareA);
  if (state.compareB) q.set("cb", state.compareB);
  if (state.efficiencyGrain !== "week") q.set("grain", state.efficiencyGrain);
  if (state.occupancyGrain && state.occupancyGrain !== "month") q.set("ograin", state.occupancyGrain);
  if (state.occupancyGroupBy && state.occupancyGroupBy !== "aircraftType") q.set("group", state.occupancyGroupBy);
  setCsv(q, "hangar", state.filterHangarIds);
  setCsv(q, "op", state.filterOperatorIds);
  setCsv(q, "type", state.filterAircraftTypeIds);
  setCsv(q, "ac", state.filterAircraftIds);
  setCsv(q, "et", state.filterEventTypeIds);
  putSandbox(q, state.sandboxId);
  return q;
}

export function syncAnalyticsViewHash(state: AnalyticsViewShare & { sandboxId?: string | null }) {
  if (typeof window === "undefined") return;
  const parsed = parseHashPage(location.hash);
  if (parsed.page !== "analytics") return;
  writePageHashQuery("analytics", serializeAnalyticsViewShare(state));
}

export function parseTowsViewShare(query: URLSearchParams): TowsViewShare | null {
  if (!queryHasViewShare(query)) return null;
  const from = readTowBoundary(query, "from");
  const to = readTowBoundary(query, "to");
  const tab = query.get("tab");
  return {
    fromDate: from ?? "",
    toDate: to ?? "",
    filterHangarIds: csv(query, "hangar"),
    filterOperatorIds: csv(query, "op"),
    filterAircraftTypeIds: csv(query, "type"),
    filterAircraftIds: csv(query, "ac"),
    ...(tab === "plan" || tab === "registry" ? { tab } : {})
  };
}

export function serializeTowsViewShare(state: TowsViewShare & { sandboxId?: string | null }): URLSearchParams {
  const q = new URLSearchParams();
  if (isTowBoundary(state.fromDate)) q.set("from", state.fromDate);
  if (isTowBoundary(state.toDate)) q.set("to", state.toDate);
  setCsv(q, "hangar", state.filterHangarIds);
  setCsv(q, "op", state.filterOperatorIds);
  setCsv(q, "type", state.filterAircraftTypeIds);
  setCsv(q, "ac", state.filterAircraftIds);
  if (state.tab === "plan" || state.tab === "registry") q.set("tab", state.tab);
  putSandbox(q, state.sandboxId);
  return q;
}

export function syncTowsViewHash(state: TowsViewShare & { sandboxId?: string | null }) {
  if (typeof window === "undefined") return;
  const parsed = parseHashPage(location.hash);
  if (parsed.page !== "tows") return;
  writePageHashQuery("tows", serializeTowsViewShare(state));
}

export const REF_SHARE_KINDS = [
  "operators",
  "aircraft-types",
  "aircraft",
  "aircraft-type-palette",
  "event-types",
  "event-statuses",
  "change-reasons",
  "tow-norms",
  "workshops",
  "hangars",
  "layouts",
  "stands",
  "placement-priorities",
  "optimization-profiles",
  "optimization-score-rules",
  "skills",
  "persons",
  "shifts",
  "personnel-hours",
  "personnel-factors",
  "personnel-composition",
  "personnel-categories",
  "aircraft-workshops",
  "materials",
  "warehouses"
] as const;

export type RefShareKind = (typeof REF_SHARE_KINDS)[number];

export type RefViewShare = {
  kind: RefShareKind;
  search: string;
  filterHangarId: string;
  filterLayoutId: string;
  filterAircraftTypeId: string;
};

function parseRefKind(raw: string | null): RefShareKind {
  return raw && (REF_SHARE_KINDS as readonly string[]).includes(raw) ? (raw as RefShareKind) : "operators";
}

export function parseRefViewShare(query: URLSearchParams): RefViewShare | null {
  if (!queryHasViewShare(query)) return null;
  return {
    kind: parseRefKind(query.get("kind")),
    search: query.get("q")?.trim() ?? "",
    filterHangarId: csv(query, "hangar")[0] ?? "",
    filterLayoutId: query.get("layout")?.trim() ?? "",
    filterAircraftTypeId: query.get("act")?.trim() ?? ""
  };
}

export function serializeRefViewShare(state: RefViewShare): URLSearchParams {
  const q = new URLSearchParams();
  q.set("kind", state.kind);
  if (state.search.trim()) q.set("q", state.search.trim());
  if (state.filterHangarId) q.set("hangar", state.filterHangarId);
  if (state.filterLayoutId) q.set("layout", state.filterLayoutId);
  if (state.filterAircraftTypeId) q.set("act", state.filterAircraftTypeId);
  return q;
}

export function syncRefViewHash(state: RefViewShare) {
  if (typeof window === "undefined") return;
  const parsed = parseHashPage(location.hash);
  if (parsed.page !== "ref") return;
  writePageHashQuery("ref", serializeRefViewShare(state));
}
