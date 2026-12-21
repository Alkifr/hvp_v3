import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { EventAuditAction, Prisma, type PrismaClient } from "@prisma/client";

import { noteIds } from "../../lib/liveBus.js";
import { assertFreshUpdatedAt } from "../../lib/staleWrite.js";
import { zDateTime, zUuid } from "../../lib/zod.js";
import { assertPermission, requirePermission } from "../../lib/rbac.js";
import { DONE_SCHEDULE_LOCK_MESSAGE, isDoneScheduleLocked } from "../../lib/eventStatus.js";
import { EventStatus } from "../../lib/eventStatusCatalog.js";
import { UserMsg } from "../../lib/userErrors.js";
import {
  canWriteInContext,
  changeReasonRequired,
  sandboxFilter,
  sandboxIdFor
} from "../../plugins/sandbox.js";
import { changeReasonAuditFields, resolveStoredChangeReason, scheduleMoveNeedsReason } from "../../lib/changeReason.js";
import { hangarLockKey, lockOccupancy, standLockKey } from "../../lib/occupancyLock.js";
import {
  gateAllowOverlapRequest,
  resolveAllowOverlap,
  standOccupancyWindow
} from "../../lib/placementOverlap.js";
import { closureBlockMessage } from "../../lib/spaceHold.js";
import { assertStandAllowsAircraft, standAllowsAircraftType } from "../../lib/standAdmission.js";
import { resolveStandLocation } from "../../lib/standLocation.js";
import { hangarAllowsStandPlacement } from "../../lib/hangarPlacement.js";

function assertCanWrite(req: any) {
  if (!canWriteInContext(req)) {
    const err: any = new Error("SANDBOX_READ_ONLY");
    err.statusCode = 403;
    throw err;
  }
}

async function assertHangarAllowsStandPlacement(
  prisma: { hangar: { findUnique: (args: any) => Promise<{ isPhysical: boolean } | null> } },
  hangarId: string,
  httpErrors: { badRequest: (message: string) => Error }
) {
  const hangar = await prisma.hangar.findUnique({
    where: { id: hangarId },
    select: { isPhysical: true }
  });
  if (!hangarAllowsStandPlacement(hangar)) {
    throw httpErrors.badRequest(UserMsg.VIRTUAL_HANGAR_NO_PLACEMENT);
  }
}

function assertCanWriteEvent(req: any) {
  if (req.sandbox) {
    assertCanWrite(req);
    return;
  }
  assertPermission(req, "events:write");
}

function readMoveChangeReason(
  prisma: PrismaClient,
  req: any,
  needed: boolean,
  body: { changeReasonIds?: string[]; changeReason?: string | null }
) {
  return resolveStoredChangeReason(
    () => prisma.changeReason.findMany({ select: { id: true, name: true, isActive: true, sortOrder: true } }),
    { required: changeReasonRequired(req) && needed, ids: body.changeReasonIds, comment: body.changeReason }
  );
}

function getActor(req: any) {
  const auth = req.auth as { email?: string } | undefined;
  if (auth?.email) return String(auth.email).slice(0, 80);
  const h = req.headers ?? {};
  return String(h["x-actor"] ?? h["x-user"] ?? "browser").slice(0, 80);
}

async function assertSpaceHoldFree(
  tx: any,
  params: {
    sandboxId: string | null;
    hangarId: string;
    layoutId: string;
    standId: string;
    startAt: Date;
    endAt: Date;
  }
) {
  const message = await closureBlockMessage(tx, params);
  if (message) throw Object.assign(new Error(message), { statusCode: 409 });
}

function eventAircraftTypeId(event: any): string | null {
  return event.aircraft?.typeId ?? event.virtualAircraft?.aircraftTypeId ?? null;
}

function allowedAircraftTypeIds(stand: any): string[] {
  return (stand.allowedAircraftTypes ?? []).map((link: any) => String(link.aircraftTypeId));
}

function standAccepts(stand: any, aircraftTypeId: string | null): boolean {
  return standAllowsAircraftType(allowedAircraftTypeIds(stand), aircraftTypeId);
}

async function assertSingleStageBump(tx: any, eventIds: string[]) {
  if (eventIds.length === 0) return;
  const counts = await tx.eventPlacement.groupBy({
    by: ["eventId"],
    where: { eventId: { in: eventIds } },
    _count: { _all: true }
  });
  if (counts.some((row: { _count: { _all: number } }) => row._count._all > 1)) {
    const err: any = new Error("Многоэтапное событие нельзя вытеснить с места");
    err.statusCode = 409;
    throw err;
  }
}

// Поиск конфликтов и смещение нескольких событий не укладываются в 5 с по умолчанию.
const DND_TRANSACTION_OPTIONS = { timeout: 30_000, maxWait: 10_000 };

