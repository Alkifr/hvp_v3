import { useCallback, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import dayjs from "dayjs";
import * as XLSX from "xlsx";

import { apiGet, apiPost } from "../../lib/api";
import { isValidDateInput } from "../../lib/dateInput";
import { downloadMassPlanBatchTemplate } from "../../lib/importTemplates";
import { endOfMskDayIso, fromInputMskOptional, startOfMskDayIso } from "../../lib/localDate";
import { safeRandomUuid } from "../../lib/randomId";
import {
  massPlanBlockMessage,
  parseImportNumber,
  scheduleModeFromToken,
  uniformValue,
  type MassPlanBatchRow
} from "../../lib/massPlanBatch";
import {
  LINE_BASE_LABEL,
  lineBaseAfterWorkshopChange,
  parseImportLineBase,
  parseLineBase,
  type LineBase
} from "../../lib/lineBase";
import { hangarIsMassPlacementCandidate } from "../../lib/hangarPlacement";
import { BlockHelp } from "../components/BlockHelp";
import { DraftNumberInput } from "../components/DraftNumberInput";
import { SwitchToggle } from "../components/SwitchToggle";
import { useActiveSandbox } from "../components/SandboxSwitcher";
import { MassBatchRows } from "./MassBatchRows";

type Hangar = { id: string; name: string; code: string; station?: string | null; isActive?: boolean; isPhysical?: boolean };
type AircraftRef = { id: string; tailNumber: string; operatorId: string; typeId: string; isActive?: boolean };
type Operator = { id: string; name: string; code: string };
type AircraftType = { id: string; name: string; icaoType?: string | null; bodyType?: string | null };
type EventType = { id: string; name: string; code: string; isActive?: boolean };
type Workshop = { id: string; code: string; name: string; defaultLineBase?: LineBase | null; isActive?: boolean };
type BatchSolverMode = "ortools" | "hybrid" | "heuristic";
type OptimizationProfileOption = {
  id: string;
  code: string;
  name: string;
  description: string | null;
  isDefault: boolean;
};
type MassAdjustment = {
  eventId: string;
  title: string;
  label: string;
  flexLabel: string;
  kindLabel: string;
  fromPlace: string;
  toPlace: string;
  fromStartAt: string;
  toStartAt: string;
  fromEndAt: string;
  toEndAt: string;
  shiftHours: number;
  penalty: number;
};

type SolverDiagnostics = {
  solverMode: BatchSolverMode;
  solverEngine: "heuristic" | "ortools";
  solverStatus: string | null;
  fallbackReason: string | null;
  optimizedJobs: number;
  heuristicOnlyJobs: number;
  assignmentCount: number;
  layoutPairChecks: number;
  jobs: Array<{
    flatIndex: number;
    label: string;
    title: string;
    aircraftType: string;
    eventType: string;
    scheduleMode: string;
    periodFrom: string;
    periodTo: string;
    tatHours: number;
    intendedStartAt: string;
    compatibleStandsTotal: number;
    feasibleStandsTotal: number;
    orToolsCandidates: number;
    sentToOrTools: boolean;
    placed: boolean;
    placementHangar: string | null;
    placementStand: string | null;
    placementScore: number | null;
    bestCandidateScore: number | null;
    bestFreeCandidateScore: number | null;
    selectedCandidateRank: number | null;
    betterFreeCandidates: number;
    decisionReason: string;
    topAlternatives: string;
    solverOutcome: string;
    unplacedReason: string | null;
  }>;
  standCandidates: Array<{
    flatIndex: number;
    label: string;
    hangarName: string;
    layoutName: string;
    standCode: string;
    priorityScore: number;
    slotInWindow: boolean;
    firstFreeAt: string | null;
    inOrToolsModel: boolean;
    excludedReason: string | null;
    orToolsSelected: boolean | null;
    layoutLockBlocks: boolean;
    standBusyBlocksInWindow: number;
  }>;
  layoutSwitchSuggestions: Array<{
    eventId: string;
    eventTitle: string;
    aircraftLabel: string;
    hangarName: string;
    fromLayoutName: string;
    fromStandCode: string;
    toLayoutName: string;
    toStandCode: string;
    startAt: string;
    endAt: string;
    unlocksLayoutName: string;
    note: string;
  }>;
  alternativeScenarios: Array<{
    scenarioId: string;
    scenarioType: "layout_switch";
    hangarName: string;
    targetLayoutName: string;
    feasible: boolean;
    requiredMoves: number;
    additionalPlacements: number;
    affectedEvents: string;
    unlockedJobs: string;
    score: number;
    reason: string;
    moves: string;
  }>;
};

type MassPreview = {
  ok: boolean;
  dryRun: true;
  placements: Array<{
    index: number;
    title: string;
    label: string;
    startAt: string;
    endAt: string;
    hangarId: string;
    layoutId: string;
    standId: string;
    scheduledBy: "compact" | "sequential" | "fixedCadence";
    warnings: string[];
    budgetStartAt?: string | null;
    budgetEndAt?: string | null;
    actualStartAt?: string | null;
    actualEndAt?: string | null;
    towBeforeStartAt?: string;
    towBeforeEndAt?: string;
    towAfterStartAt?: string;
    towAfterEndAt?: string;
    rowIndex?: number;
    itemIndex?: number;
    score?: number;
    scoreDetails?: string[];
  }>;
  unplaced: Array<{
    index: number;
    title: string;
    label: string;
    intendedStartAt?: string;
    warnings?: string[];
    bestCandidateScore?: number;
    bestFreeCandidateScore?: number;
    bestCandidateDetails?: string[];
  }>;
  summary: {
    total: number;
    placed: number;
    unplaced: number;
    createdTowsBefore?: number;
    createdTowsAfter?: number;
    solver?: "heuristic" | "ortools";
    solverFallbackReason?: string | null;
    draftOnConflict?: boolean;
    adjusted?: number;
  };
  adjustments?: MassAdjustment[];
  optimizationProfile?: { id: string; code: string; name: string; description: string | null } | null;
  solverDiagnostics?: SolverDiagnostics | null;
};

type MassResult = {
  ok: boolean;
  dryRun: false;
  created: number;
  placed: number;
  unplaced: number;
  solver?: "heuristic" | "ortools";
  solverFallbackReason?: string | null;
  adjusted?: number;
  adjustments?: MassAdjustment[];
  optimizationProfile?: { id: string; code: string; name: string; description: string | null } | null;
  events: Array<{
    eventId: string;
    label: string;
    title: string;
    startAt: string;
    endAt: string;
    hangarId: string | null;
    layoutId: string | null;
    standId: string | null;
    status: string;
    budgetStartAt?: string | null;
    budgetEndAt?: string | null;
    actualStartAt?: string | null;
    actualEndAt?: string | null;
    towBeforeStartAt?: string;
    towBeforeEndAt?: string;
    towAfterStartAt?: string;
    towAfterEndAt?: string;
  }>;
  createdTowsBefore?: number;
  createdTowsAfter?: number;
};

type BatchRow = MassPlanBatchRow;

function fromInputLocalOptional(value: string): string | null {
  return fromInputMskOptional(value);
}

function makeClientId(): string {
  return safeRandomUuid();
}

function tailLookupKey(value: string): string {
  return value.trim().toUpperCase().replace(/[\s-]+/g, "");
}

function tailDigits(value: string): string {
  return value.replace(/\D/g, "");
}

function resolveImportedTail(raw: string, aircraft: AircraftRef[]): AircraftRef | "ambiguous" | null {
  const key = tailLookupKey(raw);
  if (!key) return null;
  const exact = aircraft.filter((item) => tailLookupKey(item.tailNumber) === key);
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) return "ambiguous";
  const digits = tailDigits(raw);
  if (digits.length < 3) return null;
  const byDigits = aircraft.filter((item) => tailDigits(item.tailNumber) === digits);
  if (byDigits.length === 1) return byDigits[0]!;
  if (byDigits.length > 1) return "ambiguous";
  return null;
}

function normalizeImportToken(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/ё/g, "е")
    .replace(/[‐‑‒–—−_]+/g, "")
    .replace(/[^a-zа-я0-9]+/gi, "");
}

function parseImportDate(value: unknown, fallback: string): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return dayjs(value).format("YYYY-MM-DD");
  }
  if (typeof value === "number") {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed) return `${parsed.y}-${String(parsed.m).padStart(2, "0")}-${String(parsed.d).padStart(2, "0")}`;
  }
  const raw = String(value ?? "").trim();
  const datePart = raw.split(/[ T]/)[0] ?? raw;
  const iso = datePart.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
  if (iso) return `${iso[1]}-${iso[2]!.padStart(2, "0")}-${iso[3]!.padStart(2, "0")}`;
  const ru = datePart.match(/^(\d{1,2})[./](\d{1,2})[./](\d{2,4})$/);
  if (ru) {
    const year = ru[3]!.length === 2 ? `20${ru[3]}` : ru[3]!;
    const day = Number(ru[1]);
    const month = Number(ru[2]);
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }
  const dashed = datePart.match(/^(\d{1,2})-(\d{1,2})-(\d{2,4})$/);
  if (dashed) {
    const [, a, b, c] = dashed;
    const year = c!.length === 2 ? `20${c}` : c!;
    const first = Number(a);
    const second = Number(b);
    if (first > 12) return `${year}-${String(second).padStart(2, "0")}-${String(first).padStart(2, "0")}`;
    if (second > 12) return `${year}-${String(second).padStart(2, "0")}-${String(first).padStart(2, "0")}`;
    return `${year}-${String(second).padStart(2, "0")}-${String(first).padStart(2, "0")}`;
  }
  const parsed = dayjs(datePart, ["DD.MM.YYYY", "D.M.YYYY", "YYYY-MM-DD"], true);
  return parsed.isValid() ? parsed.format("YYYY-MM-DD") : fallback;
}

