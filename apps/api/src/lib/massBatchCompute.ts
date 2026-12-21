import {
  findFirstEventStart,
  findLatestEventStart,
  findMassPlacementStart,
  isEventStartFree
} from "./massPlacementSearch.js";
import {
  relocateExistingEvents,
  type AdjustJob,
  type AdjustReservation,
  type ExistingAdjustment,
  type MassAdjustPolicy
} from "./massOptimization.js";
import {
  OR_TOOLS_FULL_SOLVER_TIME_LIMIT_SECONDS,
  OR_TOOLS_MAX_OPTIMIZED_JOBS,
  OR_TOOLS_PLACED_OBJECTIVE_WEIGHT,
  OR_TOOLS_SCHEDULING_LARGE_BATCH_MAX_SLOTS_PER_STAND,
  OR_TOOLS_SCHEDULING_LARGE_BATCH_MAX_STANDS_PER_JOB,
  OR_TOOLS_SCHEDULING_MAX_ASSIGNMENTS,
  OR_TOOLS_SCHEDULING_MAX_LAYOUT_PAIR_CHECKS,
  OR_TOOLS_SCHEDULING_MAX_SLOTS_PER_STAND,
  OR_TOOLS_SCHEDULING_MAX_STANDS_PER_JOB,
  OR_TOOLS_SOLVER_TIME_LIMIT_SECONDS,
  PREFERRED_HANGAR_OBJECTIVE_BONUS,
  batchJobDraftStartMs,
  batchJobEarliestStartMs,
  batchJobIntendedStartMs,
  bestScoreSummary,
  bodyTypeRank,
  buildAlternativeScenarios,
  buildBatchPlacement,
  compareBatchPlanningJobs,
  pickBestPlacementCandidate,
  selectOrToolsCandidateEntries,
  shouldOptimizeWithOrTools,
  standBusyIntervals,
  unplacedScoreSummary,
  withOrToolsSolveSlot,
  yieldToEventLoop,
  type BatchPlacementPreview,
  type BatchPlanningJob,
  type BatchSolverMode,
  type BatchSolverResult,
  type BatchUnplacedPreview,
  type LayoutSwitchSuggestionRow,
  type MassReservationSnapshot,
  type PlacementMode,
  type SolverDiagnosticsPayload,
  type SolverJobDiagnosticRow,
  type SolverStandDiagnosticRow,
  type StandBusyContext,
  type StandEntry
} from "../routes/planning/mass.js";
import { countOverlappingLayoutPairs, fitStandAndSlotBudget, intervalsOverlap } from "./massLayoutOverlap.js";
import { resolveSolverResourceBudget } from "./massSolverResources.js";

export type MassBatchLayout = {
  id: string;
  hangarId: string;
  name: string;
  stands: Array<{ id: string; code: string; allowedAircraftTypes: Array<{ aircraftTypeId: string }> }>;
};

export type MassBatchComputeInput = {
  solverMode: BatchSolverMode;
  placementMode: PlacementMode;
  spreadEvenly: boolean;
  towBlocksStand: boolean;
  jobs: BatchPlanningJob[];
  busyByStand: Map<string, Array<{ start: number; end: number }>>;
  layoutLocksByHangar: Map<string, Array<{ layoutId: string; start: number; end: number }>>;
  blockBefore: number;
  blockAfter: number;
  towBeforeMs: number;
  towAfterMs: number;
  minStartMs: number;
  preferredHangarIds: Set<string>;
  strictHangarSearch: boolean;
  hangarNameById: Map<string, string>;
  layoutNameById: Map<string, string>;
  standCodeById: Map<string, string>;
  aircraftTypeNameById: Map<string, string>;
  eventTypeNameById: Map<string, string>;
  reservationSnapshots: MassReservationSnapshot[];
  layoutsWithStands: MassBatchLayout[];
  layoutSwitchSuggestions: LayoutSwitchSuggestionRow[];
  policy: MassAdjustPolicy;
  adjustReservations: AdjustReservation[];
};

export type MassBatchComputeOutput = {
  solverResult: BatchSolverResult;
  placementsPreview: BatchPlacementPreview[];
  unplacedPreview: BatchUnplacedPreview[];
  adjustments: ExistingAdjustment[];
};