export const reservationsRoutes: FastifyPluginAsync = async (app) => {
  const replaceSingleReservation = async (
    tx: any,
    params: {
      eventId: string;
      sandboxId: string | null;
      hangarId: string;
      layoutId: string;
      standId: string;
      startAt: Date;
      endAt: Date;
      budgetStartAt?: Date | null;
      budgetEndAt?: Date | null;
      actualStartAt?: Date | null;
      actualEndAt?: Date | null;
    }
  ) => {
    const placementCount = await tx.eventPlacement.count({ where: { eventId: params.eventId } });
    if (placementCount > 1) {
      throw new Error("Многоэтапное событие изменяется только через карточку события");
    }
    const location = resolveStandLocation({
      hangarId: params.hangarId,
      layoutId: params.layoutId,
      standId: params.standId
    });
    if (!location.occupiesStand || !location.layoutId || !location.standId) {
      throw new Error("Место занимает слот только вместе с ангаром и схемой");
    }
    await lockOccupancy(tx, [
      standLockKey(params.sandboxId, location.standId),
      hangarLockKey(params.sandboxId, params.hangarId)
    ]);
    await tx.standReservation.deleteMany({ where: { eventId: params.eventId } });
    await tx.eventPlacement.deleteMany({ where: { eventId: params.eventId } });
    const placement = await tx.eventPlacement.create({
      data: {
        eventId: params.eventId,
        sandboxId: params.sandboxId,
        startAt: params.startAt,
        endAt: params.endAt,
        budgetStartAt: params.budgetStartAt ?? null,
        budgetEndAt: params.budgetEndAt ?? null,
        actualStartAt: params.actualStartAt ?? null,
        actualEndAt: params.actualEndAt ?? null,
        hangarId: location.hangarId,
        layoutId: location.layoutId,
        standId: location.standId,
        sortOrder: 0
      }
    });
    const occupied = standOccupancyWindow(params);
    return await tx.standReservation.create({
      data: {
        eventId: params.eventId,
        placementId: placement.id,
        sandboxId: params.sandboxId,
        layoutId: location.layoutId,
        standId: location.standId,
        startAt: occupied.startAt,
        endAt: occupied.endAt
      }
    });
  };

  const findLayoutConflict = async (
    client: any,
    params: { sandboxId: string | null; eventId: string; hangarId: string; layoutId: string; startAt: Date; endAt: Date }
  ) => {
    return await client.standReservation.findFirst({
      where: {
        sandboxId: params.sandboxId,
        eventId: { not: params.eventId },
        layoutId: { not: params.layoutId },
        startAt: { lt: params.endAt },
        endAt: { gt: params.startAt },
        layout: { hangarId: params.hangarId },
        event: { status: { notIn: [EventStatus.CANCELLED, EventStatus.DELETED] } }
      },
      include: {
        layout: { select: { name: true } },
        event: { include: { aircraft: true } }
      },
      orderBy: [{ startAt: "asc" }]
    });
  };

  const layoutConflictMessage = (conflict: any) =>
    `В этот период в ангаре уже используется другая схема расстановки: ${conflict.layout?.name ?? "другая схема"} (${conflict.event.title}, ${
      conflict.event.aircraft?.tailNumber ?? (conflict.event as any).virtualAircraft?.label ?? "—"
    })`;

  // Резервы по варианту расстановки в диапазоне дат (для подсветки занятости)
  app.get("/", async (req) => {
    assertPermission(req, "events:read");
    const query = z
      .object({
        layoutId: zUuid,
        from: zDateTime.optional(),
        to: zDateTime.optional()
      })
      .parse(req.query ?? {});

    const from = query.from ?? new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const to = query.to ?? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    return await app.prisma.standReservation.findMany({
      where: {
        ...sandboxFilter(req),
        layoutId: query.layoutId,
        startAt: { lt: to },
        endAt: { gt: from },
        event: { status: { notIn: [EventStatus.CANCELLED, EventStatus.DELETED] } }
      },
      include: {
        stand: true,
        event: { include: { aircraft: true, eventType: true } }
      },
      orderBy: [{ startAt: "asc" }]
    });
  });

  // Создать/заменить резерв под событие (самое частое действие в UI)
  app.put("/by-event/:eventId", async (req) => {
    assertCanWriteEvent(req);
    const eventId = zUuid.parse((req.params as any).eventId);
    const body = z
      .object({
        layoutId: zUuid,
        standId: zUuid,
        startAt: zDateTime.optional(),
        endAt: zDateTime.optional(),
        allowOverlap: z.boolean().optional(),
        changeReason: z.string().trim().min(1).max(1000).optional(),
        changeReasonIds: z.array(z.string().uuid()).max(20).optional(),
        baseUpdatedAt: zDateTime
      })
      .parse(req.body);

    const event = await app.prisma.maintenanceEvent.findFirst({
      where: { id: eventId, ...sandboxFilter(req) },
      include: { aircraft: { select: { typeId: true } } }
    });
    if (!event) throw app.httpErrors.notFound(UserMsg.EVENT_NOT_FOUND);
    assertFreshUpdatedAt(event.updatedAt, body.baseUpdatedAt);
    if (isDoneScheduleLocked(event.status)) {
      throw app.httpErrors.badRequest(DONE_SCHEDULE_LOCK_MESSAGE);
    }

    const existingReservation = await app.prisma.standReservation.findFirst({
      where: { eventId, ...sandboxFilter(req) },
      orderBy: [{ startAt: "asc" }]
    });

    const startAt = body.startAt ?? event.startAt;
    const endAt = body.endAt ?? event.endAt;
    if (endAt <= startAt) {
      throw app.httpErrors.badRequest(UserMsg.END_AFTER_START);
    }
    const occupied = standOccupancyWindow({
      startAt,
      endAt,
      actualStartAt: (event as { actualStartAt?: Date | null }).actualStartAt ?? null,
      actualEndAt: (event as { actualEndAt?: Date | null }).actualEndAt ?? null
    });

    const overlap = resolveAllowOverlap({
      requested: gateAllowOverlapRequest(body.allowOverlap, requirePermission(req, "gantt:overlap")),
      stored: Boolean((event as { allowOverlap?: boolean }).allowOverlap),
      sameOccupancy: Boolean(
        existingReservation &&
          existingReservation.standId === body.standId &&
          existingReservation.layoutId === body.layoutId &&
          existingReservation.startAt.getTime() === occupied.startAt.getTime() &&
          existingReservation.endAt.getTime() === occupied.endAt.getTime()
      )
    });

    const layout = await app.prisma.hangarLayout.findUniqueOrThrow({
      where: { id: body.layoutId },
      select: { id: true, hangarId: true, name: true }
    });
    await assertHangarAllowsStandPlacement(app.prisma, layout.hangarId, app.httpErrors);
    const stand = await app.prisma.hangarStand.findFirst({
      where: { id: body.standId, layoutId: body.layoutId },
      select: { id: true }
    });
    if (!stand) throw app.httpErrors.badRequest(UserMsg.STAND_NOT_IN_LAYOUT);

    const storedReason = await readMoveChangeReason(
      app.prisma,
      req,
      scheduleMoveNeedsReason({
        fromStart: existingReservation?.startAt ?? startAt,
        fromEnd: existingReservation?.endAt ?? endAt,
        toStart: startAt,
        toEnd: endAt,
        fromHangarId: event.hangarId,
        toHangarId: layout.hangarId
      }),
      body
    );

    const sbId = sandboxIdFor(req);
    const reservation = await app.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      await lockOccupancy(tx, [standLockKey(sbId, body.standId), hangarLockKey(sbId, layout.hangarId)]);
      await assertStandAllowsAircraft(tx, body.standId, eventAircraftTypeId(event));
      await assertSpaceHoldFree(tx, {
        sandboxId: sbId,
        hangarId: layout.hangarId,
        layoutId: layout.id,
        standId: body.standId,
        startAt: occupied.startAt,
        endAt: occupied.endAt
      });
      if (!overlap.skipChecks) {
        const conflict = await tx.standReservation.findFirst({
          where: {
            sandboxId: sbId,
            standId: body.standId,
            eventId: { not: eventId },
            startAt: { lt: occupied.endAt },
            endAt: { gt: occupied.startAt },
            event: { status: { notIn: [EventStatus.CANCELLED, EventStatus.DELETED] } }
          },
          include: { event: { include: { aircraft: true } } }
        });
        if (conflict) {
          throw app.httpErrors.conflict(
            `Место уже занято: ${conflict.event.title} (${conflict.event.aircraft?.tailNumber ?? (conflict.event as any).virtualAircraft?.label ?? "—"})`
          );
        }
        const layoutConflict = await findLayoutConflict(tx, {
          sandboxId: sbId,
          eventId,
          hangarId: layout.hangarId,
          layoutId: layout.id,
          startAt: occupied.startAt,
          endAt: occupied.endAt
        });
        if (layoutConflict) {
          throw app.httpErrors.conflict(layoutConflictMessage(layoutConflict));
        }
      }
      const saved = await replaceSingleReservation(tx, {
        eventId,
        sandboxId: sbId,
        hangarId: layout.hangarId,
        layoutId: body.layoutId,
        standId: body.standId,
        startAt,
        endAt,
        budgetStartAt: (event as any).budgetStartAt ?? null,
        budgetEndAt: (event as any).budgetEndAt ?? null,
        actualStartAt: (event as any).actualStartAt ?? null,
        actualEndAt: (event as any).actualEndAt ?? null
      });
      await tx.maintenanceEvent.update({
        where: { id: eventId },
        data: { layoutId: layout.id, hangarId: layout.hangarId, allowOverlap: overlap.storedValue }
      });
      const reserveChanges: Record<string, unknown> = {
        reservation: {
          from: existingReservation
            ? {
                layoutId: existingReservation.layoutId,
                standId: existingReservation.standId,
                startAt: existingReservation.startAt.toISOString(),
                endAt: existingReservation.endAt.toISOString()
              }
            : null,
          to: {
            layoutId: saved.layoutId,
            standId: saved.standId,
            startAt: saved.startAt.toISOString(),
            endAt: saved.endAt.toISOString()
          }
        }
      };
      if ((event.hangarId ?? null) !== layout.hangarId) {
        reserveChanges.hangarId = { from: event.hangarId ?? null, to: layout.hangarId };
      }
      if (Boolean(event.allowOverlap) !== overlap.storedValue) {
        reserveChanges.allowOverlap = { from: Boolean(event.allowOverlap), to: overlap.storedValue };
      }
      await tx.maintenanceEventAudit.create({
        data: {
          eventId,
          sandboxId: sbId,
          action: EventAuditAction.RESERVE,
          actor: getActor(req),
          ...changeReasonAuditFields(storedReason),
          reason: storedReason.reason ?? (existingReservation ? null : "Первичное назначение места"),
          changes: reserveChanges as Prisma.InputJsonValue
        }
      });
      return saved;
    });

    noteIds(req, sbId, ["placements", "events"], [eventId]);
    return reservation;
  });

  // Drag&Drop перенос между стоянками с опциональным "выталкиванием" конфликтующих событий.
  // Доступно только ролям ADMIN/PLANNER + permission events:write.
  app.post("/dnd-move", async (req) => {
    assertCanWriteEvent(req);
    const roles = ((req as any).auth?.roles ?? []) as string[];
    if (!req.sandbox && !roles.includes("ADMIN") && !roles.includes("PLANNER")) {
      const err: any = new Error("FORBIDDEN");
      err.statusCode = 403;
      throw err;
    }

    const body = z
      .object({
        eventId: zUuid,
        layoutId: zUuid,
        standId: zUuid,
        bumpOnConflict: z.boolean().optional(),
        bumpedEventId: zUuid.optional(),
        changeReason: z.string().trim().min(1).max(1000).optional(),
        changeReasonIds: z.array(z.string().uuid()).max(20).optional(),
        baseUpdatedAt: zDateTime
      })
      .parse(req.body);

    const bump = Boolean(body.bumpOnConflict);
    const sbId = sandboxIdFor(req);

    const moved = await app.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const event = await tx.maintenanceEvent.findFirst({
        where: { id: body.eventId, sandboxId: sbId },
        include: { reservations: { orderBy: [{ startAt: "asc" }] }, aircraft: true }
      });
      if (!event) throw app.httpErrors.notFound(UserMsg.EVENT_NOT_FOUND);
      assertFreshUpdatedAt(event.updatedAt, body.baseUpdatedAt);
      if (isDoneScheduleLocked(event.status)) {
        throw app.httpErrors.badRequest(DONE_SCHEDULE_LOCK_MESSAGE);
      }

      const layout = await tx.hangarLayout.findUniqueOrThrow({
        where: { id: body.layoutId },
        select: { id: true, hangarId: true, name: true }
      });
      await assertHangarAllowsStandPlacement(tx, layout.hangarId, app.httpErrors);
      const stand = await tx.hangarStand.findFirst({
        where: { id: body.standId, layoutId: body.layoutId },
        select: { id: true }
      });
      if (!stand) throw app.httpErrors.badRequest(UserMsg.STAND_NOT_IN_LAYOUT);
      await lockOccupancy(tx, [standLockKey(sbId, body.standId), hangarLockKey(sbId, layout.hangarId)]);
      await assertStandAllowsAircraft(tx, body.standId, eventAircraftTypeId(event));

      const startAt = event.startAt;
      const endAt = event.endAt;
      const occupied = standOccupancyWindow({
        startAt,
        endAt,
        actualStartAt: (event as { actualStartAt?: Date | null }).actualStartAt ?? null,
        actualEndAt: (event as { actualEndAt?: Date | null }).actualEndAt ?? null
      });
      await assertSpaceHoldFree(tx, {
        sandboxId: sbId,
        hangarId: layout.hangarId,
        layoutId: layout.id,
        standId: body.standId,
        startAt: occupied.startAt,
        endAt: occupied.endAt
      });

      const layoutConflict = await findLayoutConflict(tx, {
        sandboxId: sbId,
        eventId: body.eventId,
        hangarId: layout.hangarId,
        layoutId: layout.id,
        startAt: occupied.startAt,
        endAt: occupied.endAt
      });
      if (layoutConflict) {
        throw app.httpErrors.conflict(layoutConflictMessage(layoutConflict));
      }

      const conflicts = body.bumpedEventId
        ? await tx.standReservation.findMany({
            where: {
              sandboxId: sbId,
              standId: body.standId,
              eventId: body.bumpedEventId,
              startAt: { lt: occupied.endAt },
              endAt: { gt: occupied.startAt },
              event: { status: { notIn: [EventStatus.CANCELLED, EventStatus.DELETED] } }
            },
            include: { event: { include: { aircraft: true } } }
          })
        : await tx.standReservation.findMany({
            where: {
              sandboxId: sbId,
              standId: body.standId,
              eventId: { not: body.eventId },
              startAt: { lt: occupied.endAt },
              endAt: { gt: occupied.startAt },
              event: { status: { notIn: [EventStatus.CANCELLED, EventStatus.DELETED] } }
            },
            include: { event: { include: { aircraft: true } } },
            orderBy: [{ startAt: "asc" }]
          });

      if (conflicts.length > 0 && !bump) {
        throw app.httpErrors.conflict(
          `Место уже занято: ${conflicts[0]!.event.title} (${conflicts[0]!.event.aircraft?.tailNumber ?? (conflicts[0]!.event as any).virtualAircraft?.label ?? "—"})`
        );
      }

      const storedReason = await readMoveChangeReason(
        app.prisma,
        req,
        scheduleMoveNeedsReason({
          fromStart: startAt,
          fromEnd: endAt,
          toStart: startAt,
          toEnd: endAt,
          fromHangarId: event.hangarId,
          toHangarId: layout.hangarId,
          clearsHangar: conflicts.length > 0 && bump
        }),
        body
      );

      const bumpedEventIds: string[] = [];

      if (conflicts.length > 0 && bump) {
        // bump всех конфликтующих событий (пересекаются по времени с целевым placement)
        const toBump = conflicts.map((c) => c.eventId);
        bumpedEventIds.push(...toBump);

        // 1) снять резервы у всех конфликтующих
        await assertSingleStageBump(tx, toBump);
        await tx.standReservation.deleteMany({ where: { eventId: { in: toBump } } });
        await tx.eventPlacement.deleteMany({ where: { eventId: { in: toBump } } });
        // 2) убрать ангар/вариант и перевести в PENDING_EXECUTOR_APPROVAL (без ангара/места)
        await tx.maintenanceEvent.updateMany({
          where: { id: { in: toBump } },
          data: { hangarId: null, layoutId: null, status: EventStatus.PENDING_EXECUTOR_APPROVAL }
        });
        await tx.maintenanceEventAudit.createMany({
          data: toBump.map((bumpedEventId) => ({
            eventId: bumpedEventId,
            sandboxId: sbId,
            action: EventAuditAction.UPDATE,
            actor: getActor(req),
            ...changeReasonAuditFields(storedReason),
            changes: {
              dnd: {
                bumpedByEventId: body.eventId,
                reservationTo: null,
                statusTo: EventStatus.PENDING_EXECUTOR_APPROVAL,
                hangarIdTo: null,
                layoutIdTo: null
              }
            }
          }))
        });
      }

      const existingReservation = event.reservations[0]
        ? {
            layoutId: event.reservations[0].layoutId,
            standId: event.reservations[0].standId,
            startAt: event.reservations[0].startAt,
            endAt: event.reservations[0].endAt
          }
        : null;

      const reservation = await replaceSingleReservation(tx, {
        eventId: body.eventId,
        sandboxId: sbId,
        hangarId: layout.hangarId,
        layoutId: body.layoutId,
        standId: body.standId,
        startAt,
        endAt,
        budgetStartAt: (event as any).budgetStartAt ?? null,
        budgetEndAt: (event as any).budgetEndAt ?? null,
        actualStartAt: (event as any).actualStartAt ?? null,
        actualEndAt: (event as any).actualEndAt ?? null
      });

      await tx.maintenanceEvent.update({
        where: { id: body.eventId },
        data: { layoutId: layout.id, hangarId: layout.hangarId }
      });

      await tx.maintenanceEventAudit.create({
        data: {
          eventId: body.eventId,
          sandboxId: sbId,
          action: EventAuditAction.RESERVE,
          actor: getActor(req),
          ...changeReasonAuditFields(storedReason),
          changes: {
            dnd: { bumpOnConflict: bump, bumpedEventIds },
            reservation: {
              from: existingReservation
                ? {
                    layoutId: existingReservation.layoutId,
                    standId: existingReservation.standId,
                    startAt: existingReservation.startAt.toISOString(),
                    endAt: existingReservation.endAt.toISOString()
                  }
                : null,
              to: {
                layoutId: reservation.layoutId,
                standId: reservation.standId,
                startAt: reservation.startAt.toISOString(),
                endAt: reservation.endAt.toISOString()
              }
            }
          }
        }
      });

      return { ok: true, reservation, bumpedEventIds };
    }, DND_TRANSACTION_OPTIONS);

    noteIds(req, sbId, ["placements", "events"], [body.eventId, ...moved.bumpedEventIds]);
    return moved;
  });

  // Drag&Drop размещение на стоянке с изменением времени (перемещение по оси времени / resize).
  // Доступно только ролям ADMIN/PLANNER + permission events:write.
  app.post("/dnd-place", async (req) => {
    assertCanWriteEvent(req);
    const roles = ((req as any).auth?.roles ?? []) as string[];
    if (!req.sandbox && !roles.includes("ADMIN") && !roles.includes("PLANNER")) {
      const err: any = new Error("FORBIDDEN");
      err.statusCode = 403;
      throw err;
    }

    const body = z
      .object({
        eventId: zUuid,
        layoutId: zUuid,
        standId: zUuid,
        startAt: zDateTime,
        endAt: zDateTime,
        bumpOnConflict: z.boolean().optional(),
        bumpedEventId: zUuid.optional(),
        changeReason: z.string().trim().min(1).max(1000).optional(),
        changeReasonIds: z.array(z.string().uuid()).max(20).optional(),
        baseUpdatedAt: zDateTime
      })
      .refine((v) => v.endAt > v.startAt, { message: UserMsg.END_AFTER_START })
      .parse(req.body);

    const bump = Boolean(body.bumpOnConflict);
    const sbId = sandboxIdFor(req);

    const moved = await app.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const event = await tx.maintenanceEvent.findFirst({
        where: { id: body.eventId, sandboxId: sbId },
        include: { reservations: { orderBy: [{ startAt: "asc" }] }, aircraft: true }
      });
      if (!event) throw app.httpErrors.notFound(UserMsg.EVENT_NOT_FOUND);
      assertFreshUpdatedAt(event.updatedAt, body.baseUpdatedAt);
      if (isDoneScheduleLocked(event.status)) {
        throw app.httpErrors.badRequest(DONE_SCHEDULE_LOCK_MESSAGE);
      }

      const layout = await tx.hangarLayout.findUniqueOrThrow({
        where: { id: body.layoutId },
        select: { id: true, hangarId: true, name: true }
      });
      await assertHangarAllowsStandPlacement(tx, layout.hangarId, app.httpErrors);
      const stand = await tx.hangarStand.findFirst({
        where: { id: body.standId, layoutId: body.layoutId },
        select: { id: true }
      });
      if (!stand) throw app.httpErrors.badRequest(UserMsg.STAND_NOT_IN_LAYOUT);
      await lockOccupancy(tx, [standLockKey(sbId, body.standId), hangarLockKey(sbId, layout.hangarId)]);
      await assertStandAllowsAircraft(tx, body.standId, eventAircraftTypeId(event));

      const occupied = standOccupancyWindow({
        startAt: body.startAt,
        endAt: body.endAt,
        actualStartAt: (event as { actualStartAt?: Date | null }).actualStartAt ?? null,
        actualEndAt: (event as { actualEndAt?: Date | null }).actualEndAt ?? null
      });
      await assertSpaceHoldFree(tx, {
        sandboxId: sbId,
        hangarId: layout.hangarId,
        layoutId: layout.id,
        standId: body.standId,
        startAt: occupied.startAt,
        endAt: occupied.endAt
      });

      const layoutConflict = await findLayoutConflict(tx, {
        sandboxId: sbId,
        eventId: body.eventId,
        hangarId: layout.hangarId,
        layoutId: layout.id,
        startAt: occupied.startAt,
        endAt: occupied.endAt
      });
      if (layoutConflict) {
        throw app.httpErrors.conflict(layoutConflictMessage(layoutConflict));
      }

      // конфликты на целевой стоянке для нового времени, включая факт позже плана
      const conflicts = body.bumpedEventId
        ? await tx.standReservation.findMany({
            where: {
              sandboxId: sbId,
              standId: body.standId,
              eventId: body.bumpedEventId,
              startAt: { lt: occupied.endAt },
              endAt: { gt: occupied.startAt },
              event: { status: { notIn: [EventStatus.CANCELLED, EventStatus.DELETED] } }
            },
            include: { event: { include: { aircraft: true } } }
          })
        : await tx.standReservation.findMany({
            where: {
              sandboxId: sbId,
              standId: body.standId,
              eventId: { not: body.eventId },
              startAt: { lt: occupied.endAt },
              endAt: { gt: occupied.startAt },
              event: { status: { notIn: [EventStatus.CANCELLED, EventStatus.DELETED] } }
            },
            include: { event: { include: { aircraft: true } } },
            orderBy: [{ startAt: "asc" }]
          });

      if (conflicts.length > 0 && !bump) {
        throw app.httpErrors.conflict(
          `Место уже занято: ${conflicts[0]!.event.title} (${conflicts[0]!.event.aircraft?.tailNumber ?? (conflicts[0]!.event as any).virtualAircraft?.label ?? "—"})`
        );
      }

      const storedReason = await readMoveChangeReason(
        app.prisma,
        req,
        scheduleMoveNeedsReason({
          fromStart: event.startAt,
          fromEnd: event.endAt,
          toStart: body.startAt,
          toEnd: body.endAt,
          fromHangarId: event.hangarId,
          toHangarId: layout.hangarId,
          clearsHangar: conflicts.length > 0 && bump
        }),
        body
      );

      const bumpedEventIds: string[] = [];
      if (conflicts.length > 0 && bump) {
        // bump всех конфликтующих событий (пересекаются по времени с целевым placement)
        const toBump = conflicts.map((c) => c.eventId);
        bumpedEventIds.push(...toBump);

        await assertSingleStageBump(tx, toBump);
        await tx.standReservation.deleteMany({ where: { eventId: { in: toBump } } });
        await tx.eventPlacement.deleteMany({ where: { eventId: { in: toBump } } });
        await tx.maintenanceEvent.updateMany({
          where: { id: { in: toBump } },
          data: { hangarId: null, layoutId: null, status: EventStatus.PENDING_EXECUTOR_APPROVAL }
        });
        await tx.maintenanceEventAudit.createMany({
          data: toBump.map((bumpedEventId) => ({
            eventId: bumpedEventId,
            sandboxId: sbId,
            action: EventAuditAction.UPDATE,
            actor: getActor(req),
            ...changeReasonAuditFields(storedReason),
            changes: {
              dnd: {
                bumpedByEventId: body.eventId,
                reservationTo: null,
                statusTo: EventStatus.PENDING_EXECUTOR_APPROVAL,
                hangarIdTo: null,
                layoutIdTo: null
              }
            }
          }))
        });
      }

      const prev = {
        startAt: event.startAt.toISOString(),
        endAt: event.endAt.toISOString(),
        hangarId: event.hangarId ?? null,
        layoutId: event.layoutId ?? null,
        reservation: event.reservations[0]
          ? {
              layoutId: event.reservations[0].layoutId,
              standId: event.reservations[0].standId,
              startAt: event.reservations[0].startAt.toISOString(),
              endAt: event.reservations[0].endAt.toISOString()
            }
          : null
      };

      // обновляем само событие (время + hangar/layout под цель)
      await tx.maintenanceEvent.update({
        where: { id: body.eventId },
        data: { startAt: body.startAt, endAt: body.endAt, layoutId: layout.id, hangarId: layout.hangarId }
      });

      const reservation = await replaceSingleReservation(tx, {
        eventId: body.eventId,
        sandboxId: sbId,
        hangarId: layout.hangarId,
        layoutId: body.layoutId,
        standId: body.standId,
        startAt: body.startAt,
        endAt: body.endAt,
        budgetStartAt: (event as any).budgetStartAt ?? null,
        budgetEndAt: (event as any).budgetEndAt ?? null,
        actualStartAt: (event as any).actualStartAt ?? null,
        actualEndAt: (event as any).actualEndAt ?? null
      });

      await tx.maintenanceEventAudit.create({
        data: {
          eventId: body.eventId,
          sandboxId: sbId,
          action: EventAuditAction.UPDATE,
          actor: getActor(req),
          ...changeReasonAuditFields(storedReason),
          changes: {
            dnd: { bumpOnConflict: bump, bumpedEventIds },
            from: prev,
            to: {
              startAt: body.startAt.toISOString(),
              endAt: body.endAt.toISOString(),
              hangarId: layout.hangarId,
              layoutId: layout.id,
              reservation: {
                layoutId: reservation.layoutId,
                standId: reservation.standId,
                startAt: reservation.startAt.toISOString(),
                endAt: reservation.endAt.toISOString()
              }
            }
          }
        }
      });

      return { ok: true, reservation, bumpedEventIds };
    }, DND_TRANSACTION_OPTIONS);

    noteIds(req, sbId, ["placements", "events"], [body.eventId, ...moved.bumpedEventIds]);
    return moved;
  });

  // Drag&Drop на строку ангара: система сама выбирает активную/подходящую схему и место.
  app.post("/dnd-place-hangar", async (req) => {
    assertCanWriteEvent(req);
    const roles = ((req as any).auth?.roles ?? []) as string[];
    if (!req.sandbox && !roles.includes("ADMIN") && !roles.includes("PLANNER")) {
      const err: any = new Error("FORBIDDEN");
      err.statusCode = 403;
      throw err;
    }

    const body = z
      .object({
        eventId: zUuid,
        hangarId: zUuid,
        startAt: zDateTime,
        endAt: zDateTime,
        changeReason: z.string().trim().min(1).max(1000).optional(),
        changeReasonIds: z.array(z.string().uuid()).max(20).optional(),
        baseUpdatedAt: zDateTime
      })
      .refine((v) => v.endAt > v.startAt, { message: UserMsg.END_AFTER_START })
      .parse(req.body);

    const sbId = sandboxIdFor(req);

    const moved = await app.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const event = await tx.maintenanceEvent.findFirst({
        where: { id: body.eventId, sandboxId: sbId },
        include: { reservations: { orderBy: [{ startAt: "asc" }] }, aircraft: true }
      });
      if (!event) throw app.httpErrors.notFound(UserMsg.EVENT_NOT_FOUND);
      assertFreshUpdatedAt(event.updatedAt, body.baseUpdatedAt);
      if (isDoneScheduleLocked(event.status)) {
        throw app.httpErrors.badRequest(DONE_SCHEDULE_LOCK_MESSAGE);
      }
      await lockOccupancy(tx, [hangarLockKey(sbId, body.hangarId)]);
      await assertHangarAllowsStandPlacement(tx, body.hangarId, app.httpErrors);

      const storedReason = await readMoveChangeReason(
        app.prisma,
        req,
        scheduleMoveNeedsReason({
          fromStart: event.startAt,
          fromEnd: event.endAt,
          toStart: body.startAt,
          toEnd: body.endAt,
          fromHangarId: event.hangarId,
          toHangarId: body.hangarId
        }),
        body
      );

      const occupied = standOccupancyWindow({
        startAt: body.startAt,
        endAt: body.endAt,
        actualStartAt: (event as { actualStartAt?: Date | null }).actualStartAt ?? null,
        actualEndAt: (event as { actualEndAt?: Date | null }).actualEndAt ?? null
      });
      const [layouts, overlapping] = await Promise.all([
        tx.hangarLayout.findMany({
          where: { hangarId: body.hangarId, isActive: true },
          include: {
            hangar: true,
            stands: {
              where: { isActive: true },
              include: { allowedAircraftTypes: { select: { aircraftTypeId: true } } },
              orderBy: [{ code: "asc" }]
            }
          },
          orderBy: [{ code: "asc" }, { name: "asc" }]
        }),
        tx.standReservation.findMany({
          where: {
            sandboxId: sbId,
            eventId: { not: body.eventId },
            layout: { hangarId: body.hangarId },
            startAt: { lt: occupied.endAt },
            endAt: { gt: occupied.startAt },
            event: { status: { notIn: [EventStatus.CANCELLED, EventStatus.DELETED] } }
          },
          include: { layout: { select: { id: true, name: true } }, event: { include: { aircraft: true } } },
          orderBy: [{ startAt: "asc" }]
        })
      ]);

      if (layouts.length === 0) throw app.httpErrors.conflict("В ангаре нет активных схем расстановки");

      const activeLayoutIds = Array.from(new Set(overlapping.map((r: any) => r.layoutId)));
      const allowedLayoutIds = new Set(activeLayoutIds.length > 0 ? activeLayoutIds : layouts.map((layout: any) => layout.id));
      const aircraftTypeId = eventAircraftTypeId(event);
      const currentReservation = event.reservations[0] ?? null;
      const currentStand = currentReservation
        ? layouts.flatMap((layout: any) => layout.stands ?? []).find((stand: any) => stand.id === currentReservation.standId)
        : null;
      const currentStandCode = currentStand?.code ?? null;

      const candidates = layouts
        .filter((layout: any) => allowedLayoutIds.has(layout.id))
        .flatMap((layout: any) =>
          (layout.stands ?? []).flatMap((stand: any) => {
            if (!standAccepts(stand, aircraftTypeId)) return [];
            const standBusy = overlapping.some((reservation: any) => reservation.standId === stand.id);
            if (standBusy) return [];
            const sameStandCode = Boolean(currentStandCode && stand.code === currentStandCode);
            const activeLayout = activeLayoutIds.includes(layout.id);
            const score = (activeLayout ? 1000 : 0) + (sameStandCode ? 100 : 0) + (allowedAircraftTypeIds(stand).length > 0 ? 10 : 0);
            return [{ layout, stand, score }];
          })
        )
        .sort((a: any, b: any) => b.score - a.score || a.layout.name.localeCompare(b.layout.name, "ru") || a.stand.code.localeCompare(b.stand.code, "ru"));

      const candidate = candidates[0];
      if (!candidate) {
        const activeNames = activeLayoutIds.length
          ? overlapping.map((reservation: any) => reservation.layout?.name).filter(Boolean).join(", ")
          : "";
        throw app.httpErrors.conflict(
          activeNames
            ? `Нет свободного подходящего места в активной схеме периода: ${activeNames}`
            : "Нет свободного подходящего места в активных схемах ангара"
        );
      }

      const prev = {
        startAt: event.startAt.toISOString(),
        endAt: event.endAt.toISOString(),
        hangarId: event.hangarId ?? null,
        layoutId: event.layoutId ?? null,
        reservation: event.reservations[0]
          ? {
              layoutId: event.reservations[0].layoutId,
              standId: event.reservations[0].standId,
              startAt: event.reservations[0].startAt.toISOString(),
              endAt: event.reservations[0].endAt.toISOString()
            }
          : null
      };

      await tx.maintenanceEvent.update({
        where: { id: body.eventId },
        data: { startAt: body.startAt, endAt: body.endAt, layoutId: candidate.layout.id, hangarId: body.hangarId }
      });

      const reservation = await replaceSingleReservation(tx, {
        eventId: body.eventId,
        sandboxId: sbId,
        hangarId: body.hangarId,
        layoutId: candidate.layout.id,
        standId: candidate.stand.id,
        startAt: body.startAt,
        endAt: body.endAt,
        budgetStartAt: (event as any).budgetStartAt ?? null,
        budgetEndAt: (event as any).budgetEndAt ?? null,
        actualStartAt: (event as any).actualStartAt ?? null,
        actualEndAt: (event as any).actualEndAt ?? null
      });

      await tx.maintenanceEventAudit.create({
        data: {
          eventId: body.eventId,
          sandboxId: sbId,
          action: EventAuditAction.UPDATE,
          actor: getActor(req),
          ...changeReasonAuditFields(storedReason),
          changes: {
            dnd: { mode: "hangar-auto-placement" },
            from: prev,
            to: {
              startAt: body.startAt.toISOString(),
              endAt: body.endAt.toISOString(),
              hangarId: body.hangarId,
              layoutId: candidate.layout.id,
              standId: candidate.stand.id,
              reservation: {
                layoutId: reservation.layoutId,
                standId: reservation.standId,
                startAt: reservation.startAt.toISOString(),
                endAt: reservation.endAt.toISOString()
              }
            }
          }
        }
      });

      return {
        ok: true,
        reservation,
        bumpedEventIds: [],
        placement: {
          hangarId: body.hangarId,
          layoutId: candidate.layout.id,
          layoutName: candidate.layout.name,
          standId: candidate.stand.id,
          standCode: candidate.stand.code
        }
      };
    }, DND_TRANSACTION_OPTIONS);

    noteIds(req, sbId, ["placements", "events"], [body.eventId]);
    return moved;
  });

  // Массовый DnD: те же правила, что /dnd-place-hangar, для списка событий.
  app.post("/dnd-place-hangar/batch", async (req) => {
    assertCanWriteEvent(req);
    const roles = ((req as any).auth?.roles ?? []) as string[];
    if (!req.sandbox && !roles.includes("ADMIN") && !roles.includes("PLANNER")) {
      const err: any = new Error("FORBIDDEN");
      err.statusCode = 403;
      throw err;
    }

    const body = z
      .object({
        eventIds: z.array(zUuid).min(1).max(200),
        hangarId: zUuid,
        startAt: zDateTime,
        endAt: zDateTime,
        /** Смещение длительности сохраняется per-event; startAt/endAt — якорь лидера. */
        changeReason: z.string().trim().min(1).max(1000).optional(),
        changeReasonIds: z.array(z.string().uuid()).max(20).optional(),
        versions: z.array(z.object({ eventId: zUuid, baseUpdatedAt: zDateTime })).min(1).max(200)
      })
      .refine((v) => v.endAt > v.startAt, { message: UserMsg.END_AFTER_START })
      .parse(req.body);

    const sbId = sandboxIdFor(req);
    const uniqueIds = Array.from(new Set(body.eventIds));
    const versionByEvent = new Map(body.versions.map((row) => [row.eventId, row.baseUpdatedAt]));
    const leaderDurationMs = body.endAt.valueOf() - body.startAt.valueOf();

    const result = await app.prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        const events = await tx.maintenanceEvent.findMany({
          where: { id: { in: uniqueIds }, sandboxId: sbId },
          include: { reservations: { orderBy: [{ startAt: "asc" }] }, aircraft: true }
        });
        if (events.length === 0) throw app.httpErrors.notFound(UserMsg.EVENTS_NOT_FOUND);

        const byId = new Map(events.map((e) => [e.id, e]));
        const ordered = uniqueIds.map((id) => byId.get(id)).filter(Boolean) as typeof events;
        for (const event of ordered) {
          const version = versionByEvent.get(event.id);
          if (!version) {
            const err: any = new Error("STALE_WRITE");
            err.statusCode = 409;
            throw err;
          }
          assertFreshUpdatedAt(event.updatedAt, version);
        }
        const leader = ordered[0]!;
        const leaderOrigStart = leader.startAt.valueOf();
        const needsMoveReason = ordered.some((event) => {
          const delta = event.startAt.valueOf() - leaderOrigStart;
          const startAt = new Date(body.startAt.valueOf() + delta);
          const duration = event.endAt.valueOf() - event.startAt.valueOf();
          const endAt = new Date(startAt.valueOf() + (duration > 0 ? duration : leaderDurationMs));
          return scheduleMoveNeedsReason({
            fromStart: event.startAt,
            fromEnd: event.endAt,
            toStart: startAt,
            toEnd: endAt,
            fromHangarId: event.hangarId,
            toHangarId: body.hangarId
          });
        });
        const storedReason = await readMoveChangeReason(app.prisma, req, needsMoveReason, body);
        await lockOccupancy(tx, [hangarLockKey(sbId, body.hangarId)]);
        await assertHangarAllowsStandPlacement(tx, body.hangarId, app.httpErrors);

        const placements: Array<{
          eventId: string;
          hangarId: string;
          layoutId: string;
          layoutName: string;
          standId: string;
          standCode: string;
          startAt: string;
          endAt: string;
        }> = [];
        const errors: Array<{ eventId: string; message: string }> = [];
        const overlaps = (aStart: Date | string, aEnd: Date | string, bStart: Date | string, bEnd: Date | string) =>
          new Date(aStart).valueOf() < new Date(bEnd).valueOf() && new Date(aEnd).valueOf() > new Date(bStart).valueOf();

        for (const event of ordered) {
          const delta = event.startAt.valueOf() - leaderOrigStart;
          const startAt = new Date(body.startAt.valueOf() + delta);
          const duration = event.endAt.valueOf() - event.startAt.valueOf();
          const endAt = new Date(startAt.valueOf() + (duration > 0 ? duration : leaderDurationMs));
          const occupied = standOccupancyWindow({
            startAt,
            endAt,
            actualStartAt: (event as { actualStartAt?: Date | null }).actualStartAt ?? null,
            actualEndAt: (event as { actualEndAt?: Date | null }).actualEndAt ?? null
          });
          const eventLabel =
            `${event.title ?? "событие"} (${(event as any).aircraft?.tailNumber ?? (event as any).virtualAircraft?.label ?? event.id})`;

          if (isDoneScheduleLocked(event.status)) {
            errors.push({ eventId: event.id, message: DONE_SCHEDULE_LOCK_MESSAGE });
            continue;
          }

          try {
            const [layouts, overlapping] = await Promise.all([
              tx.hangarLayout.findMany({
                where: { hangarId: body.hangarId, isActive: true },
                include: {
                  hangar: true,
                  stands: {
                    where: { isActive: true },
                    include: { allowedAircraftTypes: { select: { aircraftTypeId: true } } },
                    orderBy: [{ code: "asc" }]
                  }
                },
                orderBy: [{ code: "asc" }, { name: "asc" }]
              }),
              tx.standReservation.findMany({
                where: {
                  sandboxId: sbId,
                  eventId: { notIn: uniqueIds },
                  layout: { hangarId: body.hangarId },
                  startAt: { lt: occupied.endAt },
                  endAt: { gt: occupied.startAt },
                  event: { status: { notIn: [EventStatus.CANCELLED, EventStatus.DELETED] } }
                },
                include: { layout: { select: { id: true, name: true } }, event: { include: { aircraft: true } } },
                orderBy: [{ startAt: "asc" }]
              })
            ]);

            if (layouts.length === 0) throw new Error("В ангаре нет активных схем расстановки");

            // Уже размещённые в этом batch события не видны в overlapping (исключены notIn uniqueIds) —
            // учитываем их отдельно: занятость мест и блокировку схемы по пересечению времени.
            const batchOverlapping = placements.filter((p) => overlaps(p.startAt, p.endAt, occupied.startAt, occupied.endAt));
            const activeLayoutIds = Array.from(
              new Set([
                ...overlapping.map((r: any) => r.layoutId as string),
                ...batchOverlapping.map((p) => p.layoutId)
              ])
            );
            const allowedLayoutIds = new Set(activeLayoutIds.length > 0 ? activeLayoutIds : layouts.map((layout: any) => layout.id));
            const aircraftTypeId = eventAircraftTypeId(event);
            const currentReservation = event.reservations[0] ?? null;
            const currentStand = currentReservation
              ? layouts.flatMap((layout: any) => layout.stands ?? []).find((stand: any) => stand.id === currentReservation.standId)
              : null;
            const currentStandCode = currentStand?.code ?? null;

            const candidates = layouts
              .filter((layout: any) => allowedLayoutIds.has(layout.id))
              .flatMap((layout: any) =>
                (layout.stands ?? []).flatMap((stand: any) => {
                  if (!standAccepts(stand, aircraftTypeId)) return [];
                  const standBusyExternal = overlapping.some((reservation: any) => reservation.standId === stand.id);
                  if (standBusyExternal) return [];
                  const standBusyInBatch = batchOverlapping.some((p) => p.standId === stand.id);
                  if (standBusyInBatch) return [];
                  const sameStandCode = Boolean(currentStandCode && stand.code === currentStandCode);
                  const activeLayout = activeLayoutIds.includes(layout.id);
                  const score =
                    (activeLayout ? 1000 : 0) + (sameStandCode ? 100 : 0) + (allowedAircraftTypeIds(stand).length > 0 ? 10 : 0);
                  return [{ layout, stand, score }];
                })
              )
              .sort(
                (a: any, b: any) =>
                  b.score - a.score || a.layout.name.localeCompare(b.layout.name, "ru") || a.stand.code.localeCompare(b.stand.code, "ru")
              );

            const candidate = candidates[0];
            if (!candidate) {
              const activeNames = activeLayoutIds.length
                ? layouts.filter((l: any) => activeLayoutIds.includes(l.id)).map((l: any) => l.name).filter(Boolean).join(", ")
                : "";
              throw new Error(
                activeNames
                  ? `${eventLabel}: нет свободного подходящего места в активной схеме периода (${activeNames})`
                  : `${eventLabel}: нет свободного подходящего места в активных схемах ангара`
              );
            }

            const prev = {
              startAt: event.startAt.toISOString(),
              endAt: event.endAt.toISOString(),
              hangarId: event.hangarId ?? null,
              layoutId: event.layoutId ?? null
            };

            await tx.maintenanceEvent.update({
              where: { id: event.id },
              data: { startAt, endAt, layoutId: candidate.layout.id, hangarId: body.hangarId }
            });

            const reservation = await replaceSingleReservation(tx, {
              eventId: event.id,
              sandboxId: sbId,
              hangarId: body.hangarId,
              layoutId: candidate.layout.id,
              standId: candidate.stand.id,
              startAt,
              endAt,
              budgetStartAt: (event as any).budgetStartAt ?? null,
              budgetEndAt: (event as any).budgetEndAt ?? null,
              actualStartAt: (event as any).actualStartAt ?? null,
              actualEndAt: (event as any).actualEndAt ?? null
            });

            await tx.maintenanceEventAudit.create({
              data: {
                eventId: event.id,
                sandboxId: sbId,
                action: EventAuditAction.UPDATE,
                actor: getActor(req),
                ...changeReasonAuditFields(storedReason),
                changes: {
                  dnd: { mode: "hangar-auto-placement-batch", batchSize: ordered.length },
                  from: prev,
                  to: {
                    startAt: startAt.toISOString(),
                    endAt: endAt.toISOString(),
                    hangarId: body.hangarId,
                    layoutId: candidate.layout.id,
                    standId: candidate.stand.id,
                    reservation: {
                      layoutId: reservation.layoutId,
                      standId: reservation.standId,
                      startAt: reservation.startAt.toISOString(),
                      endAt: reservation.endAt.toISOString()
                    }
                  }
                }
              }
            });

            placements.push({
              eventId: event.id,
              hangarId: body.hangarId,
              layoutId: candidate.layout.id,
              layoutName: candidate.layout.name,
              standId: candidate.stand.id,
              standCode: candidate.stand.code,
              startAt: occupied.startAt.toISOString(),
              endAt: occupied.endAt.toISOString()
            });
          } catch (err: any) {
            const msg = String(err?.message ?? err);
            errors.push({
              eventId: event.id,
              message: msg.includes(eventLabel) ? msg : `${eventLabel}: ${msg}`
            });
          }
        }

        if (placements.length === 0) {
          throw app.httpErrors.conflict(errors.map((e) => e.message).join("; ") || "Не удалось перенести события");
        }

        return {
          ok: true,
          moved: placements.length,
          placements,
          errors
        };
      },
      { timeout: 120_000, maxWait: 15_000 }
    );

    noteIds(
      req,
      sbId,
      ["placements", "events"],
      result.placements.map((row) => row.eventId)
    );
    return result;
  });

  app.delete("/by-event/:eventId", async (req) => {
    assertCanWriteEvent(req);
    const eventId = zUuid.parse((req.params as any).eventId);
    const event = await app.prisma.maintenanceEvent.findFirst({
      where: { id: eventId, ...sandboxFilter(req) },
      select: { id: true, status: true }
    });
    if (!event) throw app.httpErrors.notFound(UserMsg.EVENT_NOT_FOUND);
    if (isDoneScheduleLocked(event.status)) {
      throw app.httpErrors.badRequest(DONE_SCHEDULE_LOCK_MESSAGE);
    }
    const placementCount = await app.prisma.eventPlacement.count({ where: { eventId, ...sandboxFilter(req) } });
    if (placementCount > 1) {
      throw app.httpErrors.badRequest("Многоэтапное событие изменяется только через карточку события");
    }
    const existing = await app.prisma.standReservation.findFirst({ where: { eventId, ...sandboxFilter(req) }, orderBy: [{ startAt: "asc" }] });
    if (!existing) {
      // идемпотентность: если резерва нет — считаем, что "уже снято"
      return { ok: true, deleted: 0 };
    }

    const del = await app.prisma.standReservation.deleteMany({ where: { eventId } });
    await app.prisma.eventPlacement.updateMany({ where: { eventId }, data: { standId: null } });

    await app.prisma.maintenanceEventAudit.create({
      data: {
        eventId,
        sandboxId: sandboxIdFor(req),
        action: EventAuditAction.UNRESERVE,
        actor: getActor(req),
        reason: "Место снято",
        changes: {
          reservation: {
            from: {
              layoutId: existing.layoutId,
              standId: existing.standId,
              startAt: existing.startAt.toISOString(),
              endAt: existing.endAt.toISOString()
            },
            to: null
          }
        }
      }
    });
    noteIds(req, sandboxIdFor(req), ["placements", "events"], [eventId]);
    return { ok: true, deleted: del.count };
  });
};

