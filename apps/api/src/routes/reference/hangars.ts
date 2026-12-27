import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import { nextHangarCode } from "../../lib/hangarCode.js";
import { zUuid } from "../../lib/zod.js";
import { assertModelPermission } from "../../lib/rbac.js";

function isUniqueConflict(err: unknown) {
  return typeof err === "object" && err != null && "code" in err && (err as { code?: string }).code === "P2002";
}

function normalizeHangarCode(code: string) {
  return code.trim().toUpperCase();
}

export const hangarsRoutes: FastifyPluginAsync = async (app) => {
  app.get("/", async (req) => {
    assertModelPermission(req as any, "Hangar", "view");
    return await app.prisma.hangar.findMany({
      orderBy: [{ isActive: "desc" }, { name: "asc" }]
    });
  });

  app.post("/", async (req) => {
    assertModelPermission(req as any, "Hangar", "add");
    const body = z
      .object({
        code: z.string().trim().min(1).max(32).optional(),
        name: z.string().trim().min(1).max(200),
        station: z.string().trim().min(1).max(32).nullable().optional(),
        isPhysical: z.boolean().optional(),
        isApron: z.boolean().optional(),
        isActive: z.boolean().optional()
      })
      .parse(req.body);

    const explicitCode = body.code ? normalizeHangarCode(body.code) : undefined;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const code =
        explicitCode ??
        nextHangarCode((await app.prisma.hangar.findMany({ select: { code: true } })).map((row) => row.code));
      try {
        return await app.prisma.hangar.create({ data: { ...body, code } });
      } catch (err) {
        if (explicitCode && isUniqueConflict(err)) {
          throw app.httpErrors.conflict("Ангар с таким кодом уже есть");
        }
        if (explicitCode || !isUniqueConflict(err) || attempt === 3) throw err;
      }
    }
    throw new Error("Не удалось назначить код ангара");
  });

  app.patch("/:id", async (req) => {
    assertModelPermission(req as any, "Hangar", "change");
    const id = zUuid.parse((req.params as any).id);
    const body = z
      .object({
        code: z.string().trim().min(1).max(32).optional(),
        name: z.string().trim().min(1).max(200).optional(),
        station: z.string().trim().min(1).max(32).nullable().optional(),
        isPhysical: z.boolean().optional(),
        isApron: z.boolean().optional(),
        isActive: z.boolean().optional()
      })
      .parse(req.body);

    const data = body.code ? { ...body, code: normalizeHangarCode(body.code) } : body;
    try {
      return await app.prisma.hangar.update({ where: { id }, data });
    } catch (err) {
      if (isUniqueConflict(err)) throw app.httpErrors.conflict("Ангар с таким кодом уже есть");
      throw err;
    }
  });

  app.delete("/:id", async (req) => {
    assertModelPermission(req as any, "Hangar", "delete");
    const id = zUuid.parse((req.params as any).id);
    await app.prisma.hangar.delete({ where: { id } });
    return { ok: true };
  });
};

