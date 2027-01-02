import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  EventAuditAction,
  EventPlacementOrigin,
  PlanningLevel,
  Prisma,
  type PrismaClient,
} from "@prisma/client";

import { isCCheckType } from "../../lib/cCheck.js";
import { applyCCheckImportSlotTimes } from "../../lib/cCheckImportSlot.js";
import { mskCalendarDate, parseImportDateTime, startOfMskCalendarDay } from "../../lib/localDate.js";
import { normalizePlacementGaps } from "../../lib/placementGaps.js";
import {
  importLineBaseProvided,
  loadWorkshopLineBase,
  parseImportLineBase,
  parseLineBase,
  resolveEventLineBase,
} from "../../lib/lineBase.js";
import { hangarLockKey, lockOccupancy, standLockKey } from "../../lib/occupancyLock.js";
import {
  gateAllowOverlapRequest,
  resolveAllowOverlap,
  sameStandOccupancy,
  standOccupancyWindow,
} from "../../lib/placementOverlap.js";
import { assertStandAllowsAircraft, standAllowsAircraftType } from "../../lib/standAdmission.js";
import { resolveStandLocation } from "../../lib/standLocation.js";
import { hangarAllowsStandPlacement } from "../../lib/hangarPlacement.js";
import { pickEventDisplayStage } from "../../lib/eventDisplayHangar.js";
import {
  DONE_DEADLINE_LOCK_MESSAGE,
  DONE_SCHEDULE_LOCK_MESSAGE,
  deadlineChangeBlockedWhileDone,
  isDoneScheduleLocked,
  patchTouchesDoneScheduleLock,
  reconcileEventStatus,
} from "../../lib/eventStatus.js";
import {
  DEFAULT_EVENT_STATUS,
  EventStatus,
  loadSelectableEventStatusCodes,
  loadStatusAutomation,
  eventStatusLabel,
  resolveImportEventStatus,
} from "../../lib/eventStatusCatalog.js";
import { emitStatusChangeNotifications } from "../../lib/eventStatusNotifications.js";
import {
  changeReasonAuditFields,
  requestedEventChangeNeedsReason,
  resolveStoredChangeReason,
} from "../../lib/changeReason.js";
import {
  changeReasonCorrectionChanges,
  correctionRootAuditId,
  effectiveChangeReason,
  isCorrectableReasonAudit,
  sameEffectiveChangeReason,
  storedChangeReason,
} from "../../lib/changeReasonCorrection.js";
import { UserMsg } from "../../lib/userErrors.js";
import { formatMskDateTime, inferTowRoute, type TowPlacementInput } from "../../lib/towReport.js";
import { towStartsBeforeEvent } from "../../lib/towSchedule.js";
import {
  EDGE_TOW_NORM_CODE,
  planEdgeTows,
  remapTowPlacementId,
  selectPlannedEdges,
  type TowLinkPlacement,
} from "../../lib/edgeTows.js";
import { createAutomaticEdgeTows, recordTowFieldChanges } from "../../lib/towEdgeCreate.js";
import { ensureTowNorms } from "../../lib/towNorm.js";
import { coveredEdgeRole, towChangeRows } from "../../lib/towRegistry.js";
import { laborPresenceFromMetrics } from "../../lib/laborPresence.js";
import { LABOR_EDITABLE_BLOCKS } from "../../lib/primaryMetricDepartments.js";
import {
  closureBlockMessage,
  firstHoldBlock,
  hangarOccupancyBlockMessage,
  spaceHoldConflictMessage,
} from "../../lib/spaceHold.js";
import {
  isVirtualAircraftPlaceholder,
  isVirtualTailToken,
  statusAllowsVirtualAircraft,
  VIRTUAL_AIRCRAFT_LABEL,
  virtualAircraftDisplayLabel,
} from "../../lib/virtualAircraft.js";
import { sameFileImportEventFilter, skippedImportPreviewErrors } from "../../lib/eventImportOccupancy.js";
import {
  fileDuplicateWarnings,
  planDuplicateWarnings,
  type ImportDuplicateRow,
} from "../../lib/importDuplicates.js";
import { noteBulk, noteIds } from "../../lib/liveBus.js";
import { assertFreshUpdatedAt } from "../../lib/staleWrite.js";
import { zDateTime, zUuid } from "../../lib/zod.js";
import { assertAnyPermission, assertPermission, requirePermission } from "../../lib/rbac.js";
import {
  canWriteInContext,
  changeReasonRequired,
  sandboxFilter,
  sandboxIdFor,
} from "../../plugins/sandbox.js";
import {
  collectLaborMetricsFromImportRow,
  laborImportFieldAliases,
} from "../../lib/primaryMetricDepartments.js";

const PLANNING_KIND_VALUES = ["PLANNED", "UNPLANNED"] as const;
type PlanningKind = (typeof PLANNING_KIND_VALUES)[number];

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

function assertCanImportEvents(req: any) {
  if (req.sandbox) {
    assertCanWrite(req);
    return;
  }
  assertPermission(req, "import:write");
}

function assertCanWriteTow(req: any) {
  if (req.sandbox) {
    assertCanWrite(req);
    return;
  }
  assertAnyPermission(req, ["events:write", "tows:write"]);
}

const IMPORT_FIELD_LABELS: Record<string, string> = {
  Aircraft: "Aircraft (борт)",
  Event_name: "Event_name (тип события)",
  startAt: "startAt (начало)",
  endAt: "endAt (окончание)",
  Operator: "Operator (оператор)",
  AircraftType: "AircraftType (тип ВС)",
  Event_Title: "Event_Title (название)",
  Hangar: "Hangar (ангар)",
  HangarStand: "HangarStand (место)",
  Workshop: "Workshop (ответственный цех)",
  LineBase: "LineBase (L/B)",
  DeadLine: "DeadLine (крайний срок)",
  deadlineAt: "DeadLine (крайний срок)",
  ...Object.fromEntries(
    laborImportFieldAliases().map((col) => [col.field, `${col.field} (${col.title}, ч/ч)`]),
  ),
};

function formatEventImportSchemaError(error: z.ZodError): string {
  const missingFields = new Set<string>();
  const invalidFields = new Set<string>();
  const badRowIndexes = new Set<number>();

  for (const issue of error.issues) {
    if (issue.path[0] !== "rows" || typeof issue.path[1] !== "number") continue;
    badRowIndexes.add(issue.path[1]);
    const field = typeof issue.path[2] === "string" ? issue.path[2] : null;
    if (!field) continue;
    if (issue.code === "invalid_type" && (issue as any).received === "undefined") missingFields.add(field);
    else invalidFields.add(field);
  }

  const label = (field: string) => IMPORT_FIELD_LABELS[field] ?? field;
  const parts: string[] = ["Файл не подходит для импорта событий."];

  if (missingFields.size > 0) {
    parts.push(`Не найдены обязательные колонки: ${[...missingFields].map(label).join(", ")}.`);
  } else if (invalidFields.size > 0) {
    parts.push(`Некорректные значения в колонках: ${[...invalidFields].map(label).join(", ")}.`);
  }

  if (badRowIndexes.size > 0) {
    parts.push(`Проблемных строк: ${badRowIndexes.size}.`);
  }

  parts.push(
    "Ожидаемая шапка: Operator, Aircraft, AircraftType, Event_Title, Event_name, startAt, endAt (опционально budget*/actual*/tow*, Hangar, HangarStand, Workshop, LineBase, DeadLine, laborBudget_*/laborAddBudget_*/laborNrcBudget_*/laborMps_*/laborActual_*/laborAddPlan_*/laborNrcPlan_*/laborAddActual_*/laborNrcActual_*).",
  );
  parts.push(
    "Если это файл массового планирования — перейдите на вкладку «Массовое планирование», а не «Импорт событий».",
  );

  return parts.join(" ");
}

function readEventChangeReason(
  prisma: PrismaClient,
  req: any,
  needed: boolean,
  body: { changeReasonIds?: string[]; changeReason?: string | null },
) {
  return resolveStoredChangeReason(
    () => prisma.changeReason.findMany({ select: { id: true, name: true, isActive: true, sortOrder: true } }),
    { required: changeReasonRequired(req) && needed, ids: body.changeReasonIds, comment: body.changeReason },
  );
}

function getActor(req: any) {
  const auth = req.auth as { email?: string } | undefined;
  if (auth?.email) return String(auth.email).slice(0, 80);
  const h = req.headers ?? {};
  return String(h["x-actor"] ?? h["x-user"] ?? "browser").slice(0, 80);
}

function towPlacementCaption(
  row:
    | {
        hangar?: { name?: string | null } | null;
        stand?: { code?: string | null; name?: string | null } | null;
      }
    | null
    | undefined,
) {
  if (!row) return null;
  const hangar = row.hangar?.name?.trim() || "";
  const stand = row.stand?.code?.trim() || row.stand?.name?.trim() || "";
  const text = [hangar, stand].filter(Boolean).join(" · ");
  return text || null;
}

/** Подпись борта для сообщений (реальный или виртуальный) */
function eventAircraftLabel(
  event: { aircraft?: { tailNumber: string } | null; virtualAircraft?: unknown } | null,
): string {
  if (!event) return "—";
  if (event.aircraft?.tailNumber) return event.aircraft.tailNumber;
  if (event.virtualAircraft) return virtualAircraftDisplayLabel();
  return "—";
}

function assertVirtualAircraftAllowed(event: {
  aircraftId?: string | null;
  virtualAircraft?: unknown;
  status: string;
}) {
  if (!isVirtualAircraftPlaceholder(event)) return;
  if (statusAllowsVirtualAircraft(event.status)) return;
  const err: any = new Error("VIRTUAL_AIRCRAFT_NEEDS_REAL");
  err.statusCode = 400;
  throw err;
}

function diffEvent(before: any, after: any) {
  const fields = [
    "title",
    "level",
    "status",
    "planningKind",
    "aircraftId",
    "eventTypeId",
    "startAt",
    "endAt",
    "budgetStartAt",
    "budgetEndAt",
    "actualStartAt",
    "actualEndAt",
    "hangarId",
    "layoutId",
    "notes",
    "comment",
    "towRegistryPosition",
    "virtualAircraft",
    "allowOverlap",
    "workshopId",
    "lineBase",
    "deadlineAt",
  ] as const;

  const changes: Record<string, { from: any; to: any }> = {};
  for (const f of fields) {
    const b = before[f];
    const a = after[f];
    if (b instanceof Date || a instanceof Date) {
      if (clockMinute(b) === clockMinute(a)) continue;
      changes[f] = {
        from: b instanceof Date ? b.toISOString() : (b ?? null),
        to: a instanceof Date ? a.toISOString() : (a ?? null),
      };
      continue;
    }
    if (b !== a) changes[f] = { from: b ?? null, to: a ?? null };
  }
  return changes;
}

/** Карточка хранит время до минуты. Секунды импорта не считаются правкой. */
function clockMinute(value: Date | string | null | undefined): number | null {
  if (value == null) return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) ? Math.floor(time / 60_000) : null;
}

function keepStoredInstant<T extends Date | null | undefined>(
  stored: Date | null | undefined,
  incoming: T,
): T {
  if (!(incoming instanceof Date) || !(stored instanceof Date)) return incoming;
  return (clockMinute(stored) === clockMinute(incoming) ? stored : incoming) as T;
}

function placementHistoryEqual(
  from: Array<{
    startAt: Date | string;
    endAt: Date | string;
    budgetStartAt?: Date | string | null;
    budgetEndAt?: Date | string | null;
    actualStartAt?: Date | string | null;
    actualEndAt?: Date | string | null;
    origin?: string | null;
    hangarId?: string | null;
    layoutId?: string | null;
    standId?: string | null;
  }>,
  to: typeof from,
): boolean {
  const key = (p: (typeof from)[number]) =>
    JSON.stringify({
      startAt: clockMinute(p.startAt),
      endAt: clockMinute(p.endAt),
      budgetStartAt: clockMinute(p.budgetStartAt),
      budgetEndAt: clockMinute(p.budgetEndAt),
      actualStartAt: clockMinute(p.actualStartAt),
      actualEndAt: clockMinute(p.actualEndAt),
      origin: p.origin ?? "MANUAL",
      hangarId: p.hangarId ?? null,
      layoutId: p.layoutId ?? null,
      standId: p.standId ?? null,
    });
  return from.length === to.length && from.every((p, i) => key(p) === key(to[i]!));
}

function planningKindFromBudget(
  budgetStartAt: Date | null | undefined,
  budgetEndAt: Date | null | undefined,
): PlanningKind {
  return budgetStartAt && budgetEndAt ? "PLANNED" : "UNPLANNED";
}

function normalizeCreatePlanningPeriod(params: {
  planningKind?: PlanningKind;
  startAt: Date;
  endAt: Date;
  budgetStartAt?: Date | null;
  budgetEndAt?: Date | null;
}) {
  if (params.planningKind === "UNPLANNED") {
    return { planningKind: "UNPLANNED" as const, budgetStartAt: null, budgetEndAt: null };
  }

  if (params.planningKind === "PLANNED" && !params.budgetStartAt && !params.budgetEndAt) {
    return { planningKind: "PLANNED" as const, budgetStartAt: params.startAt, budgetEndAt: params.endAt };
  }

  const planningKind =
    params.planningKind ?? planningKindFromBudget(params.budgetStartAt, params.budgetEndAt);
  return {
    planningKind,
    budgetStartAt: params.budgetStartAt ?? null,
    budgetEndAt: params.budgetEndAt ?? null,
  };
}

function normalizePatchPlanningPeriod(params: {
  existing: any;
  planningKind?: PlanningKind;
  startAt: Date;
  endAt: Date;
  budgetStartAt?: Date | null;
  budgetEndAt?: Date | null;
}) {
  if (params.planningKind === "UNPLANNED") {
    return { planningKind: "UNPLANNED" as const, budgetStartAt: null, budgetEndAt: null };
  }

  const nextBudgetStart =
    params.budgetStartAt === undefined ? (params.existing as any).budgetStartAt : params.budgetStartAt;
  const nextBudgetEnd =
    params.budgetEndAt === undefined ? (params.existing as any).budgetEndAt : params.budgetEndAt;

  if (params.planningKind === "PLANNED" && !nextBudgetStart && !nextBudgetEnd) {
    return { planningKind: "PLANNED" as const, budgetStartAt: params.startAt, budgetEndAt: params.endAt };
  }

  const budgetChanged = params.budgetStartAt !== undefined || params.budgetEndAt !== undefined;
  const planningKind =
    params.planningKind ??
    (budgetChanged
      ? planningKindFromBudget(nextBudgetStart, nextBudgetEnd)
      : ((params.existing as any).planningKind ?? planningKindFromBudget(nextBudgetStart, nextBudgetEnd)));

  return {
    planningKind,
    budgetStartAt: nextBudgetStart ?? null,
    budgetEndAt: nextBudgetEnd ?? null,
  };
}

const placementInclude = {
  hangar: true,
  layout: true,
  stand: true,
  reservation: { include: { stand: true } },
};

const eventInclude: Prisma.MaintenanceEventInclude = {
  aircraft: { include: { operator: true, type: true } },
  eventType: true,
  hangar: true,
  layout: true,
  workshop: true,
  reservations: { include: { stand: true }, orderBy: [{ startAt: "asc" }] },
  placements: { include: placementInclude, orderBy: [{ sortOrder: "asc" }, { startAt: "asc" }] },
  towSegments: { orderBy: [{ startAt: "asc" }] },
  reportMetrics: {
    where: { manHours: { not: null }, block: { in: [...LABOR_EDITABLE_BLOCKS] } },
    select: { block: true, manHours: true },
  },
  primaryExtension: { select: { normalizedFormDetail: true } },
};

function normalizeNormalizedFormDetail(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function serializeEvent(event: any) {
  const { reportMetrics, primaryExtension, ...rest } = event;
  const reservations = rest.reservations ?? [];
  const placements = rest.placements ?? [];
  const displayStages: Array<{
    placement: any;
    origin: string | null;
    hangarId: string | null;
    layoutId: string | null;
    standId: string | null;
    hangarName: string | null;
    hangarIsApron: boolean;
    startAt: Date | string | null;
    sortOrder: number;
  }> = placements.map((placement: any, index: number) => ({
    placement,
    origin: placement.origin ?? null,
    hangarId: placement.hangarId ?? placement.hangar?.id ?? placement.layout?.hangarId ?? null,
    layoutId: placement.layoutId ?? placement.layout?.id ?? null,
    standId: placement.standId ?? placement.stand?.id ?? null,
    hangarName: placement.hangar?.name ?? placement.layout?.hangar?.name ?? null,
    hangarIsApron: placement.hangar?.isApron === true || placement.layout?.hangar?.isApron === true,
    startAt: placement.startAt ?? null,
    sortOrder: placement.sortOrder ?? index,
  }));
  const display = pickEventDisplayStage(displayStages)?.placement;
  const hangar = display?.hangar ?? rest.hangar;
  const layout = display?.layout ?? rest.layout;
  const hangarId = display ? (display.hangarId ?? display.hangar?.id ?? null) : rest.hangarId;
  const layoutId = display ? (display.layoutId ?? display.layout?.id ?? null) : rest.layoutId;
  const reservation = display
    ? (display.reservation ??
      (display.stand
        ? {
            stand: display.stand,
            standId: display.standId ?? display.stand.id ?? null,
            layoutId,
          }
        : null))
    : (reservations[0] ?? null);
  return {
    ...rest,
    hangarId,
    layoutId,
    hangar,
    layout,
    reservation,
    placements,
    laborPresence: Array.isArray(reportMetrics) ? laborPresenceFromMetrics(reportMetrics) : null,
    normalizedFormDetail: primaryExtension?.normalizedFormDetail ?? null,
  };
}

function defaultPlacementFromEvent(event: any) {
  const reservation = event.reservations?.[0] ?? event.reservation ?? null;
  return {
    startAt: reservation?.startAt ?? event.startAt,
    endAt: reservation?.endAt ?? event.endAt,
    budgetStartAt: event.budgetStartAt ?? null,
    budgetEndAt: event.budgetEndAt ?? null,
    actualStartAt: event.actualStartAt ?? null,
    actualEndAt: event.actualEndAt ?? null,
    hangarId: event.hangarId ?? event.layout?.hangarId ?? null,
    layoutId: reservation?.layoutId ?? event.layoutId ?? null,
    standId: reservation?.standId ?? null,
    sortOrder: 0,
  };
}

const zPlacementInput = z.object({
  id: zUuid.optional(),
  origin: z.nativeEnum(EventPlacementOrigin).optional(),
  startAt: zDateTime,
  endAt: zDateTime,
  budgetStartAt: zDateTime.nullable().optional(),
  budgetEndAt: zDateTime.nullable().optional(),
  actualStartAt: zDateTime.nullable().optional(),
  actualEndAt: zDateTime.nullable().optional(),
  hangarId: zUuid.nullable().optional(),
  layoutId: zUuid.nullable().optional(),
  standId: zUuid.nullable().optional(),
  sortOrder: z.number().int().min(0).optional(),
});

type PlacementInput = z.infer<typeof zPlacementInput>;

function assertPlacementPeriods(placements: PlacementInput[], eventStart: Date, eventEnd: Date) {
  const sorted = [...placements].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i]!;
    if (p.endAt <= p.startAt) throw new Error(UserMsg.PLACEMENT_END_AFTER_START);
    if (Boolean(p.budgetStartAt) !== Boolean(p.budgetEndAt)) {
      throw new Error(UserMsg.BUDGET_BOTH_DATES);
    }
    if (p.budgetStartAt && p.budgetEndAt && p.budgetEndAt <= p.budgetStartAt) {
      throw new Error(UserMsg.BUDGET_END_AFTER_START);
    }
    if (Boolean(p.actualStartAt) !== Boolean(p.actualEndAt)) {
      throw new Error(UserMsg.ACTUAL_BOTH_DATES);
    }
    if (p.actualStartAt && p.actualEndAt && p.actualEndAt <= p.actualStartAt) {
      throw new Error(UserMsg.ACTUAL_END_AFTER_START);
    }
    if (p.startAt < eventStart || p.endAt > eventEnd) {
      throw new Error(UserMsg.PLACEMENT_WITHIN_EVENT);
    }
    const prev = sorted[i - 1];
    if (prev && prev.endAt > p.startAt) {
      throw new Error(UserMsg.PLACEMENT_NO_OVERLAP);
    }
  }
}

