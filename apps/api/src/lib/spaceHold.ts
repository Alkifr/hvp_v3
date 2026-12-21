import { EventStatus } from "./eventStatusCatalog.js";

const INACTIVE_EVENT_STATUSES = [EventStatus.CANCELLED, EventStatus.DELETED];

export type SpaceHoldSpan = {
  id?: string;
  hangarId: string;
  layoutId?: string | null;
  standId?: string | null;
  title: string;
  startAt: Date;
  endAt: Date;
};

export type HoldTarget = {
  hangarId: string;
  layoutId: string;
  standId: string;
};

export type HoldBlockKind = "hangar" | "stand" | "layout";

/** Целый ангар блокирует любое место. Место блокирует себя и чужую схему того же ангара. */
export function holdBlockKind(
  hold: { hangarId: string; layoutId?: string | null; standId?: string | null },
  target: HoldTarget
): HoldBlockKind | null {
  if (hold.hangarId !== target.hangarId) return null;
  if (!hold.standId) return "hangar";
  if (hold.standId === target.standId) return "stand";
  if (hold.layoutId && hold.layoutId !== target.layoutId) return "layout";
  return null;
}

export function spaceHoldConflictMessage(
  hold: { title?: string | null },
  kind: HoldBlockKind
): string {
  const title = hold.title?.trim() || "Занятие";
  if (kind === "hangar") return `Ангар занят целиком: ${title}`;
  if (kind === "layout") return `В этот период ангар занят другой схемой: ${title}`;
  return `Место занято без борта: ${title}`;
}

export function firstHoldBlock(
  holds: SpaceHoldSpan[],
  target: HoldTarget,
  startAt: Date,
  endAt: Date
): { hold: SpaceHoldSpan; kind: HoldBlockKind } | null {
  for (const hold of holds) {
    if (!(hold.startAt < endAt && hold.endAt > startAt)) continue;
    const kind = holdBlockKind(hold, target);
    if (kind) return { hold, kind };
  }
  return null;
}

type BusyMap = Map<string, Array<{ start: number; end: number }>>;
type LayoutLockMap = Map<string, Array<{ layoutId: string; start: number; end: number }>>;

function pushInterval(map: BusyMap, key: string, start: number, end: number) {
  const arr = map.get(key) ?? [];
  arr.push({ start, end });
  map.set(key, arr);
}

/** Занятия без борта закрывают слоты массового планирования так же, как стоящие события. */
export function applySpaceHoldsToBusy(params: {
  holds: SpaceHoldSpan[];
  stands: Array<{ hangarId: string; layoutId: string; standId: string }>;
  busyByStand: BusyMap;
  layoutLocksByHangar: LayoutLockMap;
}) {
  for (const hold of params.holds) {
    const start = hold.startAt.getTime();
    const end = hold.endAt.getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    if (!hold.standId) {
      const layouts = new Set<string>();
      for (const stand of params.stands) {
        if (stand.hangarId !== hold.hangarId) continue;
        pushInterval(params.busyByStand, stand.standId, start, end);
        layouts.add(stand.layoutId);
      }
      for (const layoutId of layouts) {
        const locks = params.layoutLocksByHangar.get(hold.hangarId) ?? [];
        locks.push({ layoutId, start, end });
        params.layoutLocksByHangar.set(hold.hangarId, locks);
      }
      continue;
    }
    pushInterval(params.busyByStand, hold.standId, start, end);
    if (hold.layoutId) {
      const locks = params.layoutLocksByHangar.get(hold.hangarId) ?? [];
      locks.push({ layoutId: hold.layoutId, start, end });
      params.layoutLocksByHangar.set(hold.hangarId, locks);
    }
  }
}

export async function spaceHoldBlockMessage(
  db: any,
  params: HoldTarget & { sandboxId: string | null; startAt: Date; endAt: Date }
): Promise<string | null> {
  const holds = await db.spaceHold.findMany({
    where: {
      sandboxId: params.sandboxId,
      hangarId: params.hangarId,
      startAt: { lt: params.endAt },
      endAt: { gt: params.startAt }
    },
    select: {
      id: true,
      hangarId: true,
      layoutId: true,
      standId: true,
      title: true,
      startAt: true,
      endAt: true
    }
  });
  const hit = firstHoldBlock(holds, params, params.startAt, params.endAt);
  return hit ? spaceHoldConflictMessage(hit.hold, hit.kind) : null;
}

