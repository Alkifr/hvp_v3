import type { FastifyPluginAsync } from "fastify";

import { eventsRoutes } from "./events.js";
import { reservationsRoutes } from "./reservations.js";
import { massPlanningRoutes } from "./mass.js";
import { hangarPlanningRoutes } from "./hangar-planning.js";
import { spaceHoldRoutes } from "./space-holds.js";
import { technicalPlansRoutes } from "./technical-plans.js";
import { towsRoutes } from "./tows.js";

export const planningRoutes: FastifyPluginAsync = async (app) => {
  await app.register(towsRoutes, { prefix: "/tows" });
  await app.register(eventsRoutes, { prefix: "/events" });
  await app.register(reservationsRoutes, { prefix: "/reservations" });
  await app.register(massPlanningRoutes, { prefix: "/mass" });
  await app.register(hangarPlanningRoutes, { prefix: "/hangar-planning" });
  await app.register(spaceHoldRoutes, { prefix: "/space-holds" });
  await app.register(technicalPlansRoutes, { prefix: "/technical-plans" });
};

