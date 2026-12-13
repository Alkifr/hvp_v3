import type { FastifyPluginAsync } from "fastify";

import { collectServerStatus } from "../../lib/serverStatus.js";
import { assertSystemAdmin } from "../../lib/rbac.js";

export const serverAdminRoutes: FastifyPluginAsync = async (app) => {
  app.get("/server", async (req) => {
    assertSystemAdmin(req);
    const status = await collectServerStatus(app.prisma);
    return { ok: true as const, ...status };
  });
};