const occupancyEventWhere = (params: { ignoreEventId?: string | null }) => ({
  status: { notIn: INACTIVE_EVENT_STATUSES },
  ...(params.ignoreEventId ? { id: { not: params.ignoreEventId } } : {}),
  eventType: { kind: "OCCUPANCY" as const }
});

/** Событие с типом «занятость» закрывает место так же, как отдельное занятие ангара. */
export async function occupancyClosureBlockMessage(
  db: any,
  params: HoldTarget & { sandboxId: string | null; startAt: Date; endAt: Date; ignoreEventId?: string | null }
): Promise<string | null> {
  const rows = await db.eventPlacement.findMany({
    where: {
      sandboxId: params.sandboxId,
      hangarId: params.hangarId,
      startAt: { lt: params.endAt },
      endAt: { gt: params.startAt },
      event: occupancyEventWhere(params)
    },
    select: {
      hangarId: true,
      layoutId: true,
      standId: true,
      startAt: true,
      endAt: true,
      event: { select: { title: true } }
    }
  });
  const spans: SpaceHoldSpan[] = rows
    .filter((row: { hangarId?: string | null }) => row.hangarId)
    .map((row: { hangarId: string; layoutId?: string | null; standId?: string | null; startAt: Date; endAt: Date; event?: { title?: string | null } | null }) => ({
      hangarId: row.hangarId,
      layoutId: row.layoutId,
      standId: row.standId,
      title: row.event?.title || "Занятость",
      startAt: row.startAt,
      endAt: row.endAt
    }));
  const hit = firstHoldBlock(spans, params, params.startAt, params.endAt);
  return hit ? spaceHoldConflictMessage(hit.hold, hit.kind) : null;
}

export async function closureBlockMessage(
  db: any,
  params: HoldTarget & { sandboxId: string | null; startAt: Date; endAt: Date; ignoreEventId?: string | null }
): Promise<string | null> {
  return (await spaceHoldBlockMessage(db, params)) ?? (await occupancyClosureBlockMessage(db, params));
}

/** Занятость всего ангара ставится только на пустой ангар. */
export async function hangarOccupancyBlockMessage(
  db: any,
  params: { sandboxId: string | null; hangarId: string; startAt: Date; endAt: Date; ignoreEventId?: string | null }
): Promise<string | null> {
  const rows = await db.eventPlacement.findMany({
    where: {
      sandboxId: params.sandboxId,
      hangarId: params.hangarId,
      startAt: { lt: params.endAt },
      endAt: { gt: params.startAt },
      event: occupancyEventWhere(params)
    },
    select: { standId: true, event: { select: { title: true } } }
  });
  const hit = rows[0] as { standId?: string | null; event?: { title?: string | null } | null } | undefined;
  if (hit) return spaceHoldConflictMessage({ title: hit.event?.title }, hit.standId ? "stand" : "hangar");
  return occupancyBlocksNewHold(db, {
    sandboxId: params.sandboxId,
    hangarId: params.hangarId,
    startAt: params.startAt,
    endAt: params.endAt
  });
}

export async function applyOccupancyClosuresToBusy(
  db: any,
  params: {
    sandboxId: string | null;
    hangarIds: string[];
    startAt: Date;
    endAt: Date;
    stands: Array<{ hangarId: string; layoutId: string; standId: string }>;
    busyByStand: BusyMap;
    layoutLocksByHangar: LayoutLockMap;
  }
) {
  if (params.hangarIds.length === 0) return;
  const rows = await db.eventPlacement.findMany({
    where: {
      sandboxId: params.sandboxId,
      hangarId: { in: params.hangarIds },
      startAt: { lt: params.endAt },
      endAt: { gt: params.startAt },
      event: occupancyEventWhere({})
    },
    select: {
      hangarId: true,
      layoutId: true,
      standId: true,
      startAt: true,
      endAt: true,
      event: { select: { title: true } }
    }
  });
  applySpaceHoldsToBusy({
    holds: rows
      .filter((row: { hangarId?: string | null }) => row.hangarId)
      .map((row: { hangarId: string; layoutId?: string | null; standId?: string | null; startAt: Date; endAt: Date; event?: { title?: string | null } | null }) => ({
        hangarId: row.hangarId,
        layoutId: row.layoutId,
        standId: row.standId,
        title: row.event?.title || "Занятость",
        startAt: row.startAt,
        endAt: row.endAt
      })),
    stands: params.stands,
    busyByStand: params.busyByStand,
    layoutLocksByHangar: params.layoutLocksByHangar
  });
}

