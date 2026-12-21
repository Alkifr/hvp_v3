import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { Prisma } from "@prisma/client";

import { noteBulk } from "../../lib/liveBus.js";
import { occupancyBlocksNewHold } from "../../lib/spaceHold.js";
import { zDateTime, zUuid } from "../../lib/zod.js";
import { assertPermission } from "../../lib/rbac.js";
import { hangarLockKey, lockOccupancy, standLockKey } from "../../lib/occupancyLock.js";
import { canWriteInContext, sandboxFilter, sandboxIdFor } from "../../plugins/sandbox.js";
import { hangarAllowsStandPlacement } from "../../lib/hangarPlacement.js";
import { UserMsg } from "../../lib/userErrors.js";

function assertCanRead(req: any) {
  assertPermission(req, "events:read");
}

function assertCanWrite(req: any) {
  if (req.sandbox) {
    if (!canWriteInContext(req)) {
      const err: any = new Error("SANDBOX_READ_ONLY");
      err.statusCode = 403;
      throw err;
    }
    return;
  }
  assertPermission(req, "events:write");
}

const holdInclude = {
  hangar: { select: { id: true, name: true, code: true } },
  layout: { select: { id: true, name: true, code: true } },
  stand: { select: { id: true, code: true, name: true } }
} satisfies Prisma.SpaceHoldInclude;

function presentHold(row: {
  id: string;
  sandboxId: string | null;
  hangarId: string;
  layoutId: string | null;
  standId: string | null;
  startAt: Date;
  endAt: Date;
  title: string;
  notes: string | null;
  hangar?: { name: string; code: string } | null;
  layout?: { name: string; code: string } | null;
  stand?: { code: string; name: string } | null;
}) {
  return {
    id: row.id,
    sandboxId: row.sandboxId,
    hangarId: row.hangarId,
    hangarName: row.hangar?.name ?? "",
    hangarCode: row.hangar?.code ?? "",
    layoutId: row.layoutId,
    layoutName: row.layout?.name ?? null,
    layoutCode: row.layout?.code ?? null,
    standId: row.standId,
    standCode: row.stand?.code ?? null,
    standName: row.stand?.name ?? null,
    scope: row.standId ? ("stand" as const) : ("hangar" as const),
    startAt: row.startAt.toISOString(),
    endAt: row.endAt.toISOString(),
    title: row.title,
    notes: row.notes
  };
}