function exportSolverDiagnosticsXlsx(diagnostics: SolverDiagnostics) {
  const summaryRows = [
    { Параметр: "Режим solver", Значение: diagnostics.solverMode },
    { Параметр: "Движок", Значение: diagnostics.solverEngine },
    { Параметр: "Статус OR-Tools", Значение: diagnostics.solverStatus ?? "—" },
    { Параметр: "Fallback", Значение: diagnostics.fallbackReason ?? "—" },
    { Параметр: "Событий в OR-Tools", Значение: diagnostics.optimizedJobs },
    { Параметр: "Событий только эвристика", Значение: diagnostics.heuristicOnlyJobs },
    { Параметр: "Event-stand интервалов", Значение: diagnostics.assignmentCount },
    { Параметр: "Layout-конфликтов", Значение: diagnostics.layoutPairChecks }
  ];
  const jobRows = diagnostics.jobs.map((job) => ({
    "№": job.flatIndex + 1,
    "Борт": job.label,
    Название: job.title,
    "Тип ВС": job.aircraftType,
    "Тип события": job.eventType,
    Режим: job.scheduleMode,
    "Период с": dayjs(job.periodFrom).format("DD.MM.YYYY HH:mm"),
    "Период по": dayjs(job.periodTo).format("DD.MM.YYYY HH:mm"),
    "TAT, ч": job.tatHours,
    "Плановое начало": dayjs(job.intendedStartAt).format("DD.MM.YYYY HH:mm"),
    "Совместимых стоянок": job.compatibleStandsTotal,
    "Свободных в окне": job.feasibleStandsTotal,
    "Кандидатов OR-Tools": job.orToolsCandidates,
    "В OR-Tools": job.sentToOrTools ? "да" : "нет",
    Размещено: job.placed ? "да" : "нет",
    "Ангар (факт)": job.placementHangar ?? "—",
    "Стоянка (факт)": job.placementStand ?? "—",
    "Score размещения": job.placementScore ?? "—",
    "Лучший совместимый score": job.bestCandidateScore ?? "—",
    "Лучший свободный score": job.bestFreeCandidateScore ?? "—",
    "Ранг выбранного кандидата": job.selectedCandidateRank ?? "—",
    "Свободных кандидатов лучше": job.betterFreeCandidates,
    "Почему принято решение": job.decisionReason,
    "Топ альтернатив": job.topAlternatives || "—",
    "Итог solver": job.solverOutcome,
    "Причина черновика": job.unplacedReason ?? "—"
  }));
  const decisionRows = diagnostics.jobs.map((job) => ({
    "№": job.flatIndex + 1,
    "Борт": job.label,
    Название: job.title,
    Размещено: job.placed ? "да" : "нет",
    "Ангар": job.placementHangar ?? "—",
    "Стоянка": job.placementStand ?? "—",
    "Score размещения": job.placementScore ?? "—",
    "Лучший свободный score": job.bestFreeCandidateScore ?? "—",
    "Ранг выбранного кандидата": job.selectedCandidateRank ?? "—",
    "Свободных кандидатов лучше": job.betterFreeCandidates,
    "Почему принято решение": job.decisionReason,
    "Топ альтернатив": job.topAlternatives || "—",
    "Итог solver": job.solverOutcome,
    "Причина черновика": job.unplacedReason ?? "—"
  }));
  const candidateRows = diagnostics.standCandidates.map((row) => ({
    "№ события": row.flatIndex + 1,
    "Борт": row.label,
    Ангар: row.hangarName,
    "Схема (layout)": row.layoutName,
    Стоянка: row.standCode,
    Приоритет: row.priorityScore,
    "Слот в окне": row.slotInWindow ? "да" : "нет",
    "Первый свободный слот": row.firstFreeAt ? dayjs(row.firstFreeAt).format("DD.MM.YYYY HH:mm") : "—",
    "В модели OR-Tools": row.inOrToolsModel ? "да" : "нет",
    "Причина исключения": row.excludedReason ?? "—",
    "OR-Tools выбрал": row.orToolsSelected == null ? "—" : row.orToolsSelected ? "да" : "нет",
    "Блокировка схемой": row.layoutLockBlocks ? "да" : "нет",
    "Занятостей на стоянке": row.standBusyBlocksInWindow
  }));
  const layoutSwitchRows = (diagnostics.layoutSwitchSuggestions ?? []).map((row) => ({
    Борт: row.aircraftLabel,
    Событие: row.eventTitle,
    Ангар: row.hangarName,
    "Схема сейчас": row.fromLayoutName,
    "Стоянка сейчас": row.fromStandCode,
    "Предложить схему": row.toLayoutName,
    "Предложить стоянку": row.toStandCode,
    "Освободит схему": row.unlocksLayoutName,
    "Начало": dayjs(row.startAt).format("DD.MM.YYYY HH:mm"),
    "Окончание": dayjs(row.endAt).format("DD.MM.YYYY HH:mm"),
    Комментарий: row.note
  }));
  const alternativeRows = (diagnostics.alternativeScenarios ?? []).map((row, idx) => ({
    "№ варианта": idx + 1,
    "Тип": row.scenarioType === "layout_switch" ? "Смена схемы ангара" : row.scenarioType,
    Ангар: row.hangarName,
    "Целевая схема": row.targetLayoutName,
    Допустим: row.feasible ? "да" : "нет",
    "Нужно переносов": row.requiredMoves,
    "Доп. размещений": row.additionalPlacements,
    Score: row.score,
    "Причина / эффект": row.reason,
    "Какие черновики может открыть": row.unlockedJobs || "—",
    "Затронутые существующие события": row.affectedEvents || "—",
    "Предлагаемые переносы": row.moves || "—"
  }));

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), "Сводка");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(jobRows), "События");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(decisionRows), "Решения");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(candidateRows), "Кандидаты");
  if (alternativeRows.length > 0) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(alternativeRows), "Альтернативы");
  }
  if (layoutSwitchRows.length > 0) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(layoutSwitchRows), "Смена схем");
  }
  XLSX.writeFile(wb, `mass-plan-solver-${dayjs().format("YYYY-MM-DD_HHmm")}.xlsx`);
}