function occupantLabel(event: { title?: string | null; aircraft?: { tailNumber?: string | null } | null; virtualAircraft?: { label?: string | null } | null } | null): string {
  if (!event) return "событие";
  const tail = event.aircraft?.tailNumber ?? event.virtualAircraft?.label ?? "—";
  return `${event.title ?? "событие"} (${tail})`;
}

/** Новое занятие не ставится поверх уже стоящего события или другого занятия. */
export async function occupancyBlocksNewHold(
  db: any,
  params: {
    sandboxId: string | null;
    hangarId: string;
    layoutId?: string | null;
    standId?: string | null;
    startAt: Date;
    endAt: Date;
    ignoreHoldId?: string | null;
  }
): Promise<string | null> {
  const holds = await db.spaceHold.findMany({
    where: {
      sandboxId: params.sandboxId,
      hangarId: params.hangarId,
      ...(params.ignoreHoldId ? { id: { not: params.ignoreHoldId } } : {}),
      startAt: { lt: params.endAt },
      endAt: { gt: params.startAt }
    },
    select: {
      id: true,
      hangarId: true,
      layoutId: true,
      standId: true,
      title: true,
      startAt: true,
      endAt: true
    }
  });
  for (const hold of holds) {
    if (!params.standId) return spaceHoldConflictMessage(hold, "hangar");
    const kind = holdBlockKind(hold, {
      hangarId: params.hangarId,
      layoutId: params.layoutId ?? "",
      standId: params.standId
    });
    if (kind) return spaceHoldConflictMessage(hold, kind);
  }

  const activeEvent = { status: { notIn: INACTIVE_EVENT_STATUSES } };
  const time = { startAt: { lt: params.endAt }, endAt: { gt: params.startAt } };
  const reservation = await db.standReservation.findFirst({
    where: params.standId
      ? {
          sandboxId: params.sandboxId,
          ...time,
          event: activeEvent,
          OR: [
            { standId: params.standId },
            { layoutId: { not: params.layoutId ?? "" }, layout: { hangarId: params.hangarId } }
          ]
        }
      : {
          sandboxId: params.sandboxId,
          ...time,
          layout: { hangarId: params.hangarId },
          event: activeEvent
        },
    include: { event: { include: { aircraft: true } } }
  });
  if (reservation?.event) {
    return params.standId
      ? `Место уже занято: ${occupantLabel(reservation.event)}`
      : `В ангаре уже стоит событие: ${occupantLabel(reservation.event)}`;
  }

  const placement = await db.eventPlacement.findFirst({
    where: params.standId
      ? {
          sandboxId: params.sandboxId,
          standId: params.standId,
          actualStartAt: { lt: params.endAt },
          actualEndAt: { gt: params.startAt },
          event: activeEvent
        }
      : {
          sandboxId: params.sandboxId,
          hangarId: params.hangarId,
          standId: { not: null },
          actualStartAt: { lt: params.endAt },
          actualEndAt: { gt: params.startAt },
          event: activeEvent
        },
    include: { event: { include: { aircraft: true } } }
  });
  if (placement?.event) {
    return params.standId
      ? `Место уже занято: ${occupantLabel(placement.event)}`
      : `В ангаре уже стоит событие: ${occupantLabel(placement.event)}`;
  }
  return null;
}

export async function copySpaceHolds(
  tx: any,
  params: { sourceSandboxId: string | null; targetSandboxId: string; from?: Date; to?: Date }
) {
  const where: Record<string, unknown> = { sandboxId: params.sourceSandboxId };
  if (params.from) where.endAt = { gt: params.from };
  if (params.to) where.startAt = { lt: params.to };
  const rows = await tx.spaceHold.findMany({ where });
  if (rows.length === 0) return 0;
  await tx.spaceHold.createMany({
    data: rows.map((row: SpaceHoldSpan & { notes?: string | null }) => ({
      sandboxId: params.targetSandboxId,
      hangarId: row.hangarId,
      layoutId: row.layoutId ?? null,
      standId: row.standId ?? null,
      startAt: row.startAt,
      endAt: row.endAt,
      title: row.title,
      notes: row.notes ?? null
    }))
  });
  return rows.length;
}
