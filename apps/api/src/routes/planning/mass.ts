import type { FastifyPluginAsync } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Prisma, type PrismaClient } from "@prisma/client";
import { EventAuditAction, PlanningLevel } from "@prisma/client";

import { zDateTime, zUuid } from "../../lib/zod.js";
import { assertPermission } from "../../lib/rbac.js";
import { UserMsg } from "../../lib/userErrors.js";
import { EventStatus } from "../../lib/eventStatusCatalog.js";
import { VIRTUAL_AIRCRAFT_LABEL, virtualAircraftDisplayLabel } from "../../lib/virtualAircraft.js";
import { noteBulk } from "../../lib/liveBus.js";
import { canWriteInContext, sandboxFilter, sandboxIdFor } from "../../plugins/sandbox.js";
import { parseLineBase, resolveEventLineBase, type LineBase } from "../../lib/lineBase.js";
import { hangarLockKey, lockOccupancy, standLockKey } from "../../lib/occupancyLock.js";
import { resolveStandLocation } from "../../lib/standLocation.js";
import {
  MASS_OUTSIDE_PREFERRED_HANGAR_WARNING,
  hangarIdsForStation,
  massStationHangarMissMessage,
  pickScopedPlacement,
  resolveMassHangarSearch
} from "../../lib/massHangarScope.js";
import {
  adjustmentFlexLabel,
  adjustmentKindLabel,
  listMassOptimizationProfiles,
  loadMassOptimization,
  relocateExistingEvents,
  type AdjustJob,
  type AdjustReservation,
  type ExistingAdjustment,
  type FixedOccupancy
} from "../../lib/massOptimization.js";

function assertCanWrite(req: any) {
  if (!canWriteInContext(req)) {
    const err: any = new Error("SANDBOX_READ_ONLY");
    err.statusCode = 403;
    throw err;
  }
}

function assertCanWriteEvent(req: any) {
  if (req.sandbox) {
    assertCanWrite(req);
    return;
  }
  assertPermission(req, "events:write");
}

function getActor(req: any) {
  const auth = req.auth as { email?: string } | undefined;
  if (auth?.email) return String(auth.email).slice(0, 80);
  const h = req.headers ?? {};
  return String(h["x-actor"] ?? h["x-user"] ?? "browser").slice(0, 80);
}

const zOptionalWorkshopId = zUuid.nullable().optional();
const zOptionalLineBase = z.enum(["LINE", "BASE"]).nullable().optional();
const zOptionalAircraftId = zUuid.nullable().optional();
const zOptionalStation = z
  .union([z.string().trim().max(32), z.null()])
  .optional()
  .transform((value) => {
    if (value == null || !String(value).trim()) return null;
    return String(value).trim().toUpperCase();
  });

type MassAircraftRow = { id: string; tailNumber: string; operatorId: string; typeId: string; isActive: boolean };

async function resolveMassAircraftMany(
  prisma: PrismaClient,
  badRequest: (message: string) => Error,
  items: Array<{ aircraftId?: string | null; operatorId: string; aircraftTypeId: string }>
): Promise<Array<MassAircraftRow | null>> {
  const ids = [...new Set(items.map((item) => item.aircraftId).filter((id): id is string => Boolean(id)))];
  const rows = ids.length
    ? await prisma.aircraft.findMany({
        where: { id: { in: ids } },
        select: { id: true, tailNumber: true, operatorId: true, typeId: true, isActive: true }
      })
    : [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  return items.map((item) => {
    if (!item.aircraftId) return null;
    const row = byId.get(item.aircraftId);
    if (!row) throw badRequest("Борт не найден в справочнике");
    if (!row.isActive) throw badRequest(`Борт ${row.tailNumber} неактивен`);
    if (row.operatorId !== item.operatorId) throw badRequest(`Борт ${row.tailNumber} принадлежит другому оператору`);
    if (row.typeId !== item.aircraftTypeId) throw badRequest(`Борт ${row.tailNumber} другого типа ВС`);
    return row;
  });
}

function massBudgetWindow(params: {
  fillBudgetFromSlot: boolean;
  startAt: Date;
  endAt: Date;
  budgetStartAt?: Date | null;
  budgetEndAt?: Date | null;
}) {
  if (params.fillBudgetFromSlot) {
    return { budgetStartAt: params.startAt, budgetEndAt: params.endAt, planningKind: "PLANNED" as const };
  }
  const budgetStartAt = params.budgetStartAt ?? null;
  const budgetEndAt = params.budgetEndAt ?? null;
  return {
    budgetStartAt,
    budgetEndAt,
    planningKind: (budgetStartAt && budgetEndAt ? "PLANNED" : "UNPLANNED") as "PLANNED" | "UNPLANNED"
  };
}

function massAircraftWrite(aircraft: { id: string } | null, virtualAircraft: Prisma.InputJsonValue) {
  if (aircraft) return { aircraftId: aircraft.id };
  return { virtualAircraft };
}

function massStationExtension(stationCode: string | null, sandboxId: string | null) {
  if (!stationCode) return {};
  return { primaryExtension: { create: { stationCode, sandboxId } } };
}

async function resolveMassWorkshopFields(
  prisma: any,
  app: { httpErrors: { badRequest: (msg: string) => Error } },
  input: { workshopId?: string | null; lineBase?: LineBase | null }
): Promise<{ workshopId: string | null; lineBase: LineBase | null }> {
  const workshopId = input.workshopId ?? null;
  if (!workshopId) {
    return {
      workshopId: null,
      lineBase: resolveEventLineBase({
        requestedProvided: input.lineBase !== undefined,
        requested: input.lineBase ?? null,
        workshopDefault: null
      })
    };
  }
  const workshop = await prisma.workshop.findUnique({
    where: { id: workshopId },
    select: { id: true, name: true, isActive: true, defaultLineBase: true }
  });
  if (!workshop) throw app.httpErrors.badRequest(`Не найден цех: ${workshopId}`);
  if (!workshop.isActive) throw app.httpErrors.badRequest(`Цех «${workshop.name}» неактивен`);
  return {
    workshopId: workshop.id,
    lineBase: resolveEventLineBase({
      requestedProvided: input.lineBase !== undefined,
      requested: input.lineBase ?? null,
      workshopDefault: parseLineBase(workshop.defaultLineBase)
    })
  };
}

async function resolveMassWorkshopFieldsMany(
  prisma: any,
  app: { httpErrors: { badRequest: (msg: string) => Error } },
  items: Array<{ workshopId?: string | null; lineBase?: LineBase | null }>
): Promise<Array<{ workshopId: string | null; lineBase: LineBase | null }>> {
  const ids = Array.from(new Set(items.map((item) => item.workshopId).filter((id): id is string => Boolean(id))));
  const workshops =
    ids.length > 0
      ? await prisma.workshop.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true, isActive: true, defaultLineBase: true }
        })
      : [];
  const byId = new Map(workshops.map((w: { id: string }) => [w.id, w]));
  for (const id of ids) {
    const workshop = byId.get(id) as
      | { id: string; name: string; isActive: boolean; defaultLineBase: string | null }
      | undefined;
    if (!workshop) throw app.httpErrors.badRequest(`Не найден цех: ${id}`);
    if (!workshop.isActive) throw app.httpErrors.badRequest(`Цех «${workshop.name}» неактивен`);
  }
  return items.map((item) => {
    const workshop = item.workshopId
      ? (byId.get(item.workshopId) as
          | { id: string; name: string; isActive: boolean; defaultLineBase: string | null }
          | undefined)
      : undefined;
    return {
      workshopId: workshop?.id ?? null,
      lineBase: resolveEventLineBase({
        requestedProvided: item.lineBase !== undefined,
        requested: item.lineBase ?? null,
        workshopDefault: parseLineBase(workshop?.defaultLineBase)
      })
    };
  });
}

type StandEntry = { hangarId: string; layoutId: string; standId: string; priorityScore?: number; priorityRuleIds?: string[]; scoreDetails?: string[] };
type ScheduleMode = "compact" | "sequential" | "fixedCadence";
type PlacementMode = "auto" | "preferredHangars" | "draftOnConflict";
type BatchSolverMode = "ortools" | "hybrid" | "heuristic";
type BatchPlacementPreview = PlacementPreview & { rowIndex: number; itemIndex: number; operatorId: string; aircraftTypeId: string; eventTypeId: string };
type BatchUnplacedPreview = UnplacedPreview & { rowIndex: number; itemIndex: number; operatorId: string; aircraftTypeId: string; eventTypeId: string };
type BatchPlanningJob = {
  flatIndex: number;
  rowIndex: number;
  itemIndex: number;
  operatorId: string;
  aircraftTypeId: string;
  eventTypeId: string;
  title: string;
  label: string;
  startFromMs: number;
  endToMs: number;
  tatMs: number;
  spacingMs: number;
  cadenceMs: number | null;
  scheduleMode: ScheduleMode;
  nominalStartAt: number;
  bodyType: unknown;
  compatibleEntries: StandEntry[];
  placementBlockReason: string | null;
  candidateCount: number;
  maxPriorityScore: number;
  windowSlackMs: number;
};
function batchJobIntendedStartMs(job: BatchPlanningJob, nextSequentialStart?: number | null): number {
  if (job.scheduleMode === "fixedCadence") return job.nominalStartAt;
  if (job.scheduleMode === "compact") return job.startFromMs;
  return Math.max(job.startFromMs, job.nominalStartAt, nextSequentialStart ?? job.startFromMs);
}

function batchJobDraftStartMs(job: BatchPlanningJob, preferredStartMs = batchJobIntendedStartMs(job)): number {
  return draftStartWithinWindow({
    preferredStartMs,
    startFromMs: job.startFromMs,
    endToMs: job.endToMs,
    tatMs: job.tatMs,
    spacingMs: job.spacingMs,
    cadenceMs: job.cadenceMs,
    scheduleMode: job.scheduleMode,
    itemIndex: job.itemIndex
  });
}

function draftStartWithinWindow(params: {
  preferredStartMs: number;
  startFromMs: number;
  endToMs: number;
  tatMs: number;
  spacingMs: number;
  cadenceMs: number | null;
  scheduleMode: ScheduleMode;
  itemIndex: number;
}): number {
  const { preferredStartMs, startFromMs, endToMs, tatMs, spacingMs, cadenceMs, scheduleMode, itemIndex } = params;
  if (!Number.isFinite(startFromMs) || !Number.isFinite(endToMs) || endToMs <= startFromMs) return preferredStartMs;

  const latestStartMs = tatMs < endToMs - startFromMs ? Math.max(startFromMs, endToMs - tatMs) : startFromMs;
  const preferredInsideWindow = Number.isFinite(preferredStartMs) && preferredStartMs >= startFromMs && preferredStartMs <= latestStartMs;
  if (scheduleMode !== "compact" && preferredInsideWindow) return preferredStartMs;

  const stepMs = Math.max(1, scheduleMode === "fixedCadence" ? (cadenceMs ?? tatMs + spacingMs) : tatMs + spacingMs);
  const slotCount = Math.max(1, Math.floor((latestStartMs - startFromMs) / stepMs) + 1);
  return startFromMs + (itemIndex % slotCount) * stepMs;
}

type StandBusyContext = {
  busyByStand: Map<string, Array<{ start: number; end: number }>>;
  layoutLocksByHangar: Map<string, Array<{ layoutId: string; start: number; end: number }>>;
  blockBefore: number;
  blockAfter: number;
};

function standBusyIntervals(entry: StandEntry, ctx: StandBusyContext): Array<{ start: number; end: number }> {
  const standBusy = ctx.busyByStand.get(entry.standId) ?? [];
  const incompatibleLayoutLocks = (ctx.layoutLocksByHangar.get(entry.hangarId) ?? []).filter((lock) => lock.layoutId !== entry.layoutId);
  return [...standBusy, ...incompatibleLayoutLocks].sort((a, b) => a.start - b.start);
}

function analyzeStandFeasibility(job: BatchPlanningJob, entry: StandEntry, ctx: StandBusyContext) {
  const busy = standBusyIntervals(entry, ctx);
  const firstFreeAt = findFirstEventStart(busy, job.startFromMs, job.tatMs, job.endToMs, ctx.blockBefore, ctx.blockAfter);
  const slotInWindow = firstFreeAt != null && firstFreeAt <= job.endToMs;
  const layoutLockBlocks = (ctx.layoutLocksByHangar.get(entry.hangarId) ?? []).some(
    (lock) => lock.layoutId !== entry.layoutId && lock.start < job.endToMs && lock.end > job.startFromMs
  );
  const standBusyInWindow = (ctx.busyByStand.get(entry.standId) ?? []).filter(
    (block) => block.start < job.endToMs && block.end > job.startFromMs
  ).length;
  let blockedReason: string | null = null;
  if (!slotInWindow) {
    if (job.startFromMs > job.endToMs) blockedReason = "Начало периода позже крайнего допустимого старта";
    else if (layoutLockBlocks && standBusyInWindow === 0) blockedReason = "Блокировка другой схемой в ангаре на весь период";
    else if (standBusyInWindow > 0 && !layoutLockBlocks) blockedReason = "Стоянка занята в выбранном периоде";
    else if (layoutLockBlocks && standBusyInWindow > 0) blockedReason = "Стоянка занята и конфликт схем в ангаре";
    else blockedReason = "Нет свободного старта в окне [startFrom, endTo]";
  }
  return { busy, firstFreeAt, slotInWindow, layoutLockBlocks, standBusyInWindow, blockedReason };
}

function selectOrToolsCandidateEntries(job: BatchPlanningJob, ctx: StandBusyContext, maxEntries: number) {
  const ranked = job.compatibleEntries.map((entry) => ({ entry, ...analyzeStandFeasibility(job, entry, ctx) }));
  const feasible = ranked.filter((item) => item.slotInWindow);
  const selected: typeof ranked = [];
  const selectedStandIds = new Set<string>();
  const byHangar = new Map<string, typeof ranked>();
  for (const item of feasible) {
    const arr = byHangar.get(item.entry.hangarId) ?? [];
    arr.push(item);
    byHangar.set(item.entry.hangarId, arr);
  }
  for (const items of byHangar.values()) {
    if (selected.length >= maxEntries) break;
    const best = items[0]!;
    selected.push(best);
    selectedStandIds.add(best.entry.standId);
  }
  for (const item of feasible) {
    if (selected.length >= maxEntries) break;
    if (!selectedStandIds.has(item.entry.standId)) {
      selected.push(item);
      selectedStandIds.add(item.entry.standId);
    }
  }
  return {
    entries: selected.map((item) => item.entry),
    ranked: ranked.map((item) => ({
      entry: item.entry,
      firstFreeAt: item.firstFreeAt,
      slotInWindow: item.slotInWindow,
      layoutLockBlocks: item.layoutLockBlocks,
      standBusyInWindow: item.standBusyInWindow,
      blockedReason: item.blockedReason,
      inModel: selectedStandIds.has(item.entry.standId),
      excludedReason: selectedStandIds.has(item.entry.standId)
        ? null
        : item.slotInWindow
          ? `Не вошло в топ-${maxEntries} кандидатов OR-Tools`
          : item.blockedReason
    }))
  };
}

type SolverStandDiagnosticRow = {
  flatIndex: number;
  label: string;
  hangarId: string;
  hangarName: string;
  layoutId: string;
  layoutName: string;
  standId: string;
  standCode: string;
  priorityScore: number;
  slotInWindow: boolean;
  firstFreeAt: string | null;
  inOrToolsModel: boolean;
  excludedReason: string | null;
  orToolsSelected: boolean | null;
  layoutLockBlocks: boolean;
  standBusyBlocksInWindow: number;
};

type SolverJobDiagnosticRow = {
  flatIndex: number;
  label: string;
  title: string;
  aircraftType: string;
  eventType: string;
  scheduleMode: ScheduleMode;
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
};

type LayoutSwitchSuggestionRow = {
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
};

type AlternativeScenarioRow = {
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
};

type MassReservationSnapshot = {
  id: string;
  eventId: string;
  standId: string;
  layoutId: string;
  startMs: number;
  endMs: number;
  standCode: string;
  hangarId: string;
  layoutName: string;
  eventTitle: string;
  aircraftLabel: string;
  aircraftTypeId: string | null;
};

type SolverDiagnosticsPayload = {
  solverMode: BatchSolverMode;
  solverEngine: "heuristic" | "ortools";
  solverStatus: string | null;
  fallbackReason: string | null;
  optimizedJobs: number;
  heuristicOnlyJobs: number;
  assignmentCount: number;
  layoutPairChecks: number;
  jobs: SolverJobDiagnosticRow[];
  standCandidates: SolverStandDiagnosticRow[];
  layoutSwitchSuggestions: LayoutSwitchSuggestionRow[];
  alternativeScenarios: AlternativeScenarioRow[];
};

type BatchSolverResult = {
  placements: BatchPlacementPreview[];
  unplaced: BatchUnplacedPreview[];
  solver: "heuristic" | "ortools";
  fallbackReason?: string;
  diagnostics?: SolverDiagnosticsPayload;
};

const MASS_PLAN_TRANSACTION_OPTIONS = { timeout: 120_000, maxWait: 15_000 };
const BODY_TYPE_SCORE_FALLBACK: Record<"NARROW_BODY" | "WIDE_BODY", number> = {
  NARROW_BODY: 50,
  WIDE_BODY: 150
};
const NARROW_BODY_ON_WIDE_CAPABLE_STAND_PENALTY = -75;
const OR_TOOLS_SOLVER_TIME_LIMIT_SECONDS = 5;
const OR_TOOLS_FULL_SOLVER_TIME_LIMIT_SECONDS = 45;
const OR_TOOLS_MAX_OPTIMIZED_JOBS = 420;
const OR_TOOLS_SCHEDULING_MAX_STANDS_PER_JOB = 24;
const OR_TOOLS_SCHEDULING_LARGE_BATCH_MAX_STANDS_PER_JOB = 8;
const OR_TOOLS_SCHEDULING_MIN_STANDS_PER_JOB = 4;
const OR_TOOLS_SCHEDULING_MAX_SLOTS_PER_STAND = 6;
const OR_TOOLS_SCHEDULING_LARGE_BATCH_MAX_SLOTS_PER_STAND = 16;
const OR_TOOLS_SCHEDULING_MAX_ASSIGNMENTS = 24_000;
const OR_TOOLS_SCHEDULING_MAX_LAYOUT_PAIR_CHECKS = 600_000;
const OR_TOOLS_SCARCE_CANDIDATE_THRESHOLD = 4;
const OR_TOOLS_LONG_EVENT_HOURS = 24;
const OR_TOOLS_PLACED_OBJECTIVE_WEIGHT = 1_000_000_000_000;
/** Меньше веса «разместить событие», больше любого score места: предпочтительный ангар выигрывает, пока в нём есть слот. */
const PREFERRED_HANGAR_OBJECTIVE_BONUS = 1_000_000_000;

/**
 * Расчёт расстановки не должен занимать главный поток: иначе API не отвечает,
 * и другая вкладка не открывает сервис, пока solver не закончит.
 * OR-Tools считается в worker thread; длинные JS-циклы периодически отдают цикл событий.
 */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

let orToolsSolveChain: Promise<void> = Promise.resolve();

function withOrToolsSolveSlot<T>(task: () => Promise<T>): Promise<T> {
  const run = orToolsSolveChain.then(task, task);
  orToolsSolveChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}