export const spaceHoldRoutes: FastifyPluginAsync = async (app) => {
  app.get("/", async (req) => {
    assertCanRead(req);
    const query = z
      .object({
        from: zDateTime,
        to: zDateTime
      })
      .refine((value) => value.to > value.from, { message: "Окончание периода должно быть позже начала" })
      .parse(req.query ?? {});

    const rows = await app.prisma.spaceHold.findMany({
      where: {
        ...sandboxFilter(req),
        startAt: { lt: query.to },
        endAt: { gt: query.from }
      },
      include: holdInclude,
      orderBy: [{ startAt: "asc" }, { title: "asc" }]
    });
    return { ok: true as const, holds: rows.map(presentHold) };
  });

  app.post("/", async (req) => {
    assertCanWrite(req);
    const body = z
      .object({
        hangarId: zUuid,
        standId: zUuid.nullable().optional(),
        startAt: zDateTime,
        endAt: zDateTime,
        title: z.string().trim().min(1).max(200),
        notes: z.string().trim().max(2000).nullable().optional()
      })
      .refine((value) => value.endAt > value.startAt, { message: "Окончание должно быть позже начала" })
      .parse(req.body);

    const hangar = await app.prisma.hangar.findUnique({ where: { id: body.hangarId }, select: { id: true, isActive: true, isPhysical: true, name: true } });
    if (!hangar || !hangar.isActive) throw app.httpErrors.badRequest("Ангар не найден или неактивен");
    if (!hangarAllowsStandPlacement(hangar)) throw app.httpErrors.badRequest(UserMsg.VIRTUAL_HANGAR_NO_PLACEMENT);

    let layoutId: string | null = null;
    let standId: string | null = null;
    if (body.standId) {
      const stand = await app.prisma.hangarStand.findUnique({
        where: { id: body.standId },
        select: { id: true, isActive: true, layoutId: true, layout: { select: { hangarId: true, isActive: true } } }
      });
      if (!stand || !stand.isActive || !stand.layout.isActive) throw app.httpErrors.badRequest("Место не найдено или неактивно");
      if (stand.layout.hangarId !== hangar.id) throw app.httpErrors.badRequest("Место не принадлежит выбранному ангару");
      layoutId = stand.layoutId;
      standId = stand.id;
    }

    const sbId = sandboxIdFor(req);
    const created = await app.prisma.$transaction(async (tx) => {
      await lockOccupancy(tx, [hangarLockKey(sbId, hangar.id), standId ? standLockKey(sbId, standId) : ""]);
      const blocked = await occupancyBlocksNewHold(tx, {
        sandboxId: sbId,
        hangarId: hangar.id,
        layoutId,
        standId,
        startAt: body.startAt,
        endAt: body.endAt
      });
      if (blocked) throw app.httpErrors.conflict(blocked);
      return tx.spaceHold.create({
        data: {
          sandboxId: sbId,
          hangarId: hangar.id,
          layoutId,
          standId,
          startAt: body.startAt,
          endAt: body.endAt,
          title: body.title,
          notes: body.notes?.trim() ? body.notes.trim() : null
        },
        include: holdInclude
      });
    });
    noteBulk(req, sbId, ["placements"]);
    return presentHold(created);
  });

  app.patch("/:id", async (req) => {
    assertCanWrite(req);
    const id = zUuid.parse((req.params as { id: string }).id);
    const body = z
      .object({
        hangarId: zUuid.optional(),
        standId: zUuid.nullable().optional(),
        startAt: zDateTime.optional(),
        endAt: zDateTime.optional(),
        title: z.string().trim().min(1).max(200).optional(),
        notes: z.string().trim().max(2000).nullable().optional()
      })
      .parse(req.body);

    const existing = await app.prisma.spaceHold.findFirst({
      where: { id, ...sandboxFilter(req) }
    });
    if (!existing) throw app.httpErrors.notFound("Занятие не найдено");

    const hangarId = body.hangarId ?? existing.hangarId;
    const hangar = await app.prisma.hangar.findUnique({ where: { id: hangarId }, select: { id: true, isActive: true, isPhysical: true } });
    if (!hangar || !hangar.isActive) throw app.httpErrors.badRequest("Ангар не найден или неактивен");
    if (!hangarAllowsStandPlacement(hangar)) throw app.httpErrors.badRequest(UserMsg.VIRTUAL_HANGAR_NO_PLACEMENT);

    const standRequested = body.standId !== undefined;
    const nextStandId = standRequested ? body.standId : existing.standId;
    let layoutId: string | null = nextStandId ? existing.layoutId : null;
    if (nextStandId) {
      const stand = await app.prisma.hangarStand.findUnique({
        where: { id: nextStandId },
        select: { id: true, isActive: true, layoutId: true, layout: { select: { hangarId: true, isActive: true } } }
      });
      if (!stand || !stand.isActive || !stand.layout.isActive) throw app.httpErrors.badRequest("Место не найдено или неактивно");
      if (stand.layout.hangarId !== hangar.id) throw app.httpErrors.badRequest("Место не принадлежит выбранному ангару");
      layoutId = stand.layoutId;
    }

    const startAt = body.startAt ?? existing.startAt;
    const endAt = body.endAt ?? existing.endAt;
    if (endAt <= startAt) throw app.httpErrors.badRequest("Окончание должно быть позже начала");

    const sbId = sandboxIdFor(req);
    const updated = await app.prisma.$transaction(async (tx) => {
      await lockOccupancy(tx, [hangarLockKey(sbId, hangar.id), nextStandId ? standLockKey(sbId, nextStandId) : ""]);
      const blocked = await occupancyBlocksNewHold(tx, {
        sandboxId: sbId,
        hangarId: hangar.id,
        layoutId,
        standId: nextStandId,
        startAt,
        endAt,
        ignoreHoldId: existing.id
      });
      if (blocked) throw app.httpErrors.conflict(blocked);
      return tx.spaceHold.update({
        where: { id: existing.id },
        data: {
          hangarId: hangar.id,
          layoutId,
          standId: nextStandId,
          startAt,
          endAt,
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.notes !== undefined ? { notes: body.notes?.trim() ? body.notes.trim() : null } : {})
        },
        include: holdInclude
      });
    });
    noteBulk(req, sbId, ["placements"]);
    return presentHold(updated);
  });

  app.delete("/:id", async (req) => {
    assertCanWrite(req);
    const id = zUuid.parse((req.params as { id: string }).id);
    const existing = await app.prisma.spaceHold.findFirst({ where: { id, ...sandboxFilter(req) }, select: { id: true } });
    if (!existing) throw app.httpErrors.notFound("Занятие не найдено");
    await app.prisma.spaceHold.delete({ where: { id: existing.id } });
    noteBulk(req, sandboxIdFor(req), ["placements"]);
    return { ok: true as const };
  });
};