async function resolvePlacementLocation(tx: any, p: PlacementInput) {
  let layoutId = p.layoutId ?? null;
  let hangarId = p.hangarId ?? null;
  let standId = p.standId ?? null;

  if (standId) {
    const stand = await tx.hangarStand.findUnique({
      where: { id: standId },
      include: { layout: { select: { id: true, hangarId: true } } },
    });
    if (!stand) throw new Error(UserMsg.STAND_NOT_FOUND);
    if (layoutId && stand.layoutId !== layoutId) throw new Error(UserMsg.STAND_NOT_IN_LAYOUT);
    layoutId = stand.layoutId;
    hangarId = stand.layout.hangarId;
  } else if (layoutId) {
    const layout = await tx.hangarLayout.findUnique({
      where: { id: layoutId },
      select: { id: true, hangarId: true },
    });
    if (!layout) throw new Error(UserMsg.LAYOUT_NOT_FOUND);
    if (hangarId && layout.hangarId !== hangarId) throw new Error(UserMsg.LAYOUT_NOT_IN_HANGAR);
    hangarId = layout.hangarId;
  }

  if (hangarId && (layoutId || standId)) {
    const hangar = await tx.hangar.findUnique({
      where: { id: hangarId },
      select: { isPhysical: true },
    });
    if (!hangarAllowsStandPlacement(hangar)) throw new Error(UserMsg.VIRTUAL_HANGAR_NO_PLACEMENT);
  }

  return { hangarId, layoutId, standId };
}

const INACTIVE_SLOT_STATUSES = [EventStatus.CANCELLED, EventStatus.DELETED];

async function assertPlacementConflicts(
  tx: any,
  params: {
    sandboxId: string | null;
    eventId: string;
    hangarId: string | null;
    layoutId: string | null;
    standId: string | null;
    startAt: Date;
    endAt: Date;
    actualStartAt?: Date | null;
    actualEndAt?: Date | null;
    allowOverlap?: boolean;
    /** Занятость без места закрывает весь ангар и сама требует свободный ангар. */
    occupancyScope?: boolean;
  },
) {
  const occupied = standOccupancyWindow(params);
  if (!params.standId) {
    if (params.occupancyScope && params.hangarId) {
      const message = await hangarOccupancyBlockMessage(tx, {
        sandboxId: params.sandboxId,
        hangarId: params.hangarId,
        startAt: occupied.startAt,
        endAt: occupied.endAt,
        ignoreEventId: params.eventId,
      });
      if (message) throw new Error(message);
    }
    return;
  }

  if (params.hangarId && params.layoutId) {
    const holdMessage = await closureBlockMessage(tx, {
      sandboxId: params.sandboxId,
      hangarId: params.hangarId,
      layoutId: params.layoutId,
      standId: params.standId,
      startAt: occupied.startAt,
      endAt: occupied.endAt,
      ignoreEventId: params.eventId,
    });
    if (holdMessage) throw new Error(holdMessage);
  }
  if (params.allowOverlap) return;
  const activeEvent = { status: { notIn: INACTIVE_SLOT_STATUSES } };
  const factOverlaps = {
    actualStartAt: { lt: occupied.endAt },
    actualEndAt: { gt: occupied.startAt },
  };

  {
    const conflict = await tx.standReservation.findFirst({
      where: {
        sandboxId: params.sandboxId,
        standId: params.standId,
        eventId: { not: params.eventId },
        startAt: { lt: occupied.endAt },
        endAt: { gt: occupied.startAt },
        event: activeEvent,
      },
      include: { event: { include: { aircraft: true } } },
    });
    const factConflict = conflict
      ? null
      : await tx.eventPlacement.findFirst({
          where: {
            sandboxId: params.sandboxId,
            standId: params.standId,
            eventId: { not: params.eventId },
            ...factOverlaps,
            event: activeEvent,
          },
          include: { event: { include: { aircraft: true } } },
        });
    const hit = conflict ?? factConflict;
    if (hit) {
      throw new Error(`Место уже занято: ${hit.event.title} (${eventAircraftLabel(hit.event)})`);
    }
  }

  if (params.hangarId && params.layoutId) {
    const layoutConflict = await tx.standReservation.findFirst({
      where: {
        sandboxId: params.sandboxId,
        eventId: { not: params.eventId },
        layoutId: { not: params.layoutId },
        startAt: { lt: occupied.endAt },
        endAt: { gt: occupied.startAt },
        layout: { hangarId: params.hangarId },
        event: activeEvent,
      },
      include: { layout: { select: { name: true } }, event: { include: { aircraft: true } } },
      orderBy: [{ startAt: "asc" }],
    });
    const layoutFactConflict = layoutConflict
      ? null
      : await tx.eventPlacement.findFirst({
          where: {
            sandboxId: params.sandboxId,
            eventId: { not: params.eventId },
            standId: { not: null },
            layoutId: { not: params.layoutId },
            hangarId: params.hangarId,
            ...factOverlaps,
            event: activeEvent,
          },
          include: { layout: { select: { name: true } }, event: { include: { aircraft: true } } },
          orderBy: [{ startAt: "asc" }],
        });
    const hit = layoutConflict ?? layoutFactConflict;
    if (hit) {
      throw new Error(
        `В этот период в ангаре уже используется другая схема расстановки: ${hit.layout?.name ?? "другая схема"} (${hit.event.title}, ${eventAircraftLabel(hit.event)})`,
      );
    }
  }
}

