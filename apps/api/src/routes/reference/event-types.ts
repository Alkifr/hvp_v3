import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import { zUuid } from "../../lib/zod.js";
import { assertModelPermission } from "../../lib/rbac.js";
import { EventStatus } from "../../lib/eventStatusCatalog.js";

const eventTypeKind = z.enum(["EVENT", "OCCUPANCY"]);
const INACTIVE_EVENT_STATUSES = [EventStatus.CANCELLED, EventStatus.DELETED];

export const eventTypesRoutes: FastifyPluginAsync = async (app) => {
  app.get("/", async (req) => {
    assertModelPermission(req as any, "EventType", "view");
    return await app.prisma.eventType.findMany({
      orderBy: [{ isActive: "desc" }, { name: "asc" }]
    });
  });

  app.post("/", async (req) => {
    assertModelPermission(req as any, "EventType", "add");
    const body = z
      .object({
        code: z.string().trim().min(1).max(32),
        name: z.string().trim().min(1).max(200),
        color: z.string().trim().min(4).max(16).optional(),
        kind: eventTypeKind.optional(),
        isActive: z.boolean().optional()
      })
      .parse(req.body);

    return await app.prisma.eventType.create({ data: body });
  });

  app.patch("/:id", async (req) => {
    assertModelPermission(req as any, "EventType", "change");
    const id = zUuid.parse((req.params as any).id);
    const body = z
      .object({
        code: z.string().trim().min(1).max(32).optional(),
        name: z.string().trim().min(1).max(200).optional(),
        color: z.string().trim().min(4).max(16).nullable().optional(),
        kind: eventTypeKind.optional(),
        isActive: z.boolean().optional()
      })
      .parse(req.body);

    return await app.prisma.eventType.update({ where: { id }, data: body });
  });

  app.delete("/:id", async (req) => {
    assertModelPermission(req as any, "EventType", "delete");
    const id = zUuid.parse((req.params as any).id);
    const existing = await app.prisma.eventType.findUnique({
      where: { id },
      select: { id: true, name: true, kind: true }
    });
    if (!existing) throw app.httpErrors.notFound("Тип события не найден");

    if (existing.kind === "OCCUPANCY") {
      const liveCount = await app.prisma.maintenanceEvent.count({
        where: { eventTypeId: id, status: { notIn: INACTIVE_EVENT_STATUSES } }
      });
      if (liveCount > 0) {
        throw app.httpErrors.conflict(
          `Тип «${existing.name}» используется в ${liveCount} занятости. Удалите эти записи в карточке, затем удалите тип.`
        );
      }
      await app.prisma.$transaction(async (tx) => {
        // Отменённые и уже снятые занятости держат внешний ключ и мешают убрать тип из справочника.
        await tx.maintenanceEvent.deleteMany({ where: { eventTypeId: id } });
        await tx.eventType.delete({ where: { id } });
      });
      return { ok: true };
    }

    const used = await app.prisma.maintenanceEvent.count({ where: { eventTypeId: id } });
    if (used > 0) {
      throw app.httpErrors.conflict(`Тип события используется в ${used} событии(ях). Сначала смените тип у этих событий.`);
    }
    await app.prisma.eventType.delete({ where: { id } });
    return { ok: true };
  });
};
