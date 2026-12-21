import type { Prisma } from "@prisma/client";

import { EventStatus } from "./eventStatusCatalog.js";

/** Статус «Удалено» скрыт в плане. В счётчик песочницы такие события не входят. */
export const visibleSandboxEventCount = {
  where: { status: { not: EventStatus.DELETED } }
} satisfies Prisma.SandboxCountOutputTypeCountEventsArgs;