async function replaceEventPlacements(
  tx: any,
  params: {
    eventId: string;
    sandboxId: string | null;
    eventStart: Date;
    eventEnd: Date;
    placements: PlacementInput[];
    allowOverlap?: boolean;
    autoFillGapPlacements?: boolean;
  },
) {
  const sourcePlacements: PlacementInput[] = params.placements.length
    ? [...params.placements].sort(
        (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.startAt.getTime() - b.startAt.getTime(),
      )
    : [
        {
          origin: EventPlacementOrigin.MANUAL,
          startAt: params.eventStart,
          endAt: params.eventEnd,
          budgetStartAt: null,
          budgetEndAt: null,
          actualStartAt: null,
          actualEndAt: null,
          hangarId: null,
          layoutId: null,
          standId: null,
          sortOrder: 0,
        },
      ];
  const placements = normalizePlacementGaps(sourcePlacements, {
    enabled: params.autoFillGapPlacements ?? true,
  }) as PlacementInput[];

  assertPlacementPeriods(placements, params.eventStart, params.eventEnd);

  const previousPlacements: TowLinkPlacement[] = (
    await tx.eventPlacement.findMany({
      where: { eventId: params.eventId },
      select: { id: true, origin: true, startAt: true, endAt: true, standId: true, hangarId: true },
    })
  ).map((placement: TowLinkPlacement) => ({
    id: placement.id,
    origin: placement.origin === "AUTO_GAP" ? "AUTO_GAP" : "MANUAL",
    startAt: placement.startAt,
    endAt: placement.endAt,
    standId: placement.standId,
    hangarId: placement.hangarId,
  }));
  const linkedTows = await tx.eventTow.findMany({
    where: { eventId: params.eventId, placementId: { not: null } },
    select: { id: true, placementId: true, startAt: true, endAt: true },
  });

  const owner = await tx.maintenanceEvent.findUnique({
    where: { id: params.eventId },
    select: {
      aircraft: { select: { typeId: true } },
      virtualAircraft: true,
      eventType: { select: { kind: true } },
    },
  });
  const occupancy = owner?.eventType?.kind === "OCCUPANCY";
  const aircraftTypeId =
    owner?.aircraft?.typeId ??
    (owner?.virtualAircraft as { aircraftTypeId?: string } | null)?.aircraftTypeId ??
    null;

  const locatedPlacements = [];
  for (const p of placements) {
    const located = await resolvePlacementLocation(tx, p);
    locatedPlacements.push({ placement: p, location: resolveStandLocation(located) });
  }
  await lockOccupancy(
    tx,
    locatedPlacements.flatMap((item) => [
      item.location.standId ? standLockKey(params.sandboxId, item.location.standId) : "",
      item.location.hangarId ? hangarLockKey(params.sandboxId, item.location.hangarId) : "",
    ]),
  );

  await tx.standReservation.deleteMany({ where: { eventId: params.eventId } });
  await tx.eventPlacement.deleteMany({ where: { eventId: params.eventId } });

  const hangarIds = [
    ...new Set(locatedPlacements.map((item) => item.location.hangarId).filter((id): id is string => Boolean(id))),
  ];
  const hangarRows = hangarIds.length
    ? await tx.hangar.findMany({
        where: { id: { in: hangarIds } },
        select: { id: true, name: true, isApron: true },
      })
    : [];
  const hangarById = new Map<string, { id: string; name: string; isApron: boolean }>(
    hangarRows.map((hangar: { id: string; name: string; isApron: boolean }) => [hangar.id, hangar]),
  );
  const displayLocation = pickEventDisplayStage(
    locatedPlacements.map((item, index) => {
      const hangar = item.location.hangarId ? hangarById.get(item.location.hangarId) : undefined;
      return {
        origin: item.placement.origin ?? EventPlacementOrigin.MANUAL,
        hangarId: item.location.hangarId,
        layoutId: item.location.layoutId,
        standId: item.location.standId,
        hangarName: hangar?.name ?? null,
        hangarIsApron: hangar?.isApron === true,
        startAt: item.placement.startAt,
        sortOrder: index,
      };
    }),
  );
  const createdPlacements: TowLinkPlacement[] = [];
  for (const [idx, item] of locatedPlacements.entries()) {
    const p = item.placement;
    const location = item.location;
    if (!occupancy && location.occupiesStand && location.standId) {
      await assertStandAllowsAircraft(tx, location.standId, aircraftTypeId);
    }
    await assertPlacementConflicts(tx, {
      sandboxId: params.sandboxId,
      eventId: params.eventId,
      hangarId: location.hangarId,
      layoutId: location.layoutId,
      standId: location.occupiesStand ? location.standId : null,
      startAt: p.startAt,
      endAt: p.endAt,
      actualStartAt: p.actualStartAt ?? null,
      actualEndAt: p.actualEndAt ?? null,
      allowOverlap: params.allowOverlap,
      occupancyScope: occupancy && !location.standId,
    });

    const placement = await tx.eventPlacement.create({
      data: {
        eventId: params.eventId,
        sandboxId: params.sandboxId,
        origin: p.origin ?? EventPlacementOrigin.MANUAL,
        startAt: p.startAt,
        endAt: p.endAt,
        budgetStartAt: p.budgetStartAt ?? null,
        budgetEndAt: p.budgetEndAt ?? null,
        actualStartAt: p.actualStartAt ?? null,
        actualEndAt: p.actualEndAt ?? null,
        hangarId: location.hangarId,
        layoutId: location.layoutId,
        standId: location.standId,
        sortOrder: idx,
      },
    });
    createdPlacements.push({
      id: placement.id,
      origin: placement.origin === "AUTO_GAP" ? "AUTO_GAP" : "MANUAL",
      startAt: placement.startAt,
      endAt: placement.endAt,
      standId: placement.standId,
      hangarId: placement.hangarId,
    });

    if (location.occupiesStand && location.layoutId && location.standId) {
      const occupied = standOccupancyWindow(p);
      await tx.standReservation.create({
        data: {
          eventId: params.eventId,
          placementId: placement.id,
          sandboxId: params.sandboxId,
          layoutId: location.layoutId,
          standId: location.standId,
          startAt: occupied.startAt,
          endAt: occupied.endAt,
        },
      });
    }
  }

  for (const tow of linkedTows) {
    const placementId = remapTowPlacementId(tow, previousPlacements, createdPlacements);
    if (placementId) {
      await tx.eventTow.update({ where: { id: tow.id }, data: { placementId } });
    }
  }

  await tx.maintenanceEvent.update({
    where: { id: params.eventId },
    data: {
      hangarId: displayLocation?.hangarId ?? null,
      layoutId: displayLocation?.layoutId ?? null,
    },
  });

  return placements;
}

export const eventsRoutes: FastifyPluginAsync = async (app) => {
  // Важно для производительности: UI будет запрашивать события по диапазону дат
  app.get("/", async (req) => {
    assertPermission(req, "events:read");
    const query = z
      .object({
        from: zDateTime.optional(),
        to: zDateTime.optional(),
        hangarId: zUuid.optional(),
        layoutId: zUuid.optional(),
        aircraftId: zUuid.optional(),
        aircraftTypeId: zUuid.optional(),
        level: z.nativeEnum(PlanningLevel).optional(),
      })
      .parse(req.query ?? {});

    const from = query.from ?? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const to = query.to ?? new Date(Date.now() + 180 * 24 * 60 * 60 * 1000);

    const rows = await app.prisma.maintenanceEvent.findMany({
      where: {
        ...sandboxFilter(req),
        status: { not: EventStatus.DELETED },
        ...(query.level ? { level: query.level } : {}),
        ...(query.hangarId
          ? { OR: [{ hangarId: query.hangarId }, { placements: { some: { hangarId: query.hangarId } } }] }
          : {}),
        ...(query.layoutId
          ? { OR: [{ layoutId: query.layoutId }, { placements: { some: { layoutId: query.layoutId } } }] }
          : {}),
        ...(query.aircraftId ? { aircraftId: query.aircraftId } : {}),
        ...(query.aircraftTypeId ? { aircraft: { typeId: query.aircraftTypeId } } : {}),
        // пересечение диапазонов [startAt, endAt): оперативный план, факт и этапы размещения.
        OR: [
          { startAt: { lt: to }, endAt: { gt: from } },
          { actualStartAt: { lt: to }, actualEndAt: { gt: from } },
          { placements: { some: { startAt: { lt: to }, endAt: { gt: from } } } },
          { placements: { some: { actualStartAt: { lt: to }, actualEndAt: { gt: from } } } },
        ],
      },
      include: eventInclude,
      orderBy: [{ startAt: "asc" }],
    });
    return rows.map(serializeEvent);
  });

  // Карточка по id (без диапазона дат) — для deep-link / уведомлений
  app.get("/:id", async (req) => {
    assertPermission(req, "events:read");
    const id = zUuid.parse((req.params as any).id);
    const row = await app.prisma.maintenanceEvent.findFirst({
      where: { id, ...sandboxFilter(req), status: { not: EventStatus.DELETED } },
      include: eventInclude,
    });
    if (!row) throw app.httpErrors.notFound(UserMsg.EVENT_NOT_FOUND);
    return serializeEvent(row);
  });

  // --- Буксировки (интервалы) ---
  app.get("/:id/tows", async (req) => {
    assertPermission(req, "events:read");
    const eventId = zUuid.parse((req.params as any).id);
    return await app.prisma.eventTow.findMany({
      where: { eventId, ...sandboxFilter(req) },
      include: { placement: { include: { hangar: true, stand: true } } },
      orderBy: [{ startAt: "asc" }],
    });
  });

  app.post("/:id/tows/edges", async (req) => {
    assertCanWriteTow(req);
    const eventId = zUuid.parse((req.params as any).id);
    const body = z
      .object({
        changeReason: z.string().trim().min(1).max(1000).optional(),
        changeReasonIds: z.array(z.string().uuid()).max(20).optional(),
        role: z.enum(["event-in", "event-out", "gap-in", "gap-out"]).optional(),
      })
      .parse(req.body ?? {});

    const ev = await app.prisma.maintenanceEvent.findFirst({
      where: { id: eventId, ...sandboxFilter(req) },
      include: {
        placements: { include: { stand: true }, orderBy: [{ sortOrder: "asc" }, { startAt: "asc" }] },
        towSegments: { orderBy: [{ startAt: "asc" }] },
      },
    });
    if (!ev) throw app.httpErrors.notFound(UserMsg.EVENT_NOT_FOUND);
    if (isDoneScheduleLocked(ev.status)) {
      throw app.httpErrors.badRequest(DONE_SCHEDULE_LOCK_MESSAGE);
    }

    await ensureTowNorms(app.prisma);
    const norm = await app.prisma.towNorm.findUnique({ where: { code: EDGE_TOW_NORM_CODE } });
    if (!norm || !norm.isActive || norm.minutes < 1) {
      throw app.httpErrors.badRequest("Не задан норматив буксировки");
    }

    const waivers = await app.prisma.eventTowWaiver.findMany({
      where: { eventId },
      select: { role: true },
    });
    const waived = new Set(waivers.map((waiver) => waiver.role));
    if (body.role && waived.has(body.role)) {
      throw app.httpErrors.badRequest("Буксировка на этом крае не требуется");
    }

    const plan = planEdgeTows({
      minutes: norm.minutes,
      placements: ev.placements.map((placement) => ({
        id: placement.id,
        origin: placement.origin === "AUTO_GAP" ? "AUTO_GAP" : "MANUAL",
        startAt: placement.startAt,
        endAt: placement.endAt,
        standCode: placement.stand?.code || placement.stand?.name || null,
      })),
      existing: ev.towSegments.map((tow) => ({ startAt: tow.startAt, endAt: tow.endAt })),
    });

    const chosen = selectPlannedEdges(plan, body.role).filter((tow) => !waived.has(tow.role));
    if (body.role && chosen.length === 0) {
      const skipped = plan.skipped[0];
      throw app.httpErrors.badRequest(
        skipped ? `${skipped.label}: ${skipped.reason}` : "Этот край уже занят",
      );
    }

    const sbId = sandboxIdFor(req);
    const created = await app.prisma.$transaction(async (tx) => {
      const rows = [];
      for (const tow of chosen) {
        rows.push(
          await tx.eventTow.create({
            data: {
              eventId,
              sandboxId: sbId,
              startAt: tow.startAt,
              endAt: tow.endAt,
              placementId: tow.placementId,
              fromLabel: tow.fromLabel || null,
              toLabel: tow.toLabel || null,
            },
          }),
        );
      }
      if (rows.length > 0) {
        await tx.maintenanceEventAudit.create({
          data: {
            eventId,
            sandboxId: sbId,
            action: EventAuditAction.UPDATE,
            actor: getActor(req),
            reason: body.changeReason ?? "Буксировка",
            changes: {
              tow: {
                add: rows.map((row) => ({
                  id: row.id,
                  startAt: row.startAt.toISOString(),
                  endAt: row.endAt.toISOString(),
                  placementId: row.placementId,
                  fromLabel: row.fromLabel,
                  toLabel: row.toLabel,
                })),
              },
            },
          },
        });
      }
      return rows;
    });

    await recordTowFieldChanges(
      app.prisma,
      created.flatMap((row) =>
        towChangeRows({
          eventId,
          towId: row.id,
          sandboxId: sbId,
          actor: getActor(req),
          reason: body.changeReason ?? "Норматив края",
          pairs: [
            { field: "Начало буксировки (мск)", before: "", after: formatMskDateTime(row.startAt) },
            { field: "Окончание буксировки (мск)", before: "", after: formatMskDateTime(row.endAt) },
            { field: "Откуда", before: "", after: row.fromLabel ?? "" },
            { field: "Куда", before: "", after: row.toLabel ?? "" },
          ],
        }),
      ),
    );

    if (created.length > 0) noteIds(req, sbId, ["tows", "events"], [eventId]);
    return {
      minutes: norm.minutes,
      created: created.map((row) => ({
        id: row.id,
        startAt: row.startAt.toISOString(),
        endAt: row.endAt.toISOString(),
        placementId: row.placementId,
        fromLabel: row.fromLabel,
        toLabel: row.toLabel,
      })),
      skipped: plan.skipped,
      kept: plan.kept,
    };
  });

  app.post("/:id/tows", async (req) => {
    assertCanWriteTow(req);
    const eventId = zUuid.parse((req.params as any).id);
    const body = z
      .object({
        startAt: zDateTime,
        endAt: zDateTime,
        placementId: zUuid.nullable().optional(),
        fromLabel: z.string().trim().max(120).nullable().optional(),
        toLabel: z.string().trim().max(120).nullable().optional(),
        notes: z.string().trim().max(2000).nullable().optional(),
        changeReason: z.string().trim().min(1).max(1000).optional(),
        changeReasonIds: z.array(z.string().uuid()).max(20).optional(),
      })
      .refine((v) => v.endAt > v.startAt, { message: UserMsg.END_AFTER_START })
      .parse(req.body);

    const ev = await app.prisma.maintenanceEvent.findFirst({
      where: { id: eventId, ...sandboxFilter(req) },
      include: {
        hangar: true,
        reservations: { include: { stand: true }, take: 1 },
        placements: {
          include: { hangar: true, stand: true },
          orderBy: [{ sortOrder: "asc" }, { startAt: "asc" }],
        },
      },
    });
    if (!ev) throw app.httpErrors.notFound(UserMsg.EVENT_NOT_FOUND);
    if (isDoneScheduleLocked(ev.status)) {
      throw app.httpErrors.badRequest(DONE_SCHEDULE_LOCK_MESSAGE);
    }
    if (towStartsBeforeEvent(body.startAt, ev.startAt)) {
      throw app.httpErrors.badRequest(UserMsg.TOW_WITHIN_EVENT);
    }

    const placementRows: TowPlacementInput[] = ev.placements.map((p) => ({
      id: p.id,
      startAt: p.startAt,
      endAt: p.endAt,
      hangarId: p.hangarId ?? p.hangar?.id ?? null,
      hangarCode: p.hangar?.code ?? null,
      hangarName: p.hangar?.name ?? null,
      standCode: p.stand?.code || p.stand?.name || null,
    }));
    if (body.placementId && !placementRows.some((p) => p.id === body.placementId)) {
      throw app.httpErrors.badRequest("Этап размещения не найден у этого события");
    }
    const bound = body.placementId ? (placementRows.find((p) => p.id === body.placementId) ?? null) : null;
    const inferred = inferTowRoute(
      body.startAt,
      body.endAt,
      placementRows,
      {
        hangarId: ev.hangarId,
        hangarCode: ev.hangar?.code ?? null,
        hangarName: ev.hangar?.name ?? null,
        occupancyMs: null,
      },
      bound,
    );
    const fromLabel = body.fromLabel !== undefined ? body.fromLabel : inferred.fromStand;
    const toLabel =
      body.toLabel !== undefined ? body.toLabel : inferred.toStand || ev.reservations[0]?.stand?.code || null;

    const sbId = sandboxIdFor(req);
    const created = await app.prisma.eventTow.create({
      data: {
        eventId,
        startAt: body.startAt,
        endAt: body.endAt,
        sandboxId: sbId,
        placementId: body.placementId ?? inferred.placementId,
        fromLabel,
        toLabel,
        notes: body.notes ?? null,
      },
    });
    const covered = coveredEdgeRole(
      created,
      ev.placements.map((placement) => ({
        id: placement.id,
        origin: placement.origin === "AUTO_GAP" ? "AUTO_GAP" : "MANUAL",
        startAt: placement.startAt,
        endAt: placement.endAt,
      })),
    );
    if (covered) {
      await app.prisma.eventTowWaiver.deleteMany({ where: { eventId, role: covered } });
    }
    await recordTowFieldChanges(
      app.prisma,
      towChangeRows({
        eventId,
        towId: created.id,
        sandboxId: sbId,
        actor: getActor(req),
        reason: body.changeReason ?? "Буксировка",
        pairs: [
          { field: "Начало буксировки (мск)", before: "", after: formatMskDateTime(created.startAt) },
          { field: "Окончание буксировки (мск)", before: "", after: formatMskDateTime(created.endAt) },
          { field: "Откуда", before: "", after: created.fromLabel ?? "" },
          { field: "Куда", before: "", after: created.toLabel ?? "" },
        ],
      }),
    );

    await app.prisma.maintenanceEventAudit.create({
      data: {
        eventId,
        sandboxId: sbId,
        action: EventAuditAction.UPDATE,
        actor: getActor(req),
        reason: body.changeReason ?? "Буксировка",
        changes: {
          tow: {
            add: {
              id: created.id,
              startAt: created.startAt.toISOString(),
              endAt: created.endAt.toISOString(),
              placementId: created.placementId,
              fromLabel: created.fromLabel,
              toLabel: created.toLabel,
            },
          },
        },
      },
    });

    noteIds(req, sbId, ["tows", "events"], [eventId]);
    return created;
  });

  app.patch("/:id/tows/:towId", async (req) => {
    assertCanWriteTow(req);
    const eventId = zUuid.parse((req.params as any).id);
    const towId = zUuid.parse((req.params as any).towId);
    const body = z
      .object({
        startAt: zDateTime.optional(),
        endAt: zDateTime.optional(),
        placementId: zUuid.nullable().optional(),
        fromLabel: z.string().trim().max(120).nullable().optional(),
        toLabel: z.string().trim().max(120).nullable().optional(),
        notes: z.string().trim().max(2000).nullable().optional(),
        startChangeReason: z.string().trim().max(1000).nullable().optional(),
        changeReason: z.string().trim().min(1).max(1000).optional(),
        changeReasonIds: z.array(z.string().uuid()).max(20).optional(),
        baseUpdatedAt: zDateTime.optional(),
      })
      .parse(req.body);

    const ev = await app.prisma.maintenanceEvent.findFirst({
      where: { id: eventId, ...sandboxFilter(req) },
      include: {
        hangar: true,
        reservations: { include: { stand: true }, take: 1 },
        placements: {
          include: { hangar: true, stand: true },
          orderBy: [{ sortOrder: "asc" }, { startAt: "asc" }],
        },
      },
    });
    if (!ev) throw app.httpErrors.notFound(UserMsg.EVENT_NOT_FOUND);
    if (isDoneScheduleLocked(ev.status)) {
      throw app.httpErrors.badRequest(DONE_SCHEDULE_LOCK_MESSAGE);
    }

    const existing = await app.prisma.eventTow.findFirst({
      where: { id: towId, eventId, ...sandboxFilter(req) },
      include: { placement: { include: { hangar: true, stand: true } } },
    });
    if (!existing) throw app.httpErrors.notFound(UserMsg.RECORD_NOT_FOUND);
    assertFreshUpdatedAt(existing.updatedAt, body.baseUpdatedAt);

    const nextStart = body.startAt ?? existing.startAt;
    const nextEnd = body.endAt ?? existing.endAt;
    if (nextEnd <= nextStart) throw app.httpErrors.badRequest(UserMsg.END_AFTER_START);
    if (towStartsBeforeEvent(nextStart, ev.startAt)) {
      throw app.httpErrors.badRequest(UserMsg.TOW_WITHIN_EVENT);
    }
    const startChanged = body.startAt != null && body.startAt.getTime() !== existing.startAt.getTime();
    const endChanged = body.endAt != null && body.endAt.getTime() !== existing.endAt.getTime();
    if (startChanged && !String(body.startChangeReason ?? body.changeReason ?? "").trim()) {
      throw app.httpErrors.badRequest("Укажите причину изменения времени начала буксировки");
    }

    const placementRows: TowPlacementInput[] = ev.placements.map((p) => ({
      id: p.id,
      startAt: p.startAt,
      endAt: p.endAt,
      hangarId: p.hangarId ?? p.hangar?.id ?? null,
      hangarCode: p.hangar?.code ?? null,
      hangarName: p.hangar?.name ?? null,
      standCode: p.stand?.code || p.stand?.name || null,
    }));
    if (body.placementId && !placementRows.some((p) => p.id === body.placementId)) {
      throw app.httpErrors.badRequest("Этап размещения не найден у этого события");
    }
    const nextPlacementId = body.placementId === undefined ? existing.placementId : body.placementId;
    const bound = nextPlacementId ? (placementRows.find((p) => p.id === nextPlacementId) ?? null) : null;
    const inferred = inferTowRoute(
      nextStart,
      nextEnd,
      placementRows,
      {
        hangarId: ev.hangarId,
        hangarCode: ev.hangar?.code ?? null,
        hangarName: ev.hangar?.name ?? null,
        occupancyMs: null,
      },
      bound,
    );
    const fromLabel = body.fromLabel !== undefined ? body.fromLabel : inferred.fromStand;
    const toLabel =
      body.toLabel !== undefined
        ? body.toLabel
        : inferred.toStand || ev.reservations[0]?.stand?.code || existing.toLabel;

    const updated = await app.prisma.eventTow.update({
      where: { id: towId },
      data: {
        startAt: nextStart,
        endAt: nextEnd,
        placementId: nextPlacementId,
        fromLabel,
        toLabel,
        notes: body.notes === undefined ? undefined : body.notes,
        startChangeReason:
          body.startChangeReason === undefined
            ? startChanged
              ? (body.changeReason ?? existing.startChangeReason)
              : undefined
            : body.startChangeReason,
      },
      include: { placement: { include: { hangar: true, stand: true } } },
    });

    const beforePlace = towPlacementCaption(existing.placement);
    const afterPlace = towPlacementCaption(updated.placement);
    const labelChanged = (existing.fromLabel ?? null) !== (fromLabel ?? null);
    const toLabelChanged = (existing.toLabel ?? null) !== (toLabel ?? null);
    const placeChanged =
      (existing.placementId ?? null) !== (nextPlacementId ?? null) || beforePlace !== afterPlace;
    const notesChanged = body.notes !== undefined && (existing.notes ?? null) !== (body.notes ?? null);
    const towChanges: Record<string, unknown> = {};
    if (startChanged)
      towChanges.startAt = { from: existing.startAt.toISOString(), to: nextStart.toISOString() };
    if (endChanged) towChanges.endAt = { from: existing.endAt.toISOString(), to: nextEnd.toISOString() };
    if (labelChanged) towChanges.fromLabel = { from: existing.fromLabel ?? null, to: fromLabel ?? null };
    if (toLabelChanged) towChanges.toLabel = { from: existing.toLabel ?? null, to: toLabel ?? null };
    if (placeChanged) towChanges.placementLabel = { from: beforePlace, to: afterPlace };
    if (notesChanged) towChanges.notes = { from: existing.notes ?? null, to: body.notes ?? null };
    if (startChanged && (body.startChangeReason ?? body.changeReason)) {
      towChanges.startChangeReason = body.startChangeReason ?? body.changeReason;
    }
    if (Object.keys(towChanges).length > 0) {
      await app.prisma.maintenanceEventAudit.create({
        data: {
          eventId,
          sandboxId: sandboxIdFor(req),
          action: EventAuditAction.UPDATE,
          actor: getActor(req),
          reason: body.changeReason ?? body.startChangeReason ?? "Буксировка",
          changes: { tow: towChanges } as Prisma.InputJsonValue,
        },
      });
    }

    noteIds(req, sandboxIdFor(req), ["tows", "events"], [eventId]);
    return updated;
  });

  app.delete("/:id/tows/:towId", async (req) => {
    assertCanWriteTow(req);
    const eventId = zUuid.parse((req.params as any).id);
    const towId = zUuid.parse((req.params as any).towId);
    const query = z
      .object({
        changeReason: z.string().trim().min(1).max(1000).optional(),
        changeReasonIds: z.array(z.string().uuid()).max(20).optional(),
      })
      .parse((req.query ?? {}) as any);

    const event = await app.prisma.maintenanceEvent.findFirst({
      where: { id: eventId, ...sandboxFilter(req) },
      select: { id: true, status: true },
    });
    if (!event) throw app.httpErrors.notFound(UserMsg.EVENT_NOT_FOUND);
    if (isDoneScheduleLocked(event.status)) {
      throw app.httpErrors.badRequest(DONE_SCHEDULE_LOCK_MESSAGE);
    }

    const existing = await app.prisma.eventTow.findFirst({
      where: { id: towId, eventId, ...sandboxFilter(req) },
    });
    if (!existing) return { ok: true, deleted: 0 };

    await app.prisma.eventTow.delete({ where: { id: towId } });
    await recordTowFieldChanges(
      app.prisma,
      towChangeRows({
        eventId,
        towId,
        sandboxId: sandboxIdFor(req),
        actor: getActor(req),
        reason: query.changeReason ?? "Снятие буксировки",
        pairs: [
          { field: "Начало буксировки (мск)", before: formatMskDateTime(existing.startAt), after: "" },
          { field: "Окончание буксировки (мск)", before: formatMskDateTime(existing.endAt), after: "" },
          { field: "Откуда", before: existing.fromLabel ?? "", after: "" },
          { field: "Куда", before: existing.toLabel ?? "", after: "" },
        ],
      }),
    );
    await app.prisma.maintenanceEventAudit.create({
      data: {
        eventId,
        sandboxId: sandboxIdFor(req),
        action: EventAuditAction.UPDATE,
        actor: getActor(req),
        reason: query.changeReason ?? "Буксировка",
        changes: {
          tow: {
            delete: {
              id: towId,
              startAt: existing.startAt.toISOString(),
              endAt: existing.endAt.toISOString(),
              fromLabel: existing.fromLabel,
              toLabel: existing.toLabel,
            },
          },
        },
      },
    });
    noteIds(req, sandboxIdFor(req), ["tows", "events"], [eventId]);
    return { ok: true, deleted: 1 };
  });

  app.get("/:id/placements", async (req) => {
    assertPermission(req, "events:read");
    const eventId = zUuid.parse((req.params as any).id);
    const event = await app.prisma.maintenanceEvent.findFirst({
      where: { id: eventId, ...sandboxFilter(req) },
      select: { id: true },
    });
    if (!event) throw app.httpErrors.notFound(UserMsg.EVENT_NOT_FOUND);
    return await app.prisma.eventPlacement.findMany({
      where: { eventId, ...sandboxFilter(req) },
      include: placementInclude,
      orderBy: [{ sortOrder: "asc" }, { startAt: "asc" }],
    });
  });

  app.put("/:id/placements", async (req) => {
    assertCanWriteEvent(req);
    const eventId = zUuid.parse((req.params as any).id);
    const body = z
      .object({
        placements: z.array(zPlacementInput).min(1).max(50),
        changeReason: z.string().trim().min(1).max(1000).optional(),
        changeReasonIds: z.array(z.string().uuid()).max(20).optional(),
        allowOverlap: z.boolean().optional(),
        autoFillGapPlacements: z.boolean().optional().default(true),
        baseUpdatedAt: zDateTime.optional(),
      })
      .parse(req.body);

    const event = await app.prisma.maintenanceEvent.findFirst({
      where: { id: eventId, ...sandboxFilter(req) },
      include: { placements: true },
    });
    if (!event) throw app.httpErrors.notFound(UserMsg.EVENT_NOT_FOUND);
    assertFreshUpdatedAt(event.updatedAt, body.baseUpdatedAt);
    if (isDoneScheduleLocked(event.status)) {
      throw app.httpErrors.badRequest(DONE_SCHEDULE_LOCK_MESSAGE);
    }

    const storedReason = await readEventChangeReason(
      app.prisma,
      req,
      false,
      body,
    );

    const sbId = sandboxIdFor(req);
    const overlap = resolveAllowOverlap({
      requested: gateAllowOverlapRequest(body.allowOverlap, requirePermission(req, "gantt:overlap")),
      stored: Boolean((event as { allowOverlap?: boolean }).allowOverlap),
      sameOccupancy: sameStandOccupancy(event.placements, body.placements),
    });
    const before = event.placements.map((p) => ({
      startAt: p.startAt.toISOString(),
      endAt: p.endAt.toISOString(),
      budgetStartAt: p.budgetStartAt?.toISOString() ?? null,
      budgetEndAt: p.budgetEndAt?.toISOString() ?? null,
      actualStartAt: p.actualStartAt?.toISOString() ?? null,
      actualEndAt: p.actualEndAt?.toISOString() ?? null,
      origin: p.origin,
      hangarId: p.hangarId ?? null,
      layoutId: p.layoutId ?? null,
      standId: p.standId ?? null,
    }));

    await app.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.maintenanceEvent.update({
        where: { id: eventId },
        data: { allowOverlap: overlap.storedValue },
      });
      const normalizedPlacements = await replaceEventPlacements(tx, {
        eventId,
        sandboxId: sbId,
        eventStart: event.startAt,
        eventEnd: event.endAt,
        placements: body.placements,
        allowOverlap: overlap.skipChecks,
        autoFillGapPlacements: body.autoFillGapPlacements,
      });
      await tx.maintenanceEventAudit.create({
        data: {
          eventId,
          sandboxId: sbId,
          action: EventAuditAction.UPDATE,
          actor: getActor(req),
          ...changeReasonAuditFields(storedReason),
          changes: {
            placements: {
              from: before,
              to: normalizedPlacements.map((p) => ({
                startAt: p.startAt.toISOString(),
                endAt: p.endAt.toISOString(),
                budgetStartAt: p.budgetStartAt?.toISOString() ?? null,
                budgetEndAt: p.budgetEndAt?.toISOString() ?? null,
                actualStartAt: p.actualStartAt?.toISOString() ?? null,
                actualEndAt: p.actualEndAt?.toISOString() ?? null,
                origin: p.origin ?? EventPlacementOrigin.MANUAL,
                hangarId: p.hangarId ?? null,
                layoutId: p.layoutId ?? null,
                standId: p.standId ?? null,
              })),
            },
          },
        },
      });
    });

    const reloaded = await app.prisma.maintenanceEvent.findUniqueOrThrow({
      where: { id: eventId },
      include: eventInclude,
    });
    noteIds(req, sbId, ["events", "placements"], [eventId]);
    return serializeEvent(reloaded);
  });

  // Импорт событий из Excel/CSV (UI парсит файл и отправляет строки в JSON).
  // Поддерживает dryRun=true для "предпросмотра" без создания.
  // Крупные файлы клиент шлёт пакетами (rowOffset / ignoreEventIds), чтобы уложиться в таймаут прокси.
  app.post("/import", async (req) => {
    assertCanImportEvents(req);

    const zOptionalDateCell = z.union([z.string(), z.date(), z.number(), z.null()]).optional();
    const zOptionalLaborCell = z.union([z.string(), z.number(), z.null()]).optional();
    const laborImportShape = Object.fromEntries(
      laborImportFieldAliases().map((col) => [col.field, zOptionalLaborCell]),
    ) as Record<string, typeof zOptionalLaborCell>;
    const parsed = z
      .object({
        dryRun: z.boolean().optional(),
        // Смещение номера строки Excel (0 = первая строка данных = лист.строка 2), для пакетной отправки.
        rowOffset: z.number().int().min(0).max(4999).optional(),
        // События предыдущих пакетов того же файла. Нахлёст с ними — внутри файла, не с уже живущим планом.
        ignoreEventIds: z.array(zUuid).max(5000).optional(),
        allowFileOverlap: z.boolean().optional(),
        rows: z
          .array(
            z
              .object({
                Operator: z.string().optional(),
                Aircraft: z.union([z.string(), z.number()]).optional(),
                AircraftType: z.string().optional(),
                Event_Title: z.string().optional(),
                Event_name: z.string(),
                startAt: z.union([z.string(), z.date(), z.number()]),
                endAt: z.union([z.string(), z.date(), z.number()]),
                budgetStartAt: zOptionalDateCell,
                budgetEndAt: zOptionalDateCell,
                actualStartAt: zOptionalDateCell,
                actualEndAt: zOptionalDateCell,
                towStartAt: zOptionalDateCell,
                towEndAt: zOptionalDateCell,
                DeadLine: zOptionalDateCell,
                deadlineAt: zOptionalDateCell,
                Hangar: z.string().optional(),
                HangarStand: z.string().optional(),
                Workshop: z.union([z.string(), z.number()]).optional(),
                LineBase: z.union([z.string(), z.number()]).optional(),
                Status: z.union([z.string(), z.number()]).optional(),
                Reason: z.union([z.string(), z.number()]).optional(),
                Comment: z.union([z.string(), z.number()]).optional(),
                ...laborImportShape,
              })
              .passthrough(),
          )
          .min(1)
          .max(5000),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      const err: any = new Error(formatEventImportSchemaError(parsed.error));
      err.statusCode = 400;
      throw err;
    }

    const body = parsed.data;

    const norm = (s: unknown) =>
      String(s ?? "")
        .normalize("NFKC")
        .replace(/^\uFEFF/, "")
        .replace(/\u00A0/g, " ")
        .replace(/[‐‑‒–—―−]/g, "-")
        .trim()
        .replace(/^"+|"+$/g, "");

    const key = (s: unknown) => norm(s).toLocaleLowerCase("ru-RU");
    const upper = (s: unknown) => norm(s).toLocaleUpperCase("ru-RU");
    const lower = key;
    const pickImportCell = (row: Record<string, unknown>, aliases: string[]) => {
      const byKey = new Map<string, unknown>();
      for (const [k, v] of Object.entries(row ?? {})) byKey.set(key(k), v);
      for (const alias of aliases) {
        const v = byKey.get(key(alias));
        if (v == null) continue;
        if (typeof v === "string" && norm(v) === "") continue;
        return v;
      }
      return "";
    };
    const workshopCellAliases = [
      "Workshop",
      "workshop",
      "workshopId",
      "workshopCode",
      "Цех",
      "Ответственный цех",
      "responsibleWorkshop",
    ];
    const lineBaseCellAliases = ["LineBase", "lineBase", "LB", "L/B", "контур", "контур L/B", "Line/Base"];
    const deadlineCellAliases = ["DeadLine", "deadlineAt", "deadline", "Дедлайн", "крайний срок"];
    const statusCellAliases = ["Status", "Статус", "status"];
    const reasonCellAliases = ["Reason", "Причина", "reason"];
    const commentCellAliases = ["Comment", "Комментарий", "comment"];

    // Naive даты/Excel serial → wall clock MSK; ISO с Z/offset — абсолютные.
    const parseDate = (v: string | number | Date) => parseImportDateTime(v);
    const parseOptionalDate = (v: string | number | Date | null | undefined, label: string) => {
      if (v == null) return null;
      if (typeof v === "string" && norm(v) === "") return null;
      try {
        const d = parseDate(v);
        if (!Number.isFinite(d.valueOf())) throw new Error(`Некорректная дата ${label}: ${String(v)}`);
        return d;
      } catch (err: unknown) {
        const message = String((err as { message?: unknown })?.message ?? err);
        if (message.includes(label)) throw err;
        throw new Error(`Некорректная дата ${label}: ${String(v)}`);
      }
    };
    const asImportDateCell = (v: unknown): string | number | Date | null => {
      if (v == null || v === "") return null;
      if (v instanceof Date || typeof v === "string" || typeof v === "number") return v;
      return String(v);
    };
    const IMPORT_DEADLINE_HINT = "Дата начала слота позже DeadLine.";
    const deadlineDate = (value: Date | null) => (value ? startOfMskCalendarDay(value) : null);
    const validateOptionalPeriod = (start: Date | null, end: Date | null, label: string) => {
      if ((start && !end) || (!start && end)) throw new Error(`Заполните обе даты периода "${label}"`);
      if (start && end && end <= start)
        throw new Error(`Окончание периода "${label}" должно быть позже начала`);
    };

    const rows = body.rows;
    const dryRun = Boolean(body.dryRun);
    const rowOffset = body.rowOffset ?? 0;

    // --- Prefetch справочников/связей для быстрого импорта ---
    const tailSet = new Set<string>();
    const eventKeySet = new Set<string>();
    const hangarKeySet = new Set<string>();
    const hangarStandPairs: Array<{ hangarKey: string; standCode: string }> = [];

    for (const r of rows) {
      tailSet.add(upper(r.Aircraft));
      eventKeySet.add(key(r.Event_name));
      const hk = lower(r.Hangar);
      if (hk) hangarKeySet.add(hk);
      const sc = upper(r.HangarStand);
      if (hk && sc) hangarStandPairs.push({ hangarKey: hk, standCode: sc });
    }

    const [
      aircraftAll,
      eventTypesAll,
      hangarsAll,
      workshopsAll,
      statusCatalog,
      operatorsAll,
      aircraftTypesAll,
    ] = await Promise.all([
      app.prisma.aircraft.findMany({ include: { operator: true, type: true } }),
      app.prisma.eventType.findMany(),
      app.prisma.hangar.findMany(),
      app.prisma.workshop.findMany(),
      app.prisma.eventStatusCatalog.findMany({ select: { code: true, name: true } }),
      app.prisma.operator.findMany({ select: { id: true, code: true, name: true } }),
      app.prisma.aircraftType.findMany({ select: { id: true, name: true, icaoType: true } }),
    ]);

    const aircraftByTail = new Map<string, (typeof aircraftAll)[number]>();
    for (const a of aircraftAll) aircraftByTail.set(upper(a.tailNumber), a);

    const eventTypeByKey = new Map<string, (typeof eventTypesAll)[number]>();
    for (const et of eventTypesAll) {
      eventTypeByKey.set(key(et.name), et);
      if (et.code) eventTypeByKey.set(key(et.code), et);
    }

    const hangarByKey = new Map<string, (typeof hangarsAll)[number]>();
    for (const h of hangarsAll) {
      if (!h.isActive) continue;
      hangarByKey.set(key(h.name), h);
      if (h.code) hangarByKey.set(key(h.code), h);
    }

    const workshopByKey = new Map<string, (typeof workshopsAll)[number]>();
    for (const w of workshopsAll) {
      workshopByKey.set(key(w.id), w);
      workshopByKey.set(key(w.code), w);
      workshopByKey.set(key(w.name), w);
    }

    // Стенды: только активные места в активных вариантах расстановки (как в mass/reservations).
    // Неактивные подтягиваем отдельно — для понятной ошибки, если код есть только там.
    const hangarIds = Array.from(
      new Set(
        Array.from(hangarKeySet)
          .map((k) => hangarByKey.get(k)?.id)
          .filter(Boolean),
      ),
    ) as string[];
    const standSelect = {
      id: true,
      code: true,
      layoutId: true,
      isActive: true,
      layout: { select: { hangarId: true, code: true, name: true, isActive: true } },
      allowedAircraftTypes: { select: { aircraftTypeId: true } },
    } as const;
    const [standActiveAll, standInactiveAll] =
      hangarIds.length > 0
        ? await Promise.all([
            app.prisma.hangarStand.findMany({
              where: {
                isActive: true,
                layout: { hangarId: { in: hangarIds }, isActive: true },
              },
              select: standSelect,
              orderBy: [{ layout: { code: "asc" } }, { code: "asc" }],
            }),
            app.prisma.hangarStand.findMany({
              where: {
                OR: [
                  { isActive: false, layout: { hangarId: { in: hangarIds } } },
                  { layout: { hangarId: { in: hangarIds }, isActive: false } },
                ],
              },
              select: standSelect,
              orderBy: [{ layout: { code: "asc" } }, { code: "asc" }],
            }),
          ])
        : [[], []];
    const standsByHangarAndCode = new Map<string, Array<(typeof standActiveAll)[number]>>();
    for (const s of standActiveAll) {
      const standKey = `${s.layout.hangarId}|${upper(s.code)}`;
      const arr = standsByHangarAndCode.get(standKey) ?? [];
      arr.push(s);
      standsByHangarAndCode.set(standKey, arr);
    }
    const inactiveStandsByHangarAndCode = new Map<string, Array<(typeof standInactiveAll)[number]>>();
    for (const s of standInactiveAll) {
      const standKey = `${s.layout.hangarId}|${upper(s.code)}`;
      const arr = inactiveStandsByHangarAndCode.get(standKey) ?? [];
      arr.push(s);
      inactiveStandsByHangarAndCode.set(standKey, arr);
    }

    // Диапазон стоянки файла: оперативный слот плюс факт, если он длиннее.
    let minStart = new Date("2100-01-01T00:00:00.000Z");
    let maxEnd = new Date("1970-01-01T00:00:00.000Z");
    for (const r of rows) {
      try {
        const parsedStart = parseDate(r.startAt);
        const parsedEnd = parseDate(r.endAt);
        if (!Number.isFinite(parsedStart.valueOf()) || !Number.isFinite(parsedEnd.valueOf())) continue;
        const { startAt: sAt, endAt: eAt } = applyCCheckImportSlotTimes(
          eventTypeByKey.get(key(r.Event_name)),
          parsedStart,
          parsedEnd,
        );
        let actualStartAt: Date | null = null;
        let actualEndAt: Date | null = null;
        try {
          actualStartAt = parseOptionalDate(r.actualStartAt, "actualStartAt");
          actualEndAt = parseOptionalDate(r.actualEndAt, "actualEndAt");
        } catch {
          actualStartAt = null;
          actualEndAt = null;
        }
        const occupied = standOccupancyWindow({ startAt: sAt, endAt: eAt, actualStartAt, actualEndAt });
        if (occupied.startAt < minStart) minStart = occupied.startAt;
        if (occupied.endAt > maxEnd) maxEnd = occupied.endAt;
      } catch {
        // Битые даты отсеются при разборе строки.
      }
    }

    const importHolds =
      hangarIds.length > 0 &&
      Number.isFinite(minStart.valueOf()) &&
      Number.isFinite(maxEnd.valueOf()) &&
      maxEnd > minStart
        ? await app.prisma.spaceHold.findMany({
            where: {
              ...sandboxFilter(req),
              hangarId: { in: hangarIds },
              startAt: { lt: maxEnd },
              endAt: { gt: minStart },
            },
            select: {
              hangarId: true,
              layoutId: true,
              standId: true,
              title: true,
              startAt: true,
              endAt: true,
            },
          })
        : [];

    const existingReservations =
      hangarIds.length > 0 &&
      Number.isFinite(minStart.valueOf()) &&
      Number.isFinite(maxEnd.valueOf()) &&
      maxEnd > minStart
        ? await app.prisma.standReservation.findMany({
            where: {
              ...sandboxFilter(req),
              startAt: { lt: maxEnd },
              endAt: { gt: minStart },
              layout: { hangarId: { in: hangarIds } },
              ...sameFileImportEventFilter(body.ignoreEventIds),
              event: { status: { notIn: [EventStatus.CANCELLED, EventStatus.DELETED] } },
            },
            include: {
              event: { include: { aircraft: true } },
              layout: { select: { hangarId: true, name: true, code: true, isActive: true } },
            },
          })
        : [];

    const overlaps = (aStart: Date, aEnd: Date, bStart: Date, bEnd: Date) => aStart < bEnd && aEnd > bStart;

    const reservationsByStand = new Map<string, typeof existingReservations>();
    const layoutLocksByHangar = new Map<
      string,
      Array<{ layoutId: string; layoutName: string; start: Date; end: Date; label: string }>
    >();
    for (const r of existingReservations) {
      const arr = reservationsByStand.get(r.standId) ?? [];
      arr.push(r);
      reservationsByStand.set(r.standId, arr);
      const hangarId = r.layout.hangarId;
      const locks = layoutLocksByHangar.get(hangarId) ?? [];
      locks.push({
        layoutId: r.layoutId,
        layoutName: r.layout.name || r.layout.code || r.layoutId,
        start: r.startAt,
        end: r.endAt,
        label: `${r.event.title} (${eventAircraftLabel(r.event)})`,
      });
      layoutLocksByHangar.set(hangarId, locks);
    }

    const existingStandConflict = (standId: string, startAt: Date, endAt: Date) => {
      const rs = reservationsByStand.get(standId) ?? [];
      return rs.find((x: any) => overlaps(startAt, endAt, x.startAt, x.endAt));
    };
    const existingLayoutConflict = (hangarId: string, layoutId: string, startAt: Date, endAt: Date) => {
      const locks = layoutLocksByHangar.get(hangarId) ?? [];
      return locks.find(
        (lock) => lock.layoutId !== layoutId && overlaps(startAt, endAt, lock.start, lock.end),
      );
    };

    type PlannedStand = {
      standId: string;
      hangarId: string;
      layoutId: string;
      startAt: Date;
      endAt: Date;
      label: string;
    };
    const plannedReservations: PlannedStand[] = [];

    const plannedStandConflict = (standId: string, startAt: Date, endAt: Date) =>
      plannedReservations.find((x) => x.standId === standId && overlaps(startAt, endAt, x.startAt, x.endAt));
    const plannedLayoutConflict = (hangarId: string, layoutId: string, startAt: Date, endAt: Date) =>
      plannedReservations.find(
        (x) =>
          x.hangarId === hangarId && x.layoutId !== layoutId && overlaps(startAt, endAt, x.startAt, x.endAt),
      );

    const resolveImportStand = (
      hangar: { id: string; name: string },
      standCode: string,
      startAt: Date,
      endAt: Date,
      occupied: { startAt: Date; endAt: Date },
      warnings: string[],
      aircraftTypeId: string | null,
    ): { standId: string; layoutId: string; layoutLabel: string; allowOverlap: boolean } => {
      const standKey = `${hangar.id}|${standCode}`;
      const stands = standsByHangarAndCode.get(standKey) ?? [];
      if (stands.length === 0) {
        const inactive = inactiveStandsByHangarAndCode.get(standKey) ?? [];
        if (inactive.length > 0) {
          const variants = inactive
            .map(
              (s) =>
                `${s.layout.name}${s.layout.isActive === false ? " (неактивная схема)" : ""}${s.isActive === false ? " (неактивное место)" : ""}`,
            )
            .join(", ");
          throw new Error(
            `Место ${standCode} в ангаре ${hangar.name} найдено только в неактивных вариантах расстановки: ${variants}`,
          );
        }
        throw new Error(`Не найдено активное место ${standCode} в ангаре ${hangar.name}`);
      }

      let allowOverlap = false;
      const typedStands = stands.filter((s) =>
        standAllowsAircraftType(
          (s.allowedAircraftTypes ?? []).map((link) => link.aircraftTypeId),
          aircraftTypeId,
        ),
      );
      if (typedStands.length === 0) {
        throw new Error(`Место ${standCode} в ангаре ${hangar.name} не разрешено для типа ВС`);
      }
      const layoutCompatible = typedStands.filter(
        (s) => !existingLayoutConflict(hangar.id, s.layoutId, occupied.startAt, occupied.endAt),
      );

      if (layoutCompatible.length === 0) {
        const foreign =
          (layoutLocksByHangar.get(hangar.id) ?? []).find((lock) =>
            overlaps(occupied.startAt, occupied.endAt, lock.start, lock.end),
          ) ?? null;
        throw new Error(
          foreign
            ? `Нахлёст схем в ангаре «${hangar.name}»: уже используется «${foreign.layoutName}» (${foreign.label}). Строка не импортируется.`
            : `В ангаре «${hangar.name}» на этот период уже используется другая схема. Строка не импортируется.`,
        );
      }

      // Предпочитаем схему, уже занятую в этом периоде (план или файл), затем место без нахлёста.
      const sameLayoutPreferred = layoutCompatible.filter((s) => {
        const locks = layoutLocksByHangar.get(hangar.id) ?? [];
        if (
          locks.some(
            (lock) =>
              lock.layoutId === s.layoutId &&
              overlaps(occupied.startAt, occupied.endAt, lock.start, lock.end),
          )
        ) {
          return true;
        }
        return plannedReservations.some(
          (x) =>
            x.hangarId === hangar.id &&
            x.layoutId === s.layoutId &&
            overlaps(occupied.startAt, occupied.endAt, x.startAt, x.endAt),
        );
      });
      const pool = sameLayoutPreferred.length > 0 ? sameLayoutPreferred : layoutCompatible;

      const freeOfHolds = pool.filter(
        (s) =>
          !firstHoldBlock(
            importHolds,
            { hangarId: hangar.id, layoutId: s.layoutId, standId: s.id },
            startAt,
            endAt,
          ),
      );
      if (freeOfHolds.length === 0) {
        const blocked = firstHoldBlock(
          importHolds,
          { hangarId: hangar.id, layoutId: pool[0]!.layoutId, standId: pool[0]!.id },
          startAt,
          endAt,
        );
        throw new Error(
          blocked
            ? `${spaceHoldConflictMessage(blocked.hold, blocked.kind)} Строка не импортируется.`
            : "Место занято без борта. Строка не импортируется.",
        );
      }

      const freeOfExisting = freeOfHolds.filter(
        (s) => !existingStandConflict(s.id, occupied.startAt, occupied.endAt),
      );
      if (freeOfExisting.length === 0) {
        const busy = existingStandConflict(freeOfHolds[0]!.id, occupied.startAt, occupied.endAt);
        throw new Error(
          `Место ${standCode} уже занято: ${busy?.event.title ?? "событие в плане"} (${busy ? eventAircraftLabel(busy.event) : "—"}). Строка не импортируется.`,
        );
      }
      const standPool = freeOfExisting;

      const free =
        standPool.find(
          (s) =>
            !plannedStandConflict(s.id, occupied.startAt, occupied.endAt) &&
            !plannedLayoutConflict(hangar.id, s.layoutId, occupied.startAt, occupied.endAt),
        ) ??
        standPool.find((s) => !plannedStandConflict(s.id, occupied.startAt, occupied.endAt)) ??
        standPool[0]!;

      const selfStand = plannedStandConflict(free.id, occupied.startAt, occupied.endAt);
      if (selfStand) {
        warnings.push(
          `Нахлёст внутри файла по месту ${standCode}: пересекается с «${selfStand.label}». Событие будет импортировано с нахлёстом.`,
        );
        allowOverlap = true;
      }
      const selfLayout = plannedLayoutConflict(hangar.id, free.layoutId, occupied.startAt, occupied.endAt);
      if (selfLayout) {
        warnings.push(
          `Внутри файла пересечение схем в ангаре «${hangar.name}»: период пересекается со строкой «${selfLayout.label}» (другая схема). Событие будет импортировано с нахлёстом.`,
        );
        allowOverlap = true;
      }

      const layoutLabel = free.layout.name || free.layout.code || free.layoutId;
      if (stands.length > 1) {
        warnings.push(
          `Место ${standCode} есть в ${stands.length} активных схемах ангара «${hangar.name}»; выбрана «${layoutLabel}».`,
        );
      }
      return { standId: free.id, layoutId: free.layoutId, layoutLabel, allowOverlap };
    };

    const previewRows: Array<{
      rowIndex: number;
      ok: boolean;
      title?: string;
      startAt?: string;
      endAt?: string;
      budgetStartAt?: string | null;
      budgetEndAt?: string | null;
      actualStartAt?: string | null;
      actualEndAt?: string | null;
      towStartAt?: string | null;
      towEndAt?: string | null;
      deadlineAt?: string | null;
      aircraftTail?: string;
      aircraftId?: string | null;
      virtualAircraft?: { operatorId: string; aircraftTypeId: string; label: string } | null;
      eventTypeKey?: string;
      eventTypeId?: string | null;
      hangar?: string | null;
      stand?: string | null;
      layout?: string | null;
      standId?: string | null;
      layoutId?: string | null;
      hangarId?: string | null;
      workshop?: string | null;
      workshopId?: string | null;
      lineBase?: "LINE" | "BASE" | null;
      statusCode?: string | null;
      eventStatusName?: string | null;
      reason?: string | null;
      comment?: string | null;
      allowOverlap?: boolean;
      laborMetricsCount?: number;
      warnings?: string[];
      error?: string;
    }> = [];

    let wouldCreateEvents = 0;
    let wouldCreateReservations = 0;
    let wouldCreateTows = 0;
    const duplicateCandidates: ImportDuplicateRow[] = [];

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!;
      const rowIndex = rowOffset + i + 2; // 1-я строка листа — заголовок
      const warnings: string[] = [];
      try {
        const aircraftTail = upper(r.Aircraft);
        const eventKey = key(r.Event_name);
        const title = norm(r.Event_Title) || norm(r.Event_name) || "Событие";
        const hangarStr = norm(r.Hangar);
        const standCode = upper(r.HangarStand);

        const parsedStartAt = parseDate(r.startAt);
        const parsedEndAt = parseDate(r.endAt);
        if (!Number.isFinite(parsedStartAt.valueOf()) || !Number.isFinite(parsedEndAt.valueOf())) {
          throw new Error(`Некорректные даты startAt/endAt: ${String(r.startAt)} / ${String(r.endAt)}`);
        }
        const { startAt, endAt } = applyCCheckImportSlotTimes(
          eventTypeByKey.get(eventKey),
          parsedStartAt,
          parsedEndAt,
        );
        if (endAt <= startAt) throw new Error("Дата окончания должна быть позже даты начала");
        const budgetStartAt = parseOptionalDate(r.budgetStartAt, "budgetStartAt");
        const budgetEndAt = parseOptionalDate(r.budgetEndAt, "budgetEndAt");
        validateOptionalPeriod(budgetStartAt, budgetEndAt, "Бюджетный");
        const actualStartAt = parseOptionalDate(r.actualStartAt, "actualStartAt");
        const actualEndAt = parseOptionalDate(r.actualEndAt, "actualEndAt");
        validateOptionalPeriod(actualStartAt, actualEndAt, "Фактический");
        const towStartAt = parseOptionalDate(r.towStartAt, "towStartAt");
        const towEndAt = parseOptionalDate(r.towEndAt, "towEndAt");
        validateOptionalPeriod(towStartAt, towEndAt, "Буксировка");
        if (towStartAt && towEndAt && towStartsBeforeEvent(towStartAt, startAt)) {
          throw new Error("Начало буксировки не может быть раньше startAt");
        }
        const deadlineAt = deadlineDate(
          parseOptionalDate(
            asImportDateCell(pickImportCell(r as Record<string, unknown>, deadlineCellAliases)),
            "DeadLine",
          ),
        );

        const laborMetrics = collectLaborMetricsFromImportRow(r as Record<string, unknown>);

        const looseType = (s: string) => s.replace(/^b(?=\d)/, "");
        const matchOperator = (raw: string) => {
          const token = key(raw);
          if (!token) return null;
          return (
            operatorsAll.find(
              (op) => key(op.id) === token || key(op.code ?? "") === token || key(op.name) === token,
            ) ?? null
          );
        };
        const matchAircraftType = (raw: string) => {
          const token = key(raw);
          if (!token) return null;
          const loose = looseType(token);
          return (
            aircraftTypesAll.find((type) => {
              const name = key(type.name);
              const icao = key(type.icaoType ?? "");
              return (
                key(type.id) === token ||
                name === token ||
                icao === token ||
                looseType(name) === loose ||
                looseType(icao) === loose
              );
            }) ?? null
          );
        };

        const listedAircraft = aircraftTail ? (aircraftByTail.get(aircraftTail) ?? null) : null;
        const wantVirtual = !listedAircraft && (aircraftTail === "" || isVirtualTailToken(aircraftTail));
        if (!listedAircraft && !wantVirtual) throw new Error(`Не найден борт: ${aircraftTail || "—"}`);
        const aircraft = listedAircraft;

        const eventType = eventTypeByKey.get(eventKey);
        if (!eventType) throw new Error(`Не найден тип события (Event_name): ${norm(r.Event_name)}`);
        if (isCCheckType(eventType) && deadlineAt && mskCalendarDate(startAt) > mskCalendarDate(deadlineAt)) {
          warnings.push(IMPORT_DEADLINE_HINT);
        }

        // предупреждения по колонкам Operator/AircraftType (если есть)
        const opStr = norm((r as any).Operator);
        const typeStr = norm((r as any).AircraftType);
        let virtualAircraft: { operatorId: string; aircraftTypeId: string; label: string } | null = null;
        let aircraftTypeIdForStand: string | null = aircraft?.typeId ?? null;
        if (wantVirtual) {
          const operator = matchOperator(opStr);
          if (!operator)
            throw new Error(
              opStr ? `Для борта VIRT не найден оператор: ${opStr}` : "Для борта VIRT укажите оператора",
            );
          const aircraftType = matchAircraftType(typeStr);
          if (!aircraftType)
            throw new Error(
              typeStr ? `Для борта VIRT не найден тип ВС: ${typeStr}` : "Для борта VIRT укажите тип ВС",
            );
          virtualAircraft = {
            operatorId: operator.id,
            aircraftTypeId: aircraftType.id,
            label: VIRTUAL_AIRCRAFT_LABEL,
          };
          aircraftTypeIdForStand = aircraftType.id;
        } else if (
          opStr &&
          aircraft?.operator?.name &&
          key(opStr) !== key(aircraft.operator.name) &&
          key(opStr) !== key(aircraft.operator.code ?? "")
        ) {
          warnings.push(
            `Operator не совпадает с бортом: в файле "${opStr}", в справочнике "${aircraft.operator.name}"`,
          );
        }
        if (!wantVirtual && typeStr && aircraft?.type?.name) {
          const looseType = (s: string) => s.replace(/^b(?=\d)/, "");
          const t = key(typeStr);
          const tName = key(aircraft.type.name);
          const tIcao = key((aircraft.type as any).icaoType ?? "");
          const sameType =
            t === tName ||
            t === tIcao ||
            looseType(t) === looseType(tName) ||
            looseType(t) === looseType(tIcao);
          if (!sameType) {
            warnings.push(
              `AircraftType в файле «${typeStr}» отличается от справочника «${aircraft.type.name}». Строка будет импортирована, тип ВС берётся из справочника по борту.`,
            );
          }
        }

        const hangar = hangarStr ? (hangarByKey.get(key(hangarStr)) ?? null) : null;
        if (hangarStr && !hangar) {
          const inactiveHangar = hangarsAll.find(
            (h) => key(h.name) === key(hangarStr) || key(h.code ?? "") === key(hangarStr),
          );
          if (inactiveHangar && !inactiveHangar.isActive) {
            throw new Error(`Ангар «${hangarStr}» неактивен`);
          }
          throw new Error(`Не найден ангар: ${hangarStr}`);
        }

        let resolvedStand: {
          standId: string;
          layoutId: string;
          layoutLabel: string;
          allowOverlap: boolean;
        } | null = null;
        if (standCode) {
          if (!hangar)
            throw new Error("Указано HangarStand, но не указан/не найден Hangar (нужен для поиска места)");
          if (!hangarAllowsStandPlacement(hangar)) throw new Error(UserMsg.VIRTUAL_HANGAR_NO_PLACEMENT);
          resolvedStand = resolveImportStand(
            hangar,
            standCode,
            startAt,
            endAt,
            standOccupancyWindow({ startAt, endAt, actualStartAt, actualEndAt }),
            warnings,
            aircraftTypeIdForStand,
          );
        }

        const workshopRaw = pickImportCell(r as Record<string, unknown>, workshopCellAliases);
        const lineBaseRaw = pickImportCell(r as Record<string, unknown>, lineBaseCellAliases);
        const workshop = norm(workshopRaw) ? (workshopByKey.get(key(workshopRaw)) ?? null) : null;
        if (norm(workshopRaw) && !workshop) throw new Error(`Не найден цех: ${norm(workshopRaw)}`);
        if (workshop && !workshop.isActive) throw new Error(`Цех «${workshop.name}» неактивен`);
        if (importLineBaseProvided(lineBaseRaw) && !parseImportLineBase(lineBaseRaw)) {
          throw new Error(`Некорректный L/B: ${norm(lineBaseRaw)}. Допустимо L/LINE или B/BASE`);
        }
        const resolvedLineBase = resolveEventLineBase({
          requestedProvided: importLineBaseProvided(lineBaseRaw),
          requested: parseImportLineBase(lineBaseRaw),
          workshopDefault: parseLineBase(workshop?.defaultLineBase),
        });

        const statusRaw = norm(pickImportCell(r as Record<string, unknown>, statusCellAliases));
        const reasonRaw = norm(pickImportCell(r as Record<string, unknown>, reasonCellAliases));
        const commentRaw = norm(pickImportCell(r as Record<string, unknown>, commentCellAliases));
        let statusCode: string = DEFAULT_EVENT_STATUS;
        if (statusRaw) {
          const resolved = resolveImportEventStatus(statusRaw, statusCatalog);
          if (!resolved) throw new Error(`Не найден статус: ${statusRaw}`);
          if (resolved === EventStatus.DELETED) throw new Error("Статус «Удалено» нельзя задать импортом");
          statusCode = resolved;
        }
        if (virtualAircraft && !statusAllowsVirtualAircraft(statusCode)) {
          throw new Error(
            "Борт VIRT можно оставить только на согласовании, в отмене или удалении. Укажите реальный борт или смените статус.",
          );
        }
        const eventStatusName =
          statusCatalog.find((item) => item.code === statusCode)?.name ?? eventStatusLabel(statusCode);

        previewRows.push({
          rowIndex,
          ok: true,
          title,
          startAt: startAt.toISOString(),
          endAt: endAt.toISOString(),
          budgetStartAt: budgetStartAt?.toISOString() ?? null,
          budgetEndAt: budgetEndAt?.toISOString() ?? null,
          actualStartAt: actualStartAt?.toISOString() ?? null,
          actualEndAt: actualEndAt?.toISOString() ?? null,
          towStartAt: towStartAt?.toISOString() ?? null,
          towEndAt: towEndAt?.toISOString() ?? null,
          deadlineAt: deadlineAt?.toISOString() ?? null,
          aircraftTail: virtualAircraft ? VIRTUAL_AIRCRAFT_LABEL : aircraftTail,
          aircraftId: aircraft?.id ?? null,
          virtualAircraft,
          eventTypeKey: norm(r.Event_name),
          eventTypeId: eventType.id,
          hangar: hangar?.name ?? null,
          hangarId: hangar?.id ?? null,
          stand: standCode || null,
          layout: resolvedStand?.layoutLabel ?? null,
          standId: resolvedStand?.standId ?? null,
          layoutId: resolvedStand?.layoutId ?? null,
          workshop: workshop ? (workshop.code ? `${workshop.code} • ${workshop.name}` : workshop.name) : null,
          workshopId: workshop?.id ?? null,
          lineBase: resolvedLineBase,
          statusCode,
          eventStatusName,
          reason: reasonRaw || null,
          comment: commentRaw || null,
          allowOverlap: Boolean(resolvedStand?.allowOverlap),
          warnings,
          laborMetricsCount: laborMetrics.length,
        });
        if (aircraft) {
          duplicateCandidates.push({
            rowIndex,
            aircraftId: aircraft.id,
            eventTypeId: eventType.id,
            title,
            tail: aircraftTail,
            startAt,
            endAt,
          });
        }

        wouldCreateEvents += 1;
        if (towStartAt && towEndAt) wouldCreateTows += 1;
        const importedLocation = resolveStandLocation({
          hangarId: hangar?.id ?? null,
          layoutId: resolvedStand?.layoutId ?? null,
          standId: resolvedStand?.standId ?? null,
        });
        if (
          importedLocation.occupiesStand &&
          importedLocation.standId &&
          importedLocation.layoutId &&
          hangar &&
          statusCode !== EventStatus.CANCELLED &&
          statusCode !== EventStatus.DELETED
        ) {
          const occupied = standOccupancyWindow({ startAt, endAt, actualStartAt, actualEndAt });
          wouldCreateReservations += 1;
          plannedReservations.push({
            standId: importedLocation.standId,
            hangarId: hangar.id,
            layoutId: importedLocation.layoutId,
            startAt: occupied.startAt,
            endAt: occupied.endAt,
            label: `${virtualAircraft ? VIRTUAL_AIRCRAFT_LABEL : aircraftTail} • ${title}`,
          });
        }
      } catch (err: any) {
        previewRows.push({
          rowIndex,
          ok: false,
          aircraftTail: upper((r as any).Aircraft),
          eventTypeKey: norm((r as any).Event_name),
          warnings,
          error: String(err?.message ?? err),
        });
      }
    }

    if (duplicateCandidates.length > 0) {
      const aircraftIds = [...new Set(duplicateCandidates.map((row) => row.aircraftId))];
      const eventTypeIds = [...new Set(duplicateCandidates.map((row) => row.eventTypeId))];
      let rangeStart = duplicateCandidates[0]!.startAt;
      let rangeEnd = duplicateCandidates[0]!.endAt;
      for (const row of duplicateCandidates) {
        if (row.startAt < rangeStart) rangeStart = row.startAt;
        if (row.endAt > rangeEnd) rangeEnd = row.endAt;
      }
      const existing = await app.prisma.maintenanceEvent.findMany({
        where: {
          ...sandboxFilter(req),
          ...(body.ignoreEventIds?.length ? { id: { notIn: body.ignoreEventIds } } : {}),
          aircraftId: { in: aircraftIds },
          eventTypeId: { in: eventTypeIds },
          status: { notIn: [EventStatus.CANCELLED, EventStatus.DELETED] },
          startAt: { lt: rangeEnd },
          endAt: { gt: rangeStart },
        },
        select: {
          id: true,
          title: true,
          aircraftId: true,
          eventTypeId: true,
          startAt: true,
          endAt: true,
          aircraft: { select: { tailNumber: true } },
        },
      });
      const withinFile = fileDuplicateWarnings(duplicateCandidates);
      const inPlan = planDuplicateWarnings(
        duplicateCandidates,
        existing.flatMap((event) =>
          event.aircraftId
            ? [
                {
                  id: event.id,
                  aircraftId: event.aircraftId,
                  eventTypeId: event.eventTypeId,
                  title: event.title,
                  tail: event.aircraft?.tailNumber ?? "",
                  startAt: event.startAt,
                  endAt: event.endAt,
                },
              ]
            : [],
        ),
      );
      for (const row of previewRows) {
        if (!row.ok) continue;
        const extra = [withinFile.get(row.rowIndex), inPlan.get(row.rowIndex)].filter(
          (item): item is string => Boolean(item),
        );
        if (!extra.length) continue;
        row.warnings = [...(row.warnings ?? []), ...extra];
      }
    }

    const summary = {
      dryRun,
      totalRows: rows.length,
      okRows: previewRows.filter((r) => r.ok).length,
      errorRows: previewRows.filter((r) => !r.ok).length,
      wouldCreateEvents,
      wouldCreateReservations,
      wouldCreateTows,
    };

    if (dryRun) {
      return { ok: true as const, summary, rows: previewRows };
    }

    // Реальный импорт: создаём только ok-строки
    const result = {
      ok: true as const,
      createdEvents: 0,
      createdReservations: 0,
      createdTows: 0,
      createdEventIds: [] as string[],
      errors: [] as Array<{ rowIndex: number; message: string }>,
    };
    const importedEventIds = new Set<string>();
    if (body.ignoreEventIds?.length) {
      const owned = await app.prisma.maintenanceEvent.findMany({
        where: { id: { in: body.ignoreEventIds }, ...sandboxFilter(req) },
        select: { id: true },
      });
      for (const e of owned) importedEventIds.add(e.id);
    }

    await ensureTowNorms(app.prisma);
    result.errors.push(...skippedImportPreviewErrors(previewRows));
    for (let i = 0; i < previewRows.length; i++) {
      if (!previewRows[i]!.ok) continue;
      const r = rows[i]!;
      const rowIndex = previewRows[i]!.rowIndex;
      try {
        const aircraftTail = upper(r.Aircraft);
        const eventKey = key(r.Event_name);
        const title = norm(r.Event_Title) || norm(r.Event_name) || "Событие";
        const hangarStr = norm(r.Hangar);
        const standCode = upper(r.HangarStand);
        const parsedStartAt = parseDate(r.startAt);
        const parsedEndAt = parseDate(r.endAt);
        const budgetStartAt = parseOptionalDate(r.budgetStartAt, "budgetStartAt");
        const budgetEndAt = parseOptionalDate(r.budgetEndAt, "budgetEndAt");
        const actualStartAt = parseOptionalDate(r.actualStartAt, "actualStartAt");
        const actualEndAt = parseOptionalDate(r.actualEndAt, "actualEndAt");
        const towStartAt = parseOptionalDate(r.towStartAt, "towStartAt");
        const towEndAt = parseOptionalDate(r.towEndAt, "towEndAt");
        const deadlineAt = deadlineDate(
          parseOptionalDate(
            asImportDateCell(pickImportCell(r as Record<string, unknown>, deadlineCellAliases)),
            "DeadLine",
          ),
        );

        const preview = previewRows[i]!;
        const virtualAircraft = preview.virtualAircraft ?? null;
        const aircraft = virtualAircraft ? null : aircraftByTail.get(aircraftTail);
        if (!virtualAircraft && !aircraft) throw new Error(`Не найден борт: ${aircraftTail || "—"}`);
        const eventType = eventTypeByKey.get(eventKey)!;
        const { startAt, endAt } = applyCCheckImportSlotTimes(eventType, parsedStartAt, parsedEndAt);
        const hangar = hangarStr ? (hangarByKey.get(key(hangarStr)) ?? null) : null;

        const sbId = sandboxIdFor(req);
        let createdEventId = "";
        let createdReservation = false;
        let createdTow = false;
        await app.prisma.$transaction(
          async (tx: Prisma.TransactionClient) => {
            const created = await tx.maintenanceEvent.create({
              data: {
                level: PlanningLevel.OPERATIONAL,
                planningKind: planningKindFromBudget(budgetStartAt, budgetEndAt),
                title,
                aircraftId: aircraft?.id ?? null,
                virtualAircraft: virtualAircraft ?? undefined,
                eventTypeId: eventType.id,
                startAt,
                endAt,
                budgetStartAt,
                budgetEndAt,
                actualStartAt,
                actualEndAt,
                deadlineAt,
                hangarId: hangar?.id ?? null,
                workshopId: previewRows[i]!.workshopId ?? null,
                lineBase: previewRows[i]!.lineBase ?? null,
                status: previewRows[i]!.statusCode ?? DEFAULT_EVENT_STATUS,
                comment: previewRows[i]!.comment ?? null,
                allowOverlap: Boolean(previewRows[i]!.allowOverlap),
                sandboxId: sbId,
              },
            });
            createdEventId = created.id;

            await tx.maintenanceEventAudit.create({
              data: {
                eventId: created.id,
                sandboxId: sbId,
                action: EventAuditAction.CREATE,
                actor: getActor(req),
                reason: "Импорт из Excel",
                changes: {
                  imported: {
                    Operator: norm((r as any).Operator),
                    Aircraft: aircraftTail,
                    AircraftType: norm((r as any).AircraftType),
                    Event_Title: norm((r as any).Event_Title),
                    Event_name: norm((r as any).Event_name),
                    startAt: startAt.toISOString(),
                    endAt: endAt.toISOString(),
                    budgetStartAt: budgetStartAt?.toISOString() ?? null,
                    budgetEndAt: budgetEndAt?.toISOString() ?? null,
                    actualStartAt: actualStartAt?.toISOString() ?? null,
                    actualEndAt: actualEndAt?.toISOString() ?? null,
                    towStartAt: towStartAt?.toISOString() ?? null,
                    towEndAt: towEndAt?.toISOString() ?? null,
                    deadlineAt: deadlineAt?.toISOString() ?? null,
                    Hangar: hangarStr,
                    HangarStand: standCode,
                    Workshop: previewRows[i]!.workshop ?? null,
                    LineBase: previewRows[i]!.lineBase ?? null,
                    Status: previewRows[i]!.statusCode ?? null,
                    Reason: previewRows[i]!.reason ?? null,
                    Comment: previewRows[i]!.comment ?? null,
                    laborMetrics: collectLaborMetricsFromImportRow(r as Record<string, unknown>),
                  },
                },
              },
            });

            const preview = previewRows[i]!;
            const location = resolveStandLocation({
              hangarId: preview.hangarId ?? hangar?.id ?? null,
              layoutId: preview.layoutId ?? null,
              standId: preview.standId ?? null,
            });
            if (standCode && !location.occupiesStand) {
              throw new Error("Не удалось определить активное место/схему из предпросмотра");
            }

            if (location.occupiesStand && location.standId && location.layoutId && location.hangarId) {
              await lockOccupancy(tx, [
                standLockKey(sbId, location.standId),
                hangarLockKey(sbId, location.hangarId),
              ]);
              const holdMessage = await closureBlockMessage(tx, {
                sandboxId: sbId,
                hangarId: location.hangarId,
                layoutId: location.layoutId,
                standId: location.standId,
                startAt,
                endAt,
              });
              if (holdMessage) throw new Error(`${holdMessage} Строка не импортируется.`);
              const occupied = standOccupancyWindow({ startAt, endAt, actualStartAt, actualEndAt });
              const activeEvent = { status: { notIn: [EventStatus.CANCELLED, EventStatus.DELETED] } };
              const [standConflicts, layoutConflictRows, factConflicts] = await Promise.all([
                tx.standReservation.findMany({
                  where: {
                    sandboxId: sbId,
                    standId: location.standId,
                    startAt: { lt: occupied.endAt },
                    endAt: { gt: occupied.startAt },
                    event: activeEvent,
                  },
                  select: { eventId: true },
                }),
                tx.standReservation.findMany({
                  where: {
                    sandboxId: sbId,
                    layoutId: { not: location.layoutId },
                    startAt: { lt: occupied.endAt },
                    endAt: { gt: occupied.startAt },
                    layout: { hangarId: location.hangarId },
                    event: activeEvent,
                  },
                  select: { eventId: true },
                }),
                tx.eventPlacement.findMany({
                  where: {
                    sandboxId: sbId,
                    standId: location.standId,
                    actualStartAt: { lt: occupied.endAt },
                    actualEndAt: { gt: occupied.startAt },
                    event: activeEvent,
                  },
                  select: { eventId: true },
                }),
              ]);
              const foreignOverlap =
                standConflicts.some((row) => !importedEventIds.has(row.eventId)) ||
                layoutConflictRows.some((row) => !importedEventIds.has(row.eventId)) ||
                factConflicts.some((row) => !importedEventIds.has(row.eventId));
              const fileOverlap =
                Boolean(previewRows[i]!.allowOverlap) ||
                standConflicts.some((row) => importedEventIds.has(row.eventId)) ||
                layoutConflictRows.some((row) => importedEventIds.has(row.eventId)) ||
                factConflicts.some((row) => importedEventIds.has(row.eventId));
              if (foreignOverlap) {
                throw new Error("Место уже занято в плане. Строка не импортируется.");
              }
              if (fileOverlap && (!body.allowFileOverlap || !requirePermission(req, "gantt:overlap"))) {
                throw new Error(
                  "Нахлёст внутри файла нужно подтвердить. Нужно право разрешать нахлёст на плане.",
                );
              }
              if (fileOverlap && !previewRows[i]!.allowOverlap) {
                await tx.maintenanceEvent.update({ where: { id: created.id }, data: { allowOverlap: true } });
              }
            }

            const placement = await tx.eventPlacement.create({
              data: {
                eventId: created.id,
                sandboxId: sbId,
                startAt,
                endAt,
                budgetStartAt,
                budgetEndAt,
                actualStartAt,
                actualEndAt,
                hangarId: location.hangarId,
                layoutId: location.layoutId,
                standId: location.standId,
                sortOrder: 0,
              },
            });

            if (location.occupiesStand && location.layoutId && location.standId) {
              const occupied = standOccupancyWindow({ startAt, endAt, actualStartAt, actualEndAt });
              await tx.standReservation.create({
                data: {
                  eventId: created.id,
                  placementId: placement.id,
                  layoutId: location.layoutId,
                  standId: location.standId,
                  startAt: occupied.startAt,
                  endAt: occupied.endAt,
                  sandboxId: sbId,
                },
              });
              createdReservation = true;
            }

            await tx.maintenanceEvent.update({
              where: { id: created.id },
              data: { hangarId: location.hangarId, layoutId: location.layoutId },
            });
            if (towStartAt && towEndAt) {
              await tx.eventTow.create({
                data: { eventId: created.id, sandboxId: sbId, startAt: towStartAt, endAt: towEndAt },
              });
              createdTow = true;
            }
            const autoTows = await createAutomaticEdgeTows(tx, { eventId: created.id, sandboxId: sbId });
            if (autoTows > 0) createdTow = true;

            const importReason = previewRows[i]!.reason;
            if (importReason) {
              await tx.eventSlotDeviation.create({
                data: {
                  eventId: created.id,
                  sandboxId: sbId,
                  kind: "DURATION_VS_PLAN",
                  reason: importReason,
                },
              });
            }

            const laborMetrics = collectLaborMetricsFromImportRow(r as Record<string, unknown>);
            if (laborMetrics.length > 0) {
              await tx.eventReportMetric.createMany({
                data: laborMetrics.map((metric) => ({
                  eventId: created.id,
                  sandboxId: sbId,
                  block: metric.block,
                  department: metric.department,
                  manHours: metric.manHours,
                  source: "IMPORT",
                })),
              });
            }
          },
          { timeout: 30_000, maxWait: 10_000 },
        );
        if (createdEventId) {
          importedEventIds.add(createdEventId);
          result.createdEventIds.push(createdEventId);
          result.createdEvents += 1;
          if (createdReservation) result.createdReservations += 1;
          if (createdTow) result.createdTows += 1;
        }
      } catch (err: any) {
        result.errors.push({ rowIndex, message: String(err?.message ?? err) });
      }
    }

    if (result.createdEvents > 0) noteBulk(req, sandboxIdFor(req));
    return result;
  });

  const zVirtualAircraft = z.object({
    operatorId: zUuid,
    aircraftTypeId: zUuid,
    label: z.string().trim().min(1).max(100),
  });

  app.post("/", async (req) => {
    assertCanWriteEvent(req);
    const body = z
      .object({
        level: z.nativeEnum(PlanningLevel),
        status: z.string().trim().min(1).max(64).optional(),
        planningKind: z.enum(PLANNING_KIND_VALUES).optional(),
        title: z.string().trim().min(1).max(300),
        aircraftId: zUuid.optional(),
        virtualAircraft: zVirtualAircraft.optional(),
        eventTypeId: zUuid,
        startAt: zDateTime,
        endAt: zDateTime,
        budgetStartAt: zDateTime.nullable().optional(),
        budgetEndAt: zDateTime.nullable().optional(),
        actualStartAt: zDateTime.nullable().optional(),
        actualEndAt: zDateTime.nullable().optional(),
        hangarId: zUuid.nullable().optional(),
        layoutId: zUuid.nullable().optional(),
        workshopId: zUuid.nullable().optional(),
        lineBase: z.enum(["LINE", "BASE"]).nullable().optional(),
        deadlineAt: zDateTime.nullable().optional(),
        placements: z.array(zPlacementInput).optional(),
        notes: z.string().trim().min(1).max(5000).nullable().optional(),
        comment: z.string().trim().min(1).max(5000).nullable().optional(),
        towRegistryPosition: z.string().trim().max(5000).nullable().optional(),
        normalizedFormDetail: z.string().trim().max(300).nullable().optional(),
        allowOverlap: z.boolean().optional().default(false),
        autoFillGapPlacements: z.boolean().optional().default(true),
        changeReason: z.string().trim().min(1).max(1000).optional(),
        changeReasonIds: z.array(z.string().uuid()).max(20).optional(),
      })
      .refine((v) => v.endAt > v.startAt, { message: UserMsg.END_AFTER_START })
      .refine((v) => Boolean(v.budgetStartAt) === Boolean(v.budgetEndAt), {
        message: UserMsg.BUDGET_BOTH_DATES,
      })
      .refine((v) => !v.budgetStartAt || !v.budgetEndAt || v.budgetEndAt > v.budgetStartAt, {
        message: UserMsg.BUDGET_END_AFTER_START,
      })
      .refine((v) => Boolean(v.actualStartAt) === Boolean(v.actualEndAt), {
        message: UserMsg.ACTUAL_BOTH_DATES,
      })
      .refine((v) => !v.actualStartAt || !v.actualEndAt || v.actualEndAt > v.actualStartAt, {
        message: UserMsg.ACTUAL_END_AFTER_START,
      })
      .parse(req.body);

    const eventType = await app.prisma.eventType.findUnique({
      where: { id: body.eventTypeId },
      select: { kind: true, isActive: true },
    });
    if (!eventType || !eventType.isActive)
      throw app.httpErrors.badRequest("Тип события не найден или неактивен");
    const occupancy = eventType.kind === "OCCUPANCY";
    if (!occupancy && body.aircraftId == null && body.virtualAircraft == null) {
      throw app.httpErrors.badRequest(UserMsg.AIRCRAFT_REQUIRED);
    }
    if (occupancy && !body.hangarId && !(body.placements ?? []).some((placement) => placement.hangarId)) {
      throw app.httpErrors.badRequest("Для занятости укажите ангар");
    }

    if (body.status) {
      const selectable = await loadSelectableEventStatusCodes(app.prisma);
      if (!selectable.has(body.status)) {
        throw app.httpErrors.badRequest("Этот статус нельзя выбрать");
      }
    }
    const {
      changeReason,
      placements,
      allowOverlap: requestedOverlap,
      autoFillGapPlacements,
      lineBase,
      normalizedFormDetail,
      ...data
    } = body;
    if (data.deadlineAt) data.deadlineAt = startOfMskCalendarDay(data.deadlineAt);
    const allowOverlap =
      gateAllowOverlapRequest(requestedOverlap, requirePermission(req, "gantt:overlap")) ?? false;
    const resolvedLineBase = resolveEventLineBase({
      requestedProvided: lineBase !== undefined,
      requested: lineBase ?? null,
      workshopDefault: await loadWorkshopLineBase(app.prisma, data.workshopId),
    });
    const sbId = sandboxIdFor(req);
    const planning = normalizeCreatePlanningPeriod({
      planningKind: data.planningKind,
      startAt: data.startAt,
      endAt: data.endAt,
      budgetStartAt: data.budgetStartAt,
      budgetEndAt: data.budgetEndAt,
    });
    const automation = await loadStatusAutomation(app.prisma);
    const statusReconciled = reconcileEventStatus({
      status: data.status ?? DEFAULT_EVENT_STATUS,
      startAt: data.startAt,
      endAt: data.endAt,
      actualStartAt: data.actualStartAt ?? null,
      actualEndAt: data.actualEndAt ?? null,
      forceDone: data.status === EventStatus.DONE,
      autoInProgressStatuses: automation.autoInProgressStatuses,
    });
    assertVirtualAircraftAllowed({
      aircraftId: data.aircraftId ?? null,
      virtualAircraft: data.virtualAircraft ?? null,
      status: statusReconciled.status,
    });
    await ensureTowNorms(app.prisma);
    const created = await app.prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        const event = await tx.maintenanceEvent.create({
          data: {
            ...data,
            status: statusReconciled.status,
            actualStartAt: statusReconciled.actualStartAt,
            actualEndAt: statusReconciled.actualEndAt,
            planningKind: planning.planningKind,
            budgetStartAt: planning.budgetStartAt,
            budgetEndAt: planning.budgetEndAt,
            sandboxId: sbId,
            aircraftId: data.aircraftId ?? (data.virtualAircraft ? null : undefined),
            virtualAircraft: data.virtualAircraft ? (data.virtualAircraft as object) : undefined,
            allowOverlap,
            lineBase: resolvedLineBase,
          } as any,
        });

        const normalizedPlacements = await replaceEventPlacements(tx, {
          eventId: event.id,
          sandboxId: sbId,
          eventStart: event.startAt,
          eventEnd: event.endAt,
          placements: placements?.length
            ? placements
            : [
                {
                  startAt: event.startAt,
                  endAt: event.endAt,
                  budgetStartAt: planning.budgetStartAt,
                  budgetEndAt: planning.budgetEndAt,
                  actualStartAt: statusReconciled.actualStartAt,
                  actualEndAt: statusReconciled.actualEndAt,
                  hangarId: data.hangarId ?? null,
                  layoutId: data.layoutId ?? null,
                  standId: null,
                  sortOrder: 0,
                },
              ],
          allowOverlap,
          autoFillGapPlacements,
        });

        await tx.maintenanceEventAudit.create({
          data: {
            eventId: event.id,
            sandboxId: sbId,
            action: EventAuditAction.CREATE,
            actor: getActor(req),
            reason: changeReason ?? "Создание события",
            changes: {
              created: {
                title: event.title,
                level: event.level,
                status: event.status,
                planningKind: (event as any).planningKind,
                aircraftId: event.aircraftId,
                eventTypeId: event.eventTypeId,
                startAt: event.startAt.toISOString(),
                endAt: event.endAt.toISOString(),
                budgetStartAt: (event as any).budgetStartAt?.toISOString() ?? null,
                budgetEndAt: (event as any).budgetEndAt?.toISOString() ?? null,
                actualStartAt: (event as any).actualStartAt?.toISOString() ?? null,
                actualEndAt: (event as any).actualEndAt?.toISOString() ?? null,
                hangarId: event.hangarId ?? null,
                layoutId: event.layoutId ?? null,
                workshopId: (event as any).workshopId ?? null,
                lineBase: (event as any).lineBase ?? null,
                deadlineAt: (event as any).deadlineAt?.toISOString?.() ?? null,
                normalizedFormDetail: normalizeNormalizedFormDetail(normalizedFormDetail),
                placements: normalizedPlacements.map((p) => ({
                  startAt: p.startAt.toISOString(),
                  endAt: p.endAt.toISOString(),
                  budgetStartAt: p.budgetStartAt?.toISOString() ?? null,
                  budgetEndAt: p.budgetEndAt?.toISOString() ?? null,
                  actualStartAt: p.actualStartAt?.toISOString() ?? null,
                  actualEndAt: p.actualEndAt?.toISOString() ?? null,
                  origin: p.origin ?? EventPlacementOrigin.MANUAL,
                  hangarId: p.hangarId ?? null,
                  layoutId: p.layoutId ?? null,
                  standId: p.standId ?? null,
                })),
              },
            },
          },
        });

        const createdDetail = normalizeNormalizedFormDetail(normalizedFormDetail);
        if (createdDetail) {
          await tx.eventPrimaryExtension.create({
            data: { eventId: event.id, sandboxId: sbId, normalizedFormDetail: createdDetail },
          });
        }

        if (!occupancy) await createAutomaticEdgeTows(tx, { eventId: event.id, sandboxId: sbId });

        return await tx.maintenanceEvent.findUniqueOrThrow({
          where: { id: event.id },
          include: eventInclude,
        });
      },
      { timeout: 30_000, maxWait: 10_000 },
    );

    if (statusReconciled.statusChanged) {
      await emitStatusChangeNotifications(app.prisma, {
        eventId: created.id,
        sandboxId: sbId,
        title: created.title,
        fromStatus: data.status ?? DEFAULT_EVENT_STATUS,
        toStatus: statusReconciled.status,
        aircraft: created.aircraft,
        virtualAircraft: created.virtualAircraft,
      });
    }

    noteIds(req, sbId, ["events", "placements", "tows"], [created.id]);
    return serializeEvent(created);
  });

  const BULK_STATUS_MAX = 1000;
  const BULK_STATUS_TERMINAL = new Set<string>([
    EventStatus.DONE,
    EventStatus.CANCELLED,
    EventStatus.DELETED,
  ]);

  // Массовая смена MaintenanceEvent.status (таблица Ганта). Этапы не трогаем.
  app.post("/status/batch", async (req) => {
    assertCanWriteEvent(req);
    const body = z
      .object({
        eventIds: z.array(zUuid).min(1).max(BULK_STATUS_MAX),
        status: z.string().trim().min(1).max(64),
        changeReason: z.string().trim().min(1).max(1000).optional(),
        changeReasonIds: z.array(z.string().uuid()).max(20).optional(),
      })
      .parse(req.body);

    if (body.status === EventStatus.DELETED) {
      throw app.httpErrors.badRequest("Массовый перевод в «Удалено» недоступен");
    }

    const selectable = await loadSelectableEventStatusCodes(app.prisma);
    if (!selectable.has(body.status)) {
      throw app.httpErrors.badRequest("Этот статус нельзя выбрать");
    }

    const storedReason = await readEventChangeReason(
      app.prisma,
      req,
      body.status === EventStatus.CANCELLED,
      body,
    );

    const uniqueIds = Array.from(new Set(body.eventIds));
    const sbId = sandboxIdFor(req);
    const automation = await loadStatusAutomation(app.prisma);
    const actor = getActor(req);
    const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

    const events = await app.prisma.maintenanceEvent.findMany({
      where: { id: { in: uniqueIds }, ...sandboxFilter(req) },
      include: { aircraft: { select: { tailNumber: true } } },
    });
    const byId = new Map(events.map((event) => [event.id, event]));

    const updated: Array<{ eventId: string; from: string; to: string }> = [];
    const skipped: Array<{ eventId: string; reason: "not_found" | "unchanged" | "terminal" | "deleted" }> =
      [];
    const failed: Array<{ eventId: string; message: string }> = [];

    for (const id of uniqueIds) {
      const existing = byId.get(id);
      if (!existing) {
        skipped.push({ eventId: id, reason: "not_found" });
        continue;
      }
      if (existing.status === EventStatus.DELETED) {
        skipped.push({ eventId: id, reason: "deleted" });
        continue;
      }
      if (BULK_STATUS_TERMINAL.has(existing.status)) {
        skipped.push({ eventId: id, reason: "terminal" });
        continue;
      }

      const reconciled = reconcileEventStatus({
        status: body.status,
        startAt: existing.startAt,
        endAt: existing.endAt,
        actualStartAt: existing.actualStartAt,
        actualEndAt: existing.actualEndAt,
        forceDone: body.status === EventStatus.DONE,
        autoInProgressStatuses: automation.autoInProgressStatuses,
      });

      if (
        reconciled.status === existing.status &&
        iso(reconciled.actualStartAt) === iso(existing.actualStartAt) &&
        iso(reconciled.actualEndAt) === iso(existing.actualEndAt)
      ) {
        skipped.push({ eventId: id, reason: "unchanged" });
        continue;
      }

      try {
        let patchData: Record<string, unknown> = {
          status: reconciled.status,
          actualStartAt: reconciled.actualStartAt,
          actualEndAt: reconciled.actualEndAt,
        };

        assertVirtualAircraftAllowed({
          aircraftId: existing.aircraftId,
          virtualAircraft: existing.virtualAircraft,
          status: reconciled.status,
        });

        const after = await app.prisma.maintenanceEvent.update({
          where: { id },
          data: patchData,
        });

        const changes = diffEvent(existing, after);
        if (Object.keys(changes).length > 0) {
          await app.prisma.maintenanceEventAudit.create({
            data: {
              eventId: id,
              sandboxId: sbId,
              action: EventAuditAction.UPDATE,
              actor,
              ...changeReasonAuditFields(storedReason),
              changes,
            },
          });
        }

        if (reconciled.status !== existing.status) {
          await emitStatusChangeNotifications(app.prisma, {
            eventId: id,
            sandboxId: sbId,
            title: after.title,
            fromStatus: existing.status,
            toStatus: reconciled.status,
            aircraft: existing.aircraft,
            virtualAircraft: existing.virtualAircraft,
          });
        }

        updated.push({ eventId: id, from: existing.status, to: reconciled.status });
      } catch (error: any) {
        const raw = String(error?.message ?? error);
        failed.push({
          eventId: id,
          message: raw === "VIRTUAL_AIRCRAFT_NEEDS_REAL" ? UserMsg.VIRTUAL_AIRCRAFT_NEEDS_REAL : raw,
        });
      }
    }

    if (updated.length > 0)
      noteIds(
        req,
        sbId,
        ["events"],
        updated.map((row) => row.eventId),
      );
    return { ok: true as const, requested: body.status, updated, skipped, failed };
  });

  app.patch("/:id", async (req) => {
    assertCanWriteEvent(req);
    const id = zUuid.parse((req.params as any).id);
    const body = z
      .object({
        level: z.nativeEnum(PlanningLevel).optional(),
        status: z.string().trim().min(1).max(64).optional(),
        planningKind: z.enum(PLANNING_KIND_VALUES).optional(),
        title: z.string().trim().min(1).max(300).optional(),
        aircraftId: zUuid.nullable().optional(),
        virtualAircraft: zVirtualAircraft.optional(),
        eventTypeId: zUuid.optional(),
        startAt: zDateTime.optional(),
        endAt: zDateTime.optional(),
        budgetStartAt: zDateTime.nullable().optional(),
        budgetEndAt: zDateTime.nullable().optional(),
        actualStartAt: zDateTime.nullable().optional(),
        actualEndAt: zDateTime.nullable().optional(),
        hangarId: zUuid.nullable().optional(),
        layoutId: zUuid.nullable().optional(),
        workshopId: zUuid.nullable().optional(),
        lineBase: z.enum(["LINE", "BASE"]).nullable().optional(),
        deadlineAt: zDateTime.nullable().optional(),
        placements: z.array(zPlacementInput).optional(),
        notes: z.string().trim().min(1).max(5000).nullable().optional(),
        comment: z.string().trim().min(1).max(5000).nullable().optional(),
        towRegistryPosition: z.string().trim().max(5000).nullable().optional(),
        normalizedFormDetail: z.string().trim().max(300).nullable().optional(),
        allowOverlap: z.boolean().optional(),
        autoFillGapPlacements: z.boolean().optional().default(true),
        changeReason: z.string().trim().min(1).max(1000).optional(),
        changeReasonIds: z.array(z.string().uuid()).max(20).optional(),
        baseUpdatedAt: zDateTime.optional(),
      })
      .parse(req.body);
    if (body.deadlineAt) body.deadlineAt = startOfMskCalendarDay(body.deadlineAt);

    const existing = await app.prisma.maintenanceEvent.findFirst({
      where: { id, ...sandboxFilter(req) },
      include: {
        aircraft: { select: { tailNumber: true } },
        reservations: { include: { stand: true }, orderBy: [{ startAt: "asc" }] },
        placements: { include: placementInclude, orderBy: [{ sortOrder: "asc" }, { startAt: "asc" }] },
        layout: true,
        primaryExtension: { select: { normalizedFormDetail: true } },
      },
    });
    if (!existing) throw app.httpErrors.notFound(UserMsg.EVENT_NOT_FOUND);
    assertFreshUpdatedAt(existing.updatedAt, body.baseUpdatedAt);

    // Поле даты в карточке — до минуты. Повторное сохранение не должно срезать секунды импорта.
    if (body.startAt) body.startAt = keepStoredInstant(existing.startAt, body.startAt);
    if (body.endAt) body.endAt = keepStoredInstant(existing.endAt, body.endAt);
    if (body.budgetStartAt)
      body.budgetStartAt = keepStoredInstant(existing.budgetStartAt, body.budgetStartAt);
    if (body.budgetEndAt) body.budgetEndAt = keepStoredInstant(existing.budgetEndAt, body.budgetEndAt);
    if (body.actualStartAt)
      body.actualStartAt = keepStoredInstant(existing.actualStartAt, body.actualStartAt);
    if (body.actualEndAt) body.actualEndAt = keepStoredInstant(existing.actualEndAt, body.actualEndAt);
    if (body.placements) {
      const storedPlacements = [...(existing.placements ?? [])].sort(
        (a, b) => a.sortOrder - b.sortOrder || a.startAt.getTime() - b.startAt.getTime(),
      );
      const used = new Set<string>();
      body.placements = body.placements.map((placement, index) => {
        const prev =
          storedPlacements.find(
            (item) =>
              !used.has(item.id) &&
              item.sortOrder === (placement.sortOrder ?? index) &&
              (item.standId ?? null) === (placement.standId ?? null) &&
              (item.layoutId ?? null) === (placement.layoutId ?? null),
          ) ??
          storedPlacements.find(
            (item) => !used.has(item.id) && item.sortOrder === (placement.sortOrder ?? index),
          ) ??
          (storedPlacements.length === body.placements!.length ? storedPlacements[index] : undefined);
        if (!prev) return placement;
        used.add(prev.id);
        return {
          ...placement,
          startAt: keepStoredInstant(prev.startAt, placement.startAt)!,
          endAt: keepStoredInstant(prev.endAt, placement.endAt)!,
          budgetStartAt:
            placement.budgetStartAt == null
              ? placement.budgetStartAt
              : keepStoredInstant(prev.budgetStartAt, placement.budgetStartAt),
          budgetEndAt:
            placement.budgetEndAt == null
              ? placement.budgetEndAt
              : keepStoredInstant(prev.budgetEndAt, placement.budgetEndAt),
          actualStartAt:
            placement.actualStartAt == null
              ? placement.actualStartAt
              : keepStoredInstant(prev.actualStartAt, placement.actualStartAt),
          actualEndAt:
            placement.actualEndAt == null
              ? placement.actualEndAt
              : keepStoredInstant(prev.actualEndAt, placement.actualEndAt),
        };
      });
    }

    if (body.status && body.status !== existing.status) {
      const selectable = await loadSelectableEventStatusCodes(app.prisma);
      if (!selectable.has(body.status)) {
        throw app.httpErrors.badRequest("Этот статус нельзя выбрать");
      }
    }

    let {
      changeReason,
      changeReasonIds,
      placements,
      allowOverlap,
      autoFillGapPlacements,
      lineBase,
      baseUpdatedAt,
      aircraftId: requestedAircraftId,
      virtualAircraft: requestedVirtualAircraft,
      normalizedFormDetail,
      ...patch
    } = body;
    void baseUpdatedAt;
    const nextWorkshopId = body.workshopId !== undefined ? body.workshopId : existing.workshopId;
    const workshopChanged = body.workshopId !== undefined && body.workshopId !== existing.workshopId;
    const resolvedLineBase = resolveEventLineBase({
      requestedProvided: lineBase !== undefined,
      requested: lineBase ?? null,
      workshopDefault: await loadWorkshopLineBase(app.prisma, nextWorkshopId),
      stored: (existing as { lineBase?: "LINE" | "BASE" | null }).lineBase ?? null,
      workshopChanged,
    });
    const scheduleLocked = isDoneScheduleLocked(existing.status, body.status);
    if (
      patchTouchesDoneScheduleLock(
        {
          status: existing.status,
          planningKind: existing.planningKind,
          eventTypeId: existing.eventTypeId,
          startAt: existing.startAt,
          endAt: existing.endAt,
          budgetStartAt: existing.budgetStartAt ?? null,
          budgetEndAt: existing.budgetEndAt ?? null,
          actualStartAt: (existing as any).actualStartAt ?? null,
          actualEndAt: (existing as any).actualEndAt ?? null,
          hangarId: existing.hangarId ?? null,
          layoutId: existing.layoutId ?? null,
        },
        {
          planningKind: body.planningKind,
          eventTypeId: body.eventTypeId,
          startAt: body.startAt,
          endAt: body.endAt,
          budgetStartAt: body.budgetStartAt,
          budgetEndAt: body.budgetEndAt,
          actualStartAt: body.actualStartAt,
          actualEndAt: body.actualEndAt,
          hangarId: body.hangarId,
          layoutId: body.layoutId,
        },
        body.status,
      )
    ) {
      throw app.httpErrors.badRequest(DONE_SCHEDULE_LOCK_MESSAGE);
    }
    if (
      deadlineChangeBlockedWhileDone({
        existingStatus: existing.status,
        requestedStatus: body.status,
        existingDeadlineAt: (existing as { deadlineAt?: Date | null }).deadlineAt ?? null,
        requestedDeadlineAt: body.deadlineAt,
        requestedProvided: body.deadlineAt !== undefined,
      })
    ) {
      throw app.httpErrors.badRequest(DONE_DEADLINE_LOCK_MESSAGE);
    }
    if (scheduleLocked) {
      // UI always resends the full form; keep schedule immutable while DONE.
      placements = undefined;
      delete patch.planningKind;
      delete patch.eventTypeId;
      delete patch.startAt;
      delete patch.endAt;
      delete patch.budgetStartAt;
      delete patch.budgetEndAt;
      delete patch.actualStartAt;
      delete patch.actualEndAt;
      delete patch.hangarId;
      delete patch.layoutId;
      delete patch.deadlineAt;
    }

    const nextStatus = body.status ?? existing.status;
    const nextStart = scheduleLocked ? existing.startAt : (body.startAt ?? existing.startAt);
    const nextEnd = scheduleLocked ? existing.endAt : (body.endAt ?? existing.endAt);
    if (nextEnd <= nextStart) {
      throw app.httpErrors.badRequest(UserMsg.END_AFTER_START);
    }
    const planning = scheduleLocked
      ? {
          planningKind: existing.planningKind,
          budgetStartAt: existing.budgetStartAt ?? null,
          budgetEndAt: existing.budgetEndAt ?? null,
        }
      : normalizePatchPlanningPeriod({
          existing,
          planningKind: body.planningKind,
          startAt: nextStart,
          endAt: nextEnd,
          budgetStartAt: body.budgetStartAt,
          budgetEndAt: body.budgetEndAt,
        });
    const nextBudgetStart = planning.budgetStartAt;
    const nextBudgetEnd = planning.budgetEndAt;
    if ((nextBudgetStart && !nextBudgetEnd) || (!nextBudgetStart && nextBudgetEnd)) {
      throw app.httpErrors.badRequest(UserMsg.BUDGET_BOTH_DATES);
    }
    if (nextBudgetStart && nextBudgetEnd && nextBudgetEnd <= nextBudgetStart) {
      throw app.httpErrors.badRequest(UserMsg.BUDGET_END_AFTER_START);
    }
    let patchData = {
      ...patch,
      ...(scheduleLocked
        ? {}
        : {
            planningKind: planning.planningKind,
            budgetStartAt: planning.budgetStartAt,
            budgetEndAt: planning.budgetEndAt,
          }),
    } as Record<string, unknown>;

    const nextActualStart = scheduleLocked
      ? ((existing as any).actualStartAt ?? null)
      : body.actualStartAt === undefined
        ? (existing as any).actualStartAt
        : body.actualStartAt;
    const nextActualEnd = scheduleLocked
      ? ((existing as any).actualEndAt ?? null)
      : body.actualEndAt === undefined
        ? (existing as any).actualEndAt
        : body.actualEndAt;
    if ((nextActualStart && !nextActualEnd) || (!nextActualStart && nextActualEnd)) {
      throw app.httpErrors.badRequest(UserMsg.ACTUAL_BOTH_DATES);
    }
    if (nextActualStart && nextActualEnd && nextActualEnd <= nextActualStart) {
      throw app.httpErrors.badRequest(UserMsg.ACTUAL_END_AFTER_START);
    }

    const automation = await loadStatusAutomation(app.prisma);
    const statusReconciled = reconcileEventStatus({
      status: nextStatus,
      startAt: nextStart,
      endAt: nextEnd,
      actualStartAt: nextActualStart,
      actualEndAt: nextActualEnd,
      forceDone: body.status === EventStatus.DONE,
      autoInProgressStatuses: automation.autoInProgressStatuses,
    });

    const nextEventTypeId = body.eventTypeId ?? existing.eventTypeId;
    const nextEventType = await app.prisma.eventType.findUnique({
      where: { id: nextEventTypeId },
      select: { kind: true, isActive: true },
    });
    if (!nextEventType || !nextEventType.isActive)
      throw app.httpErrors.badRequest("Тип события не найден или неактивен");
    const occupancy = nextEventType.kind === "OCCUPANCY";

    if (requestedAircraftId) {
      patchData = { ...patchData, aircraftId: requestedAircraftId, virtualAircraft: Prisma.JsonNull };
    } else if (requestedAircraftId === null) {
      if (!occupancy) throw app.httpErrors.badRequest(UserMsg.AIRCRAFT_REQUIRED);
      patchData = { ...patchData, aircraftId: null, virtualAircraft: Prisma.JsonNull };
    } else if (requestedVirtualAircraft) {
      patchData = { ...patchData, aircraftId: null, virtualAircraft: requestedVirtualAircraft };
    }

    const nextAircraftId =
      requestedAircraftId === null
        ? null
        : (requestedAircraftId ?? (requestedVirtualAircraft ? null : existing.aircraftId));
    const nextVirtualAircraft = requestedAircraftId
      ? null
      : requestedAircraftId === null
        ? null
        : (requestedVirtualAircraft ?? existing.virtualAircraft);
    if (!occupancy && !nextAircraftId && !nextVirtualAircraft) {
      throw app.httpErrors.badRequest(UserMsg.AIRCRAFT_REQUIRED);
    }
    const nextHangarForOccupancy = body.hangarId === undefined ? existing.hangarId : body.hangarId;
    const placementHangar = (placements ?? existing.placements ?? []).some(
      (placement: { hangarId?: string | null }) => placement.hangarId,
    );
    if (occupancy && !nextHangarForOccupancy && !placementHangar) {
      throw app.httpErrors.badRequest("Для занятости укажите ангар");
    }
    assertVirtualAircraftAllowed({
      aircraftId: nextAircraftId,
      virtualAircraft: nextVirtualAircraft,
      status: statusReconciled.status,
    });

    const placementListChanged = !scheduleLocked && placements !== undefined;
    const willSyncSingle =
      !scheduleLocked &&
      placements === undefined &&
      (body.startAt !== undefined ||
        body.endAt !== undefined ||
        body.hangarId !== undefined ||
        body.layoutId !== undefined) &&
      (existing.placements ?? []).length <= 1;
    const previousLocation = defaultPlacementFromEvent(existing);
    const nextHangarId = body.hangarId === undefined ? previousLocation.hangarId : body.hangarId;
    const nextLayoutId = body.layoutId === undefined ? previousLocation.layoutId : body.layoutId;
    const layoutChanged =
      body.layoutId !== undefined && (body.layoutId ?? null) !== (previousLocation.layoutId ?? null);
    const nextSingle = resolveStandLocation({
      hangarId: nextHangarId,
      layoutId: nextLayoutId,
      standId: layoutChanged ? null : previousLocation.standId,
    });
    const nextOccupancy =
      scheduleLocked || (!placementListChanged && !willSyncSingle)
        ? (existing.placements ?? [])
        : placementListChanged
          ? (placements ?? [])
          : [
              {
                standId: nextSingle.standId,
                layoutId: nextSingle.layoutId,
                startAt: nextStart,
                endAt: nextEnd,
                actualStartAt: statusReconciled.actualStartAt,
                actualEndAt: statusReconciled.actualEndAt,
              },
            ];
    const overlap = resolveAllowOverlap({
      requested: gateAllowOverlapRequest(allowOverlap, requirePermission(req, "gantt:overlap")),
      stored: Boolean((existing as { allowOverlap?: boolean }).allowOverlap),
      sameOccupancy: sameStandOccupancy(existing.placements ?? [], nextOccupancy),
    });

    patchData = {
      ...patchData,
      allowOverlap: overlap.storedValue,
      lineBase: resolvedLineBase,
      status: statusReconciled.status,
      actualStartAt: statusReconciled.actualStartAt,
      actualEndAt: statusReconciled.actualEndAt,
    };

    const storedReason = await readEventChangeReason(
      app.prisma,
      req,
      requestedEventChangeNeedsReason({
        before: existing,
        after: {
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.aircraftId !== undefined ? { aircraftId: body.aircraftId } : {}),
          ...(body.startAt !== undefined ? { startAt: body.startAt } : {}),
          ...(body.endAt !== undefined ? { endAt: body.endAt } : {}),
          ...(body.budgetStartAt !== undefined ? { budgetStartAt: body.budgetStartAt } : {}),
          ...(body.budgetEndAt !== undefined ? { budgetEndAt: body.budgetEndAt } : {}),
          ...(body.actualStartAt !== undefined ? { actualStartAt: body.actualStartAt } : {}),
          ...(body.actualEndAt !== undefined ? { actualEndAt: body.actualEndAt } : {}),
          ...(body.hangarId !== undefined ? { hangarId: body.hangarId } : {}),
          ...(body.deadlineAt !== undefined ? { deadlineAt: body.deadlineAt } : {}),
          ...(placements !== undefined ? { placements } : {}),
        },
      }),
      { changeReason, changeReasonIds },
    );

    const placementChanged = placements !== undefined;
    const singlePlacementSyncNeeded =
      !placementChanged &&
      (body.startAt !== undefined ||
        body.endAt !== undefined ||
        body.hangarId !== undefined ||
        body.layoutId !== undefined) &&
      (existing.placements ?? []).length <= 1;

    let normalizedPlacements: PlacementInput[] | undefined;
    const updated = await app.prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        const event = await tx.maintenanceEvent.update({
          where: { id },
          data: patchData,
        });

        if (placementChanged) {
          normalizedPlacements = await replaceEventPlacements(tx, {
            eventId: id,
            sandboxId: sandboxIdFor(req),
            eventStart: nextStart,
            eventEnd: nextEnd,
            placements: placements ?? [],
            allowOverlap: overlap.skipChecks,
            autoFillGapPlacements,
          });
        } else if (singlePlacementSyncNeeded) {
          const previousLocation = defaultPlacementFromEvent(existing);
          const hangarId = body.hangarId === undefined ? previousLocation.hangarId : body.hangarId;
          const layoutId = body.layoutId === undefined ? previousLocation.layoutId : body.layoutId;
          const layoutChanged =
            body.layoutId !== undefined && (body.layoutId ?? null) !== (previousLocation.layoutId ?? null);
          const location = resolveStandLocation({
            hangarId,
            layoutId,
            standId: layoutChanged ? null : previousLocation.standId,
          });
          normalizedPlacements = await replaceEventPlacements(tx, {
            eventId: id,
            sandboxId: sandboxIdFor(req),
            eventStart: nextStart,
            eventEnd: nextEnd,
            placements: [
              {
                ...previousLocation,
                startAt: nextStart,
                endAt: nextEnd,
                budgetStartAt: nextBudgetStart ?? null,
                budgetEndAt: nextBudgetEnd ?? null,
                actualStartAt: statusReconciled.actualStartAt,
                actualEndAt: statusReconciled.actualEndAt,
                hangarId: location.hangarId,
                layoutId: location.layoutId,
                standId: location.standId,
                sortOrder: 0,
              },
            ],
            allowOverlap: overlap.skipChecks,
            autoFillGapPlacements,
          });
        }

        if (normalizedFormDetail !== undefined) {
          const nextDetail = normalizeNormalizedFormDetail(normalizedFormDetail);
          await tx.eventPrimaryExtension.upsert({
            where: { eventId: id },
            update: { normalizedFormDetail: nextDetail },
            create: { eventId: id, sandboxId: sandboxIdFor(req), normalizedFormDetail: nextDetail },
          });
        }

        return event;
      },
      { timeout: 30_000, maxWait: 10_000 },
    );

    const changes = diffEvent(existing, updated);
    if (normalizedFormDetail !== undefined) {
      const prevDetail = existing.primaryExtension?.normalizedFormDetail ?? null;
      const nextDetail = normalizeNormalizedFormDetail(normalizedFormDetail);
      if (prevDetail !== nextDetail) {
        changes.normalizedFormDetail = { from: prevDetail, to: nextDetail };
      }
    }
    if (placementChanged) {
      const placementFrom = (existing.placements ?? []).map((p: any) => ({
        startAt: p.startAt,
        endAt: p.endAt,
        budgetStartAt: p.budgetStartAt ?? null,
        budgetEndAt: p.budgetEndAt ?? null,
        actualStartAt: p.actualStartAt ?? null,
        actualEndAt: p.actualEndAt ?? null,
        origin: p.origin ?? EventPlacementOrigin.MANUAL,
        hangarId: p.hangarId ?? null,
        layoutId: p.layoutId ?? null,
        standId: p.standId ?? null,
      }));
      const placementTo = (normalizedPlacements ?? placements ?? []).map((p) => ({
        startAt: p.startAt,
        endAt: p.endAt,
        budgetStartAt: p.budgetStartAt ?? null,
        budgetEndAt: p.budgetEndAt ?? null,
        actualStartAt: p.actualStartAt ?? null,
        actualEndAt: p.actualEndAt ?? null,
        origin: p.origin ?? EventPlacementOrigin.MANUAL,
        hangarId: p.hangarId ?? null,
        layoutId: p.layoutId ?? null,
        standId: p.standId ?? null,
      }));
      if (!placementHistoryEqual(placementFrom, placementTo)) {
        const asIso = (value: Date | string | null | undefined) =>
          value instanceof Date ? value.toISOString() : (value ?? null);
        const snapshot = (rows: typeof placementFrom) =>
          rows.map((p) => ({
            ...p,
            startAt: asIso(p.startAt),
            endAt: asIso(p.endAt),
            budgetStartAt: asIso(p.budgetStartAt),
            budgetEndAt: asIso(p.budgetEndAt),
            actualStartAt: asIso(p.actualStartAt),
            actualEndAt: asIso(p.actualEndAt),
          }));
        (changes as any).placements = { from: snapshot(placementFrom), to: snapshot(placementTo) };
      }
    }
    const changedKeys = Object.keys(changes);

    if (changedKeys.length > 0) {
      await app.prisma.maintenanceEventAudit.create({
        data: {
          eventId: id,
          sandboxId: sandboxIdFor(req),
          action: EventAuditAction.UPDATE,
          actor: getActor(req),
          ...changeReasonAuditFields(storedReason),
          changes,
        },
      });
    }

    if (statusReconciled.statusChanged) {
      await emitStatusChangeNotifications(app.prisma, {
        eventId: id,
        sandboxId: sandboxIdFor(req),
        title: updated.title,
        fromStatus: existing.status,
        toStatus: statusReconciled.status,
        aircraft: (existing as any).aircraft,
        virtualAircraft: existing.virtualAircraft,
      });
    }

    const reloaded = await app.prisma.maintenanceEvent.findUniqueOrThrow({
      where: { id },
      include: eventInclude,
    });
    noteIds(req, sandboxIdFor(req), placements ? ["events", "placements", "tows"] : ["events"], [id]);
    return serializeEvent(reloaded);
  });

  app.get("/:id/history", async (req) => {
    const id = zUuid.parse((req.params as any).id);
    return await app.prisma.maintenanceEventAudit.findMany({
      where: { eventId: id, ...sandboxFilter(req) },
      orderBy: { createdAt: "desc" },
    });
  });

  app.post("/:id/history/:auditId/reason", async (req) => {
    assertCanWriteEvent(req);
    const id = zUuid.parse((req.params as any).id);
    const auditId = zUuid.parse((req.params as any).auditId);
    const body = z
      .object({
        changeReason: z.string().trim().max(1000).optional(),
        changeReasonIds: z.array(z.string().uuid()).max(20).optional(),
      })
      .parse(req.body ?? {});

    const event = await app.prisma.maintenanceEvent.findFirst({
      where: { id, ...sandboxFilter(req) },
      select: { id: true },
    });
    if (!event) throw app.httpErrors.notFound(UserMsg.EVENT_NOT_FOUND);

    const audits = await app.prisma.maintenanceEventAudit.findMany({
      where: { eventId: id, ...sandboxFilter(req) },
      orderBy: { createdAt: "desc" },
    });
    const target = audits.find((row) => row.id === auditId);
    if (!target) throw app.httpErrors.notFound("Запись истории не найдена");
    if (!isCorrectableReasonAudit(target)) {
      throw app.httpErrors.badRequest("Эту причину нельзя исправить");
    }

    const rootAuditId = correctionRootAuditId(target.changes) ?? target.id;
    const root = audits.find((row) => row.id === rootAuditId);
    if (!root || !isCorrectableReasonAudit(root)) {
      throw app.httpErrors.badRequest("Эту причину нельзя исправить");
    }

    const previous = effectiveChangeReason(audits, rootAuditId) ?? storedChangeReason(root);
    const storedReason = await readEventChangeReason(app.prisma, req, true, body);
    const next = {
      reason: storedReason.reason,
      changeReasonIds: storedReason.changeReasonIds,
      changeReasonNames: storedReason.changeReasonNames,
      changeReasonComment: storedReason.changeReasonComment,
    };
    if (sameEffectiveChangeReason(previous, next)) {
      throw app.httpErrors.badRequest("Причина и комментарий не изменились");
    }

    const created = await app.prisma.maintenanceEventAudit.create({
      data: {
        eventId: id,
        sandboxId: sandboxIdFor(req),
        action: EventAuditAction.UPDATE,
        actor: getActor(req),
        ...changeReasonAuditFields(storedReason),
        changes: changeReasonCorrectionChanges({
          rootAuditId,
          targetAuditId: target.id,
          previous,
          next,
        }),
      },
    });
    noteIds(req, sandboxIdFor(req), ["events"], [id]);
    return created;
  });

  app.delete("/:id", async (req) => {
    assertCanWriteEvent(req);
    const id = zUuid.parse((req.params as any).id);
    const existing = await app.prisma.maintenanceEvent.findFirst({
      where: { id, ...sandboxFilter(req) },
      select: { id: true, eventType: { select: { kind: true } } },
    });
    if (!existing) throw app.httpErrors.notFound(UserMsg.EVENT_NOT_FOUND);
    if (!req.sandbox && existing.eventType?.kind !== "OCCUPANCY") {
      throw app.httpErrors.badRequest("В рабочем контуре событие переводят в «Отменено». Удалить можно занятость.");
    }
    await app.prisma.maintenanceEvent.delete({ where: { id } });
    noteIds(req, sandboxIdFor(req), ["events", "placements", "tows"], [id]);
    return { ok: true };
  });
};