type PlacementPreview = {
  index: number;
  title: string;
  label: string;
  startAt: number;
  endAt: number;
  hangarId: string;
  layoutId: string;
  standId: string;
  scheduledBy: ScheduleMode;
  warnings: string[];
  score?: number;
  scoreDetails?: string[];
  priorityRuleIds?: string[];
  towBeforeStartAt?: number;
  towBeforeEndAt?: number;
  towAfterStartAt?: number;
  towAfterEndAt?: number;
};

type UnplacedPreview = {
  index: number;
  title: string;
  label: string;
  intendedStartAt: number;
  warnings: string[];
  bestCandidateScore?: number;
  bestFreeCandidateScore?: number;
  bestCandidateDetails?: string[];
};

type BuildPlacementsParams = {
  count: number;
  titleBase: string;
  virtualLabel: (i: number) => string;
  standOrder: StandEntry[];
  busyByStand: Map<string, Array<{ start: number; end: number }>>;
  layoutLocksByHangar: Map<string, Array<{ layoutId: string; start: number; end: number }>>;
  startFromMs: number;
  endToMs: number;
  tatMs: number;
  spacingMs: number;
  cadenceMs: number | null;
  scheduleMode: ScheduleMode;
  placementMode: PlacementMode;
  preferredHangarIds?: ReadonlySet<string>;
  strictHangars?: boolean;
  towBeforeMs: number;
  towAfterMs: number;
  towBlocksStand: boolean;
};

function overlapsMs(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && aEnd > bStart;
}

function findFirstEventStart(
  busy: Array<{ start: number; end: number }>,
  minEventStart: number,
  eventDurationMs: number,
  maxEventStartMs: number,
  towBeforeMs: number,
  towAfterMs: number
): number | null {
  if (minEventStart > maxEventStartMs) return null;
  let cursor = minEventStart;
  for (const b of busy) {
    const blockStart = cursor - towBeforeMs;
    const blockEnd = cursor + eventDurationMs + towAfterMs;
    if (b.end <= blockStart) continue;
    if (blockEnd <= b.start) return cursor;
    cursor = Math.max(cursor, b.end + towBeforeMs);
    if (cursor > maxEventStartMs) return null;
  }
  return cursor <= maxEventStartMs ? cursor : null;
}

function isEventStartFree(
  busy: Array<{ start: number; end: number }>,
  eventStart: number,
  eventDurationMs: number,
  towBeforeMs: number,
  towAfterMs: number
): boolean {
  const blockStart = eventStart - towBeforeMs;
  const blockEnd = eventStart + eventDurationMs + towAfterMs;
  return !busy.some((b) => overlapsMs(blockStart, blockEnd, b.start, b.end));
}

async function loadMassHangars(
  prisma: PrismaClient,
  params: { strictHangars?: boolean; hangarIds?: string[] }
) {
  const activeHangars = await prisma.hangar.findMany({
    where: { isActive: true },
    orderBy: [{ name: "asc" }]
  });
  const search = resolveMassHangarSearch({
    strictHangars: params.strictHangars,
    selectedIds: params.hangarIds ?? [],
    activeHangars
  });
  const byId = new Map(activeHangars.map((hangar) => [hangar.id, hangar]));
  return {
    hangarsOrdered: search.orderedIds
      .map((id) => byId.get(id))
      .filter((hangar): hangar is (typeof activeHangars)[number] => hangar != null),
    preferredHangarIds: new Set(search.preferredIds),
    strictHangarSearch: search.mode === "only",
    layoutHangarIds: search.orderedIds
  };
}

function pickBestPlacementCandidate(
  entries: StandEntry[],
  slotFor: (entry: StandEntry) => number | null,
  options?: { preferredHangarIds?: ReadonlySet<string>; strict?: boolean }
): { entry: StandEntry; slot: number } | null {
  return pickScopedPlacement(entries, slotFor, options);
}

function bestScoreSummary(entries: StandEntry[], freeEntryIds?: Set<string>) {
  const compatible = entries.reduce<StandEntry | null>((best, entry) => {
    if (!best || (entry.priorityScore ?? 0) > (best.priorityScore ?? 0)) return entry;
    return best;
  }, null);
  const free = entries.reduce<StandEntry | null>((best, entry) => {
    if (freeEntryIds && !freeEntryIds.has(entry.standId)) return best;
    if (!best || (entry.priorityScore ?? 0) > (best.priorityScore ?? 0)) return entry;
    return best;
  }, null);
  return {
    bestCandidateScore: compatible?.priorityScore,
    bestFreeCandidateScore: free?.priorityScore,
    bestCandidateDetails: compatible?.scoreDetails
  };
}

function unplacedScoreSummary(job: BatchPlanningJob, ctx: StandBusyContext) {
  const freeEntryIds = new Set<string>();
  for (const entry of job.compatibleEntries) {
    if (analyzeStandFeasibility(job, entry, ctx).slotInWindow) freeEntryIds.add(entry.standId);
  }
  return bestScoreSummary(job.compatibleEntries, freeEntryIds);
}

function wideBodyReservePenalty(
  bodyType: unknown,
  standAllowedTypeIds: string[],
  wideAircraftTypeIds: Set<string>,
  wideBodyPlacementScore: number
): number {
  if (bodyType !== "NARROW_BODY") return 0;
  if (wideAircraftTypeIds.size === 0) return 0;
  if (!standAcceptsWideBody(standAllowedTypeIds, wideAircraftTypeIds)) return 0;
  return -Math.max(NARROW_BODY_ON_WIDE_CAPABLE_STAND_PENALTY, wideBodyPlacementScore);
}

function massEventAircraftLabel(event: {
  title: string;
  aircraft?: { tailNumber?: string | null } | null;
  virtualAircraft?: unknown;
}): string {
  if (event.aircraft?.tailNumber) return event.aircraft.tailNumber;
  if (event.virtualAircraft) return virtualAircraftDisplayLabel();
  return event.title;
}

function massEventAircraftTypeId(event: {
  aircraft?: { typeId?: string | null } | null;
  virtualAircraft?: unknown;
}): string | null {
  if (event.aircraft?.typeId) return event.aircraft.typeId;
  const virtual = event.virtualAircraft as { aircraftTypeId?: string } | null;
  return virtual?.aircraftTypeId ?? null;
}

function standFreeForInterval(
  busyByStand: Map<string, Array<{ start: number; end: number }>>,
  standId: string,
  start: number,
  end: number
): boolean {
  const busy = busyByStand.get(standId) ?? [];
  return !busy.some((block) => block.start < end && block.end > start);
}

function standAcceptsAircraftType(stand: { allowedAircraftTypes: Array<{ aircraftTypeId: string }> }, aircraftTypeId: string | null): boolean {
  const allowed = stand.allowedAircraftTypes.map((link) => link.aircraftTypeId);
  return allowed.length === 0 || (aircraftTypeId != null && allowed.includes(aircraftTypeId));
}

function buildLayoutSwitchSuggestions(params: {
  reservations: MassReservationSnapshot[];
  layoutsWithStands: Array<{
    id: string;
    hangarId: string;
    name: string;
    stands: Array<{ id: string; code: string; allowedAircraftTypes: Array<{ aircraftTypeId: string }> }>;
  }>;
  hangarNameById: Map<string, string>;
  busyByStand: Map<string, Array<{ start: number; end: number }>>;
  layoutLocksByHangar: Map<string, Array<{ layoutId: string; start: number; end: number }>>;
}): LayoutSwitchSuggestionRow[] {
  const layoutsByHangar = new Map<string, typeof params.layoutsWithStands>();
  for (const layout of params.layoutsWithStands) {
    const arr = layoutsByHangar.get(layout.hangarId) ?? [];
    arr.push(layout);
    layoutsByHangar.set(layout.hangarId, arr);
  }

  const suggestions: LayoutSwitchSuggestionRow[] = [];
  const seen = new Set<string>();

  for (const reservation of params.reservations) {
    const hangarLayouts = layoutsByHangar.get(reservation.hangarId) ?? [];
    if (hangarLayouts.length < 2) continue;

    for (const targetLayout of hangarLayouts) {
      if (targetLayout.id === reservation.layoutId) continue;

      const targetStand =
        targetLayout.stands.find((stand) => stand.code === reservation.standCode && standAcceptsAircraftType(stand, reservation.aircraftTypeId)) ??
        targetLayout.stands.find((stand) => standAcceptsAircraftType(stand, reservation.aircraftTypeId));
      if (!targetStand) continue;

      const foreignLayoutLock = (params.layoutLocksByHangar.get(reservation.hangarId) ?? []).some(
        (lock) =>
          lock.layoutId !== targetLayout.id &&
          lock.layoutId !== reservation.layoutId &&
          lock.start < reservation.endMs &&
          lock.end > reservation.startMs
      );
      if (foreignLayoutLock) continue;

      const targetLayoutBusy = params.reservations.some(
        (other) =>
          other.id !== reservation.id &&
          other.layoutId === targetLayout.id &&
          other.startMs < reservation.endMs &&
          other.endMs > reservation.startMs
      );
      if (targetLayoutBusy) continue;

      if (!standFreeForInterval(params.busyByStand, targetStand.id, reservation.startMs, reservation.endMs)) continue;

      const key = `${reservation.id}:${targetLayout.id}:${targetStand.id}`;
      if (seen.has(key)) continue;
      seen.add(key);

      suggestions.push({
        eventId: reservation.eventId,
        eventTitle: reservation.eventTitle,
        aircraftLabel: reservation.aircraftLabel,
        hangarName: params.hangarNameById.get(reservation.hangarId) ?? reservation.hangarId,
        fromLayoutName: reservation.layoutName,
        fromStandCode: reservation.standCode,
        toLayoutName: targetLayout.name,
        toStandCode: targetStand.code,
        startAt: new Date(reservation.startMs).toISOString(),
        endAt: new Date(reservation.endMs).toISOString(),
        unlocksLayoutName: reservation.layoutName,
        note: "Решение о переносе принимает пользователь; перенос освободит текущую схему в ангаре"
      });
    }
  }

  return suggestions.sort((a, b) => a.startAt.localeCompare(b.startAt) || a.aircraftLabel.localeCompare(b.aircraftLabel, "ru"));
}

function cloneBusyMap(source: Map<string, Array<{ start: number; end: number }>>) {
  const next = new Map<string, Array<{ start: number; end: number }>>();
  for (const [standId, busy] of source.entries()) next.set(standId, busy.map((block) => ({ ...block })));
  return next;
}

function intervalMatches(block: { start: number; end: number }, start: number, end: number): boolean {
  return block.start === start && block.end === end;
}

function removeBusyInterval(busyByStand: Map<string, Array<{ start: number; end: number }>>, standId: string, start: number, end: number) {
  const busy = busyByStand.get(standId) ?? [];
  busyByStand.set(
    standId,
    busy.filter((block) => !intervalMatches(block, start, end))
  );
}

function addBusyInterval(busyByStand: Map<string, Array<{ start: number; end: number }>>, standId: string, start: number, end: number) {
  const busy = busyByStand.get(standId) ?? [];
  busy.push({ start, end });
  busy.sort((a, b) => a.start - b.start);
  busyByStand.set(standId, busy);
}

function buildAlternativeScenarios(params: {
  jobs: BatchPlanningJob[];
  placements: BatchPlacementPreview[];
  reservations: MassReservationSnapshot[];
  layoutsWithStands: Array<{
    id: string;
    hangarId: string;
    name: string;
    stands: Array<{ id: string; code: string; allowedAircraftTypes: Array<{ aircraftTypeId: string }> }>;
  }>;
  hangarNameById: Map<string, string>;
  busyByStand: Map<string, Array<{ start: number; end: number }>>;
  blockBefore: number;
  blockAfter: number;
}): AlternativeScenarioRow[] {
  const placedJobIds = new Set(params.placements.map((placement) => placement.index));
  const unresolvedJobs = params.jobs.filter((job) => !placedJobIds.has(job.flatIndex));
  if (unresolvedJobs.length === 0) return [];

  const layoutsByHangar = new Map<string, typeof params.layoutsWithStands>();
  for (const layout of params.layoutsWithStands) {
    const arr = layoutsByHangar.get(layout.hangarId) ?? [];
    arr.push(layout);
    layoutsByHangar.set(layout.hangarId, arr);
  }

  const reservationsByHangar = new Map<string, MassReservationSnapshot[]>();
  for (const reservation of params.reservations) {
    const arr = reservationsByHangar.get(reservation.hangarId) ?? [];
    arr.push(reservation);
    reservationsByHangar.set(reservation.hangarId, arr);
  }

  const scenarios: AlternativeScenarioRow[] = [];

  for (const [hangarId, layouts] of layoutsByHangar.entries()) {
    if (layouts.length < 2) continue;
    const hangarReservations = reservationsByHangar.get(hangarId) ?? [];
    if (hangarReservations.length === 0) continue;

    for (const targetLayout of layouts) {
      const blockingReservations = hangarReservations.filter((reservation) => reservation.layoutId !== targetLayout.id);
      if (blockingReservations.length === 0) continue;

      const hypotheticalBusy = cloneBusyMap(params.busyByStand);
      const moves: string[] = [];
      let feasible = true;
      let reason = "Сценарий допустим: существующие события можно переложить на целевую схему";

      for (const reservation of blockingReservations.sort((a, b) => a.startMs - b.startMs || a.eventId.localeCompare(b.eventId))) {
        removeBusyInterval(hypotheticalBusy, reservation.standId, reservation.startMs, reservation.endMs);
        const candidateStand =
          targetLayout.stands.find((stand) => stand.code === reservation.standCode && standAcceptsAircraftType(stand, reservation.aircraftTypeId)) ??
          targetLayout.stands.find((stand) => standAcceptsAircraftType(stand, reservation.aircraftTypeId));

        if (!candidateStand) {
          feasible = false;
          reason = `Нет совместимой стоянки на схеме "${targetLayout.name}" для существующего события`;
          addBusyInterval(hypotheticalBusy, reservation.standId, reservation.startMs, reservation.endMs);
          break;
        }

        if (!standFreeForInterval(hypotheticalBusy, candidateStand.id, reservation.startMs, reservation.endMs)) {
          feasible = false;
          reason = `Целевая схема "${targetLayout.name}" конфликтует по занятости существующих событий`;
          addBusyInterval(hypotheticalBusy, reservation.standId, reservation.startMs, reservation.endMs);
          break;
        }

        addBusyInterval(hypotheticalBusy, candidateStand.id, reservation.startMs, reservation.endMs);
        moves.push(`${reservation.aircraftLabel}: ${reservation.layoutName}/${reservation.standCode} -> ${targetLayout.name}/${candidateStand.code}`);
      }

      const unlockedLabels: string[] = [];
      if (feasible) {
        const targetEntries: StandEntry[] = targetLayout.stands.map((stand) => ({
          hangarId,
          layoutId: targetLayout.id,
          standId: stand.id,
          priorityScore: 0
        }));

        for (const job of unresolvedJobs) {
          const compatibleEntries = targetEntries.filter((entry) =>
            job.compatibleEntries.some((candidate) => candidate.standId === entry.standId && candidate.layoutId === entry.layoutId)
          );
          if (compatibleEntries.length === 0) continue;
          const picked = pickBestPlacementCandidate(compatibleEntries, (entry) => {
            const busy = hypotheticalBusy.get(entry.standId) ?? [];
            const start = findFirstEventStart(busy, batchJobIntendedStartMs(job), job.tatMs, job.endToMs, params.blockBefore, params.blockAfter);
            if (start == null || start > job.endToMs) return null;
            return start;
          });
          if (!picked) continue;
          const end = picked.slot + job.tatMs;
          addBusyInterval(hypotheticalBusy, picked.entry.standId, picked.slot, end);
          unlockedLabels.push(job.label);
        }
      }

      const score = unlockedLabels.length * 1000 - blockingReservations.length * 100;
      scenarios.push({
        scenarioId: `${hangarId}:${targetLayout.id}`,
        scenarioType: "layout_switch",
        hangarName: params.hangarNameById.get(hangarId) ?? hangarId,
        targetLayoutName: targetLayout.name,
        feasible,
        requiredMoves: blockingReservations.length,
        additionalPlacements: feasible ? unlockedLabels.length : 0,
        affectedEvents: blockingReservations.map((reservation) => reservation.aircraftLabel).join("; "),
        unlockedJobs: unlockedLabels.join("; "),
        score: feasible ? score : -10_000,
        reason,
        moves: moves.join("; ")
      });
    }
  }

  return scenarios
    .filter((scenario) => scenario.feasible || scenario.additionalPlacements > 0)
    .sort((a, b) => b.score - a.score || a.requiredMoves - b.requiredMoves || a.hangarName.localeCompare(b.hangarName, "ru"));
}

function addTowFields<T extends Omit<PlacementPreview, "towBeforeStartAt" | "towBeforeEndAt" | "towAfterStartAt" | "towAfterEndAt">>(
  placement: T,
  towBeforeMs: number,
  towAfterMs: number,
  startFromMs: number
): T & PlacementPreview {
  const next = { ...placement } as T & PlacementPreview;
  if (towBeforeMs > 0) {
    next.towBeforeStartAt = next.startAt - towBeforeMs;
    next.towBeforeEndAt = next.startAt;
    if (next.towBeforeStartAt < startFromMs) next.warnings.push("Буксировка до события выходит за начало периода");
  }
  if (towAfterMs > 0) {
    next.towAfterStartAt = next.endAt;
    next.towAfterEndAt = next.endAt + towAfterMs;
  }
  return next;
}

function bodyTypeScore(bodyType: unknown, scoreByCode: Map<string, number>): { score: number; label: string | null } {
  if (bodyType === "WIDE_BODY") {
    return { score: scoreByCode.get("wide_body_placement_priority") ?? BODY_TYPE_SCORE_FALLBACK.WIDE_BODY, label: "Широкий фюзеляж" };
  }
  if (bodyType === "NARROW_BODY") {
    return { score: scoreByCode.get("narrow_body_placement_priority") ?? BODY_TYPE_SCORE_FALLBACK.NARROW_BODY, label: "Узкий фюзеляж" };
  }
  return { score: 0, label: null };
}

function bodyTypeRank(bodyType: unknown): number {
  if (bodyType === "WIDE_BODY") return 2;
  if (bodyType === "NARROW_BODY") return 1;
  return 0;
}

function standAcceptsWideBody(aircraftTypeIds: string[], wideAircraftTypeIds: Set<string>): boolean {
  return aircraftTypeIds.length === 0 || aircraftTypeIds.some((aircraftTypeId) => wideAircraftTypeIds.has(aircraftTypeId));
}

function compareBatchPlanningJobs(a: BatchPlanningJob, b: BatchPlanningJob): number {
  const bodyRankDiff = bodyTypeRank(b.bodyType) - bodyTypeRank(a.bodyType);
  if (bodyRankDiff !== 0) return bodyRankDiff;
  const candidateDiff = a.candidateCount - b.candidateCount;
  if (candidateDiff !== 0) return candidateDiff;
  const durationDiff = b.tatMs - a.tatMs;
  if (durationDiff !== 0) return durationDiff;
  const slackDiff = a.windowSlackMs - b.windowSlackMs;
  if (slackDiff !== 0) return slackDiff;
  const priorityDiff = b.maxPriorityScore - a.maxPriorityScore;
  if (priorityDiff !== 0) return priorityDiff;
  return a.flatIndex - b.flatIndex;
}