export function MassPlanView(props: { hideHero?: boolean }) {
  const qc = useQueryClient();
  const { active: activeSandbox } = useActiveSandbox();
  const [tatHours, setTatHours] = useState(72);
  const [operatorId, setOperatorId] = useState("");
  const [aircraftTypeId, setAircraftTypeId] = useState("");
  const [eventTypeId, setEventTypeId] = useState("");
  const [workshopId, setWorkshopId] = useState("");
  const [lineBase, setLineBase] = useState<LineBase | "">("");
  const [station, setStation] = useState("");
  const [aircraftId, setAircraftId] = useState("");
  const [fillBudgetFromSlot, setFillBudgetFromSlot] = useState(false);
  const [count, setCount] = useState(5);
  const [startFrom, setStartFrom] = useState(() => dayjs().format("YYYY-MM-DD"));
  const [endTo, setEndTo] = useState(() => dayjs().add(30, "day").format("YYYY-MM-DD"));
  const [hangarPriority, setHangarPriority] = useState<string[]>([]);
  const [strictHangars, setStrictHangars] = useState(true);
  const [titleTemplate, setTitleTemplate] = useState("");
  const [scheduleMode, setScheduleMode] = useState<"compact" | "sequential" | "fixedCadence">("compact");
  const [spacingHours, setSpacingHours] = useState(0);
  const [cadenceHours, setCadenceHours] = useState(168);
  const [spreadEvenly, setSpreadEvenly] = useState(false);
  const [placementMode, setPlacementMode] = useState<"auto" | "preferredHangars" | "draftOnConflict">("auto");
  const [budgetStartAtLocal, setBudgetStartAtLocal] = useState("");
  const [budgetEndAtLocal, setBudgetEndAtLocal] = useState("");
  const [actualStartAtLocal, setActualStartAtLocal] = useState("");
  const [actualEndAtLocal, setActualEndAtLocal] = useState("");
  const [towBeforeMinutes, setTowBeforeMinutes] = useState(0);
  const [towAfterMinutes, setTowAfterMinutes] = useState(0);
  const [towBlocksStand, setTowBlocksStand] = useState(false);
  const [inputMode, setInputMode] = useState<"single" | "batch">("single");
  const [batchSolverMode, setBatchSolverMode] = useState<BatchSolverMode>("ortools");
  const [optimizationProfileId, setOptimizationProfileId] = useState("");
  const [batchRows, setBatchRows] = useState<BatchRow[]>([]);
  const [batchImportError, setBatchImportError] = useState<string | null>(null);
  const [preview, setPreview] = useState<MassPreview | null>(null);
  const [result, setResult] = useState<MassResult | null>(null);

  const hangarsQ = useQuery({
    queryKey: ["ref", "hangars"],
    queryFn: () => apiGet<Hangar[]>("/api/ref/hangars")
  });
  const operatorsQ = useQuery({
    queryKey: ["ref", "operators"],
    queryFn: () => apiGet<Operator[]>("/api/ref/operators")
  });
  const aircraftTypesQ = useQuery({
    queryKey: ["ref", "aircraft-types"],
    queryFn: () => apiGet<AircraftType[]>("/api/ref/aircraft-types")
  });
  const eventTypesQ = useQuery({
    queryKey: ["ref", "event-types"],
    queryFn: () => apiGet<EventType[]>("/api/ref/event-types")
  });
  const workshopsQ = useQuery({
    queryKey: ["ref", "workshops"],
    queryFn: () => apiGet<Workshop[]>("/api/ref/workshops")
  });
  const aircraftQ = useQuery({
    queryKey: ["ref", "aircraft"],
    queryFn: () => apiGet<AircraftRef[]>("/api/ref/aircraft")
  });
  const profilesQ = useQuery({
    queryKey: ["mass", "optimization-profiles"],
    queryFn: () => apiGet<OptimizationProfileOption[]>("/api/mass/profiles")
  });
  const selectedProfile = (profilesQ.data ?? []).find((profile) => profile.id === optimizationProfileId) ?? null;

  useEffect(() => {
    if (optimizationProfileId) return;
    const preferred = profilesQ.data?.find((profile) => profile.isDefault) ?? profilesQ.data?.[0];
    if (preferred) setOptimizationProfileId(preferred.id);
  }, [optimizationProfileId, profilesQ.data]);

  const buildBody = () => ({
    tatHours: Number(tatHours) || 72,
    operatorId,
    aircraftTypeId,
    eventTypeId,
    workshopId: workshopId || null,
    lineBase: parseLineBase(lineBase),
    stationCode: station.trim() ? station.trim().toUpperCase() : null,
    aircraftId: aircraftId || null,
    fillBudgetFromSlot,
    count: Math.max(1, Math.min(200, Number(count) || 1)),
    startFrom: isValidDateInput(startFrom)
      ? startOfMskDayIso(startFrom)!
      : startOfMskDayIso(dayjs().format("YYYY-MM-DD"))!,
    endTo: isValidDateInput(endTo)
      ? endOfMskDayIso(endTo)!
      : endOfMskDayIso(dayjs().add(30, "day").format("YYYY-MM-DD"))!,
    hangarIds: hangarPriority.length > 0 ? hangarPriority : undefined,
    strictHangars,
    titleTemplate: titleTemplate.trim() || undefined,
    scheduleMode,
    spacingHours: Math.max(0, Number(spacingHours) || 0),
    cadenceHours: scheduleMode === "fixedCadence" ? Math.max(1, Number(cadenceHours) || 1) : undefined,
    spreadEvenly,
    placementMode,
    budgetStartAt: fillBudgetFromSlot ? null : fromInputLocalOptional(budgetStartAtLocal),
    budgetEndAt: fillBudgetFromSlot ? null : fromInputLocalOptional(budgetEndAtLocal),
    actualStartAt: fromInputLocalOptional(actualStartAtLocal),
    actualEndAt: fromInputLocalOptional(actualEndAtLocal),
    towBeforeMinutes: Math.max(0, Math.min(24 * 60, Number(towBeforeMinutes) || 0)),
    towAfterMinutes: Math.max(0, Math.min(24 * 60, Number(towAfterMinutes) || 0)),
    towBlocksStand,
    optimizationProfileId: optimizationProfileId || undefined,
    solverMode: batchSolverMode
  });

  const newBatchRow = (): BatchRow => ({
    id: makeClientId(),
    tatHours: Number(tatHours) || 72,
    operatorId,
    aircraftTypeId,
    eventTypeId,
    workshopId,
    lineBase,
    station,
    aircraftId,
    count: 1,
    startFrom,
    endTo,
    titleTemplate: titleTemplate.trim(),
    scheduleMode,
    spacingHours: Number(spacingHours) || 0,
    cadenceHours: Number(cadenceHours) || 168
  });

  const clearPlanOutput = () => {
    setPreview(null);
    setResult(null);
  };

  /** Расширенные настройки расписания применяются ко всем строкам списка. */
  const applyAdvancedScheduleToRows = (patch: Partial<Pick<BatchRow, "scheduleMode" | "spacingHours" | "cadenceHours">>) => {
    setBatchRows((rows) => rows.map((row) => ({ ...row, ...patch })));
  };

  const buildBatchBody = () => ({
    items: batchRows.map((row) => ({
      tatHours: Math.max(1, Number(row.tatHours) || 1),
      operatorId: row.operatorId,
      aircraftTypeId: row.aircraftTypeId,
      eventTypeId: row.eventTypeId,
      workshopId: row.workshopId || null,
      lineBase: parseLineBase(row.lineBase),
      stationCode: row.station.trim() ? row.station.trim().toUpperCase() : null,
      aircraftId: row.aircraftId || null,
      count: Math.max(1, Math.min(200, Number(row.count) || 1)),
      startFrom: isValidDateInput(row.startFrom)
        ? startOfMskDayIso(row.startFrom)!
        : startOfMskDayIso(dayjs().format("YYYY-MM-DD"))!,
      endTo: isValidDateInput(row.endTo)
        ? endOfMskDayIso(row.endTo)!
        : endOfMskDayIso(dayjs().add(30, "day").format("YYYY-MM-DD"))!,
      titleTemplate: row.titleTemplate.trim() || undefined,
      scheduleMode: row.scheduleMode,
      spacingHours: Math.max(0, Number(row.spacingHours) || 0),
      cadenceHours: row.scheduleMode === "fixedCadence" ? Math.max(1, Number(row.cadenceHours) || 1) : undefined
    })),
    hangarIds: hangarPriority.length > 0 ? hangarPriority : undefined,
    strictHangars,
    spreadEvenly,
    placementMode,
    fillBudgetFromSlot,
    budgetStartAt: fillBudgetFromSlot ? null : fromInputLocalOptional(budgetStartAtLocal),
    budgetEndAt: fillBudgetFromSlot ? null : fromInputLocalOptional(budgetEndAtLocal),
    actualStartAt: fromInputLocalOptional(actualStartAtLocal),
    actualEndAt: fromInputLocalOptional(actualEndAtLocal),
    towBeforeMinutes: Math.max(0, Math.min(24 * 60, Number(towBeforeMinutes) || 0)),
    towAfterMinutes: Math.max(0, Math.min(24 * 60, Number(towAfterMinutes) || 0)),
    towBlocksStand,
    optimizationProfileId: optimizationProfileId || undefined,
    solverMode: batchSolverMode
  });

  const previewM = useMutation({
    mutationFn: (body: ReturnType<typeof buildBody> | ReturnType<typeof buildBatchBody>) =>
      apiPost<MassPreview>(inputMode === "batch" ? "/api/mass/batch" : "/api/mass", { ...body, dryRun: true }),
    onSuccess: (data) => {
      setPreview(data);
      setResult(null);
    }
  });

  const applyM = useMutation({
    mutationFn: (body: ReturnType<typeof buildBody> | ReturnType<typeof buildBatchBody>) =>
      apiPost<MassResult>(inputMode === "batch" ? "/api/mass/batch" : "/api/mass", { ...body, dryRun: false }),
    onSuccess: async (data) => {
      setResult(data);
      setPreview(null);
      await qc.invalidateQueries({ queryKey: ["events"] });
      await qc.invalidateQueries({ queryKey: ["reservations"] });
      await qc.invalidateQueries({ queryKey: ["sandboxes"] });
    }
  });

  const hangars = hangarsQ.data ?? [];
  const activeHangars = useMemo(() => hangars.filter((hangar) => hangarIsMassPlacementCandidate(hangar)), [hangars]);
  const operators = operatorsQ.data ?? [];
  const aircraftTypes = aircraftTypesQ.data ?? [];
  const eventTypes = useMemo(
    () => (eventTypesQ.data ?? []).filter((t) => t.isActive !== false),
    [eventTypesQ.data]
  );
  const workshops = workshopsQ.data ?? [];
  const aircraftList = aircraftQ.data ?? [];
  const aircraftChoices = useMemo(
    () =>
      aircraftList.filter((item) => {
        if (item.isActive === false && item.id !== aircraftId) return false;
        if (operatorId && item.operatorId !== operatorId && item.id !== aircraftId) return false;
        if (aircraftTypeId && item.typeId !== aircraftTypeId && item.id !== aircraftId) return false;
        return true;
      }),
    [aircraftList, operatorId, aircraftTypeId, aircraftId]
  );
  const stationOptions = useMemo(() => {
    const values = new Set<string>();
    for (const hangar of activeHangars) {
      const code = hangar.station?.trim().toUpperCase();
      if (code) values.add(code);
    }
    return [...values].sort((a, b) => a.localeCompare(b, "ru"));
  }, [activeHangars]);
  const hangarById = new Map(hangars.map((h) => [h.id, h]));
  const availableHangarIds = activeHangars.map((h) => h.id).filter((id) => !hangarPriority.includes(id));

  useEffect(() => {
    if (!hangarsQ.data) return;
    const activeIds = new Set(hangarsQ.data.filter((hangar) => hangarIsMassPlacementCandidate(hangar)).map((hangar) => hangar.id));
    setHangarPriority((prev) => {
      const next = prev.filter((id) => activeIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [hangarsQ.data]);
  const decisionByIndex = new Map((preview?.solverDiagnostics?.jobs ?? []).map((job) => [job.flatIndex, job]));
  const formBlockMessage = massPlanBlockMessage(
    inputMode === "batch"
      ? { mode: "batch", rows: batchRows }
      : { mode: "single", operatorId, aircraftTypeId, eventTypeId }
  );
  const scheduleMixed = useMemo(() => {
    if (batchRows.length < 2) return false;
    return (
      uniformValue(batchRows.map((row) => row.scheduleMode)) == null ||
      uniformValue(batchRows.map((row) => row.spacingHours)) == null ||
      uniformValue(batchRows.map((row) => row.cadenceHours)) == null
    );
  }, [batchRows]);
  const plannedEventsCount = inputMode === "batch" ? batchRows.reduce((sum, row) => sum + row.count, 0) : count;
  const isCalculating = previewM.isPending || applyM.isPending;
  const calculationTitle = applyM.isPending ? "Создание событий" : "Расчёт размещения";
  const calculationText = applyM.isPending
    ? `Создаём ${plannedEventsCount} событий. Не закрывайте страницу до завершения.`
    : inputMode === "batch"
      ? `Анализируем ${batchRows.length} строк и ${plannedEventsCount} событий. Режим solver: ${batchSolverMode === "ortools" ? "только OR-Tools" : batchSolverMode === "hybrid" ? "гибрид" : "эвристика"}.`
      : `Подбираем места для ${plannedEventsCount} событий.`;

  const handlePreview = (e: React.FormEvent) => {
    e.preventDefault();
    if (formBlockMessage) return;
    if (inputMode === "batch") {
      previewM.mutate(buildBatchBody());
      return;
    }
    previewM.mutate(buildBody());
  };

  const handleApply = () => {
    if (formBlockMessage) return;
    if (inputMode === "batch") {
      applyM.mutate(buildBatchBody());
      return;
    }
    applyM.mutate(buildBody());
  };

  const moveHangar = (index: number, dir: -1 | 1) => {
    const next = [...hangarPriority];
    const j = index + dir;
    if (j < 0 || j >= next.length) return;
    [next[index], next[j]] = [next[j]!, next[index]!];
    setHangarPriority(next);
    clearPlanOutput();
  };

  const scheduleLabel = (mode: "compact" | "sequential" | "fixedCadence") =>
    mode === "compact" ? "Компактно" : mode === "sequential" ? "Последовательно" : "Фиксированный шаг";

  const formatRange = (from?: string, to?: string) =>
    from && to ? `${dayjs(from).format("DD.MM HH:mm")} → ${dayjs(to).format("DD.MM HH:mm")}` : "—";

  const formatPeriod = (from?: string | null, to?: string | null) => formatRange(from ?? undefined, to ?? undefined);

  const solverLabel = (solver?: string | null) => (solver === "ortools" ? "OR-Tools" : solver === "heuristic" ? "Эвристика" : "—");
  const solverFallbackText = (solver?: string | null, reason?: string | null) => {
    if (!reason) return null;
    return solver === "ortools" ? reason : `Использована эвристика: ${reason}`;
  };

  const updateBatchRow = useCallback((id: string, patch: Partial<BatchRow>) => {
    setBatchRows((rows) =>
      rows.map((row) => {
        if (row.id !== id) return row;
        const unresolved = { ...row.unresolved };
        if ("operatorId" in patch) delete unresolved.operator;
        if ("aircraftTypeId" in patch) delete unresolved.aircraftType;
        if ("eventTypeId" in patch) delete unresolved.eventType;
        if ("aircraftId" in patch) delete unresolved.tail;
        const hasUnresolved = Object.values(unresolved).some((value) => Boolean(value));
        return { ...row, ...patch, unresolved: hasUnresolved ? unresolved : undefined };
      })
    );
    setPreview(null);
    setResult(null);
  }, []);

  const removeBatchRow = useCallback((id: string) => {
    setBatchRows((rows) => rows.filter((row) => row.id !== id));
    setPreview(null);
    setResult(null);
  }, []);

  const resolveOperator = (value: unknown) => {
    const q = normalizeImportToken(value);
    return operators.find((o) => normalizeImportToken(o.id) === q || normalizeImportToken(o.code) === q || normalizeImportToken(o.name) === q)?.id ?? "";
  };
  const resolveAircraftType = (value: unknown) => {
    const q = normalizeImportToken(value);
    return aircraftTypes.find((t) => normalizeImportToken(t.id) === q || normalizeImportToken(t.name) === q || normalizeImportToken(t.icaoType) === q)?.id ?? "";
  };
  const resolveEventType = (value: unknown) => {
    const q = normalizeImportToken(value);
    return eventTypes.find((t) => normalizeImportToken(t.id) === q || normalizeImportToken(t.code) === q || normalizeImportToken(t.name) === q)?.id ?? "";
  };
  const resolveWorkshop = (value: unknown) => {
    const q = normalizeImportToken(value);
    return workshops.find((w) => normalizeImportToken(w.id) === q || normalizeImportToken(w.code) === q || normalizeImportToken(w.name) === q)?.id ?? "";
  };

  const importBatchRows = async (file: File) => {
    setBatchImportError(null);
    try {
      const wb = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: false });
      const ws = wb.Sheets[wb.SheetNames[0]!];
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: "", raw: true });
      const pick = (row: Record<string, unknown>, keys: string[]) => {
        const normalized = new Map(Object.entries(row).map(([k, v]) => [normalizeImportToken(k), v]));
        for (const key of keys) {
          const value = normalized.get(normalizeImportToken(key));
          if (value != null && String(value).trim() !== "") return value;
        }
        return "";
      };
      const unknownModes = new Map<string, number>();
      const imported = rows.map((row) => {
        const start = pick(row, ["startFrom", "начало периода", "дата начала", "start"]);
        const end = pick(row, ["endTo", "конец периода", "дата окончания", "end"]);
        const workshopRaw = pick(row, ["workshop", "цех", "ответственный цех", "workshopId"]);
        const lineBaseRaw = pick(row, ["lineBase", "lb", "l/b", "контур", "контур lb"]);
        const stationRaw = String(pick(row, ["station", "stationCode", "станция", "станция выполнения то"]) ?? "").trim().toUpperCase();
        const tailRaw = String(pick(row, ["tailNumber", "tail", "борт", "бортовой номер"]) ?? "").trim();
        const operatorRaw = String(pick(row, ["operator", "оператор"]) ?? "").trim();
        const aircraftRaw = String(pick(row, ["aircraftType", "тип вс", "тип"]) ?? "").trim();
        const eventRaw = String(pick(row, ["eventType", "тип события", "событие"]) ?? "").trim();
        const scheduleRaw = String(pick(row, ["scheduleMode", "режим", "режим расписания"]) ?? "").trim();
        const nextWorkshopId = resolveWorkshop(workshopRaw);
        const parsedLineBase = parseImportLineBase(lineBaseRaw);
        let operatorIdResolved = resolveOperator(operatorRaw);
        let aircraftTypeIdResolved = resolveAircraftType(aircraftRaw);
        const eventTypeIdResolved = resolveEventType(eventRaw);
        const parsedSchedule = scheduleModeFromToken(normalizeImportToken(scheduleRaw), scheduleMode);
        if (String(workshopRaw).trim() && !nextWorkshopId) {
          throw new Error(`Не найден цех: ${String(workshopRaw).trim()}`);
        }
        if (String(lineBaseRaw).trim() && !parsedLineBase) {
          throw new Error(`Некорректный L/B: ${String(lineBaseRaw).trim()}. Допустимо L/LINE или B/BASE`);
        }
        if (stationRaw.length > 32) {
          throw new Error(`Станция длиннее 32 символов: ${stationRaw}`);
        }
        let resolvedAircraftId = "";
        let unresolvedTail = "";
        if (tailRaw) {
          const found = resolveImportedTail(tailRaw, aircraftList);
          if (found === "ambiguous") throw new Error(`Несколько бортов подходят под «${tailRaw}»`);
          if (!found) unresolvedTail = tailRaw;
          else if (found.isActive === false) throw new Error(`Борт ${found.tailNumber} неактивен`);
          else {
            if (operatorIdResolved && operatorIdResolved !== found.operatorId) {
              throw new Error(`Борт ${found.tailNumber} принадлежит другому оператору`);
            }
            if (aircraftTypeIdResolved && aircraftTypeIdResolved !== found.typeId) {
              throw new Error(`Борт ${found.tailNumber} другого типа ВС`);
            }
            if (!operatorIdResolved) operatorIdResolved = found.operatorId;
            if (!aircraftTypeIdResolved) aircraftTypeIdResolved = found.typeId;
            resolvedAircraftId = found.id;
          }
        }
        if (scheduleRaw && !parsedSchedule.recognized) {
          unknownModes.set(scheduleRaw, (unknownModes.get(scheduleRaw) ?? 0) + 1);
        }
        const unresolved = {
          ...(operatorRaw && !operatorIdResolved ? { operator: operatorRaw } : {}),
          ...(aircraftRaw && !aircraftTypeIdResolved ? { aircraftType: aircraftRaw } : {}),
          ...(eventRaw && !eventTypeIdResolved ? { eventType: eventRaw } : {}),
          ...(unresolvedTail ? { tail: unresolvedTail } : {})
        };
        return {
          id: makeClientId(),
          tatHours: Math.max(1, parseImportNumber(pick(row, ["tatHours", "tat", "тат", "TAT"]), 72)),
          operatorId: operatorIdResolved,
          aircraftTypeId: aircraftTypeIdResolved,
          eventTypeId: eventTypeIdResolved,
          workshopId: nextWorkshopId,
          lineBase: parsedLineBase ?? lineBaseAfterWorkshopChange(nextWorkshopId, workshops, ""),
          station: stationRaw,
          aircraftId: resolvedAircraftId,
          count: Math.min(200, Math.max(1, parseImportNumber(pick(row, ["count", "количество", "qty"]), 1))),
          startFrom: parseImportDate(start, startFrom),
          endTo: parseImportDate(end, endTo),
          titleTemplate: String(pick(row, ["titleTemplate", "название", "шаблон"]) || ""),
          scheduleMode: parsedSchedule.mode,
          spacingHours: Math.max(0, parseImportNumber(pick(row, ["spacingHours", "пауза", "пауза между событиями"]), spacingHours)),
          cadenceHours: Math.max(0, parseImportNumber(pick(row, ["cadenceHours", "шаг", "шаг запуска"]), cadenceHours)),
          unresolved: Object.keys(unresolved).length > 0 ? unresolved : undefined
        };
      });
      const sharedMode = uniformValue(imported.map((row) => row.scheduleMode));
      const sharedSpacing = uniformValue(imported.map((row) => row.spacingHours));
      const sharedCadence = uniformValue(imported.map((row) => row.cadenceHours));
      if (sharedMode) setScheduleMode(sharedMode);
      if (sharedSpacing != null) setSpacingHours(sharedSpacing);
      if (sharedCadence != null) setCadenceHours(sharedCadence);
      if (unknownModes.size > 0) {
        const details = [...unknownModes.entries()]
          .slice(0, 5)
          .map(([value, count]) => `«${value}» (${count})`)
          .join(", ");
        setBatchImportError(`Неизвестный режим расписания: ${details}. Для этих строк оставлен режим формы.`);
      }
      setBatchRows(imported);
      clearPlanOutput();
    } catch (err: any) {
      setBatchImportError(String(err?.message ?? err));
    }
  };

  return (
    <div className="massPage">
      <datalist id="mass-station-options">
        {stationOptions.map((code) => (
          <option key={code} value={code} />
        ))}
      </datalist>
      {props.hideHero ? null : (
        <section className="massHero">
          <div className="massHeroText">
            <div className="massEyebrow">Планирование серий событий</div>
            <h1>Массовое планирование</h1>
          </div>
          <div className="massHeroStats" aria-label="Текущие параметры">
            <span><b>{inputMode === "batch" ? batchRows.reduce((sum, row) => sum + row.count, 0) : count}</b> событий</span>
            <span><b>{inputMode === "batch" ? batchRows.length : tatHours}</b> {inputMode === "batch" ? "строк" : "ч TAT"}</span>
            <span><b>{scheduleLabel(scheduleMode)}</b></span>
          </div>
        </section>
      )}

      <div className="massCard">
        <form onSubmit={handlePreview} className="massForm">
          <section className="massSection">
            <div className="massSectionHead">
              <div>
                <h2>
                  Основные параметры
                  <BlockHelp label="Основные параметры">
                    <p>Серия событий с виртуальными бортами. Система подбирает места в активных физических ангарах и пишет в текущий контур: рабочий план или активную песочницу. Виртуальные площадки в расстановке не участвуют.</p>
                    <ul>
                      <li>«Один шаблон» — одна серия одинаковых событий.</li>
                      <li>«Список строк» — несколько разных серий. Строки можно набрать вручную или загрузить из Excel.</li>
                      <li>Готовые строки с конкретными бортами загружаются на вкладке «Импорт событий».</li>
                      <li>Если бортовой номер известен, его можно выбрать. Пустое поле оставляет борт VIRT: он не попадает в справочник.</li>
                      <li>Пока борт VIRT, событие можно оставить на согласовании с исполнителем, с заказчиком или в статусе «Отменено». Чтобы согласовать, взять в работу или завершить, в карточке выбирается реальный борт.</li>
                      <li>«Предпросмотр» ничего не создаёт. «Перенести в план» записывает события. В песочнице кнопка называется «Создать в песочнице».</li>
                    </ul>
                  </BlockHelp>
                </h2>
              </div>
              <div className="massModeToggle" role="group" aria-label="Режим ввода">
                <button
                  type="button"
                  className={inputMode === "single" ? "isActive" : undefined}
                  onClick={() => {
                    setInputMode("single");
                    clearPlanOutput();
                  }}
                >
                  Один шаблон
                </button>
                <button
                  type="button"
                  className={inputMode === "batch" ? "isActive" : undefined}
                  onClick={() => {
                    setInputMode("batch");
                    if (batchRows.length === 0) setBatchRows([newBatchRow()]);
                    clearPlanOutput();
                  }}
                >
                  Список строк
                </button>
              </div>
            </div>

            {inputMode === "single" ? (
              <>
                <div className="massFieldGroup">
                  <div className="massFieldGroupTitle">
                    Что планируем
                    <BlockHelp label="Что планируем">
                      <p>Кто выполняет работу и какое это событие.</p>
                      <ul>
                        <li>Оператор, тип ВС и вид события обязательны.</li>
                        <li>Цех, станцию и борт можно не указывать.</li>
                        <li>Пустой L/B берётся из выбранного цеха.</li>
                        <li>Станция, например SVO, ограничивает расстановку ангарами с этой станцией. Код сохраняется на событии. Пусто — все доступные ангары.</li>
                        <li>Пустой борт — VIRT. Выбранный борт берётся из справочника и должен совпадать с оператором и типом ВС.</li>
                      </ul>
                    </BlockHelp>
                  </div>
                  <div className="massFormGrid massFormGridIdentity">
                    <label className={operatorId ? "massField" : "massField massFieldInvalid"}>
                      <span className="muted">Оператор</span>
                      <select
                        value={operatorId}
                        aria-invalid={!operatorId}
                        onChange={(e) => {
                          const next = e.target.value;
                          setOperatorId(next);
                          setAircraftId((current) => {
                            const picked = (aircraftQ.data ?? []).find((item) => item.id === current);
                            return picked && next && picked.operatorId !== next ? "" : current;
                          });
                          clearPlanOutput();
                        }}
                        required
                      >
                        <option value="">— выберите —</option>
                        {operators.map((o) => (
                          <option key={o.id} value={o.id}>{o.name}</option>
                        ))}
                      </select>
                    </label>
                    <label className={aircraftTypeId ? "massField" : "massField massFieldInvalid"}>
                      <span className="muted">Тип ВС</span>
                      <select
                        value={aircraftTypeId}
                        aria-invalid={!aircraftTypeId}
                        onChange={(e) => {
                          const next = e.target.value;
                          setAircraftTypeId(next);
                          setAircraftId((current) => {
                            const picked = (aircraftQ.data ?? []).find((item) => item.id === current);
                            return picked && next && picked.typeId !== next ? "" : current;
                          });
                          clearPlanOutput();
                        }}
                        required
                      >
                        <option value="">— выберите —</option>
                        {aircraftTypes.map((t) => (
                          <option key={t.id} value={t.id}>{t.name}{t.icaoType ? ` (${t.icaoType})` : ""}</option>
                        ))}
                      </select>
                    </label>
                    <label className={eventTypeId ? "massField" : "massField massFieldInvalid"}>
                      <span className="muted">Вид события</span>
                      <select value={eventTypeId} aria-invalid={!eventTypeId} onChange={(e) => setEventTypeId(e.target.value)} required>
                        <option value="">— выберите —</option>
                        {eventTypes.map((et) => (
                          <option key={et.id} value={et.id}>{et.name}</option>
                        ))}
                      </select>
                    </label>
                    <label className="massField">
                      <span className="muted">Ответственный цех</span>
                      <select
                        value={workshopId}
                        onChange={(e) => {
                          const next = e.target.value;
                          setWorkshopId(next);
                          setLineBase(lineBaseAfterWorkshopChange(next, workshops, lineBase));
                          clearPlanOutput();
                        }}
                      >
                        <option value="">— не задан —</option>
                        {workshops
                          .filter((w) => w.isActive !== false || w.id === workshopId)
                          .map((w) => (
                            <option key={w.id} value={w.id}>{w.code ? `${w.code} • ${w.name}` : w.name}</option>
                          ))}
                      </select>
                    </label>
                    <label className="massField">
                      <span className="muted">L/B</span>
                      <select
                        value={lineBase}
                        onChange={(e) => {
                          setLineBase(parseLineBase(e.target.value) ?? "");
                          clearPlanOutput();
                        }}
                      >
                        <option value="">— не задан —</option>
                        <option value="LINE">{LINE_BASE_LABEL.LINE}</option>
                        <option value="BASE">{LINE_BASE_LABEL.BASE}</option>
                      </select>
                    </label>
                    <label className="massField">
                      <span className="muted">Станция</span>
                      <input
                        type="text"
                        list="mass-station-options"
                        maxLength={32}
                        placeholder="SVO"
                        value={station}
                        onChange={(e) => {
                          setStation(e.target.value.toUpperCase());
                          clearPlanOutput();
                        }}
                      />
                      {station.trim() ? (
                        <span className="massFieldHint">
                          {stationOptions.includes(station.trim().toUpperCase())
                            ? "Расстановка только в ангары этой станции."
                            : `Среди активных ангаров нет станции ${station.trim().toUpperCase()}.`}
                        </span>
                      ) : null}
                    </label>
                    <label className="massField">
                      <span className="muted">Бортовой номер</span>
                      <select
                        value={aircraftId}
                        onChange={(e) => {
                          const next = e.target.value;
                          setAircraftId(next);
                          const picked = (aircraftQ.data ?? []).find((item) => item.id === next);
                          if (picked) {
                            setOperatorId(picked.operatorId);
                            setAircraftTypeId(picked.typeId);
                          }
                          clearPlanOutput();
                        }}
                      >
                        <option value="">VIRT — неизвестен</option>
                        {aircraftChoices.map((item) => (
                          <option key={item.id} value={item.id}>{item.tailNumber}</option>
                        ))}
                      </select>
                      {aircraftQ.isError ? <span className="massFieldHint">Справочник бортов недоступен. События создадутся с бортом VIRT.</span> : null}
                    </label>
                  </div>
                </div>

                <div className="massFieldGroup">
                  <div className="massFieldGroupTitle">
                    Объём и период
                    <BlockHelp label="Объём и период">
                      <p>Сколько событий создать и в каком окне их ставить.</p>
                      <ul>
                        <li>TAT — длительность одного события в часах. Количество — сколько таких событий в серии.</li>
                        <li>«Начало периода» — с какой даты искать старт. «Крайний старт» — событие должно начаться не позже этой даты. Окончание может быть позже.</li>
                        <li>Даты читаются как местное время (MSK).</li>
                        <li>В шаблоне названия знак % заменяется номером: «A-check %» становится «A-check 1», «A-check 2».</li>
                      </ul>
                    </BlockHelp>
                  </div>
                  <div className="massFormGrid massFormGridPeriod">
                    <label className="massField">
                      <span className="muted">TAT, ч</span>
                      <DraftNumberInput
                        min={1}
                        max={8760}
                        value={tatHours}
                        onChange={setTatHours}
                      />
                    </label>
                    <label className="massField">
                      <span className="muted">Количество</span>
                      <DraftNumberInput min={1} max={200} value={count} onChange={setCount} />
                    </label>
                    <label className="massField">
                      <span className="muted">Начало периода</span>
                      <input type="date" value={startFrom} onChange={(e) => setStartFrom(e.target.value)} />
                    </label>
                    <label className="massField">
                      <span className="muted">Крайний старт</span>
                      <input type="date" value={endTo} onChange={(e) => setEndTo(e.target.value)} />
                    </label>
                  </div>
                  <label className="massField massFieldWide">
                    <span className="muted">Шаблон названия (опционально, % = номер)</span>
                    <input
                      type="text"
                      placeholder="Например: A-check %"
                      value={titleTemplate}
                      onChange={(e) => setTitleTemplate(e.target.value)}
                    />
                  </label>
                </div>
              </>
            ) : (
              <div className="massBatchBox">
                <div className="massFieldGroupTitle">
                  Список строк
                  <BlockHelp label="Список строк">
                    <p>Каждая строка — отдельная серия со своими оператором, типом ВС, видом события, цехом, L/B, TAT, количеством и периодом.</p>
                    <ul>
                      <li>Строки можно набрать вручную или загрузить из Excel/CSV. «Скачать шаблон» даёт пример и лист «Инструкция».</li>
                      <li>В файле задаются operator, aircraftType, eventType, workshop, lineBase, station, tailNumber, tatHours, count, startFrom, endTo, scheduleMode, spacingHours, cadenceHours.</li>
                      <li>Пустой tailNumber оставляет борт VIRT. Заполненный ищется в справочнике бортов.</li>
                      <li>Пустая ячейка режима, паузы или шага берёт значение из «Расширенных настроек», одно на все такие строки. Заполненная ячейка важнее.</li>
                      <li>Если потом изменить режим, паузу или шаг в расширенных настройках, новое значение запишется во все строки.</li>
                      <li>Буксировки, бюджетный и фактический периоды задаются ниже для всей загрузки.</li>
                    </ul>
                  </BlockHelp>
                </div>
                <div className="massBatchToolbar">
                  <div className="massBatchToolbarActions">
                    <button
                      type="button"
                      className="btn btnGhost"
                      title="Скачать Excel-шаблон с колонками и примером строки"
                      onClick={() =>
                        downloadMassPlanBatchTemplate({
                          operator: operators.find((o) => o.id === operatorId)?.code || operators[0]?.code || operators[0]?.name,
                          aircraftType:
                            aircraftTypes.find((t) => t.id === aircraftTypeId)?.icaoType ||
                            aircraftTypes.find((t) => t.id === aircraftTypeId)?.name ||
                            aircraftTypes[0]?.icaoType ||
                            aircraftTypes[0]?.name,
                          eventType:
                            eventTypes.find((t) => t.id === eventTypeId)?.code ||
                            eventTypes.find((t) => t.id === eventTypeId)?.name ||
                            eventTypes[0]?.code ||
                            eventTypes[0]?.name,
                          startFrom,
                          endTo
                        })
                      }
                    >
                      Скачать шаблон
                    </button>
                    <input
                      type="file"
                      accept=".xlsx,.xls,.csv,text/csv"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void importBatchRows(file);
                      }}
                    />
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setBatchRows((rows) => [...rows, newBatchRow()]);
                        clearPlanOutput();
                      }}
                    >
                      + строка
                    </button>
                  </div>
                </div>
                {batchImportError ? <div className="error">{batchImportError}</div> : null}
                <MassBatchRows
                  rows={batchRows}
                  operators={operators}
                  aircraftTypes={aircraftTypes}
                  eventTypes={eventTypes}
                  workshops={workshops}
                  aircraft={aircraftList}
                  onUpdate={updateBatchRow}
                  onRemove={removeBatchRow}
                />
                {batchRows.length === 0 ? <div className="massEmptyHint">Добавьте хотя бы одну строку для планирования.</div> : null}
              </div>
            )}
          </section>

          <details className="massAdvanced massSection">
            <summary>
              <span className="massBlockTitle">
                Расширенные настройки
                <BlockHelp label="Расширенные настройки">
                  <p>Общие правила расстановки для всей серии.</p>
                  <ul>
                    <li>Здесь задаются расписание, поведение при занятом месте, буксировки, бюджетный и фактический периоды и приоритет ангаров.</li>
                    <li>В списке строк пустые ячейки режима, паузы и шага берут значения отсюда. Заполненная ячейка файла важнее.</li>
                    <li>Изменение режима, паузы или шага записывает новое значение во все строки.</li>
                  </ul>
                </BlockHelp>
              </span>
            </summary>
            <div className="massAdvancedBody">
              {inputMode === "batch" && scheduleMixed ? (
                <p className="massAdvancedNote">В строках сейчас разные режим, пауза или шаг.</p>
              ) : null}

              <div className="massFieldGroup">
                <div className="massFieldGroupTitle">
                  Расписание
                  <BlockHelp label="Расписание">
                    <p>Как события встают друг за другом и что делать, если место занято.</p>
                    <ul>
                      <li>«Компактно» ставит событие в первый свободный слот с начала периода. Пауза и шаг на этот старт не влияют.</li>
                      <li>«Последовательно» начинает следующее событие после окончания предыдущего плюс пауза. Цепочка общая для строк с этим режимом. Ноль стыкует события без зазора.</li>
                      <li>«Фиксированный шаг» стремится стартовать первое событие в дату начала, каждое следующее — через заданные часы. Занятое место сдвигает старт на ближайшее свободное время, не позже крайнего старта.</li>
                      <li>«Равномерно по периоду» раскладывает плановые старты между началом периода и крайним стартом. События с одним окном дат делят это окно вместе, в том числе строки списка с количеством 1. Если целевое время занято, сначала ищется свободное место позже, затем раньше. Пока переключатель включён, режим, пауза и шаг на плановый старт не влияют.</li>
                      <li>«Искать ближайшее свободное место» берёт первый подходящий слот.</li>
                      <li>«Искать по приоритету ангаров» сначала смотрит список в блоке ниже.</li>
                      <li>«Создавать черновик, если целевой слот занят» оставляет событие без места. Место потом ставится на «Плане».</li>
                      <li>В списке строк способ расчёта: только OR-Tools, только эвристика или оба вместе.</li>
                    </ul>
                  </BlockHelp>
                </div>
                <div className="massAdvancedGrid">
                  <label className="massField">
                    <span className="muted">Режим</span>
                    <select
                      value={scheduleMode}
                      onChange={(e) => {
                        const next = e.target.value as "compact" | "sequential" | "fixedCadence";
                        setScheduleMode(next);
                        applyAdvancedScheduleToRows({ scheduleMode: next });
                        clearPlanOutput();
                      }}
                    >
                      <option value="compact">Компактно: первый свободный слот</option>
                      <option value="sequential">Последовательно: событие за событием</option>
                      <option value="fixedCadence">Фиксированный шаг от начала периода</option>
                    </select>
                  </label>

                  <label className="massField">
                    <span className="muted">Пауза между событиями, ч</span>
                    <DraftNumberInput
                      min={0}
                      max={8760}
                      value={spacingHours}
                      onChange={(next) => {
                        setSpacingHours(next);
                        applyAdvancedScheduleToRows({ spacingHours: next });
                        clearPlanOutput();
                      }}
                    />
                    {spacingHours > 0 && scheduleMode === "compact" ? (
                      <span className="massFieldHint">В режиме «Компактно» пауза не используется — выберите «Последовательно».</span>
                    ) : null}
                  </label>

                  {scheduleMode === "fixedCadence" ? (
                    <label className="massField">
                      <span className="muted">Фиксированный шаг, ч</span>
                      <DraftNumberInput
                        min={1}
                        max={8760}
                        value={cadenceHours}
                        onChange={(next) => {
                          setCadenceHours(next);
                          applyAdvancedScheduleToRows({ cadenceHours: next });
                          clearPlanOutput();
                        }}
                      />
                    </label>
                  ) : null}

                  <label className="massField">
                    <span className="muted">Профиль оптимизации</span>
                    <select
                      value={optimizationProfileId}
                      onChange={(e) => {
                        setOptimizationProfileId(e.target.value);
                        clearPlanOutput();
                      }}
                    >
                      {(profilesQ.data ?? []).map((profile) => (
                        <option key={profile.id} value={profile.id}>
                          {profile.name}
                        </option>
                      ))}
                    </select>
                    {selectedProfile?.description ? <span className="massFieldHint">{selectedProfile.description}</span> : null}
                  </label>

                  <label className="massField">
                    <span className="muted">При конфликте</span>
                    <select
                      value={placementMode}
                      onChange={(e) => {
                        setPlacementMode(e.target.value as "auto" | "preferredHangars" | "draftOnConflict");
                        clearPlanOutput();
                      }}
                    >
                      <option value="auto">Искать ближайшее свободное место</option>
                      <option value="preferredHangars">Искать по приоритету ангаров</option>
                      <option value="draftOnConflict">Создавать черновик, если целевой слот занят</option>
                    </select>
                  </label>

                  {inputMode === "batch" ? (
                    <label className="massField">
                      <span className="muted">Solver</span>
                      <select
                        value={batchSolverMode}
                        onChange={(e) => {
                          setBatchSolverMode(e.target.value as BatchSolverMode);
                          clearPlanOutput();
                        }}
                      >
                        <option value="ortools">Только OR-Tools</option>
                        <option value="hybrid">OR-Tools + эвристика</option>
                        <option value="heuristic">Только эвристика</option>
                      </select>
                    </label>
                  ) : null}
                </div>
                <SwitchToggle
                  checked={spreadEvenly}
                  onChange={(next) => {
                    setSpreadEvenly(next);
                    clearPlanOutput();
                  }}
                  label="Равномерно по периоду"
                  hint="Старты раскладываются от начала периода до крайнего старта, без пика в первые дни."
                />
                {spreadEvenly ? (
                  <p className="massAdvancedNote">Пока включена равномерность, режим, пауза и шаг на плановый старт не влияют.</p>
                ) : null}
              </div>

              <div className="massFieldGroup">
                <div className="massFieldGroupTitle">
                  Буксировки
                  <BlockHelp label="Буксировки">
                    <p>Минуты буксировки до и после каждого события серии.</p>
                    <ul>
                      <li>Значения появляются в предпросмотре после пересчёта.</li>
                      <li>«Учитывать как занятость места» включает эти минуты в занятость слота.</li>
                    </ul>
                  </BlockHelp>
                </div>
                <div className="massAdvancedGrid">
                  <label className="massField">
                    <span className="muted">До события, мин</span>
                    <DraftNumberInput
                      min={0}
                      max={1440}
                      value={towBeforeMinutes}
                      onChange={(next) => {
                        setTowBeforeMinutes(next);
                        clearPlanOutput();
                      }}
                    />
                  </label>
                  <label className="massField">
                    <span className="muted">После события, мин</span>
                    <DraftNumberInput
                      min={0}
                      max={1440}
                      value={towAfterMinutes}
                      onChange={(next) => {
                        setTowAfterMinutes(next);
                        clearPlanOutput();
                      }}
                    />
                  </label>
                  <SwitchToggle
                    compact
                    checked={towBlocksStand}
                    onChange={(v) => {
                      setTowBlocksStand(v);
                      clearPlanOutput();
                    }}
                    label="Учитывать как занятость места"
                  />
                </div>
              </div>

              <div className="massFieldGroup">
                <div className="massFieldGroupTitle">
                  Бюджетный и фактический периоды
                  <BlockHelp label="Бюджетный и фактический периоды">
                    <p>Необязательные даты. Они одинаковы для всех событий этой серии.</p>
                    <ul>
                      <li>Галочка «Заполнить бюджетный период» копирует оперативный слот каждого события в бюджет. Такое событие считается плановым.</li>
                      <li>Без галочки бюджетный период — общие плановые даты для всей серии. Фактический — когда работы шли по факту.</li>
                      <li>У периода нужны обе границы, окончание позже начала.</li>
                      <li>Пустые поля период не задают.</li>
                    </ul>
                  </BlockHelp>
                </div>
                <SwitchToggle
                  checked={fillBudgetFromSlot}
                  onChange={(next) => {
                    setFillBudgetFromSlot(next);
                    clearPlanOutput();
                  }}
                  label="Заполнить бюджетный период"
                  hint="Даты бюджета совпадут со слотом каждого события, событие станет плановым."
                />
                <div className="massAdvancedGrid">
                  <label className="massField">
                    <span className="muted">Бюджетное начало</span>
                    <input
                      type="datetime-local"
                      disabled={fillBudgetFromSlot}
                      value={budgetStartAtLocal}
                      onChange={(e) => {
                        setBudgetStartAtLocal(e.target.value);
                        clearPlanOutput();
                      }}
                    />
                  </label>
                  <label className="massField">
                    <span className="muted">Бюджетное окончание</span>
                    <input
                      type="datetime-local"
                      disabled={fillBudgetFromSlot}
                      value={budgetEndAtLocal}
                      onChange={(e) => {
                        setBudgetEndAtLocal(e.target.value);
                        clearPlanOutput();
                      }}
                    />
                  </label>
                  <label className="massField">
                    <span className="muted">Фактическое начало</span>
                    <input
                      type="datetime-local"
                      value={actualStartAtLocal}
                      onChange={(e) => {
                        setActualStartAtLocal(e.target.value);
                        clearPlanOutput();
                      }}
                    />
                  </label>
                  <label className="massField">
                    <span className="muted">Фактическое окончание</span>
                    <input
                      type="datetime-local"
                      value={actualEndAtLocal}
                      onChange={(e) => {
                        setActualEndAtLocal(e.target.value);
                        clearPlanOutput();
                      }}
                    />
                  </label>
                </div>
              </div>

              <div className="massFieldGroup">
                <div className="massFieldGroupTitle">
                  Приоритет ангаров
                  <BlockHelp label="Приоритет ангаров">
                    <p>В каком порядке искать ангар.</p>
                    <ul>
                      <li>Пустой список — поиск по всем активным ангарам.</li>
                      <li>Порядок в списке задаёт приоритет: сначала ангар выше.</li>
                      <li>«Только выбранные ангары» ищет места только в этом списке.</li>
                      <li>Без этого переключателя, если в списке места нет, событие можно поставить в другой активный ангар той же станции.</li>
                      <li>Неактивные ангары и виртуальные площадки в список не попадают. Приоритеты размещения из справочника влияют на оценку в предпросмотре.</li>
                    </ul>
                  </BlockHelp>
                </div>
                <SwitchToggle
                  compact
                  checked={strictHangars}
                  onChange={(next) => {
                    setStrictHangars(next);
                    clearPlanOutput();
                  }}
                  label="Только выбранные ангары"
                />
                <div className="massHangarPriority">
                  {hangarPriority.map((id, index) => (
                    <span key={id} className="massHangarChip">
                      <span className="massHangarOrder">{index + 1}</span>
                      <span>{hangarById.get(id)?.name ?? id}</span>
                      <button type="button" onClick={() => moveHangar(index, -1)} disabled={index === 0} title="Выше">↑</button>
                      <button type="button" onClick={() => moveHangar(index, 1)} disabled={index === hangarPriority.length - 1} title="Ниже">↓</button>
                      <button
                        type="button"
                        onClick={() => {
                          setHangarPriority((p) => p.filter((x) => x !== id));
                          clearPlanOutput();
                        }}
                        title="Убрать"
                      >
                        ✕
                      </button>
                    </span>
                  ))}
                  {availableHangarIds.length > 0 && (
                    <select
                      className="massHangarSelect"
                      value=""
                      onChange={(e) => {
                        const v = e.target.value;
                        if (!v) return;
                        setHangarPriority((p) => [...p, v]);
                        clearPlanOutput();
                      }}
                    >
                      <option value="">+ ангар</option>
                      {availableHangarIds.map((id) => (
                        <option key={id} value={id}>{hangarById.get(id)?.name ?? id}</option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            </div>
          </details>

          <div className="massActions massActionsSticky">
            {formBlockMessage ? (
              <div className="massFormAlert" role="alert">
                {formBlockMessage}
              </div>
            ) : null}
            <div className="massActionsMeta muted small">
              {plannedEventsCount} событий
              {inputMode === "batch" ? ` · ${batchRows.length} строк` : null}
              {" · "}
              {scheduleLabel(scheduleMode)}
              {spreadEvenly ? " · равномерно" : null}
              {hangarPriority.length > 0
                ? strictHangars
                  ? " · только выбранные ангары"
                  : " · приоритет ангаров"
                : null}
            </div>
            <button
              type="submit"
              className="btn btnPrimary"
              disabled={previewM.isPending || formBlockMessage != null}
              title={formBlockMessage ?? undefined}
            >
              {previewM.isPending ? "Загрузка…" : "Предпросмотр"}
            </button>
            {(previewM.error || applyM.error) && (
              <span className="error">{String((previewM.error as Error)?.message ?? (applyM.error as Error)?.message)}</span>
            )}
          </div>
          {isCalculating && (
            <div className="massCalculationPanel" role="status" aria-live="polite">
              <div className="massCalculationIcon" aria-hidden="true" />
              <div className="massCalculationText">
                <strong>{calculationTitle}</strong>
                <span>{calculationText}</span>
              </div>
              <div className="massCalculationMeta">
                <span>{plannedEventsCount} событий</span>
                {inputMode === "batch" ? <span>{batchRows.length} строк</span> : null}
              </div>
              <div className="massProgressTrack" aria-hidden="true">
                <div className="massProgressBar" />
              </div>
            </div>
          )}
        </form>
      </div>

      {preview?.ok && preview.dryRun && (
        <section className="massCard">
          <div className="massResultHeader">
            <div>
              <h2>
                Предпросмотр
                <BlockHelp label="Предпросмотр">
                  <p>Расчёт размещения до записи в план. События ещё не созданы.</p>
                  <ul>
                    <li>«Размещено» — нашлось место. «Черновики» — место не нашлось.</li>
                    <li>«Перенести в план» создаёт события. В песочнице кнопка называется «Создать в песочнице».</li>
                    <li>Черновик без места потом ставится вручную на «Плане».</li>
                  </ul>
                </BlockHelp>
              </h2>
            </div>
            <div className="massSummaryChips">
              <span><b>{preview.summary.placed}</b> размещено</span>
              <span><b>{preview.summary.unplaced}</b> черновиков</span>
              {(preview.summary.adjusted ?? 0) > 0 ? <span><b>{preview.summary.adjusted}</b> корректировок</span> : null}
              {preview.optimizationProfile ? <span>{preview.optimizationProfile.name}</span> : null}
              <span><b>{(preview.summary.createdTowsBefore ?? 0) + (preview.summary.createdTowsAfter ?? 0)}</b> буксировок</span>
              <span><b>{solverLabel(preview.summary.solver)}</b> solver</span>
              {preview.solverDiagnostics?.solverStatus ? <span><b>{preview.solverDiagnostics.solverStatus}</b> статус</span> : null}
            </div>
          </div>
          {preview.summary.solverFallbackReason ? (
            <div className="massSolverNotice">
              {solverFallbackText(preview.summary.solver, preview.summary.solverFallbackReason)}
            </div>
          ) : null}
          {preview.solverDiagnostics?.alternativeScenarios?.length ? (
            <div className="massDraftBox">
              <div className="massBlockTitle">
                Альтернативные варианты решения
                <BlockHelp label="Альтернативные варианты решения">
                  <p>Другие схемы расстановки, если снять часть ограничений.</p>
                  <ul>
                    <li>Сценарий показывает ангар, схему, сколько мест добавится и какие переносы нужны.</li>
                    <li>Сам по себе сценарий план не меняет: выбор остаётся за пользователем.</li>
                  </ul>
                </BlockHelp>
              </div>
              <div className="massTableWrap">
                <table className="massTable">
                  <thead>
                    <tr>
                      <th>Ангар</th>
                      <th>Целевая схема</th>
                      <th>Доп. размещений</th>
                      <th>Переносов</th>
                      <th>Score</th>
                      <th>Объяснение</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.solverDiagnostics.alternativeScenarios.map((row) => (
                      <tr key={row.scenarioId}>
                        <td>{row.hangarName}</td>
                        <td>{row.targetLayoutName}</td>
                        <td>{row.additionalPlacements}</td>
                        <td>{row.requiredMoves}</td>
                        <td>{row.score}</td>
                        <td>{row.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
          {preview.adjustments && preview.adjustments.length > 0 ? (
            <div className="massDraftBox">
              <div className="massBlockTitle">
                Корректировка уже стоящих событий
                <BlockHelp label="Корректировка уже стоящих событий">
                  <p>Чтобы поставить новые события, профиль может сдвинуть уже расставленные.</p>
                  <ul>
                    <li>На согласовании штраф меньше, у согласованных больше.</li>
                    <li>Смена схемы дешевле смены ангара. Перенос с тем же TAT — самый дорогой и ограничен окном профиля.</li>
                    <li>В работе, завершённые и статусы выше «Согласовано» не двигаются.</li>
                  </ul>
                </BlockHelp>
              </div>
              <div className="massTableWrap">
                <table className="massTable">
                  <thead>
                    <tr>
                      <th>Борт</th>
                      <th>Событие</th>
                      <th>Допуск</th>
                      <th>Изменение</th>
                      <th>Было</th>
                      <th>Стало</th>
                      <th>Штраф</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.adjustments.map((row, index) => (
                      <tr key={`${row.eventId}-${index}`}>
                        <td>{row.label}</td>
                        <td>{row.title}</td>
                        <td>{row.flexLabel}</td>
                        <td>{row.shiftHours > 0 ? `${row.kindLabel}, ${row.shiftHours} ч` : row.kindLabel}</td>
                        <td>
                          {row.fromPlace}
                          <div className="muted">{dayjs(row.fromStartAt).format("DD.MM.YYYY HH:mm")} — {dayjs(row.fromEndAt).format("DD.MM.YYYY HH:mm")}</div>
                        </td>
                        <td>
                          {row.toPlace}
                          <div className="muted">{dayjs(row.toStartAt).format("DD.MM.YYYY HH:mm")} — {dayjs(row.toEndAt).format("DD.MM.YYYY HH:mm")}</div>
                        </td>
                        <td>{row.penalty}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
          {preview.placements.length > 0 && (
            <div className="massTableWrap">
              <table className="massTable">
                <thead>
                  <tr>
                    <th>Борт</th>
                    <th>Название</th>
                    <th>Начало</th>
                    <th>Окончание</th>
                    <th>Бюджетный период</th>
                    <th>Фактический период</th>
                    <th>Ангар</th>
                    <th>Режим</th>
                    <th>Score</th>
                    <th>Почему</th>
                    <th>Буксировка до</th>
                    <th>Буксировка после</th>
                    <th>Предупреждения</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.placements.map((p) => (
                    <tr key={p.index}>
                      <td>{p.label}</td>
                      <td>{p.title}</td>
                      <td>{dayjs(p.startAt).format("DD.MM.YYYY HH:mm")}</td>
                      <td>{dayjs(p.endAt).format("DD.MM.YYYY HH:mm")}</td>
                      <td>{formatPeriod(p.budgetStartAt, p.budgetEndAt)}</td>
                      <td>{formatPeriod(p.actualStartAt, p.actualEndAt)}</td>
                      <td>{hangarById.get(p.hangarId)?.name ?? p.hangarId}</td>
                      <td><span className="massModeBadge">{scheduleLabel(p.scheduledBy)}</span></td>
                      <td>{p.score ? `${p.score} (${p.scoreDetails?.join("; ") || "приоритет"})` : <span className="muted">—</span>}</td>
                      <td>{decisionByIndex.get(p.index)?.decisionReason ?? <span className="muted">—</span>}</td>
                      <td>{formatRange(p.towBeforeStartAt, p.towBeforeEndAt)}</td>
                      <td>{formatRange(p.towAfterStartAt, p.towAfterEndAt)}</td>
                      <td>
                        {p.warnings.length > 0 ? p.warnings.join("; ") : <span className="muted">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {preview.unplaced.length > 0 && (
            <div className="massDraftBox">
              <div className="massBlockTitle">
                Черновики без места
                <BlockHelp label="Черновики без места">
                  <p>События, для которых свободный слот не нашёлся.</p>
                  <ul>
                    <li>В план они попадут без ангара и места.</li>
                    <li>Место назначается вручную на «Плане».</li>
                  </ul>
                </BlockHelp>
              </div>
              <div className="massTableWrap">
                <table className="massTable">
                  <thead>
                    <tr>
                      <th>Борт</th>
                      <th>Название</th>
                      <th>Плановое начало</th>
                      <th>Лучший score</th>
                      <th>Лучший свободный score</th>
                      <th>Ангар / место</th>
                      <th>Причина</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.unplaced.map((u) => (
                      <tr key={`unplaced-${u.index}`}>
                        <td>{u.label}</td>
                        <td>{u.title}</td>
                        <td>{u.intendedStartAt ? dayjs(u.intendedStartAt).format("DD.MM.YYYY HH:mm") : "—"}</td>
                        <td>{u.bestCandidateScore ?? <span className="muted">—</span>}</td>
                        <td>{u.bestFreeCandidateScore ?? <span className="muted">—</span>}</td>
                        <td><span className="muted">Без ангара</span></td>
                        <td>{u.warnings?.length ? u.warnings.join("; ") : <span className="muted">Не найдено свободное место</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <div className="massActions">
            {preview.solverDiagnostics ? (
              <button type="button" className="btn" onClick={() => exportSolverDiagnosticsXlsx(preview.solverDiagnostics!)}>
                Диагностика solver (XLSX)
              </button>
            ) : null}
            <button
              type="button"
              className="btn btnPrimary"
              disabled={applyM.isPending || formBlockMessage != null}
              title={formBlockMessage ?? undefined}
              onClick={handleApply}
            >
              {applyM.isPending ? "Создание…" : activeSandbox ? "Создать в песочнице" : "Перенести в план"}
            </button>
          </div>
          {applyM.isPending && (
            <div className="massCalculationPanel" role="status" aria-live="polite">
              <div className="massCalculationIcon" aria-hidden="true" />
              <div className="massCalculationText">
                <strong>{calculationTitle}</strong>
                <span>{calculationText}</span>
              </div>
              <div className="massCalculationMeta">
                <span>{plannedEventsCount} событий</span>
              </div>
              <div className="massProgressTrack" aria-hidden="true">
                <div className="massProgressBar" />
              </div>
            </div>
          )}
        </section>
      )}

      {result?.ok && !result.dryRun && result.events && result.events.length > 0 && (
        <section className="massCard">
          <div className="massResultHeader">
            <div>
              <h2>
                Результат создания
                <BlockHelp label="Результат создания">
                  <p>События записаны в текущий контур.</p>
                  <ul>
                    <li>«В плане» — с местом. «Черновики» — без места.</li>
                    <li>Черновик дорабатывается на «Плане».</li>
                  </ul>
                </BlockHelp>
              </h2>
            </div>
            <div className="massSummaryChips">
              <span><b>{result.placed}</b> в плане</span>
              <span><b>{result.unplaced}</b> черновиков</span>
              {(result.adjusted ?? 0) > 0 ? <span><b>{result.adjusted}</b> корректировок</span> : null}
              <span><b>{(result.createdTowsBefore ?? 0) + (result.createdTowsAfter ?? 0)}</b> буксировок</span>
              <span><b>{solverLabel(result.solver)}</b> solver</span>
            </div>
          </div>
          {result.solverFallbackReason ? (
            <div className="massSolverNotice">
              {solverFallbackText(result.solver, result.solverFallbackReason)}
            </div>
          ) : null}
          {result.adjustments && result.adjustments.length > 0 ? (
            <div className="massDraftBox">
              <div className="massBlockTitle">Скорректированы уже стоящие события</div>
              <div className="massTableWrap">
                <table className="massTable">
                  <thead>
                    <tr>
                      <th>Борт</th>
                      <th>Событие</th>
                      <th>Изменение</th>
                      <th>Стало</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.adjustments.map((row, index) => (
                      <tr key={`${row.eventId}-${index}`}>
                        <td>{row.label}</td>
                        <td>{row.title}</td>
                        <td>{row.shiftHours > 0 ? `${row.kindLabel}, ${row.shiftHours} ч` : row.kindLabel}</td>
                        <td>
                          {row.toPlace}
                          <div className="muted">{dayjs(row.toStartAt).format("DD.MM.YYYY HH:mm")} — {dayjs(row.toEndAt).format("DD.MM.YYYY HH:mm")}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
          <div className="massTableWrap">
            <table className="massTable">
              <thead>
                <tr>
                  <th>Борт</th>
                  <th>Название</th>
                  <th>Начало</th>
                  <th>Окончание</th>
                  <th>Бюджетный период</th>
                  <th>Фактический период</th>
                  <th>Ангар / статус</th>
                  <th>Буксировки</th>
                </tr>
              </thead>
              <tbody>
                {result.events.map((ev) => (
                  <tr key={ev.eventId}>
                    <td>{ev.label}</td>
                    <td>{ev.title}</td>
                    <td>{dayjs(ev.startAt).format("DD.MM.YYYY HH:mm")}</td>
                    <td>{dayjs(ev.endAt).format("DD.MM.YYYY HH:mm")}</td>
                    <td>{formatPeriod(ev.budgetStartAt, ev.budgetEndAt)}</td>
                    <td>{formatPeriod(ev.actualStartAt, ev.actualEndAt)}</td>
                    <td>
                      {ev.hangarId ? (hangarById.get(ev.hangarId)?.name ?? ev.hangarId) : <span className="muted">Черновик (без места)</span>}
                    </td>
                    <td>
                      <div>{formatRange(ev.towBeforeStartAt, ev.towBeforeEndAt)}</div>
                      <div>{formatRange(ev.towAfterStartAt, ev.towAfterEndAt)}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