export async function runMassBatchCompute(input: MassBatchComputeInput): Promise<MassBatchComputeOutput> {
  const body = {
    solverMode: input.solverMode,
    placementMode: input.placementMode,
    spreadEvenly: input.spreadEvenly,
    towBlocksStand: input.towBlocksStand
  };
  const jobs = input.jobs;
  const busyByStand = input.busyByStand;
  const layoutLocksByHangar = input.layoutLocksByHangar;
  const blockBefore = input.blockBefore;
  const blockAfter = input.blockAfter;
  const towBeforeMs = input.towBeforeMs;
  const towAfterMs = input.towAfterMs;
  const minStart = { getTime: () => input.minStartMs };
  const preferredHangarIds = input.preferredHangarIds;
  const strictHangarSearch = input.strictHangarSearch;
  const hangarNameById = input.hangarNameById;
  const layoutNameById = input.layoutNameById;
  const standCodeById = input.standCodeById;
  const aircraftTypeById = {
    get: (id: string) => {
      const name = input.aircraftTypeNameById.get(id);
      return name ? { name } : undefined;
    }
  };
  const eventTypeById = {
    get: (id: string) => {
      const name = input.eventTypeNameById.get(id);
      return name ? { name } : undefined;
    }
  };
  const reservationSnapshots = input.reservationSnapshots;
  const layoutsWithStands = input.layoutsWithStands;
  const layoutSwitchSuggestions = input.layoutSwitchSuggestions;
  const optimization = { policy: input.policy };
  const busyCtx: StandBusyContext = { busyByStand, layoutLocksByHangar, blockBefore, blockAfter };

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
                : findMassPlacementStart(
                    busy,
                    intendedStart,
                    job.startFromMs,
                    job.tatMs,
                    job.endToMs,
                    blockBefore,
                    blockAfter,
                    job.spreadEvenly
                  );
            if (slot == null || slot > job.endToMs) return null;
            return slot;
          },
          { preferredHangarIds, strict: strictHangarSearch, intendedStartMs: job.spreadEvenly ? intendedStart : undefined }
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
          if (!job.spreadEvenly && job.scheduleMode === "sequential") nextSequentialStart = intendedStart + job.tatMs + job.spacingMs;
          continue;
        }

        const bestEntry = picked.entry;
        const bestStart = picked.slot;
        const endAt = bestStart + job.tatMs;
        placements.push(buildBatchPlacement(job, bestEntry, bestStart, towBeforeMs, towAfterMs, preferredHangarIds));
        addLocalBusy(bestEntry.standId, bestStart, endAt);
        addLocalLayoutLock(bestEntry, bestStart, endAt);
        if (!job.spreadEvenly && job.scheduleMode === "sequential") nextSequentialStart = endAt + job.spacingMs;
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
      const heuristicSeed = inputHeuristicSeed ?? (await runHeuristicSolver());
      const heuristicPlacementByJob = new Map(heuristicSeed.placements.map((placement) => [placement.index, placement]));
      const sortedJobs = [...jobs].sort(compareBatchPlanningJobs);
      const optimizedJobIds = new Set(
        sortedJobs
          .filter(shouldOptimizeWithOrTools)
          .slice(0, Math.min(OR_TOOLS_MAX_OPTIMIZED_JOBS, resolveSolverResourceBudget().maxOptimizedJobs))
          .map((job) => job.flatIndex)
      );
      const optimizedJobs = solverMode === "ortools" ? sortedJobs : sortedJobs.filter((job) => optimizedJobIds.has(job.flatIndex));
      const heuristicOnlyJobs = solverMode === "ortools" ? [] : sortedJobs.filter((job) => !optimizedJobIds.has(job.flatIndex));
      if (optimizedJobs.length === 0) throw new Error("OR-Tools пропущен: нет дефицитных или широкофюзеляжных событий для оптимизации");
      const optimizedModelJobIds = new Set(optimizedJobs.map((job) => job.flatIndex));
      const resourceBudget = resolveSolverResourceBudget();
      const assignmentCap = Math.min(OR_TOOLS_SCHEDULING_MAX_ASSIGNMENTS, resourceBudget.maxAssignments);
      const layoutPairCap = Math.min(OR_TOOLS_SCHEDULING_MAX_LAYOUT_PAIR_CHECKS, resourceBudget.maxLayoutPairChecks);
      const preferredSlots =
        optimizedJobs.length > 100 ? Math.min(4, OR_TOOLS_SCHEDULING_LARGE_BATCH_MAX_SLOTS_PER_STAND) : OR_TOOLS_SCHEDULING_MAX_SLOTS_PER_STAND;
      const preferredStands =
        optimizedJobs.length > 100 ? OR_TOOLS_SCHEDULING_LARGE_BATCH_MAX_STANDS_PER_JOB : OR_TOOLS_SCHEDULING_MAX_STANDS_PER_JOB;
      const fitted = fitStandAndSlotBudget({
        jobCount: optimizedJobs.length,
        maxAssignments: assignmentCap,
        preferredStands,
        preferredSlots,
        minStands: 1,
        minSlots: 1
      });
      const dynamicMaxSlotsPerStand = fitted.maxSlotsPerStand;
      const dynamicMaxStandsPerJob = fitted.maxStandsPerJob;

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
            const slot = findMassPlacementStart(
              busy,
              intendedStart,
              job.startFromMs,
              job.tatMs,
              job.endToMs,
              blockBefore,
              blockAfter,
              job.spreadEvenly
            );
            if (slot == null || slot > job.endToMs) return null;
            return slot;
          },
          { preferredHangarIds, strict: strictHangarSearch, intendedStartMs: job.spreadEvenly ? intendedStart : undefined }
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
        const windowMinH = toHourCeil(job.startFromMs);
        const heuristicPlacement = heuristicPlacementByJob.get(job.flatIndex);
        if (heuristicPlacement?.standId === entry.standId) {
          const heuristicStartH = toHourCeil(heuristicPlacement.startAt);
          const heuristicMinH = job.spreadEvenly ? windowMinH : startMinH;
          if (heuristicStartH >= heuristicMinH && heuristicStartH <= startMaxH) starts.push(heuristicStartH);
        }
        const collectFrom = (fromH: number) => {
          let cursorMs = fromHour(fromH);
          while (starts.length < dynamicMaxSlotsPerStand) {
            const slotMs = findFirstEventStart(busy, cursorMs, job.tatMs, job.endToMs, blockBefore, blockAfter);
            if (slotMs == null || slotMs > job.endToMs) break;
            const slotH = Math.max(fromH, toHourCeil(slotMs));
            if (slotH > startMaxH) break;
            if (!starts.includes(slotH)) starts.push(slotH);
            cursorMs = fromHour(slotH + durationH) + job.spacingMs;
          }
        };
        collectFrom(startMinH);
        if (job.spreadEvenly && starts.length === 0 && windowMinH < startMinH) {
          const earlier: number[] = [];
          let cursorMs = fromHour(windowMinH);
          while (earlier.length < 48) {
            const slotMs = findFirstEventStart(busy, cursorMs, job.tatMs, job.endToMs, blockBefore, blockAfter);
            if (slotMs == null || slotMs > job.endToMs) break;
            const slotH = Math.max(windowMinH, toHourCeil(slotMs));
            if (slotH > startMaxH) break;
            if (slotH < startMinH && !earlier.includes(slotH)) earlier.push(slotH);
            cursorMs = fromHour(slotH + durationH) + job.spacingMs;
          }
          earlier.sort((a, b) => Math.abs(a - startMinH) - Math.abs(b - startMinH) || a - b);
          for (const slotH of earlier) {
            if (starts.length >= dynamicMaxSlotsPerStand) break;
            starts.push(slotH);
          }
          const latestMs = findLatestEventStart(busy, job.startFromMs, job.nominalStartAt - 1, job.tatMs, blockBefore, blockAfter);
          if (latestMs != null) {
            const latestH = Math.max(windowMinH, toHourFloor(latestMs));
            if (latestH < startMinH && latestH <= startMaxH && !starts.includes(latestH)) starts.unshift(latestH);
          }
        }
        return starts;
      };

      const model = new CpModel();
      const assignments: SchedulingAssignment[] = [];
      const scheduledJobs: SchedulingJob[] = [];
      type TimedIntervalVar = { interval: any; start: number; end: number };
      const standIntervals = new Map<string, TimedIntervalVar[]>();
      const standExistingIntervals = new Map<string, TimedIntervalVar[]>();
      const layoutIntervals = new Map<string, Map<string, TimedIntervalVar[]>>();
      const layoutExistingIntervals = new Map<string, Map<string, TimedIntervalVar[]>>();

      const addStandInterval = (target: Map<string, TimedIntervalVar[]>, standId: string, item: TimedIntervalVar) => {
        const arr = target.get(standId) ?? [];
        arr.push(item);
        target.set(standId, arr);
      };
      const addLayoutInterval = (
        target: Map<string, Map<string, TimedIntervalVar[]>>,
        hangarId: string,
        layoutId: string,
        item: TimedIntervalVar
      ) => {
        const byLayout = target.get(hangarId) ?? new Map<string, TimedIntervalVar[]>();
        const arr = byLayout.get(layoutId) ?? [];
        arr.push(item);
        byLayout.set(layoutId, arr);
        target.set(hangarId, byLayout);
      };
      const timedMap = (source: Map<string, TimedIntervalVar[]>) => {
        const next = new Map<string, Array<{ start: number; end: number }>>();
        for (const [layoutId, items] of source.entries()) next.set(layoutId, items.map((item) => ({ start: item.start, end: item.end })));
        return next;
      };
      const estimateLayoutPairChecks = () => {
        const hangarIds = new Set([...layoutIntervals.keys(), ...layoutExistingIntervals.keys()]);
        return countOverlappingLayoutPairs(
          Array.from(hangarIds).map((hangarId) => ({
            newByLayout: timedMap(layoutIntervals.get(hangarId) ?? new Map()),
            existingByLayout: timedMap(layoutExistingIntervals.get(hangarId) ?? new Map())
          })),
          layoutPairCap
        );
      };

      let occupancySteps = 0;
      for (const [standId, busy] of busyByStand.entries()) {
        for (const [idx, block] of busy.entries()) {
          const blockStartH = toHourFloor(block.start);
          const blockEndH = toHourCeil(block.end);
          const sizeH = Math.max(1, blockEndH - blockStartH);
          addStandInterval(standExistingIntervals, standId, {
            interval: model.newFixedSizeIntervalVar(blockStartH, sizeH, `busy_${standId}_${idx}`),
            start: blockStartH,
            end: blockStartH + sizeH
          });
          if (++occupancySteps % 100 === 0) await yieldToEventLoop();
        }
      }
      for (const [hangarId, locks] of layoutLocksByHangar.entries()) {
        for (const [idx, lock] of locks.entries()) {
          const blockStartH = toHourFloor(lock.start);
          const blockEndH = toHourCeil(lock.end);
          const sizeH = Math.max(1, blockEndH - blockStartH);
          addLayoutInterval(layoutExistingIntervals, hangarId, lock.layoutId, {
            interval: model.newFixedSizeIntervalVar(blockStartH, sizeH, `layout_busy_${hangarId}_${idx}`),
            start: blockStartH,
            end: blockStartH + sizeH
          });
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
              const delayH = job.spreadEvenly ? Math.abs(startH - nominalStartH) : Math.max(0, startH - nominalStartH);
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
              addStandInterval(standIntervals, entry.standId, {
                interval,
                start: startH - towBeforeH,
                end: endH + towAfterH
              });
              addLayoutInterval(layoutIntervals, layoutGroup.hangarId, layoutGroup.layoutId, {
                interval: layoutInterval,
                start: startH - towBeforeH,
                end: endH + towAfterH
              });
              if (assignments.length % 64 === 0) await yieldToEventLoop();
              if (assignments.length > assignmentCap) {
                throw new Error(`OR-Tools scheduling-модель слишком большая: больше ${assignmentCap} event-stand интервалов`);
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
        if (newIntervals.length > 1) model.addNoOverlap(newIntervals.map((item) => item.interval));
        for (const newInterval of newIntervals) {
          for (const existingInterval of existingIntervals) {
            if (!intervalsOverlap(newInterval, existingInterval)) continue;
            model.addNoOverlap([newInterval.interval, existingInterval.interval]);
            if (++standConstraintSteps % 2_000 === 0) await yieldToEventLoop();
          }
        }
      }

      const layoutPairChecks = estimateLayoutPairChecks();
      if (layoutPairChecks > layoutPairCap) {
        throw new Error(`OR-Tools scheduling-модель слишком большая: ${layoutPairChecks} layout-конфликтов`);
      }

      const hangarIds = new Set([...layoutIntervals.keys(), ...layoutExistingIntervals.keys()]);
      let layoutConstraintSteps = 0;
      for (const hangarId of hangarIds) {
        const newByLayout = layoutIntervals.get(hangarId) ?? new Map<string, TimedIntervalVar[]>();
        const existingByLayout = layoutExistingIntervals.get(hangarId) ?? new Map<string, TimedIntervalVar[]>();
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
                if (!intervalsOverlap(intervalA, intervalB)) continue;
                model.addNoOverlap([intervalA.interval, intervalB.interval]);
                if (++layoutConstraintSteps % 2_000 === 0) await yieldToEventLoop();
              }
              for (const fixedB of existingB) {
                if (!intervalsOverlap(intervalA, fixedB)) continue;
                model.addNoOverlap([intervalA.interval, fixedB.interval]);
                if (++layoutConstraintSteps % 2_000 === 0) await yieldToEventLoop();
              }
            }
            for (const intervalB of newB) {
              for (const fixedA of existingA) {
                if (!intervalsOverlap(intervalB, fixedA)) continue;
                model.addNoOverlap([intervalB.interval, fixedA.interval]);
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
      solver.parameters.numSearchWorkers = resourceBudget.searchWorkers;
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
    const inputHeuristicSeed = body.solverMode === "heuristic" ? null : await runHeuristicSolver();
    const heuristicSeed = inputHeuristicSeed;
    if (body.solverMode === "heuristic") {
      solverResult = await runHeuristicSolver();
    } else if (body.solverMode === "hybrid") {
      try {
        solverResult = (await runOrToolsSolver("hybrid")) ?? {
          ...heuristicSeed!,
          fallbackReason: "OR-Tools не вернул допустимое решение"
        };
      } catch (error) {
        solverResult = {
          ...heuristicSeed!,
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
        const heuristic = heuristicSeed ?? (await runHeuristicSolver());
        solverResult = {
          ...heuristic,
          solver: "ortools",
          fallbackReason: `${reason}; показан эвристический результат (${heuristic.placements.length} размещено)`
        };
      }
    }

  let placementsPreview = solverResult.placements.slice();
  let unplacedPreview = solverResult.unplaced.slice();
  const jobByIndex = new Map(jobs.map((job) => [job.flatIndex, job]));
  const batchAdjustJobs: AdjustJob[] = unplacedPreview.flatMap((item) => {
    const job = jobByIndex.get(item.index);
    if (!job || job.compatibleEntries.length === 0) return [];
    return [{
      id: String(item.index),
      index: item.index,
      earliestMs: batchJobEarliestStartMs(job, item.intendedStartAt),
      latestStartMs: job.endToMs,
      fixedStart: job.scheduleMode === "fixedCadence" && !job.spreadEvenly,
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
          reservations: input.adjustReservations,
          fixed: placementsPreview.map((placement) => ({
            id: `fixed:${placement.index}`,
            hangarId: placement.hangarId,
            layoutId: placement.layoutId,
            standId: placement.standId,
            startMs: placement.startAt,
            endMs: placement.endAt,
            blockStartMs: body.towBlocksStand && placement.towBeforeStartAt != null ? placement.towBeforeStartAt : placement.startAt,
            blockEndMs: body.towBlocksStand && placement.towAfterEndAt != null ? placement.towAfterEndAt : placement.endAt
          })),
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
  return {
    solverResult,
    placementsPreview,
    unplacedPreview,
    adjustments: batchAdjust.adjustments
  };
}