function shouldOptimizeWithOrTools(job: BatchPlanningJob): boolean {
  return (
    job.bodyType === "WIDE_BODY" ||
    job.candidateCount <= OR_TOOLS_SCARCE_CANDIDATE_THRESHOLD ||
    job.tatMs >= OR_TOOLS_LONG_EVENT_HOURS * 60 * 60 * 1000
  );
}

function buildBatchPlacement(
  job: BatchPlanningJob,
  entry: StandEntry,
  startAt: number,
  towBeforeMs: number,
  towAfterMs: number,
  preferredHangarIds?: ReadonlySet<string>
): BatchPlacementPreview {
  const endAt = startAt + job.tatMs;
  const warnings: string[] = [];
  if (startAt > job.nominalStartAt && job.scheduleMode === "fixedCadence") warnings.push("Сдвинуто относительно фиксированного шага из-за занятости");
  if (preferredHangarIds && preferredHangarIds.size > 0 && !preferredHangarIds.has(entry.hangarId)) {
    warnings.push(MASS_OUTSIDE_PREFERRED_HANGAR_WARNING);
  }
  return addTowFields(
    {
      index: job.flatIndex,
      rowIndex: job.rowIndex,
      itemIndex: job.itemIndex,
      operatorId: job.operatorId,
      aircraftTypeId: job.aircraftTypeId,
      eventTypeId: job.eventTypeId,
      title: job.title,
      label: job.label,
      startAt,
      endAt,
      hangarId: entry.hangarId,
      layoutId: entry.layoutId,
      standId: entry.standId,
      scheduledBy: job.scheduleMode,
      warnings,
      score: entry.priorityScore ?? 0,
      scoreDetails: entry.scoreDetails ?? [],
      priorityRuleIds: entry.priorityRuleIds
    },
    towBeforeMs,
    towAfterMs,
    job.startFromMs
  ) as BatchPlacementPreview;
}

async function buildMassPlanPlacements(params: BuildPlacementsParams): Promise<{
  placements: PlacementPreview[];
  unplaced: UnplacedPreview[];
}> {
  const {
    count,
    titleBase,
    virtualLabel,
    standOrder,
    busyByStand,
    layoutLocksByHangar,
    startFromMs,
    endToMs,
    tatMs,
    spacingMs,
    cadenceMs,
    scheduleMode,
    placementMode,
    preferredHangarIds,
    strictHangars,
    towBeforeMs,
    towAfterMs,
    towBlocksStand
  } = params;

  const placements: PlacementPreview[] = [];
  const unplaced: UnplacedPreview[] = [];
  const busyByStandWork = new Map<string, Array<{ start: number; end: number }>>();
  for (const [standId, busy] of busyByStand.entries()) {
    busyByStandWork.set(standId, [...busy].sort((a, b) => a.start - b.start));
  }
  const layoutLocksWork = new Map<string, Array<{ layoutId: string; start: number; end: number }>>();
  for (const [hangarId, locks] of layoutLocksByHangar.entries()) {
    layoutLocksWork.set(hangarId, [...locks].sort((a, b) => a.start - b.start));
  }

  const blockBefore = towBlocksStand ? towBeforeMs : 0;
  const blockAfter = towBlocksStand ? towAfterMs : 0;
  let nextSequentialStart = startFromMs;

  const addBusy = (standId: string, start: number, end: number) => {
    const arr = busyByStandWork.get(standId) ?? [];
    arr.push({
      start: towBlocksStand ? start - towBeforeMs : start,
      end: towBlocksStand ? end + towAfterMs : end
    });
    arr.sort((a, b) => a.start - b.start);
    busyByStandWork.set(standId, arr);
  };
  const addLayoutLock = (entry: StandEntry, start: number, end: number) => {
    const arr = layoutLocksWork.get(entry.hangarId) ?? [];
    arr.push({
      layoutId: entry.layoutId,
      start: towBlocksStand ? start - towBeforeMs : start,
      end: towBlocksStand ? end + towAfterMs : end
    });
    arr.sort((a, b) => a.start - b.start);
    layoutLocksWork.set(entry.hangarId, arr);
  };

  for (let i = 0; i < count; i++) {
    if (i > 0 && i % 8 === 0) await yieldToEventLoop();
    const title = titleBase.includes("%") ? titleBase.replace("%", String(i + 1)) : `${titleBase} #${i + 1}`;
    const label = virtualLabel(i);
    const intendedStart =
      scheduleMode === "fixedCadence"
        ? startFromMs + i * (cadenceMs ?? tatMs + spacingMs)
        : scheduleMode === "sequential"
          ? nextSequentialStart
          : Math.max(startFromMs, nextSequentialStart);

    const placementOptions = { preferredHangarIds, strict: Boolean(strictHangars) };
    const picked = pickBestPlacementCandidate(
      standOrder,
      (entry) => {
        const standBusy = busyByStandWork.get(entry.standId) ?? [];
        const incompatibleLayoutLocks = (layoutLocksWork.get(entry.hangarId) ?? []).filter((lock) => lock.layoutId !== entry.layoutId);
        const busy = [...standBusy, ...incompatibleLayoutLocks].sort((a, b) => a.start - b.start);
        const slot =
          placementMode === "draftOnConflict"
            ? isEventStartFree(busy, intendedStart, tatMs, blockBefore, blockAfter)
              ? intendedStart
              : null
            : findFirstEventStart(busy, intendedStart, tatMs, endToMs, blockBefore, blockAfter);
        if (slot == null || slot > endToMs) return null;
        return slot;
      },
      placementOptions
    );

    if (picked == null) {
      const scoreSummary = bestScoreSummary(standOrder);
      const draftStartAt = draftStartWithinWindow({
        preferredStartMs: intendedStart,
        startFromMs,
        endToMs,
        tatMs,
        spacingMs,
        cadenceMs,
        scheduleMode,
        itemIndex: i
      });
      const warnings = [
        placementMode === "draftOnConflict"
          ? "Целевой слот занят, событие будет создано черновиком"
          : strictHangars
            ? "Не найден свободный слот в выбранных ангарах"
            : "Не найден свободный слот в выбранном периоде"
      ];
      if (draftStartAt !== intendedStart) warnings.push("Время черновика назначено внутри выбранного периода");
      unplaced.push({
        index: i,
        title,
        label,
        intendedStartAt: draftStartAt,
        warnings,
        ...scoreSummary
      });
      if (scheduleMode !== "fixedCadence") nextSequentialStart = intendedStart + tatMs + spacingMs;
      continue;
    }

    const bestEntry = picked.entry;
    const bestStart = picked.slot;
    const endAt = bestStart + tatMs;
    const warnings: string[] = [];
    if (bestStart > intendedStart && scheduleMode === "fixedCadence") {
      warnings.push("Сдвинуто относительно фиксированного шага из-за занятости");
    }
    if (preferredHangarIds && preferredHangarIds.size > 0 && !preferredHangarIds.has(bestEntry.hangarId)) {
      warnings.push(MASS_OUTSIDE_PREFERRED_HANGAR_WARNING);
    }
    const priorityScore = bestEntry.priorityScore ?? 0;
    const scoreDetails = bestEntry.scoreDetails ?? [];
    const placement = addTowFields(
      {
        index: i,
        title,
        label,
        startAt: bestStart,
        endAt,
        hangarId: bestEntry.hangarId,
        layoutId: bestEntry.layoutId,
        standId: bestEntry.standId,
        scheduledBy: scheduleMode,
        warnings,
        score: priorityScore,
        scoreDetails,
        priorityRuleIds: bestEntry.priorityRuleIds
      },
      towBeforeMs,
      towAfterMs,
      startFromMs
    );
    placements.push(placement);
    addBusy(bestEntry.standId, bestStart, endAt);
    addLayoutLock(bestEntry, bestStart, endAt);
    if (scheduleMode !== "fixedCadence") nextSequentialStart = endAt + spacingMs;
  }

  return { placements, unplaced };
}

const ADJUST_LOOKAROUND_MS = 168 * 60 * 60 * 1000;

type MassStandCatalogEntry = {
  hangarId: string;
  layoutId: string;
  layoutName: string;
  standId: string;
  standCode: string;
  aircraftTypeIds: string[];
};

function standCatalogFromLayouts(
  layouts: Array<{
    id: string;
    hangarId: string;
    name: string;
    stands: Array<{ id: string; code: string; allowedAircraftTypes: Array<{ aircraftTypeId: string }> }>;
  }>
): MassStandCatalogEntry[] {
  return layouts.flatMap((layout) =>
    layout.stands.map((stand) => ({
      hangarId: layout.hangarId,
      layoutId: layout.id,
      layoutName: layout.name,
      standId: stand.id,
      standCode: stand.code,
      aircraftTypeIds: stand.allowedAircraftTypes.map((link) => link.aircraftTypeId)
    }))
  );
}

type MassAdjustReservationRow = {
  id: string;
  eventId: string;
  placementId: string | null;
  standId: string;
  layoutId: string;
  startAt: Date;
  endAt: Date;
  layout: { hangarId: string; name?: string };
  event: {
    title: string;
    status: string;
    startAt: Date;
    endAt: Date;
    hangarId: string | null;
    virtualAircraft?: unknown;
    aircraft?: { tailNumber?: string | null; typeId?: string | null } | null;
    primaryExtension?: { stationCode: string | null } | null;
    towSegments: Array<{ startAt: Date; endAt: Date }>;
  };
};

function toAdjustReservation(
  row: MassAdjustReservationRow,
  catalog: MassStandCatalogEntry[],
  hangars: Array<{ id: string; station?: string | null }>,
  statusOrder: Map<string, number>,
  towBlocksStand: boolean
): AdjustReservation {
  const typeId = row.event.aircraft?.typeId ?? null;
  const stationIds = hangarIdsForStation(hangars, row.event.primaryExtension?.stationCode);
  let stands = catalog.filter((stand) => {
    if (typeId && stand.aircraftTypeIds.length > 0 && !stand.aircraftTypeIds.includes(typeId)) return false;
    if (!typeId && stand.aircraftTypeIds.length > 0 && stand.standId !== row.standId) return false;
    return true;
  });
  if (stationIds) {
    const scoped = stands.filter((stand) => stationIds.has(stand.hangarId));
    stands = scoped.length > 0 ? scoped : stands.filter((stand) => stand.hangarId === row.layout.hangarId);
  }
  const startMs = row.startAt.getTime();
  const endMs = row.endAt.getTime();
  const towStarts = towBlocksStand ? row.event.towSegments.map((tow) => tow.startAt.getTime()) : [];
  const towEnds = towBlocksStand ? row.event.towSegments.map((tow) => tow.endAt.getTime()) : [];
  const sameWindow =
    Math.abs(row.event.startAt.getTime() - startMs) < 1000 && Math.abs(row.event.endAt.getTime() - endMs) < 1000;
  return {
    id: row.id,
    eventId: row.eventId,
    placementId: row.placementId,
    status: row.event.status,
    statusSortOrder: statusOrder.get(row.event.status) ?? null,
    title: row.event.title,
    label: massEventAircraftLabel(row.event),
    hangarId: row.layout.hangarId,
    layoutId: row.layoutId,
    standId: row.standId,
    startMs,
    endMs,
    blockStartMs: towStarts.length > 0 ? Math.min(startMs, ...towStarts) : startMs,
    blockEndMs: towEnds.length > 0 ? Math.max(endMs, ...towEnds) : endMs,
    coversEvent: sameWindow && (row.event.hangarId == null || row.event.hangarId === row.layout.hangarId),
    stands: stands.map((stand) => ({ hangarId: stand.hangarId, layoutId: stand.layoutId, standId: stand.standId }))
  };
}

function fixedFromPlacements(
  placements: Array<{
    index: number;
    hangarId: string;
    layoutId: string;
    standId: string;
    startAt: number;
    endAt: number;
    towBeforeStartAt?: number;
    towAfterEndAt?: number;
  }>,
  towBlocksStand: boolean
): FixedOccupancy[] {
  return placements.map((placement) => ({
    id: `fixed:${placement.index}`,
    hangarId: placement.hangarId,
    layoutId: placement.layoutId,
    standId: placement.standId,
    startMs: placement.startAt,
    endMs: placement.endAt,
    blockStartMs: towBlocksStand && placement.towBeforeStartAt != null ? placement.towBeforeStartAt : placement.startAt,
    blockEndMs: towBlocksStand && placement.towAfterEndAt != null ? placement.towAfterEndAt : placement.endAt
  }));
}

function serializeAdjustments(
  adjustments: ExistingAdjustment[],
  names: { hangar: Map<string, string>; layout: Map<string, string>; stand: Map<string, string> }
) {
  const place = (hangarId: string, layoutId: string, standId: string) =>
    [names.hangar.get(hangarId) ?? "Ангар", names.layout.get(layoutId) ?? "Схема", names.stand.get(standId) ?? "Место"].join(" · ");
  return adjustments.map((item) => ({
    eventId: item.eventId,
    title: item.title,
    label: item.label,
    flex: item.flex,
    flexLabel: adjustmentFlexLabel(item.flex),
    kind: item.kind,
    kindLabel: adjustmentKindLabel(item.kind),
    fromPlace: place(item.fromHangarId, item.fromLayoutId, item.fromStandId),
    toPlace: place(item.toHangarId, item.toLayoutId, item.toStandId),
    fromStartAt: new Date(item.fromStartMs).toISOString(),
    toStartAt: new Date(item.toStartMs).toISOString(),
    fromEndAt: new Date(item.fromEndMs).toISOString(),
    toEndAt: new Date(item.toEndMs).toISOString(),
    shiftHours: item.shiftHours,
    penalty: Math.round(item.penalty)
  }));
}

async function persistExistingAdjustments(
  tx: Prisma.TransactionClient,
  adjustments: ExistingAdjustment[],
  sandboxId: string | null
) {
  for (const adj of adjustments) {
    const startAt = new Date(adj.toStartMs);
    const endAt = new Date(adj.toEndMs);
    const delta = adj.toStartMs - adj.fromStartMs;
    if (adj.coversEvent) {
      await tx.maintenanceEvent.update({
        where: { id: adj.eventId },
        data: {
          startAt,
          endAt,
          hangarId: adj.toHangarId,
          layoutId: adj.toLayoutId
        }
      });
    }
    const placementData = {
      startAt,
      endAt,
      hangarId: adj.toHangarId,
      layoutId: adj.toLayoutId,
      standId: adj.toStandId
    };
    if (adj.placementId) {
      await tx.eventPlacement.update({ where: { id: adj.placementId }, data: placementData });
    } else {
      await tx.eventPlacement.updateMany({
        where: { eventId: adj.eventId, standId: adj.fromStandId },
        data: placementData
      });
    }
    await tx.standReservation.update({
      where: { id: adj.reservationId },
      data: { standId: adj.toStandId, layoutId: adj.toLayoutId, startAt, endAt }
    });
    if (adj.coversEvent && delta !== 0) {
      const tows = await tx.eventTow.findMany({
        where: { eventId: adj.eventId },
        select: { id: true, startAt: true, endAt: true, occupancyEndAt: true }
      });
      for (const tow of tows) {
        await tx.eventTow.update({
          where: { id: tow.id },
          data: {
            startAt: new Date(tow.startAt.getTime() + delta),
            endAt: new Date(tow.endAt.getTime() + delta),
            ...(tow.occupancyEndAt ? { occupancyEndAt: new Date(tow.occupancyEndAt.getTime() + delta) } : {})
          }
        });
      }
    }
    await tx.maintenanceEventAudit.create({
      data: {
        eventId: adj.eventId,
        sandboxId,
        action: EventAuditAction.UPDATE,
        reason: "Массовое планирование: корректировка, чтобы разместить новые события",
        changes: {
          massAdjust: {
            kind: adj.kind,
            flex: adj.flex,
            penalty: adj.penalty,
            from: {
              hangarId: adj.fromHangarId,
              layoutId: adj.fromLayoutId,
              standId: adj.fromStandId,
              startAt: new Date(adj.fromStartMs).toISOString(),
              endAt: new Date(adj.fromEndMs).toISOString()
            },
            to: {
              hangarId: adj.toHangarId,
              layoutId: adj.toLayoutId,
              standId: adj.toStandId,
              startAt: startAt.toISOString(),
              endAt: endAt.toISOString()
            }
          }
        }
      }
    });
  }
}

