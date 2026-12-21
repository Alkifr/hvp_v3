import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import { zUuid } from "../../lib/zod.js";
import { assertModelPermission } from "../../lib/rbac.js";

const eventTypeKind = z.enum(["EVENT", "OCCUPANCY"]);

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
    await app.prisma.eventType.delete({ where: { id } });
    return { ok: true };
  });
};