export const massPlanningRoutes: FastifyPluginAsync = async (app) => {
  app.get("/profiles", async (req) => {
    assertCanWriteEvent(req);
    return listMassOptimizationProfiles(app.prisma);
  });

  /**
   * Массовое планирование: виртуальные борта (без реального Aircraft), период [startFrom, endTo].
   * endTo — крайний допустимый старт события; окончание может выходить за endTo (переходные события).
   * dryRun: true — предпросмотр (placements + unplaced). dryRun: false — создание событий.
   * Непоместившиеся создаются в статусе PENDING_EXECUTOR_APPROVAL без ангара/места.
   */
  app.post("/", async (req) => {
    assertCanWriteEvent(req);

    const body = z
      .object({
        tatHours: z.number().positive().max(8760),
        operatorId: zUuid,
        aircraftTypeId: zUuid,
        eventTypeId: zUuid,
        workshopId: zOptionalWorkshopId,
        lineBase: zOptionalLineBase,
        count: z.number().int().min(1).max(200),
        startFrom: z.string().transform((s) => new Date(s)),
        endTo: z.string().transform((s) => new Date(s)),
        hangarIds: z.array(zUuid).optional(),
        strictHangars: z.boolean().optional(),
        titleTemplate: z.string().trim().min(1).max(200).optional(),
        spacingHours: z.number().min(0).max(8760).optional().default(0),
        scheduleMode: z.enum(["compact", "sequential", "fixedCadence"]).optional().default("compact"),
        cadenceHours: z.number().positive().max(8760).optional(),
        placementMode: z.enum(["auto", "preferredHangars", "draftOnConflict"]).optional().default("auto"),
        budgetStartAt: zDateTime.nullable().optional(),
        budgetEndAt: zDateTime.nullable().optional(),
        actualStartAt: zDateTime.nullable().optional(),
        actualEndAt: zDateTime.nullable().optional(),
        towBeforeMinutes: z.number().int().min(0).max(24 * 60).optional().default(0),
        towAfterMinutes: z.number().int().min(0).max(24 * 60).optional().default(0),
        towBlocksStand: z.boolean().optional().default(false),
        stationCode: zOptionalStation,
        aircraftId: zOptionalAircraftId,
        fillBudgetFromSlot: z.boolean().optional().default(false),
        optimizationProfileId: zUuid.nullable().optional(),
        dryRun: z.boolean().optional()
      })
      .refine((v) => Number.isFinite(v.startFrom.getTime()), { message: UserMsg.INVALID_DATE })
      .refine((v) => Number.isFinite(v.endTo.getTime()), { message: UserMsg.INVALID_DATE })
      .refine((v) => v.endTo >= v.startFrom, { message: UserMsg.END_AFTER_START })
      .refine((v) => v.scheduleMode !== "fixedCadence" || (v.cadenceHours ?? 0) > 0, {
        message: UserMsg.CADENCE_REQUIRED
      })
      .refine((v) => Boolean(v.budgetStartAt) === Boolean(v.budgetEndAt), { message: UserMsg.BUDGET_BOTH_DATES })
      .refine((v) => !v.budgetStartAt || !v.budgetEndAt || v.budgetEndAt > v.budgetStartAt, {
        message: UserMsg.BUDGET_END_AFTER_START
      })
      .refine((v) => Boolean(v.actualStartAt) === Boolean(v.actualEndAt), { message: UserMsg.ACTUAL_BOTH_DATES })
      .refine((v) => !v.actualStartAt || !v.actualEndAt || v.actualEndAt > v.actualStartAt, {
        message: UserMsg.ACTUAL_END_AFTER_START
      })
      .parse(req.body);

    const dryRun = Boolean(body.dryRun);
    const optimization = await loadMassOptimization(app.prisma, body.optimizationProfileId ?? null);
    if (optimization.missing) throw app.httpErrors.badRequest("Профиль оптимизации не найден");
    const workshopFields = await resolveMassWorkshopFields(app.prisma, app, body);
    const [massAircraft] = await resolveMassAircraftMany(
      app.prisma,
      (message) => app.httpErrors.badRequest(message),
      [{ aircraftId: body.aircraftId ?? null, operatorId: body.operatorId, aircraftTypeId: body.aircraftTypeId }]
    );
    const tatMs = body.tatHours * 60 * 60 * 1000;
    const spacingMs = body.spacingHours * 60 * 60 * 1000;
    const cadenceMs = body.cadenceHours ? body.cadenceHours * 60 * 60 * 1000 : null;
    const towBeforeMs = body.towBeforeMinutes * 60 * 1000;
    const towAfterMs = body.towAfterMinutes * 60 * 1000;
    const startFromMs = body.startFrom.getTime();
    const endToMs = body.endTo.getTime();
    const windowEnd = new Date(Math.max(endToMs + tatMs + towAfterMs, startFromMs + body.count * (tatMs + spacingMs)));
    const { hangarsOrdered, preferredHangarIds, strictHangarSearch, layoutHangarIds } = await loadMassHangars(app.prisma, body);

    const [eventType, aircraftType, layoutsWithStands, reservations, statusCatalog] = await Promise.all([
      app.prisma.eventType.findUniqueOrThrow({ where: { id: body.eventTypeId } }).then((row) => {
        if (!row.isActive) throw app.httpErrors.badRequest(`Тип события «${row.name}» неактивен`);
        return row;
      }),
      app.prisma.aircraftType.findUniqueOrThrow({ where: { id: body.aircraftTypeId } }),
      (async () => {
        const hid = layoutHangarIds;
        if (hid.length === 0) return [];
        const layouts = await app.prisma.hangarLayout.findMany({
          where: { hangarId: { in: hid }, isActive: true },
          orderBy: [{ isActive: "desc" }, { name: "asc" }],
          include: {
            stands: {
              where: { isActive: true },
              select: { id: true, bodyType: true, code: true, allowedAircraftTypes: { select: { aircraftTypeId: true } } },
              orderBy: [{ code: "asc" }]
            },
            hangar: { select: { id: true } }
          }
        });
        const orderIdx = (id: string) => hid.indexOf(id);
        layouts.sort((a, b) => orderIdx(a.hangarId) - orderIdx(b.hangarId));
        return layouts;
      })(),
      app.prisma.standReservation.findMany({
        where: {
          ...sandboxFilter(req),
          startAt: { lt: new Date(windowEnd.getTime() + ADJUST_LOOKAROUND_MS) },
          endAt: { gt: new Date(body.startFrom.getTime() - ADJUST_LOOKAROUND_MS) },
          event: { status: { notIn: [EventStatus.CANCELLED, EventStatus.DELETED] } }
        },
        select: {
          id: true,
          eventId: true,
          placementId: true,
          standId: true,
          layoutId: true,
          startAt: true,
          endAt: true,
          layout: { select: { hangarId: true, name: true } },
          event: {
            select: {
              title: true,
              status: true,
              startAt: true,
              endAt: true,
              hangarId: true,
              virtualAircraft: true,
              aircraft: { select: { tailNumber: true, typeId: true } },
              primaryExtension: { select: { stationCode: true } },
              towSegments: { select: { startAt: true, endAt: true } }
            }
          }
        }
      }),
      app.prisma.eventStatusCatalog.findMany({ select: { code: true, sortOrder: true } })
    ]);
    const bodyTypeScoreByCode = optimization.bodyTypeScoreByCode;
    const statusOrder = new Map(statusCatalog.map((row) => [row.code, row.sortOrder]));

    const hangarIdSet = new Set(hangarsOrdered.map((h) => h.id));
    const priorityRules = await app.prisma.placementPriorityRule.findMany({
      where: {
        isActive: true,
        hangarId: { in: hangarsOrdered.map((h) => h.id) },
        OR: [
          { eventTypes: { none: {} } },
          { eventTypes: { some: { eventTypeId: body.eventTypeId } } }
        ],
        AND: [
          {
            OR: [
              { aircraftTypes: { none: {} } },
              { aircraftTypes: { some: { aircraftTypeId: body.aircraftTypeId } } }
            ]
          }
        ]
      },
      select: { id: true, hangarId: true, layoutId: true, standId: true, priorityScore: true }
    });
    const priorityByTarget = new Map<string, { score: number; ruleIds: string[] }>();
    for (const rule of priorityRules) {
      const key = `stand:${rule.standId}`;
      const current = priorityByTarget.get(key) ?? { score: 0, ruleIds: [] };
      current.score += rule.priorityScore;
      current.ruleIds.push(rule.id);
      priorityByTarget.set(key, current);
    }

    const priorityFor = (entry: Omit<StandEntry, "priorityScore" | "priorityRuleIds">) => {
      const keys = [`stand:${entry.standId}`];
      const matched = keys.map((key) => priorityByTarget.get(key)).filter((x): x is { score: number; ruleIds: string[] } => x != null);
      return {
        score: matched.reduce((sum, item) => sum + item.score, 0),
        ruleIds: matched.flatMap((item) => item.ruleIds).filter((id, pos, arr) => arr.indexOf(id) === pos)
      };
    };

    const standOrder: StandEntry[] = [];
    for (const lay of layoutsWithStands) {
      if (!hangarIdSet.has(lay.hangarId)) continue;
      for (const s of lay.stands) {
        const allowedAircraftTypeIds = s.allowedAircraftTypes.map((link) => link.aircraftTypeId);
        if (allowedAircraftTypeIds.length > 0 && !allowedAircraftTypeIds.includes(aircraftType.id)) continue;
        const baseEntry = { hangarId: lay.hangarId, layoutId: lay.id, standId: s.id };
        const priority = priorityFor(baseEntry);
        const bodyScore = bodyTypeScore(aircraftType.bodyType, bodyTypeScoreByCode);
        standOrder.push({
          ...baseEntry,
          priorityScore: priority.score + bodyScore.score,
          priorityRuleIds: priority.ruleIds,
          scoreDetails: [
            ...(priority.score > 0 ? [`Приоритет размещения: +${priority.score}`] : []),
            ...(bodyScore.score > 0 && bodyScore.label ? [`${bodyScore.label}: +${bodyScore.score}`] : [])
          ]
        });
      }
    }

    const busyByStand = new Map<string, Array<{ start: number; end: number }>>();
    const layoutLocksByHangar = new Map<string, Array<{ layoutId: string; start: number; end: number }>>();
    for (const r of reservations) {
      const arr = busyByStand.get(r.standId) ?? [];
      const towStarts = body.towBlocksStand ? r.event.towSegments.map((t) => t.startAt.getTime()) : [];
      const towEnds = body.towBlocksStand ? r.event.towSegments.map((t) => t.endAt.getTime()) : [];
      const start = Math.min(r.startAt.getTime(), ...towStarts);
      const end = Math.max(r.endAt.getTime(), ...towEnds);
      arr.push({ start, end });
      busyByStand.set(r.standId, arr);
      const locks = layoutLocksByHangar.get(r.layout.hangarId) ?? [];
      locks.push({ layoutId: r.layoutId, start, end });
      layoutLocksByHangar.set(r.layout.hangarId, locks);
    }
    for (const arr of busyByStand.values()) {
      arr.sort((a, b) => a.start - b.start);
    }
    for (const arr of layoutLocksByHangar.values()) {
      arr.sort((a, b) => a.start - b.start);
    }

    const hangarOrder = hangarsOrdered.map((h) => h.id);
    standOrder.sort((a, b) => {
      const ai = hangarOrder.indexOf(a.hangarId);
      const bi = hangarOrder.indexOf(b.hangarId);
      if (ai !== bi) return ai - bi;
      return (b.priorityScore ?? 0) - (a.priorityScore ?? 0);
    });
    const stationHangarIds = hangarIdsForStation(hangarsOrdered, body.stationCode);
    const stationScopedStands = stationHangarIds
      ? standOrder.filter((entry) => stationHangarIds.has(entry.hangarId))
      : standOrder;

    const titleBase = body.titleTemplate ?? eventType.name;
    const virtualLabel = (_i: number) => massAircraft?.tailNumber ?? VIRTUAL_AIRCRAFT_LABEL;

    let { placements: placementsPreview, unplaced: unplacedPreview } = await buildMassPlanPlacements({
      count: body.count,
      titleBase,
      virtualLabel,
      standOrder: stationScopedStands,
      busyByStand,
      layoutLocksByHangar,
      startFromMs,
      endToMs,
      tatMs,
      spacingMs,
      cadenceMs,
      scheduleMode: body.scheduleMode,
      placementMode: body.placementMode,
      preferredHangarIds,
      strictHangars: strictHangarSearch,
      towBeforeMs,
      towAfterMs,
      towBlocksStand: body.towBlocksStand
    });
    if (stationHangarIds && stationHangarIds.size === 0 && body.stationCode) {
      const message = massStationHangarMissMessage(body.stationCode);
      for (const item of unplacedPreview) item.warnings.unshift(message);
    }

    const standCatalog = standCatalogFromLayouts(layoutsWithStands);
    const placeNames = {
      hangar: new Map(hangarsOrdered.map((hangar) => [hangar.id, hangar.name])),
      layout: new Map(standCatalog.map((stand) => [stand.layoutId, stand.layoutName])),
      stand: new Map(standCatalog.map((stand) => [stand.standId, stand.standCode]))
    };
    const singleAdjust =
      body.placementMode === "draftOnConflict"
        ? { adjustments: [] as ExistingAdjustment[], placed: [] }
        : relocateExistingEvents({
            policy: optimization.policy,
            reservations: reservations.map((row) => toAdjustReservation(row, standCatalog, hangarsOrdered, statusOrder, body.towBlocksStand)),
            fixed: fixedFromPlacements(placementsPreview, body.towBlocksStand),
            jobs: unplacedPreview.map((item) => ({
              id: String(item.index),
              index: item.index,
              earliestMs: body.scheduleMode === "compact" ? startFromMs : item.intendedStartAt,
              latestStartMs: endToMs,
              fixedStart: body.scheduleMode === "fixedCadence",
              tatMs,
              towBeforeMs,
              towAfterMs,
              stands: stationScopedStands.map((entry) => ({ hangarId: entry.hangarId, layoutId: entry.layoutId, standId: entry.standId }))
            }))
          });
    const singlePlacedIds = new Set(singleAdjust.placed.map((item) => item.jobId));
    for (const placed of singleAdjust.placed) {
      const source = unplacedPreview.find((item) => String(item.index) === placed.jobId);
      if (!source) continue;
      placementsPreview.push(
        addTowFields(
          {
            index: source.index,
            title: source.title,
            label: source.label,
            startAt: placed.startMs,
            endAt: placed.endMs,
            hangarId: placed.hangarId,
            layoutId: placed.layoutId,
            standId: placed.standId,
            scheduledBy: body.scheduleMode,
            warnings: placed.viaAdjustment ? ["Размещено после корректировки уже стоящих событий"] : [],
            score: 0,
            scoreDetails: placed.viaAdjustment ? ["Корректировка существующих событий"] : []
          },
          towBeforeMs,
          towAfterMs,
          startFromMs
        )
      );
    }
    unplacedPreview = unplacedPreview.filter((item) => !singlePlacedIds.has(String(item.index)));
    const adjustmentDtos = serializeAdjustments(singleAdjust.adjustments, placeNames);

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        placements: placementsPreview.map((p) => {
          const startAt = new Date(p.startAt);
          const endAt = new Date(p.endAt);
          const budget = massBudgetWindow({
            fillBudgetFromSlot: body.fillBudgetFromSlot,
            startAt,
            endAt,
            budgetStartAt: body.budgetStartAt,
            budgetEndAt: body.budgetEndAt
          });
          return {
          ...p,
          startAt: startAt.toISOString(),
          endAt: endAt.toISOString(),
          budgetStartAt: budget.budgetStartAt?.toISOString() ?? null,
          budgetEndAt: budget.budgetEndAt?.toISOString() ?? null,
          actualStartAt: body.actualStartAt?.toISOString() ?? null,
          actualEndAt: body.actualEndAt?.toISOString() ?? null,
          towBeforeStartAt: p.towBeforeStartAt ? new Date(p.towBeforeStartAt).toISOString() : undefined,
          towBeforeEndAt: p.towBeforeEndAt ? new Date(p.towBeforeEndAt).toISOString() : undefined,
          towAfterStartAt: p.towAfterStartAt ? new Date(p.towAfterStartAt).toISOString() : undefined,
          towAfterEndAt: p.towAfterEndAt ? new Date(p.towAfterEndAt).toISOString() : undefined
          };
        }),
        unplaced: unplacedPreview.map((u) => ({
          ...u,
          intendedStartAt: new Date(u.intendedStartAt).toISOString()
        })),
        summary: {
          total: body.count,
          placed: placementsPreview.length,
          unplaced: unplacedPreview.length,
          createdTowsBefore: placementsPreview.filter((p) => p.towBeforeStartAt != null).length,
          createdTowsAfter: placementsPreview.filter((p) => p.towAfterStartAt != null).length,
          draftOnConflict: body.placementMode === "draftOnConflict",
          adjusted: adjustmentDtos.length
        },
        adjustments: adjustmentDtos,
        optimizationProfile: optimization.profile
      };
    }

    const virtualAircraftBase = {
      operatorId: body.operatorId,
      aircraftTypeId: body.aircraftTypeId
    };
    const sbId = sandboxIdFor(req);

    const result = await app.prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        await persistExistingAdjustments(tx, singleAdjust.adjustments, sbId);
        const created: Array<{
          eventId: string;
          label: string;
          title: string;
          startAt: Date;
          endAt: Date;
          budgetStartAt: Date | null;
          budgetEndAt: Date | null;
          actualStartAt: Date | null;
          actualEndAt: Date | null;
          hangarId: string | null;
          layoutId: string | null;
          standId: string | null;
          status: string;
          towBeforeStartAt?: Date;
          towBeforeEndAt?: Date;
          towAfterStartAt?: Date;
          towAfterEndAt?: Date;
        }> = [];

      for (let i = 0; i < body.count; i++) {
        const title = titleBase.includes("%") ? titleBase.replace("%", String(i + 1)) : `${titleBase} #${i + 1}`;
        const label = virtualLabel(i);
        const virtualAircraft = { ...virtualAircraftBase, label: VIRTUAL_AIRCRAFT_LABEL } as Prisma.InputJsonValue;

        const p = placementsPreview.find((x) => x.index === i);
        if (p) {
          const startAt = new Date(p.startAt);
          const endAt = new Date(p.endAt);
          const budget = massBudgetWindow({
            fillBudgetFromSlot: body.fillBudgetFromSlot,
            startAt,
            endAt,
            budgetStartAt: body.budgetStartAt,
            budgetEndAt: body.budgetEndAt
          });
          const location = resolveStandLocation({
            hangarId: p.hangarId,
            layoutId: p.layoutId,
            standId: p.standId
          });
          const ev = await tx.maintenanceEvent.create({
            data: {
              level: PlanningLevel.OPERATIONAL,
              status: EventStatus.PENDING_EXECUTOR_APPROVAL,
              planningKind: budget.planningKind,
              title,
              sandboxId: sbId,
              eventTypeId: body.eventTypeId,
              startAt,
              endAt,
              budgetStartAt: budget.budgetStartAt,
              budgetEndAt: budget.budgetEndAt,
              actualStartAt: body.actualStartAt ?? null,
              actualEndAt: body.actualEndAt ?? null,
              hangarId: location.hangarId,
              layoutId: location.layoutId,
              workshopId: workshopFields.workshopId,
              lineBase: workshopFields.lineBase,
              ...massAircraftWrite(massAircraft ?? null, virtualAircraft),
              ...massStationExtension(body.stationCode, sbId)
            }
          });
          const placement = await tx.eventPlacement.create({
            data: {
              eventId: ev.id,
              sandboxId: sbId,
              startAt,
              endAt,
              budgetStartAt: budget.budgetStartAt,
              budgetEndAt: budget.budgetEndAt,
              actualStartAt: body.actualStartAt ?? null,
              actualEndAt: body.actualEndAt ?? null,
              hangarId: location.hangarId,
              layoutId: location.layoutId,
              standId: location.standId,
              sortOrder: 0
            }
          });
          if (location.occupiesStand && location.layoutId && location.standId) {
            await lockOccupancy(tx, [
              standLockKey(sbId, location.standId),
              location.hangarId ? hangarLockKey(sbId, location.hangarId) : ""
            ]);
            await tx.standReservation.create({
              data: {
                eventId: ev.id,
                placementId: placement.id,
                sandboxId: sbId,
                layoutId: location.layoutId,
                standId: location.standId,
                startAt,
                endAt
              }
            });
          }
          const towRows = [
            p.towBeforeStartAt != null && p.towBeforeEndAt != null
              ? { eventId: ev.id, sandboxId: sbId, startAt: new Date(p.towBeforeStartAt), endAt: new Date(p.towBeforeEndAt) }
              : null,
            p.towAfterStartAt != null && p.towAfterEndAt != null
              ? { eventId: ev.id, sandboxId: sbId, startAt: new Date(p.towAfterStartAt), endAt: new Date(p.towAfterEndAt) }
              : null
          ].filter((row): row is { eventId: string; sandboxId: string | null; startAt: Date; endAt: Date } => row != null);
          if (towRows.length > 0) await tx.eventTow.createMany({ data: towRows });
          await tx.maintenanceEventAudit.create({
            data: {
              eventId: ev.id,
              sandboxId: sbId,
              action: EventAuditAction.CREATE,
              actor: getActor(req),
              reason: "Массовое планирование",
              changes: {
                massPlan: {
                  placed: true,
                  hangarId: location.hangarId,
                  layoutId: location.layoutId,
                  standId: location.standId,
                  scheduleMode: body.scheduleMode,
                  spacingHours: body.spacingHours,
                  cadenceHours: body.cadenceHours ?? null,
                  placementMode: body.placementMode,
                  strictHangars: body.strictHangars === true,
                  towBeforeMinutes: body.towBeforeMinutes,
                  towAfterMinutes: body.towAfterMinutes,
                  towBlocksStand: body.towBlocksStand,
                  stationCode: body.stationCode,
                  aircraftId: massAircraft?.id ?? null,
                  fillBudgetFromSlot: body.fillBudgetFromSlot,
                  budgetStartAt: budget.budgetStartAt?.toISOString() ?? null,
                  budgetEndAt: budget.budgetEndAt?.toISOString() ?? null,
                  actualStartAt: body.actualStartAt?.toISOString() ?? null,
                  actualEndAt: body.actualEndAt?.toISOString() ?? null,
                  score: p.score ?? 0,
                  scoreDetails: p.scoreDetails ?? [],
                  priorityRuleIds: p.priorityRuleIds ?? [],
                  warnings: p.warnings
                }
              }
            }
          });
          created.push({
            eventId: ev.id,
            label,
            title: ev.title,
            startAt,
            endAt,
            budgetStartAt: budget.budgetStartAt,
            budgetEndAt: budget.budgetEndAt,
            actualStartAt: body.actualStartAt ?? null,
            actualEndAt: body.actualEndAt ?? null,
            hangarId: location.hangarId,
            layoutId: location.layoutId,
            standId: location.standId,
            status: EventStatus.PENDING_EXECUTOR_APPROVAL,
            towBeforeStartAt: p.towBeforeStartAt != null ? new Date(p.towBeforeStartAt) : undefined,
            towBeforeEndAt: p.towBeforeEndAt != null ? new Date(p.towBeforeEndAt) : undefined,
            towAfterStartAt: p.towAfterStartAt != null ? new Date(p.towAfterStartAt) : undefined,
            towAfterEndAt: p.towAfterEndAt != null ? new Date(p.towAfterEndAt) : undefined
          });
        } else {
          const u = unplacedPreview.find((x) => x.index === i);
          const startAt = new Date(
            u?.intendedStartAt ??
              draftStartWithinWindow({
                preferredStartMs: startFromMs + i * (tatMs + spacingMs),
                startFromMs,
                endToMs,
                tatMs,
                spacingMs,
                cadenceMs,
                scheduleMode: body.scheduleMode,
                itemIndex: i
              })
          );
          const endAt = new Date(startAt.getTime() + tatMs);
          const budget = massBudgetWindow({
            fillBudgetFromSlot: body.fillBudgetFromSlot,
            startAt,
            endAt,
            budgetStartAt: body.budgetStartAt,
            budgetEndAt: body.budgetEndAt
          });
          const ev = await tx.maintenanceEvent.create({
            data: {
              level: PlanningLevel.OPERATIONAL,
              status: EventStatus.PENDING_EXECUTOR_APPROVAL,
              planningKind: budget.planningKind,
              title,
              sandboxId: sbId,
              eventTypeId: body.eventTypeId,
              startAt,
              endAt,
              budgetStartAt: budget.budgetStartAt,
              budgetEndAt: budget.budgetEndAt,
              actualStartAt: body.actualStartAt ?? null,
              actualEndAt: body.actualEndAt ?? null,
              hangarId: null,
              layoutId: null,
              workshopId: workshopFields.workshopId,
              lineBase: workshopFields.lineBase,
              ...massAircraftWrite(massAircraft ?? null, virtualAircraft),
              ...massStationExtension(body.stationCode, sbId)
            }
          });
          await tx.maintenanceEventAudit.create({
            data: {
              eventId: ev.id,
              sandboxId: sbId,
              action: EventAuditAction.CREATE,
              actor: getActor(req),
              reason: "Массовое планирование (черновик — не поместилось в период)",
              changes: {
                massPlan: {
                  placed: false,
                  draft: true,
                  scheduleMode: body.scheduleMode,
                  spacingHours: body.spacingHours,
                  cadenceHours: body.cadenceHours ?? null,
                  placementMode: body.placementMode,
                  strictHangars: body.strictHangars === true,
                  towBeforeMinutes: body.towBeforeMinutes,
                  towAfterMinutes: body.towAfterMinutes,
                  towBlocksStand: body.towBlocksStand,
                  stationCode: body.stationCode,
                  aircraftId: massAircraft?.id ?? null,
                  fillBudgetFromSlot: body.fillBudgetFromSlot,
                  budgetStartAt: budget.budgetStartAt?.toISOString() ?? null,
                  budgetEndAt: budget.budgetEndAt?.toISOString() ?? null,
                  actualStartAt: body.actualStartAt?.toISOString() ?? null,
                  actualEndAt: body.actualEndAt?.toISOString() ?? null,
                  warnings: u?.warnings ?? []
                }
              }
            }
          });
          created.push({
            eventId: ev.id,
            label,
            title: ev.title,
            startAt,
            endAt,
            budgetStartAt: budget.budgetStartAt,
            budgetEndAt: budget.budgetEndAt,
            actualStartAt: body.actualStartAt ?? null,
            actualEndAt: body.actualEndAt ?? null,
            hangarId: null,
            layoutId: null,
            standId: null,
            status: EventStatus.PENDING_EXECUTOR_APPROVAL
          });
        }
      }

      return created;
      },
      MASS_PLAN_TRANSACTION_OPTIONS
    );

    noteBulk(req, sandboxIdFor(req));
    return {
      ok: true,
      dryRun: false,
      created: result.length,
      placed: result.filter((r) => r.standId != null || r.hangarId != null).length,
      unplaced: result.filter((r) => r.standId == null && r.hangarId == null).length,
      createdTowsBefore: result.filter((r) => r.towBeforeStartAt != null).length,
      createdTowsAfter: result.filter((r) => r.towAfterStartAt != null).length,
      adjusted: adjustmentDtos.length,
      adjustments: adjustmentDtos,
      optimizationProfile: optimization.profile,
      events: result.map((r) => ({
        ...r,
        startAt: r.startAt.toISOString(),
        endAt: r.endAt.toISOString(),
        budgetStartAt: r.budgetStartAt?.toISOString() ?? null,
        budgetEndAt: r.budgetEndAt?.toISOString() ?? null,
        actualStartAt: r.actualStartAt?.toISOString() ?? null,
        actualEndAt: r.actualEndAt?.toISOString() ?? null,
        towBeforeStartAt: r.towBeforeStartAt?.toISOString(),
        towBeforeEndAt: r.towBeforeEndAt?.toISOString(),
        towAfterStartAt: r.towAfterStartAt?.toISOString(),
        towAfterEndAt: r.towAfterEndAt?.toISOString()
      }))
    };
  });

  app.post("/batch", async (req) => {
    assertCanWriteEvent(req);

    const zBatchItem = z
      .object({
        tatHours: z.number().positive().max(8760),
        operatorId: zUuid,
        aircraftTypeId: zUuid,
        eventTypeId: zUuid,
        workshopId: zOptionalWorkshopId,
        lineBase: zOptionalLineBase,
        count: z.number().int().min(1).max(200),
        startFrom: z.string().transform((s) => new Date(s)),
        endTo: z.string().transform((s) => new Date(s)),
        titleTemplate: z.string().trim().min(1).max(200).optional(),
        spacingHours: z.number().min(0).max(8760).optional().default(0),
        scheduleMode: z.enum(["compact", "sequential", "fixedCadence"]).optional().default("compact"),
        cadenceHours: z.number().positive().max(8760).optional(),
        stationCode: zOptionalStation,
        aircraftId: zOptionalAircraftId
      })
      .refine((v) => Number.isFinite(v.startFrom.getTime()), { message: UserMsg.INVALID_DATE })
      .refine((v) => Number.isFinite(v.endTo.getTime()), { message: UserMsg.INVALID_DATE })
      .refine((v) => v.endTo >= v.startFrom, { message: UserMsg.END_AFTER_START })
      .refine((v) => v.scheduleMode !== "fixedCadence" || (v.cadenceHours ?? 0) > 0, {
        message: UserMsg.CADENCE_REQUIRED
      });

    const body = z
      .object({
        items: z.array(zBatchItem).min(1),
        hangarIds: z.array(zUuid).optional(),
        strictHangars: z.boolean().optional(),
        placementMode: z.enum(["auto", "preferredHangars", "draftOnConflict"]).optional().default("auto"),
        budgetStartAt: zDateTime.nullable().optional(),
        budgetEndAt: zDateTime.nullable().optional(),
        actualStartAt: zDateTime.nullable().optional(),
        actualEndAt: zDateTime.nullable().optional(),
        towBeforeMinutes: z.number().int().min(0).max(24 * 60).optional().default(0),
        towAfterMinutes: z.number().int().min(0).max(24 * 60).optional().default(0),
        towBlocksStand: z.boolean().optional().default(false),
        fillBudgetFromSlot: z.boolean().optional().default(false),
        solverMode: z.enum(["ortools", "hybrid", "heuristic"]).optional().default("ortools"),
        optimizationProfileId: zUuid.nullable().optional(),
        dryRun: z.boolean().optional()
      })
      .refine((v) => Boolean(v.budgetStartAt) === Boolean(v.budgetEndAt), { message: UserMsg.BUDGET_BOTH_DATES })
      .refine((v) => !v.budgetStartAt || !v.budgetEndAt || v.budgetEndAt > v.budgetStartAt, {
        message: UserMsg.BUDGET_END_AFTER_START
      })
      .refine((v) => Boolean(v.actualStartAt) === Boolean(v.actualEndAt), { message: UserMsg.ACTUAL_BOTH_DATES })
      .refine((v) => !v.actualStartAt || !v.actualEndAt || v.actualEndAt > v.actualStartAt, {
        message: UserMsg.ACTUAL_END_AFTER_START
      })
      .parse(req.body);

    const dryRun = Boolean(body.dryRun);
    const optimization = await loadMassOptimization(app.prisma, body.optimizationProfileId ?? null);
    if (optimization.missing) throw app.httpErrors.badRequest("Профиль оптимизации не найден");
    const workshopFieldsByRow = await resolveMassWorkshopFieldsMany(app.prisma, app, body.items);
    const aircraftByRow = await resolveMassAircraftMany(
      app.prisma,
      (message) => app.httpErrors.badRequest(message),
      body.items
    );
    const towBeforeMs = body.towBeforeMinutes * 60 * 1000;
    const towAfterMs = body.towAfterMinutes * 60 * 1000;
    const blockBefore = body.towBlocksStand ? towBeforeMs : 0;
    const blockAfter = body.towBlocksStand ? towAfterMs : 0;
    const minStart = new Date(Math.min(...body.items.map((item) => item.startFrom.getTime())));
    const maxEnd = new Date(
      Math.max(...body.items.map((item) => item.endTo.getTime() + item.tatHours * 60 * 60 * 1000 + towAfterMs))
    );
    const aircraftTypeIds = Array.from(new Set(body.items.map((item) => item.aircraftTypeId)));
    const eventTypeIds = Array.from(new Set(body.items.map((item) => item.eventTypeId)));
    const { hangarsOrdered, preferredHangarIds, strictHangarSearch, layoutHangarIds } = await loadMassHangars(app.prisma, body);

    const [eventTypes, aircraftTypes, allWideAircraftTypes, layoutsWithStands, reservations, priorityRules, statusCatalog] = await Promise.all([
      app.prisma.eventType.findMany({ where: { id: { in: eventTypeIds } } }),
      app.prisma.aircraftType.findMany({ where: { id: { in: aircraftTypeIds } } }),
      app.prisma.aircraftType.findMany({ where: { bodyType: "WIDE_BODY" }, select: { id: true } }),
      (async () => {
        const hid = layoutHangarIds;
        if (hid.length === 0) return [];
        const layouts = await app.prisma.hangarLayout.findMany({
          where: { hangarId: { in: hid }, isActive: true },
          include: {
            stands: {
              where: { isActive: true },
              select: { id: true, code: true, allowedAircraftTypes: { select: { aircraftTypeId: true } } },
              orderBy: [{ code: "asc" }]
            }
          }
        });
        const orderIdx = (id: string) => hid.indexOf(id);
        layouts.sort((a, b) => orderIdx(a.hangarId) - orderIdx(b.hangarId));
        return layouts;
      })(),
      app.prisma.standReservation.findMany({
        where: {
          ...sandboxFilter(req),
          startAt: { lt: new Date(maxEnd.getTime() + ADJUST_LOOKAROUND_MS) },
          endAt: { gt: new Date(minStart.getTime() - ADJUST_LOOKAROUND_MS) },
          event: { status: { notIn: [EventStatus.CANCELLED, EventStatus.DELETED] } }
        },
        select: {
          id: true,
          eventId: true,
          placementId: true,
          standId: true,
          layoutId: true,
          startAt: true,
          endAt: true,
          stand: { select: { code: true } },
          layout: { select: { hangarId: true, name: true } },
          event: {
            select: {
              title: true,
              status: true,
              startAt: true,
              endAt: true,
              hangarId: true,
              virtualAircraft: true,
              aircraft: { select: { tailNumber: true, typeId: true } },
              primaryExtension: { select: { stationCode: true } },
              towSegments: { select: { startAt: true, endAt: true } }
            }
          }
        }
      }),
      app.prisma.placementPriorityRule.findMany({
        where: { isActive: true },
        include: {
          eventTypes: { select: { eventTypeId: true } },
          aircraftTypes: { select: { aircraftTypeId: true } }
        }
      }),
      app.prisma.eventStatusCatalog.findMany({ select: { code: true, sortOrder: true } })
    ]);
    const bodyTypeScoreByCode = optimization.bodyTypeScoreByCode;
    const statusOrder = new Map(statusCatalog.map((row) => [row.code, row.sortOrder]));
    const wideBodyPlacementScore = bodyTypeScoreByCode.get("wide_body_placement_priority") ?? BODY_TYPE_SCORE_FALLBACK.WIDE_BODY;

    const eventTypeById = new Map(eventTypes.map((eventType) => [eventType.id, eventType]));
    const aircraftTypeById = new Map(aircraftTypes.map((aircraftType) => [aircraftType.id, aircraftType]));
    for (const item of body.items) {
      const eventType = eventTypeById.get(item.eventTypeId);
      if (!eventType) throw app.httpErrors.badRequest(`Не найден тип события: ${item.eventTypeId}`);
      if (!eventType.isActive) throw app.httpErrors.badRequest(`Тип события «${eventType.name}» неактивен`);
      if (!aircraftTypeById.has(item.aircraftTypeId)) throw app.httpErrors.badRequest(`Не найден тип ВС: ${item.aircraftTypeId}`);
    }

    const hangarOrder = hangarsOrdered.map((h) => h.id);
    const hangarIdSet = new Set(hangarOrder);
    const allStands: StandEntry[] = [];
    for (const lay of layoutsWithStands) {
      if (!hangarIdSet.has(lay.hangarId)) continue;
      for (const stand of lay.stands) allStands.push({ hangarId: lay.hangarId, layoutId: lay.id, standId: stand.id });
    }

    const busyByStand = new Map<string, Array<{ start: number; end: number }>>();
    const layoutLocksByHangar = new Map<string, Array<{ layoutId: string; start: number; end: number }>>();
    for (const reservation of reservations) {
      const arr = busyByStand.get(reservation.standId) ?? [];
      const towStarts = body.towBlocksStand ? reservation.event.towSegments.map((t) => t.startAt.getTime()) : [];
      const towEnds = body.towBlocksStand ? reservation.event.towSegments.map((t) => t.endAt.getTime()) : [];
      const start = Math.min(reservation.startAt.getTime(), ...towStarts);
      const end = Math.max(reservation.endAt.getTime(), ...towEnds);
      arr.push({ start, end });
      busyByStand.set(reservation.standId, arr);
      const locks = layoutLocksByHangar.get(reservation.layout.hangarId) ?? [];
      locks.push({ layoutId: reservation.layoutId, start, end });
      layoutLocksByHangar.set(reservation.layout.hangarId, locks);
    }
    for (const arr of busyByStand.values()) arr.sort((a, b) => a.start - b.start);
    for (const arr of layoutLocksByHangar.values()) arr.sort((a, b) => a.start - b.start);

    const standMeta = new Map<string, { aircraftTypeIds: string[] }>();
    for (const layout of layoutsWithStands) {
      for (const stand of layout.stands) {
        standMeta.set(stand.id, { aircraftTypeIds: stand.allowedAircraftTypes.map((link) => link.aircraftTypeId) });
      }
    }
    const hangarNameById = new Map(hangarsOrdered.map((hangar) => [hangar.id, hangar.name]));
    const layoutNameById = new Map(layoutsWithStands.map((layout) => [layout.id, layout.name]));
    const standCodeById = new Map<string, string>();
    for (const layout of layoutsWithStands) {
      for (const stand of layout.stands) standCodeById.set(stand.id, stand.code);
    }
    const busyCtx: StandBusyContext = { busyByStand, layoutLocksByHangar, blockBefore, blockAfter };
    const reservationSnapshots: MassReservationSnapshot[] = reservations.map((reservation) => {
      const towStarts = body.towBlocksStand ? reservation.event.towSegments.map((segment) => segment.startAt.getTime()) : [];
      const towEnds = body.towBlocksStand ? reservation.event.towSegments.map((segment) => segment.endAt.getTime()) : [];
      const startMs = Math.min(reservation.startAt.getTime(), ...(towStarts.length ? towStarts : [reservation.startAt.getTime()]));
      const endMs = Math.max(reservation.endAt.getTime(), ...(towEnds.length ? towEnds : [reservation.endAt.getTime()]));
      return {
        id: reservation.id,
        eventId: reservation.eventId,
        standId: reservation.standId,
        layoutId: reservation.layoutId,
        startMs,
        endMs,
        standCode: reservation.stand.code,
        hangarId: reservation.layout.hangarId,
        layoutName: reservation.layout.name,
        eventTitle: reservation.event.title,
        aircraftLabel: massEventAircraftLabel(reservation.event),
        aircraftTypeId: massEventAircraftTypeId(reservation.event)
      };
    });
    const layoutSwitchSuggestions = buildLayoutSwitchSuggestions({
      reservations: reservationSnapshots,
      layoutsWithStands,
      hangarNameById,
      busyByStand,
      layoutLocksByHangar
    });

    const priorityFor = (entry: StandEntry, eventTypeId: string, aircraftTypeId: string) => {
      const matched = priorityRules.filter((rule) => {
        if (rule.standId !== entry.standId) return false;
        const eventOk = rule.eventTypes.length === 0 || rule.eventTypes.some((link) => link.eventTypeId === eventTypeId);
        const aircraftOk = rule.aircraftTypes.length === 0 || rule.aircraftTypes.some((link) => link.aircraftTypeId === aircraftTypeId);
        return eventOk && aircraftOk;
      });
      return {
        score: matched.reduce((sum, rule) => sum + rule.priorityScore, 0),
        ruleIds: matched.map((rule) => rule.id)
      };
    };

    const wideAircraftTypeIds = new Set(allWideAircraftTypes.map((aircraftType) => aircraftType.id));

    const jobs: BatchPlanningJob[] = [];
    let flatIndex = 0;
    /** Цепочка «Последовательно» идёт по всем строкам batch, а не только внутри count одной строки. */
    let sequentialCursorMs: number | null = null;

    for (const [itemIndex, item] of body.items.entries()) {
      if (itemIndex > 0 && itemIndex % 2 === 0) await yieldToEventLoop();
      const eventType = eventTypeById.get(item.eventTypeId)!;
      const aircraftType = aircraftTypeById.get(item.aircraftTypeId)!;
      const tatMs = item.tatHours * 60 * 60 * 1000;
      const spacingMs = item.spacingHours * 60 * 60 * 1000;
      const cadenceMs = item.cadenceHours ? item.cadenceHours * 60 * 60 * 1000 : null;
      const titleBase = item.titleTemplate ?? eventType.name;
      const stationHangarIds = hangarIdsForStation(hangarsOrdered, item.stationCode);
      const placementBlockReason =
        stationHangarIds != null && stationHangarIds.size === 0 && item.stationCode
          ? massStationHangarMissMessage(item.stationCode)
          : null;
      const compatibleEntries = allStands
        .filter((entry) => {
          if (stationHangarIds && !stationHangarIds.has(entry.hangarId)) return false;
          const allowed = standMeta.get(entry.standId)?.aircraftTypeIds ?? [];
          return allowed.length === 0 || allowed.includes(item.aircraftTypeId);
        })
        .map((entry) => {
          const priority = priorityFor(entry, item.eventTypeId, item.aircraftTypeId);
          const bodyScore = bodyTypeScore(aircraftType.bodyType, bodyTypeScoreByCode);
          const allowed = standMeta.get(entry.standId)?.aircraftTypeIds ?? [];
          const reserveWidePenalty = wideBodyReservePenalty(aircraftType.bodyType, allowed, wideAircraftTypeIds, wideBodyPlacementScore);
          const priorityScore = priority.score + bodyScore.score + reserveWidePenalty;
          return {
            ...entry,
            priorityScore,
            priorityRuleIds: priority.ruleIds,
            scoreDetails: [
              ...(priority.score > 0 ? [`Приоритет размещения: +${priority.score}`] : []),
              ...(bodyScore.score > 0 && bodyScore.label ? [`${bodyScore.label}: +${bodyScore.score}`] : []),
              ...(reserveWidePenalty !== 0 ? [`Резерв wide-body места: ${reserveWidePenalty}`] : [])
            ]
          };
        })
        .sort((a, b) => {
          const ai = hangarOrder.indexOf(a.hangarId);
          const bi = hangarOrder.indexOf(b.hangarId);
          if (ai !== bi) return ai - bi;
          return (b.priorityScore ?? 0) - (a.priorityScore ?? 0);
        });
      const maxPriorityScore = compatibleEntries.reduce((maxScore, entry) => Math.max(maxScore, entry.priorityScore ?? 0), Number.NEGATIVE_INFINITY);

      for (let i = 0; i < item.count; i++) {
        let nominalStartAt = item.startFrom.getTime();
        if (item.scheduleMode === "fixedCadence") {
          nominalStartAt = item.startFrom.getTime() + i * (cadenceMs ?? tatMs + spacingMs);
        } else if (item.scheduleMode === "sequential") {
          nominalStartAt = Math.max(item.startFrom.getTime(), sequentialCursorMs ?? item.startFrom.getTime());
          sequentialCursorMs = nominalStartAt + tatMs + spacingMs;
        }
        jobs.push({
          flatIndex,
          rowIndex: itemIndex,
          itemIndex: i,
          operatorId: item.operatorId,
          aircraftTypeId: item.aircraftTypeId,
          eventTypeId: item.eventTypeId,
          title: titleBase.includes("%") ? titleBase.replace("%", String(i + 1)) : `${titleBase} #${i + 1}`,
          label: aircraftByRow[itemIndex]?.tailNumber ?? VIRTUAL_AIRCRAFT_LABEL,
          startFromMs: item.startFrom.getTime(),
          endToMs: item.endTo.getTime(),
          tatMs,
          spacingMs,
          cadenceMs,
          scheduleMode: item.scheduleMode,
          nominalStartAt,
          bodyType: aircraftType.bodyType,
          compatibleEntries,
          placementBlockReason,
          candidateCount: compatibleEntries.length,
          maxPriorityScore: Number.isFinite(maxPriorityScore) ? maxPriorityScore : 0,
          windowSlackMs: item.endTo.getTime() - nominalStartAt
        });
        flatIndex += 1;
      }
    }

    const assembleDiagnostics = async (params: {
      solverMode: BatchSolverMode;
      solverEngine: "heuristic" | "ortools";
      solverStatus: string | null;
      fallbackReason: string | null;
      optimizedJobIds: Set<number>;
      assignmentCount: number;
      layoutPairChecks: number;
      heuristicOnlyJobs: number;
      placements: BatchPlacementPreview[];
      unplaced: BatchUnplacedPreview[];
      candidateMetaByJob: Map<number, ReturnType<typeof selectOrToolsCandidateEntries>>;
      orToolsSelection?: Map<string, boolean>;
    }): Promise<SolverDiagnosticsPayload> => {
      const placementByJob = new Map(params.placements.map((placement) => [placement.index, placement]));
      const unplacedByJob = new Map(params.unplaced.map((item) => [item.index, item]));
      const jobRows: SolverJobDiagnosticRow[] = [];
      const standRows: SolverStandDiagnosticRow[] = [];

      for (const job of jobs) {
        if (jobRows.length > 0 && jobRows.length % 12 === 0) await yieldToEventLoop();
        const meta =
          params.candidateMetaByJob.get(job.flatIndex) ??
          selectOrToolsCandidateEntries(job, busyCtx, OR_TOOLS_SCHEDULING_MAX_STANDS_PER_JOB);
        const placement = placementByJob.get(job.flatIndex);
        const unplacedItem = unplacedByJob.get(job.flatIndex);
        const aircraftType = aircraftTypeById.get(job.aircraftTypeId)?.name ?? job.aircraftTypeId;
        const eventType = eventTypeById.get(job.eventTypeId)?.name ?? job.eventTypeId;
        const sentToOrTools = params.solverEngine === "ortools" && params.optimizedJobIds.has(job.flatIndex);
        const feasibleCount = meta.ranked.filter((row) => row.slotInWindow).length;
        const freeEntryIds = new Set(meta.ranked.filter((row) => row.slotInWindow).map((row) => row.entry.standId));
        const scoreSummary = bestScoreSummary(job.compatibleEntries, freeEntryIds);
        const freeCandidates = meta.ranked
          .filter((row) => row.slotInWindow)
          .sort(
            (a, b) =>
              (b.entry.priorityScore ?? 0) - (a.entry.priorityScore ?? 0) ||
              (a.firstFreeAt ?? Number.MAX_SAFE_INTEGER) - (b.firstFreeAt ?? Number.MAX_SAFE_INTEGER)
          );
        const selectedCandidate =
          placement == null
            ? null
            : freeCandidates.find((row) => row.entry.standId === placement.standId && row.entry.layoutId === placement.layoutId) ?? null;
        const selectedCandidateRank =
          selectedCandidate == null ? null : freeCandidates.findIndex((row) => row.entry.standId === selectedCandidate.entry.standId) + 1;
        const betterFreeCandidates =
          selectedCandidate == null ? 0 : freeCandidates.filter((row) => (row.entry.priorityScore ?? 0) > (selectedCandidate.entry.priorityScore ?? 0)).length;
        const topAlternatives = freeCandidates
          .filter((row) => placement == null || row.entry.standId !== placement.standId || row.entry.layoutId !== placement.layoutId)
          .slice(0, 3)
          .map((row) => {
            const firstFreeAt = row.firstFreeAt == null ? "—" : new Date(row.firstFreeAt).toISOString();
            return `${hangarNameById.get(row.entry.hangarId) ?? row.entry.hangarId}/${layoutNameById.get(row.entry.layoutId) ?? row.entry.layoutId}/${standCodeById.get(row.entry.standId) ?? row.entry.standId}: score ${row.entry.priorityScore ?? 0}, старт ${firstFreeAt}`;
          })
          .join("; ");
        const decisionReason = placement
          ? selectedCandidateRank === 1
            ? `Выбран лучший свободный кандидат по score (${placement.score ?? "—"}), при равенстве учитывался более ранний старт`
            : `Выбран кандидат ранга ${selectedCandidateRank ?? "?"} из ${freeCandidates.length}; ${betterFreeCandidates} свободных кандидатов имеют более высокий score, но итоговое решение учитывает глобальные ограничения solver`
          : freeCandidates.length > 0
            ? `Не размещено, хотя есть ${freeCandidates.length} свободных кандидатов; решение solver оставило событие черновиком`
            : "Не размещено: нет свободного кандидата в выбранном окне с учётом схем и занятости";
        jobRows.push({
          flatIndex: job.flatIndex,
          label: job.label,
          title: job.title,
          aircraftType,
          eventType,
          scheduleMode: job.scheduleMode,
          periodFrom: new Date(job.startFromMs).toISOString(),
          periodTo: new Date(job.endToMs).toISOString(),
          tatHours: job.tatMs / (60 * 60 * 1000),
          intendedStartAt: new Date(batchJobIntendedStartMs(job)).toISOString(),
          compatibleStandsTotal: job.compatibleEntries.length,
          feasibleStandsTotal: feasibleCount,
          orToolsCandidates: meta.entries.length,
          sentToOrTools,
          placed: Boolean(placement),
          placementHangar: placement ? hangarNameById.get(placement.hangarId) ?? placement.hangarId : null,
          placementStand: placement ? standCodeById.get(placement.standId) ?? placement.standId : null,
          placementScore: placement?.score ?? null,
          bestCandidateScore: scoreSummary.bestCandidateScore ?? null,
          bestFreeCandidateScore: scoreSummary.bestFreeCandidateScore ?? null,
          selectedCandidateRank,
          betterFreeCandidates,
          decisionReason,
          topAlternatives,
          solverOutcome: placement ? "размещено" : sentToOrTools ? "OR-Tools не выбрал" : "эвристика / вне OR-Tools",
          unplacedReason: unplacedItem?.warnings?.join("; ") ?? null
        });

        for (const row of meta.ranked) {
          const selectionKey = `${job.flatIndex}:${row.entry.standId}`;
          standRows.push({
            flatIndex: job.flatIndex,
            label: job.label,
            hangarId: row.entry.hangarId,
            hangarName: hangarNameById.get(row.entry.hangarId) ?? row.entry.hangarId,
            layoutId: row.entry.layoutId,
            layoutName: layoutNameById.get(row.entry.layoutId) ?? row.entry.layoutId,
            standId: row.entry.standId,
            standCode: standCodeById.get(row.entry.standId) ?? row.entry.standId,
            priorityScore: row.entry.priorityScore ?? 0,
            slotInWindow: row.slotInWindow,
            firstFreeAt: row.firstFreeAt == null ? null : new Date(row.firstFreeAt).toISOString(),
            inOrToolsModel: row.inModel && sentToOrTools,
            excludedReason: row.excludedReason,
            orToolsSelected:
              params.orToolsSelection && sentToOrTools && row.inModel ? params.orToolsSelection.get(selectionKey) ?? false : null,
            layoutLockBlocks: row.layoutLockBlocks,
            standBusyBlocksInWindow: row.standBusyInWindow
          });
        }
      }

      return {
        solverMode: params.solverMode,
        solverEngine: params.solverEngine,
        solverStatus: params.solverStatus,
        fallbackReason: params.fallbackReason,
        optimizedJobs: params.optimizedJobIds.size,
        heuristicOnlyJobs: params.heuristicOnlyJobs,
        assignmentCount: params.assignmentCount,
        layoutPairChecks: params.layoutPairChecks,
        jobs: jobRows,
        standCandidates: standRows,
        layoutSwitchSuggestions,
        alternativeScenarios: buildAlternativeScenarios({
          jobs,
          placements: params.placements,
          reservations: reservationSnapshots,
          layoutsWithStands,
          hangarNameById,
          busyByStand,
          blockBefore,
          blockAfter
        })
      };
    };

    const runHeuristicSolver = async (): Promise<BatchSolverResult> => {
      const placements: BatchPlacementPreview[] = [];
      const unplaced: BatchUnplacedPreview[] = [];
      const localBusyWork = new Map<string, Array<{ start: number; end: number }>>();
      for (const [standId, busy] of busyByStand.entries()) localBusyWork.set(standId, [...busy]);
      const localLayoutLocksWork = new Map<string, Array<{ layoutId: string; start: number; end: number }>>();
      for (const [hangarId, locks] of layoutLocksByHangar.entries()) localLayoutLocksWork.set(hangarId, [...locks]);
      let nextSequentialStart: number | null = null;

      const addLocalBusy = (standId: string, start: number, end: number) => {
        const arr = localBusyWork.get(standId) ?? [];
        arr.push({ start: body.towBlocksStand ? start - towBeforeMs : start, end: body.towBlocksStand ? end + towAfterMs : end });
        arr.sort((a, b) => a.start - b.start);
        localBusyWork.set(standId, arr);
      };
      const addLocalLayoutLock = (entry: StandEntry, start: number, end: number) => {
        const arr = localLayoutLocksWork.get(entry.hangarId) ?? [];
        arr.push({ layoutId: entry.layoutId, start: body.towBlocksStand ? start - towBeforeMs : start, end: body.towBlocksStand ? end + towAfterMs : end });
        arr.sort((a, b) => a.start - b.start);
        localLayoutLocksWork.set(entry.hangarId, arr);
      };

      const candidateMetaByJob = new Map<number, ReturnType<typeof selectOrToolsCandidateEntries>>();

      for (const job of [...jobs].sort((a, b) => a.flatIndex - b.flatIndex)) {
        if (placements.length + unplaced.length > 0 && (placements.length + unplaced.length) % 8 === 0) await yieldToEventLoop();
        const decisionCtx = { busyByStand: localBusyWork, layoutLocksByHangar: localLayoutLocksWork, blockBefore, blockAfter };
        candidateMetaByJob.set(job.flatIndex, selectOrToolsCandidateEntries(job, decisionCtx, OR_TOOLS_SCHEDULING_MAX_STANDS_PER_JOB));
        const intendedStart = batchJobIntendedStartMs(job, nextSequentialStart);
        const picked = pickBestPlacementCandidate(
          job.compatibleEntries,
          (entry) => {
            const standBusy = localBusyWork.get(entry.standId) ?? [];
            const incompatibleLayoutLocks = (localLayoutLocksWork.get(entry.hangarId) ?? []).filter((lock) => lock.layoutId !== entry.layoutId);
            const busy = [...standBusy, ...incompatibleLayoutLocks].sort((a, b) => a.start - b.start);
            const slot =
              body.placementMode === "draftOnConflict"
                ? isEventStartFree(busy, intendedStart, job.tatMs, blockBefore, blockAfter)
                  ? intendedStart
                  : null
                : findFirstEventStart(busy, intendedStart, job.tatMs, job.endToMs, blockBefore, blockAfter);
            if (slot == null || slot > job.endToMs) return null;
            return slot;
          },
          { preferredHangarIds, strict: strictHangarSearch }
        );

        if (picked == null) {
          const scoreSummary = unplacedScoreSummary(job, { busyByStand: localBusyWork, layoutLocksByHangar: localLayoutLocksWork, blockBefore, blockAfter });
        const draftStartAt = batchJobDraftStartMs(job, intendedStart);
        const warnings = [
          job.placementBlockReason ??
            (body.placementMode === "draftOnConflict"
              ? "Целевой слот занят, событие будет создано черновиком"
              : strictHangarSearch
                ? "Не найден свободный слот в выбранных ангарах"
                : "Не найден свободный слот в выбранном периоде")
        ];
        if (draftStartAt !== intendedStart) warnings.push("Время черновика назначено внутри выбранного периода");
          unplaced.push({
            index: job.flatIndex,
            rowIndex: job.rowIndex,
            itemIndex: job.itemIndex,
            operatorId: job.operatorId,
            aircraftTypeId: job.aircraftTypeId,
            eventTypeId: job.eventTypeId,
            title: job.title,
            label: job.label,
          intendedStartAt: draftStartAt,
          warnings,
            ...scoreSummary
          });
          if (job.scheduleMode === "sequential") nextSequentialStart = intendedStart + job.tatMs + job.spacingMs;
          continue;
        }

        const bestEntry = picked.entry;
        const bestStart = picked.slot;
        const endAt = bestStart + job.tatMs;
        placements.push(buildBatchPlacement(job, bestEntry, bestStart, towBeforeMs, towAfterMs, preferredHangarIds));
        addLocalBusy(bestEntry.standId, bestStart, endAt);
        addLocalLayoutLock(bestEntry, bestStart, endAt);
        if (job.scheduleMode === "sequential") nextSequentialStart = endAt + job.spacingMs;
      }

      placements.sort((a, b) => a.index - b.index);
      unplaced.sort((a, b) => a.index - b.index);
      return {
        placements,
        unplaced,
        solver: "heuristic",
        diagnostics: await assembleDiagnostics({
          solverMode: body.solverMode,
          solverEngine: "heuristic",
          solverStatus: null,
          fallbackReason: null,
          optimizedJobIds: new Set(),
          assignmentCount: 0,
          layoutPairChecks: 0,
          heuristicOnlyJobs: jobs.length,
          placements,
          unplaced,
          candidateMetaByJob
        })
      };
    };

    const runOrToolsSolver = async (solverMode: BatchSolverMode): Promise<BatchSolverResult | null> => {
      if (body.placementMode === "draftOnConflict") throw new Error("OR-Tools пропущен: режим draftOnConflict требует фиксированного целевого старта");
      const { CpModel, CpSolver, CpSat, LinearExpr, isWorkerBridgeAvailable } = (await import("or-tools-wasm/cp-sat")) as any;
      if (typeof isWorkerBridgeAvailable === "function" && !isWorkerBridgeAvailable()) {
        throw new Error("OR-Tools worker недоступен, расчёт на главном потоке заблокировал бы сервис");
      }
      CpSat.setWorkerBridgeEnabled(true);

      const placements: BatchPlacementPreview[] = [];
      const unplaced: BatchUnplacedPreview[] = [];
      const useHeuristicFallback = solverMode === "hybrid";
      const heuristicSeed = await runHeuristicSolver();
      const heuristicPlacementByJob = new Map(heuristicSeed.placements.map((placement) => [placement.index, placement]));
      const sortedJobs = [...jobs].sort(compareBatchPlanningJobs);
      const optimizedJobIds = new Set(
        sortedJobs
          .filter(shouldOptimizeWithOrTools)
          .slice(0, OR_TOOLS_MAX_OPTIMIZED_JOBS)
          .map((job) => job.flatIndex)
      );
      const optimizedJobs = solverMode === "ortools" ? sortedJobs : sortedJobs.filter((job) => optimizedJobIds.has(job.flatIndex));
      const heuristicOnlyJobs = solverMode === "ortools" ? [] : sortedJobs.filter((job) => !optimizedJobIds.has(job.flatIndex));
      if (optimizedJobs.length === 0) throw new Error("OR-Tools пропущен: нет дефицитных или широкофюзеляжных событий для оптимизации");
      const optimizedModelJobIds = new Set(optimizedJobs.map((job) => job.flatIndex));
      const dynamicMaxSlotsPerStand =
        optimizedJobs.length > 100 ? OR_TOOLS_SCHEDULING_LARGE_BATCH_MAX_SLOTS_PER_STAND : OR_TOOLS_SCHEDULING_MAX_SLOTS_PER_STAND;
      const dynamicMaxStandsPerJob = Math.max(
        optimizedJobs.length > 100 ? 1 : OR_TOOLS_SCHEDULING_MIN_STANDS_PER_JOB,
        Math.min(
          OR_TOOLS_SCHEDULING_MAX_STANDS_PER_JOB,
          optimizedJobs.length > 100 ? OR_TOOLS_SCHEDULING_LARGE_BATCH_MAX_STANDS_PER_JOB : OR_TOOLS_SCHEDULING_MAX_STANDS_PER_JOB,
          Math.floor(OR_TOOLS_SCHEDULING_MAX_ASSIGNMENTS / Math.max(1, optimizedJobs.length * dynamicMaxSlotsPerStand))
        )
      );

      const localBusyWork = new Map<string, Array<{ start: number; end: number }>>();
      for (const [standId, busy] of busyByStand.entries()) localBusyWork.set(standId, [...busy]);
      const localLayoutLocksWork = new Map<string, Array<{ layoutId: string; start: number; end: number }>>();
      for (const [hangarId, locks] of layoutLocksByHangar.entries()) localLayoutLocksWork.set(hangarId, [...locks]);

      const addLocalBusy = (standId: string, start: number, end: number) => {
        const arr = localBusyWork.get(standId) ?? [];
        arr.push({ start: body.towBlocksStand ? start - towBeforeMs : start, end: body.towBlocksStand ? end + towAfterMs : end });
        arr.sort((a, b) => a.start - b.start);
        localBusyWork.set(standId, arr);
      };
      const addLocalLayoutLock = (entry: StandEntry, start: number, end: number) => {
        const arr = localLayoutLocksWork.get(entry.hangarId) ?? [];
        arr.push({ layoutId: entry.layoutId, start: body.towBlocksStand ? start - towBeforeMs : start, end: body.towBlocksStand ? end + towAfterMs : end });
        arr.sort((a, b) => a.start - b.start);
        localLayoutLocksWork.set(entry.hangarId, arr);
      };
      const markUnplaced = (job: BatchPlanningJob, warning: string) => {
        const text = job.placementBlockReason ?? warning;
        const scoreSummary = unplacedScoreSummary(job, { busyByStand: localBusyWork, layoutLocksByHangar: localLayoutLocksWork, blockBefore, blockAfter });
        const intendedStartAt = batchJobIntendedStartMs(job);
        const draftStartAt = batchJobDraftStartMs(job, intendedStartAt);
        unplaced.push({
          index: job.flatIndex,
          rowIndex: job.rowIndex,
          itemIndex: job.itemIndex,
          operatorId: job.operatorId,
          aircraftTypeId: job.aircraftTypeId,
          eventTypeId: job.eventTypeId,
          title: job.title,
          label: job.label,
          intendedStartAt: draftStartAt,
          warnings: draftStartAt === intendedStartAt ? [text] : [text, "Время черновика назначено внутри выбранного периода"],
          ...scoreSummary
        });
      };
      const placeHeuristically = (job: BatchPlanningJob) => {
        const intendedStart = batchJobIntendedStartMs(job);
        const decisionCtx = { busyByStand: localBusyWork, layoutLocksByHangar: localLayoutLocksWork, blockBefore, blockAfter };
        candidateMetaByJob.set(job.flatIndex, selectOrToolsCandidateEntries(job, decisionCtx, OR_TOOLS_SCHEDULING_MAX_STANDS_PER_JOB));
        const picked = pickBestPlacementCandidate(
          job.compatibleEntries,
          (entry) => {
            const standBusy = localBusyWork.get(entry.standId) ?? [];
            const incompatibleLayoutLocks = (localLayoutLocksWork.get(entry.hangarId) ?? []).filter((lock) => lock.layoutId !== entry.layoutId);
            const busy = [...standBusy, ...incompatibleLayoutLocks].sort((a, b) => a.start - b.start);
            const slot = findFirstEventStart(busy, intendedStart, job.tatMs, job.endToMs, blockBefore, blockAfter);
            if (slot == null || slot > job.endToMs) return null;
            return slot;
          },
          { preferredHangarIds, strict: strictHangarSearch }
        );
        if (picked != null) {
          const endAt = picked.slot + job.tatMs;
          placements.push(buildBatchPlacement(job, picked.entry, picked.slot, towBeforeMs, towAfterMs, preferredHangarIds));
          addLocalBusy(picked.entry.standId, picked.slot, endAt);
          addLocalLayoutLock(picked.entry, picked.slot, endAt);
          return;
        }
        markUnplaced(
          job,
          job.placementBlockReason ??
            (strictHangarSearch ? "Не найден свободный слот в выбранных ангарах" : "Не найден свободный слот в выбранном периоде")
        );
      };

      type SchedulingAssignment = {
        job: BatchPlanningJob;
        entry: StandEntry;
        presence: any;
        interval: any;
        jobVars: {
          placed: any;
        };
        startH: number;
        score: number;
      };
      type SchedulingJob = {
        job: BatchPlanningJob;
        placed: any;
      };

      const hourMs = 60 * 60 * 1000;
      const originMs = minStart.getTime() - (body.towBlocksStand ? towBeforeMs : 0);
      const toHourFloor = (value: number) => Math.floor((value - originMs) / hourMs);
      const toHourCeil = (value: number) => Math.ceil((value - originMs) / hourMs);
      const fromHour = (value: number) => originMs + value * hourMs;
      const towBeforeH = body.towBlocksStand ? Math.ceil(towBeforeMs / hourMs) : 0;
      const towAfterH = body.towBlocksStand ? Math.ceil(towAfterMs / hourMs) : 0;
      const candidateStartHours = (job: BatchPlanningJob, entry: StandEntry, startMinH: number, startMaxH: number, durationH: number): number[] => {
        const busy = standBusyIntervals(entry, busyCtx);
        const starts: number[] = [];
        const heuristicPlacement = heuristicPlacementByJob.get(job.flatIndex);
        if (heuristicPlacement?.standId === entry.standId) {
          const heuristicStartH = toHourCeil(heuristicPlacement.startAt);
          if (heuristicStartH >= startMinH && heuristicStartH <= startMaxH) starts.push(heuristicStartH);
        }
        let cursorMs = fromHour(startMinH);
        while (starts.length < dynamicMaxSlotsPerStand) {
          const slotMs = findFirstEventStart(busy, cursorMs, job.tatMs, job.endToMs, blockBefore, blockAfter);
          if (slotMs == null || slotMs > job.endToMs) break;
          const slotH = Math.max(startMinH, toHourCeil(slotMs));
          if (slotH > startMaxH) break;
          if (!starts.includes(slotH)) starts.push(slotH);
          cursorMs = fromHour(slotH + durationH) + job.spacingMs;
        }
        return starts;
      };

      const model = new CpModel();
      const assignments: SchedulingAssignment[] = [];
      const scheduledJobs: SchedulingJob[] = [];
      const standIntervals = new Map<string, any[]>();
      const standExistingIntervals = new Map<string, any[]>();
      const layoutIntervals = new Map<string, Map<string, any[]>>();
      const layoutExistingIntervals = new Map<string, Map<string, any[]>>();

      const addStandInterval = (target: Map<string, any[]>, standId: string, interval: any) => {
        const arr = target.get(standId) ?? [];
        arr.push(interval);
        target.set(standId, arr);
      };
      const addLayoutInterval = (target: Map<string, Map<string, any[]>>, hangarId: string, layoutId: string, interval: any) => {
        const byLayout = target.get(hangarId) ?? new Map<string, any[]>();
        const arr = byLayout.get(layoutId) ?? [];
        arr.push(interval);
        byLayout.set(layoutId, arr);
        target.set(hangarId, byLayout);
      };
      const estimateLayoutPairChecks = () => {
        let checks = 0;
        const hangarIds = new Set([...layoutIntervals.keys(), ...layoutExistingIntervals.keys()]);
        for (const hangarId of hangarIds) {
          const newByLayout = layoutIntervals.get(hangarId) ?? new Map<string, any[]>();
          const existingByLayout = layoutExistingIntervals.get(hangarId) ?? new Map<string, any[]>();
          const layoutIds = Array.from(new Set([...newByLayout.keys(), ...existingByLayout.keys()]));
          for (let i = 0; i < layoutIds.length; i++) {
            for (let j = i + 1; j < layoutIds.length; j++) {
              const a = layoutIds[i]!;
              const b = layoutIds[j]!;
              checks += (newByLayout.get(a)?.length ?? 0) * (newByLayout.get(b)?.length ?? 0);
              checks += (newByLayout.get(a)?.length ?? 0) * (existingByLayout.get(b)?.length ?? 0);
              checks += (newByLayout.get(b)?.length ?? 0) * (existingByLayout.get(a)?.length ?? 0);
              if (checks > OR_TOOLS_SCHEDULING_MAX_LAYOUT_PAIR_CHECKS) return checks;
            }
          }
        }
        return checks;
      };

      let occupancySteps = 0;
      for (const [standId, busy] of busyByStand.entries()) {
        for (const [idx, block] of busy.entries()) {
          const blockStartH = toHourFloor(block.start);
          const blockEndH = toHourCeil(block.end);
          const sizeH = Math.max(1, blockEndH - blockStartH);
          addStandInterval(standExistingIntervals, standId, model.newFixedSizeIntervalVar(blockStartH, sizeH, `busy_${standId}_${idx}`));
          if (++occupancySteps % 100 === 0) await yieldToEventLoop();
        }
      }
      for (const [hangarId, locks] of layoutLocksByHangar.entries()) {
        for (const [idx, lock] of locks.entries()) {
          const blockStartH = toHourFloor(lock.start);
          const blockEndH = toHourCeil(lock.end);
          const sizeH = Math.max(1, blockEndH - blockStartH);
          addLayoutInterval(layoutExistingIntervals, hangarId, lock.layoutId, model.newFixedSizeIntervalVar(blockStartH, sizeH, `layout_busy_${hangarId}_${idx}`));
          if (++occupancySteps % 100 === 0) await yieldToEventLoop();
        }
      }

      const candidateMetaByJob = new Map<number, ReturnType<typeof selectOrToolsCandidateEntries>>();
      for (const job of jobs) {
        if (candidateMetaByJob.size > 0 && candidateMetaByJob.size % 8 === 0) await yieldToEventLoop();
        const maxEntries = optimizedModelJobIds.has(job.flatIndex)
          ? dynamicMaxStandsPerJob
          : OR_TOOLS_SCHEDULING_MAX_STANDS_PER_JOB;
        candidateMetaByJob.set(job.flatIndex, selectOrToolsCandidateEntries(job, busyCtx, maxEntries));
      }

      for (const job of optimizedJobs) {
        if (job.flatIndex > 0 && job.flatIndex % 4 === 0) await yieldToEventLoop();
        const durationH = Math.max(1, Math.ceil(job.tatMs / hourMs));
        const startMinH = Math.max(toHourCeil(job.startFromMs), toHourCeil(job.nominalStartAt));
        const startMaxH = toHourFloor(job.endToMs);
        if (startMaxH < startMinH) {
          markUnplaced(job, "Начало периода позже крайнего допустимого старта");
          continue;
        }
        const jobAssignments: SchedulingAssignment[] = [];
        const nominalStartH = toHourCeil(job.nominalStartAt);
        const placed = model.newBoolVar(`placed_${job.flatIndex}`);
        const jobVars = { placed };
        const allowHangar = (hangarId: string) => !strictHangarSearch || preferredHangarIds.has(hangarId);
        const candidateEntries = [...(candidateMetaByJob.get(job.flatIndex)?.entries ?? [])].filter((entry) =>
          allowHangar(entry.hangarId)
        );
        const heuristicPlacement = heuristicPlacementByJob.get(job.flatIndex);
        const heuristicEntry =
          heuristicPlacement != null && !candidateEntries.some((entry) => entry.standId === heuristicPlacement.standId)
            ? job.compatibleEntries.find((entry) => entry.standId === heuristicPlacement.standId && allowHangar(entry.hangarId))
            : undefined;
        if (heuristicEntry) candidateEntries.push(heuristicEntry);
        const entriesByLayout = new Map<string, { hangarId: string; layoutId: string; entries: StandEntry[] }>();
        for (const entry of candidateEntries) {
          const key = `${entry.hangarId}:${entry.layoutId}`;
          const group = entriesByLayout.get(key) ?? { hangarId: entry.hangarId, layoutId: entry.layoutId, entries: [] };
          group.entries.push(entry);
          entriesByLayout.set(key, group);
        }
        for (const layoutGroup of entriesByLayout.values()) {
          const layoutPresence = model.newBoolVar(`lp_${job.flatIndex}_${layoutGroup.layoutId}`);
          const layoutAssignments: SchedulingAssignment[] = [];
          for (const entry of layoutGroup.entries) {
            const startHours = candidateStartHours(job, entry, startMinH, startMaxH, durationH);
            for (const startH of startHours) {
              const endH = startH + durationH;
              const presence = model.newBoolVar(`p_${job.flatIndex}_${entry.standId}_${startH}`);
              const interval = model.newOptionalIntervalVar(
                startH - towBeforeH,
                durationH + towBeforeH + towAfterH,
                endH + towAfterH,
                presence,
                `i_${job.flatIndex}_${entry.standId}_${startH}`
              );
              const layoutInterval = model.newOptionalIntervalVar(
                startH - towBeforeH,
                durationH + towBeforeH + towAfterH,
                endH + towAfterH,
                presence,
                `li_${job.flatIndex}_${entry.standId}_${startH}`
              );
              model.add(presence.le(layoutPresence));
              model.add(presence.le(placed));
              const delayH = Math.max(0, startH - nominalStartH);
              const preferredBonus = preferredHangarIds.has(entry.hangarId) ? PREFERRED_HANGAR_OBJECTIVE_BONUS : 0;
              const score =
                preferredBonus +
                bodyTypeRank(job.bodyType) * 1_000_000 +
                (entry.priorityScore ?? 0) * 1_000 -
                delayH * 100 -
                job.flatIndex;
              const assignment = { job, entry, presence, interval, jobVars, startH, score };
              assignments.push(assignment);
              jobAssignments.push(assignment);
              layoutAssignments.push(assignment);
              addStandInterval(standIntervals, entry.standId, interval);
              addLayoutInterval(layoutIntervals, layoutGroup.hangarId, layoutGroup.layoutId, layoutInterval);
              if (assignments.length % 64 === 0) await yieldToEventLoop();
              if (assignments.length > OR_TOOLS_SCHEDULING_MAX_ASSIGNMENTS) {
                throw new Error(`OR-Tools scheduling-модель слишком большая: больше ${OR_TOOLS_SCHEDULING_MAX_ASSIGNMENTS} event-stand интервалов`);
              }
            }
          }
          const layoutPresenceSum = layoutAssignments.reduce((expr: any, assignment) => expr.plus(assignment.presence), LinearExpr.constant(0));
          model.add(layoutPresence.eq(layoutPresenceSum));
        }
        if (jobAssignments.length > 0) {
          model.addAtMostOne(jobAssignments.map((assignment) => assignment.presence));
          const jobPresenceSum = jobAssignments.reduce((expr: any, assignment) => expr.plus(assignment.presence), LinearExpr.constant(0));
          model.add(placed.eq(jobPresenceSum));
          scheduledJobs.push({ job, placed });
        } else {
          markUnplaced(job, "Нет совместимых мест для OR-Tools");
        }
      }

      const standIds = new Set([...standIntervals.keys(), ...standExistingIntervals.keys()]);
      let standConstraintSteps = 0;
      for (const standId of standIds) {
        const newIntervals = standIntervals.get(standId) ?? [];
        const existingIntervals = standExistingIntervals.get(standId) ?? [];
        if (newIntervals.length > 1) model.addNoOverlap(newIntervals);
        for (const newInterval of newIntervals) {
          for (const existingInterval of existingIntervals) {
            model.addNoOverlap([newInterval, existingInterval]);
            if (++standConstraintSteps % 2_000 === 0) await yieldToEventLoop();
          }
        }
      }

      const layoutPairChecks = estimateLayoutPairChecks();
      if (layoutPairChecks > OR_TOOLS_SCHEDULING_MAX_LAYOUT_PAIR_CHECKS) {
        throw new Error(`OR-Tools scheduling-модель слишком большая: ${layoutPairChecks} layout-конфликтов`);
      }

      const hangarIds = new Set([...layoutIntervals.keys(), ...layoutExistingIntervals.keys()]);
      let layoutConstraintSteps = 0;
      for (const hangarId of hangarIds) {
        const newByLayout = layoutIntervals.get(hangarId) ?? new Map<string, any[]>();
        const existingByLayout = layoutExistingIntervals.get(hangarId) ?? new Map<string, any[]>();
        const layoutIds = Array.from(new Set([...newByLayout.keys(), ...existingByLayout.keys()]));
        for (let i = 0; i < layoutIds.length; i++) {
          for (let j = i + 1; j < layoutIds.length; j++) {
            const a = layoutIds[i]!;
            const b = layoutIds[j]!;
            const newA = newByLayout.get(a) ?? [];
            const newB = newByLayout.get(b) ?? [];
            const existingA = existingByLayout.get(a) ?? [];
            const existingB = existingByLayout.get(b) ?? [];
            for (const intervalA of newA) {
              for (const intervalB of newB) {
                model.addNoOverlap([intervalA, intervalB]);
                if (++layoutConstraintSteps % 2_000 === 0) await yieldToEventLoop();
              }
              for (const fixedB of existingB) {
                model.addNoOverlap([intervalA, fixedB]);
                if (++layoutConstraintSteps % 2_000 === 0) await yieldToEventLoop();
              }
            }
            for (const intervalB of newB) {
              for (const fixedA of existingA) {
                model.addNoOverlap([intervalB, fixedA]);
                if (++layoutConstraintSteps % 2_000 === 0) await yieldToEventLoop();
              }
            }
          }
        }
      }

      if (assignments.length === 0) throw new Error("OR-Tools пропущен: нет допустимых event-stand интервалов");
      const placementObjective = assignments.reduce(
        (expr: any, assignment) => expr.plus(assignment.presence.times(OR_TOOLS_PLACED_OBJECTIVE_WEIGHT + assignment.score)),
        LinearExpr.constant(0)
      );
      model.maximize(placementObjective);

      const solverTimeLimitSeconds = solverMode === "ortools" ? OR_TOOLS_FULL_SOLVER_TIME_LIMIT_SECONDS : OR_TOOLS_SOLVER_TIME_LIMIT_SECONDS;
      const solver = new CpSolver();
      solver.parameters.maxTimeInSeconds = solverTimeLimitSeconds;
      solver.parameters.numSearchWorkers = 1;
      const status = await withOrToolsSolveSlot(() => solver.solve(model));
      const statusName = solver.statusName(status);
      let solverHasValues = statusName === "OPTIMAL" || statusName === "FEASIBLE";
      if (!solverHasValues && statusName === "UNKNOWN") {
        try {
          solverHasValues = assignments.some((assignment) => solver.value(assignment.presence) === 1);
        } catch {
          solverHasValues = false;
        }
      }
      const placedCount = solverHasValues ? scheduledJobs.reduce((sum, scheduledJob) => sum + Number(solver.value(scheduledJob.placed)), 0) : 0;
      const orToolsSelection = new Map<string, boolean>();
      if (solverHasValues) {
        let readSteps = 0;
        for (const assignment of assignments) {
          if (++readSteps % 400 === 0) await yieldToEventLoop();
          const key = `${assignment.job.flatIndex}:${assignment.entry.standId}`;
          orToolsSelection.set(key, (orToolsSelection.get(key) ?? false) || solver.value(assignment.presence) === 1);
        }
      }

      const extractPlacementsFromSolver = async () => {
        const selectedByJob = new Map<number, SchedulingAssignment>();
        let readSteps = 0;
        for (const assignment of assignments) {
          if (++readSteps % 400 === 0) await yieldToEventLoop();
          if (solver.value(assignment.presence) === 1) selectedByJob.set(assignment.job.flatIndex, assignment);
        }
        for (const job of optimizedJobs) {
          const selected = selectedByJob.get(job.flatIndex);
          if (!selected) {
            if (!unplaced.some((item) => item.index === job.flatIndex)) markUnplaced(job, "OR-Tools не выбрал размещение в допустимом периоде");
            continue;
          }
          const startAt = fromHour(selected.startH);
          const endAt = startAt + job.tatMs;
          placements.push(buildBatchPlacement(job, selected.entry, startAt, towBeforeMs, towAfterMs, preferredHangarIds));
          addLocalBusy(selected.entry.standId, startAt, endAt);
          addLocalLayoutLock(selected.entry, startAt, endAt);
        }
      };

      const returnHeuristicFallback = async (reason: string): Promise<BatchSolverResult> => ({
        placements: heuristicSeed.placements,
        unplaced: heuristicSeed.unplaced,
        solver: "ortools",
        fallbackReason: reason,
        diagnostics: await assembleDiagnostics({
          solverMode,
          solverEngine: "ortools",
          solverStatus: statusName,
          fallbackReason: reason,
          optimizedJobIds: new Set(optimizedJobs.map((job) => job.flatIndex)),
          assignmentCount: assignments.length,
          layoutPairChecks,
          heuristicOnlyJobs: heuristicOnlyJobs.length,
          placements: heuristicSeed.placements,
          unplaced: heuristicSeed.unplaced,
          candidateMetaByJob,
          orToolsSelection
        })
      });

      let solverFallbackReason: string | undefined;
      if (statusName === "OPTIMAL" || statusName === "FEASIBLE") {
        await extractPlacementsFromSolver();
      } else if (statusName === "UNKNOWN") {
        if (solverHasValues) {
          await extractPlacementsFromSolver();
          solverFallbackReason = `OR-Tools job-shop: частичное решение за ${solverTimeLimitSeconds}с (${statusName}), размещено ${placedCount}`;
        } else {
          if (!useHeuristicFallback) {
            for (const job of optimizedJobs) {
              if (!unplaced.some((item) => item.index === job.flatIndex)) markUnplaced(job, `OR-Tools не нашёл допустимое решение за ${solverTimeLimitSeconds}с (${statusName})`);
            }
            for (const job of heuristicOnlyJobs) markUnplaced(job, "Событие не передавалось в OR-Tools");
            placements.sort((a, b) => a.index - b.index);
            unplaced.sort((a, b) => a.index - b.index);
            const reason = `OR-Tools не нашёл допустимое решение за ${solverTimeLimitSeconds}с (${statusName}); эвристический результат не подставлялся`;
            return {
              placements,
              unplaced,
              solver: "ortools",
              fallbackReason: reason,
              diagnostics: await assembleDiagnostics({
                solverMode,
                solverEngine: "ortools",
                solverStatus: statusName,
                fallbackReason: reason,
                optimizedJobIds: new Set(optimizedJobs.map((job) => job.flatIndex)),
                assignmentCount: assignments.length,
                layoutPairChecks,
                heuristicOnlyJobs: heuristicOnlyJobs.length,
                placements,
                unplaced,
                candidateMetaByJob,
                orToolsSelection
              })
            };
          }
          return await returnHeuristicFallback(
            `OR-Tools не успел за ${solverTimeLimitSeconds}с (${statusName}); показан эвристический результат (${heuristicSeed.placements.length} размещено)`
          );
        }
      } else {
        throw new Error(`статус ${statusName}`);
      }

      for (const job of heuristicOnlyJobs) {
        if (useHeuristicFallback) placeHeuristically(job);
        else markUnplaced(job, "Событие не передавалось в OR-Tools");
      }

      placements.sort((a, b) => a.index - b.index);
      unplaced.sort((a, b) => a.index - b.index);
      const fallbackReason =
        solverFallbackReason ??
        (heuristicOnlyJobs.length > 0
          ? `OR-Tools рассчитал ${optimizedJobs.length} событий scheduling-моделью; ${heuristicOnlyJobs.length} типовых событий дозаполнены эвристикой`
          : undefined);
      return {
        placements,
        unplaced,
        solver: solverMode === "hybrid" && placements.length === 0 ? "heuristic" : "ortools",
        fallbackReason,
        diagnostics: await assembleDiagnostics({
          solverMode,
          solverEngine: "ortools",
          solverStatus: statusName,
          fallbackReason: fallbackReason ?? null,
          optimizedJobIds: new Set(optimizedJobs.map((job) => job.flatIndex)),
          assignmentCount: assignments.length,
          layoutPairChecks,
          heuristicOnlyJobs: heuristicOnlyJobs.length,
          placements,
          unplaced,
          candidateMetaByJob,
          orToolsSelection
        })
      };
    };

    let solverResult: BatchSolverResult;
    if (body.solverMode === "heuristic") {
      solverResult = await runHeuristicSolver();
    } else if (body.solverMode === "hybrid") {
      try {
        solverResult = (await runOrToolsSolver("hybrid")) ?? {
          ...(await runHeuristicSolver()),
          fallbackReason: "OR-Tools не вернул допустимое решение"
        };
      } catch (error) {
        solverResult = {
          ...(await runHeuristicSolver()),
          fallbackReason: error instanceof Error ? error.message : "OR-Tools недоступен"
        };
      }
    } else {
      try {
        solverResult = (await runOrToolsSolver("ortools")) ?? {
          placements: [],
          unplaced: jobs.map((job) => ({
            index: job.flatIndex,
            rowIndex: job.rowIndex,
            itemIndex: job.itemIndex,
            operatorId: job.operatorId,
            aircraftTypeId: job.aircraftTypeId,
            eventTypeId: job.eventTypeId,
            title: job.title,
            label: job.label,
            intendedStartAt: batchJobDraftStartMs(job),
            warnings: ["OR-Tools не вернул допустимое решение"]
          })),
          solver: "ortools",
          fallbackReason: "OR-Tools не вернул допустимое решение"
        };
      } catch (error) {
        const reason = error instanceof Error ? error.message : "OR-Tools недоступен";
        const heuristic = await runHeuristicSolver();
        solverResult = {
          ...heuristic,
          solver: "ortools",
          fallbackReason: `${reason}; показан эвристический результат (${heuristic.placements.length} размещено)`
        };
      }
    }

    let placementsPreview = solverResult.placements.slice();
    let unplacedPreview = solverResult.unplaced.slice();
    const batchStandCatalog = standCatalogFromLayouts(layoutsWithStands);
    const batchPlaceNames = {
      hangar: new Map(hangarsOrdered.map((hangar) => [hangar.id, hangar.name])),
      layout: new Map(batchStandCatalog.map((stand) => [stand.layoutId, stand.layoutName])),
      stand: new Map(batchStandCatalog.map((stand) => [stand.standId, stand.standCode]))
    };
    const jobByIndex = new Map(jobs.map((job) => [job.flatIndex, job]));
    const batchAdjustJobs: AdjustJob[] = unplacedPreview.flatMap((item) => {
      const job = jobByIndex.get(item.index);
      if (!job || job.compatibleEntries.length === 0) return [];
      return [{
        id: String(item.index),
        index: item.index,
        earliestMs: job.scheduleMode === "compact" ? job.startFromMs : item.intendedStartAt,
        latestStartMs: job.endToMs,
        fixedStart: job.scheduleMode === "fixedCadence",
        tatMs: job.tatMs,
        towBeforeMs,
        towAfterMs,
        stands: job.compatibleEntries.map((entry) => ({ hangarId: entry.hangarId, layoutId: entry.layoutId, standId: entry.standId }))
      }];
    });
    const batchAdjust =
      body.placementMode === "draftOnConflict"
        ? { adjustments: [] as ExistingAdjustment[], placed: [] }
        : relocateExistingEvents({
            policy: optimization.policy,
            reservations: reservations.map((row) =>
              toAdjustReservation(row, batchStandCatalog, hangarsOrdered, statusOrder, body.towBlocksStand)
            ),
            fixed: fixedFromPlacements(placementsPreview, body.towBlocksStand),
            jobs: batchAdjustJobs
          });
    const batchPlacedIds = new Set(batchAdjust.placed.map((item) => item.jobId));
    for (const placed of batchAdjust.placed) {
      const job = jobByIndex.get(Number(placed.jobId));
      if (!job) continue;
      const placement = buildBatchPlacement(
        job,
        {
          hangarId: placed.hangarId,
          layoutId: placed.layoutId,
          standId: placed.standId,
          priorityScore: 0,
          scoreDetails: placed.viaAdjustment ? ["Корректировка существующих событий"] : [],
          priorityRuleIds: []
        },
        placed.startMs,
        towBeforeMs,
        towAfterMs,
        preferredHangarIds
      );
      if (placed.viaAdjustment) placement.warnings.push("Размещено после корректировки уже стоящих событий");
      placementsPreview.push(placement);
    }
    unplacedPreview = unplacedPreview.filter((item) => !batchPlacedIds.has(String(item.index)));
    const adjustmentDtos = serializeAdjustments(batchAdjust.adjustments, batchPlaceNames);

    const serializePlacement = (p: typeof placementsPreview[number]) => {
      const startAt = new Date(p.startAt);
      const endAt = new Date(p.endAt);
      const budget = massBudgetWindow({
        fillBudgetFromSlot: body.fillBudgetFromSlot,
        startAt,
        endAt,
        budgetStartAt: body.budgetStartAt,
        budgetEndAt: body.budgetEndAt
      });
      return {
      ...p,
      startAt: startAt.toISOString(),
      endAt: endAt.toISOString(),
      budgetStartAt: budget.budgetStartAt?.toISOString() ?? null,
      budgetEndAt: budget.budgetEndAt?.toISOString() ?? null,
      actualStartAt: body.actualStartAt?.toISOString() ?? null,
      actualEndAt: body.actualEndAt?.toISOString() ?? null,
      towBeforeStartAt: p.towBeforeStartAt ? new Date(p.towBeforeStartAt).toISOString() : undefined,
      towBeforeEndAt: p.towBeforeEndAt ? new Date(p.towBeforeEndAt).toISOString() : undefined,
      towAfterStartAt: p.towAfterStartAt ? new Date(p.towAfterStartAt).toISOString() : undefined,
      towAfterEndAt: p.towAfterEndAt ? new Date(p.towAfterEndAt).toISOString() : undefined
      };
    };

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        batch: true,
        placements: placementsPreview.map(serializePlacement),
        unplaced: unplacedPreview.map((u) => ({ ...u, intendedStartAt: new Date(u.intendedStartAt).toISOString() })),
        summary: {
          total: body.items.reduce((sum, item) => sum + item.count, 0),
          rows: body.items.length,
          placed: placementsPreview.length,
          unplaced: unplacedPreview.length,
          createdTowsBefore: placementsPreview.filter((p) => p.towBeforeStartAt != null).length,
          createdTowsAfter: placementsPreview.filter((p) => p.towAfterStartAt != null).length,
          solver: solverResult.solver,
          solverFallbackReason: solverResult.fallbackReason ?? null,
          draftOnConflict: body.placementMode === "draftOnConflict",
          adjusted: adjustmentDtos.length
        },
        adjustments: adjustmentDtos,
        optimizationProfile: optimization.profile,
        solverDiagnostics: solverResult.diagnostics ?? null
      };
    }

    const sbId = sandboxIdFor(req);
    const result = await app.prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        await persistExistingAdjustments(tx, batchAdjust.adjustments, sbId);
        const created: Array<{
          eventId: string;
          label: string;
          title: string;
          startAt: Date;
          endAt: Date;
          budgetStartAt: Date | null;
          budgetEndAt: Date | null;
          hangarId: string | null;
          layoutId: string | null;
          standId: string | null;
          status: string;
        }> = [];
      const eventRows: Prisma.MaintenanceEventCreateManyInput[] = [];
      const placementRows: Prisma.EventPlacementCreateManyInput[] = [];
      const reservationRows: Prisma.StandReservationCreateManyInput[] = [];
      const towRows: Prisma.EventTowCreateManyInput[] = [];
      const extensionRows: Prisma.EventPrimaryExtensionCreateManyInput[] = [];

      for (const p of placementsPreview) {
        const eventId = randomUUID();
        const placementId = randomUUID();
        const startAt = new Date(p.startAt);
        const endAt = new Date(p.endAt);
        const budget = massBudgetWindow({
          fillBudgetFromSlot: body.fillBudgetFromSlot,
          startAt,
          endAt,
          budgetStartAt: body.budgetStartAt,
          budgetEndAt: body.budgetEndAt
        });
        const aircraft = aircraftByRow[p.rowIndex] ?? null;
        const stationCode = body.items[p.rowIndex]?.stationCode ?? null;
        const location = resolveStandLocation({
          hangarId: p.hangarId,
          layoutId: p.layoutId,
          standId: p.standId
        });
        eventRows.push({
          id: eventId,
          level: PlanningLevel.OPERATIONAL,
          status: EventStatus.PENDING_EXECUTOR_APPROVAL,
          planningKind: budget.planningKind,
          title: p.title,
          sandboxId: sbId,
          eventTypeId: p.eventTypeId,
          startAt,
          endAt,
          budgetStartAt: budget.budgetStartAt,
          budgetEndAt: budget.budgetEndAt,
          actualStartAt: body.actualStartAt ?? null,
          actualEndAt: body.actualEndAt ?? null,
          hangarId: location.hangarId,
          layoutId: location.layoutId,
          workshopId: workshopFieldsByRow[p.rowIndex]?.workshopId ?? null,
          lineBase: workshopFieldsByRow[p.rowIndex]?.lineBase ?? null,
          ...massAircraftWrite(aircraft, {
            operatorId: p.operatorId,
            aircraftTypeId: p.aircraftTypeId,
            label: VIRTUAL_AIRCRAFT_LABEL
          } as Prisma.InputJsonValue)
        });
        if (stationCode) extensionRows.push({ eventId, sandboxId: sbId, stationCode });
        placementRows.push({
          id: placementId,
          eventId,
          sandboxId: sbId,
          startAt,
          endAt,
          budgetStartAt: budget.budgetStartAt,
          budgetEndAt: budget.budgetEndAt,
          actualStartAt: body.actualStartAt ?? null,
          actualEndAt: body.actualEndAt ?? null,
          hangarId: location.hangarId,
          layoutId: location.layoutId,
          standId: location.standId,
          sortOrder: 0
        });
        if (location.occupiesStand && location.layoutId && location.standId) {
          reservationRows.push({
            eventId,
            placementId,
            sandboxId: sbId,
            layoutId: location.layoutId,
            standId: location.standId,
            startAt,
            endAt
          });
        }
        if (p.towBeforeStartAt != null && p.towBeforeEndAt != null) {
          towRows.push({ eventId, sandboxId: sbId, startAt: new Date(p.towBeforeStartAt), endAt: new Date(p.towBeforeEndAt) });
        }
        if (p.towAfterStartAt != null && p.towAfterEndAt != null) {
          towRows.push({ eventId, sandboxId: sbId, startAt: new Date(p.towAfterStartAt), endAt: new Date(p.towAfterEndAt) });
        }
        created.push({
          eventId,
          label: p.label,
          title: p.title,
          startAt,
          endAt,
          budgetStartAt: budget.budgetStartAt,
          budgetEndAt: budget.budgetEndAt,
          hangarId: location.hangarId,
          layoutId: location.layoutId,
          standId: location.standId,
          status: EventStatus.PENDING_EXECUTOR_APPROVAL
        });
      }

      for (const u of unplacedPreview) {
        const eventId = randomUUID();
        const item = body.items[u.rowIndex]!;
        const tatMs = item.tatHours * 60 * 60 * 1000;
        const startAt = new Date(u.intendedStartAt);
        const endAt = new Date(u.intendedStartAt + tatMs);
        const budget = massBudgetWindow({
          fillBudgetFromSlot: body.fillBudgetFromSlot,
          startAt,
          endAt,
          budgetStartAt: body.budgetStartAt,
          budgetEndAt: body.budgetEndAt
        });
        const aircraft = aircraftByRow[u.rowIndex] ?? null;
        const stationCode = item.stationCode ?? null;
        eventRows.push({
          id: eventId,
          level: PlanningLevel.OPERATIONAL,
          status: EventStatus.PENDING_EXECUTOR_APPROVAL,
          planningKind: budget.planningKind,
          title: u.title,
          sandboxId: sbId,
          eventTypeId: u.eventTypeId,
          startAt,
          endAt,
          budgetStartAt: budget.budgetStartAt,
          budgetEndAt: budget.budgetEndAt,
          actualStartAt: body.actualStartAt ?? null,
          actualEndAt: body.actualEndAt ?? null,
          hangarId: null,
          layoutId: null,
          workshopId: workshopFieldsByRow[u.rowIndex]?.workshopId ?? null,
          lineBase: workshopFieldsByRow[u.rowIndex]?.lineBase ?? null,
          ...massAircraftWrite(aircraft, {
            operatorId: u.operatorId,
            aircraftTypeId: u.aircraftTypeId,
            label: VIRTUAL_AIRCRAFT_LABEL
          } as Prisma.InputJsonValue)
        });
        if (stationCode) extensionRows.push({ eventId, sandboxId: sbId, stationCode });
        created.push({
          eventId,
          label: u.label,
          title: u.title,
          startAt,
          endAt,
          budgetStartAt: budget.budgetStartAt,
          budgetEndAt: budget.budgetEndAt,
          hangarId: null,
          layoutId: null,
          standId: null,
          status: EventStatus.PENDING_EXECUTOR_APPROVAL
        });
      }

      if (eventRows.length > 0) await tx.maintenanceEvent.createMany({ data: eventRows });
      if (extensionRows.length > 0) await tx.eventPrimaryExtension.createMany({ data: extensionRows });
      if (placementRows.length > 0) await tx.eventPlacement.createMany({ data: placementRows });
      if (reservationRows.length > 0) {
        await lockOccupancy(
          tx,
          reservationRows.map((row) => standLockKey(sbId, row.standId))
        );
        await tx.standReservation.createMany({ data: reservationRows });
      }
      if (towRows.length > 0) await tx.eventTow.createMany({ data: towRows });

        return created;
      },
      MASS_PLAN_TRANSACTION_OPTIONS
    );

    noteBulk(req, sandboxIdFor(req));
    return {
      ok: true,
      dryRun: false,
      batch: true,
      created: result.length,
      placed: result.filter((r) => r.standId != null || r.hangarId != null).length,
      unplaced: result.filter((r) => r.standId == null && r.hangarId == null).length,
      solver: solverResult.solver,
      solverFallbackReason: solverResult.fallbackReason ?? null,
      adjusted: adjustmentDtos.length,
      adjustments: adjustmentDtos,
      optimizationProfile: optimization.profile,
      events: result.map((r) => ({
        ...r,
        startAt: r.startAt.toISOString(),
        endAt: r.endAt.toISOString(),
        budgetStartAt: r.budgetStartAt?.toISOString() ?? null,
        budgetEndAt: r.budgetEndAt?.toISOString() ?? null
      }))
    };
  });
};
