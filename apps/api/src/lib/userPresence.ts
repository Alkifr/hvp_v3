import type { PrismaClient } from "@prisma/client";

import { MSK_OFFSET_MINUTES } from "./localDate.js";
import { publishLive, scopeForSandbox } from "./liveBus.js";

export const PRESENCE_PAGES = [
  "gantt",
  "hangar",
  "itp",
  "tows",
  "import",
  "mass",
  "ref",
  "profile",
  "admin",
  "sandboxes",
  "analytics",
  "mail",
  "help"
] as const;

export type PresencePage = (typeof PRESENCE_PAGES)[number];
export type PresenceKind = "LOGIN" | "PAGE" | "ACTION" | "PING";

const PAGE_SET = new Set<string>(PRESENCE_PAGES);
const PAGE_DEDUPE_MS = 2 * 60 * 1000;
const ACTION_DEDUPE_MS = 30 * 1000;
const SEEN_TOUCH_MS = 90 * 1000;
export const PRESENCE_RETENTION_DAYS = 90;
export const HEATMAP_DAYS = 119; // 17 недель

function mskParts(d: Date): { y: number; m: number; day: number; hour: number; weekday: number } {
  const shifted = new Date(d.getTime() + MSK_OFFSET_MINUTES * 60_000);
  return {
    y: shifted.getUTCFullYear(),
    m: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    weekday: shifted.getUTCDay()
  };
}

export function mskDayKey(d: Date): string {
  const p = mskParts(d);
  return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

function startOfMskDayUtc(d: Date): Date {
  const p = mskParts(d);
  return new Date(Date.UTC(p.y, p.m - 1, p.day) - MSK_OFFSET_MINUTES * 60_000);
}

function addUtcDays(d: Date, days: number): Date {
  return new Date(d.getTime() + days * 86400_000);
}

export function heatmapDayRange(now = new Date(), days = HEATMAP_DAYS): { from: Date; keys: string[] } {
  const todayStart = startOfMskDayUtc(now);
  const from = addUtcDays(todayStart, -(days - 1));
  const keys: string[] = [];
  for (let i = 0; i < days; i++) {
    keys.push(mskDayKey(addUtcDays(from, i)));
  }
  return { from, keys };
}

function sanitizePage(page: unknown): PresencePage | null {
  const v = String(page ?? "").trim();
  return PAGE_SET.has(v) ? (v as PresencePage) : null;
}

function sanitizeDetail(detail: unknown): string | null {
  const v = String(detail ?? "").trim().slice(0, 160);
  return v || null;
}

export async function touchLastSeen(prisma: PrismaClient, userId: string, now = new Date()): Promise<void> {
  const threshold = new Date(now.getTime() - SEEN_TOUCH_MS);
  await prisma.user.updateMany({
    where: {
      id: userId,
      OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: threshold } }]
    },
    data: { lastSeenAt: now }
  });
}

export async function recordLogin(prisma: PrismaClient, userId: string, now = new Date()): Promise<void> {
  await prisma.$transaction([
    prisma.user.update({
      where: { id: userId },
      data: { lastLoginAt: now, lastSeenAt: now }
    }),
    prisma.userPresenceEvent.create({
      data: { userId, kind: "LOGIN", page: null, detail: null, createdAt: now }
    })
  ]);
}

function emitPresence(
  params: { userId: string; detail?: unknown; sandboxId?: string | null; displayName?: string | null },
  page: string | null
) {
  const detail = sanitizeDetail(params.detail);
  const eventMatch = detail ? /^event:(.*)$/.exec(detail) : null;
  publishLive({
    topic: "presence",
    scope: scopeForSandbox(params.sandboxId),
    actorId: params.userId,
    presence: {
      userId: params.userId,
      displayName: String(params.displayName ?? "").trim() || "Пользователь",
      page: page ?? "",
      eventId: eventMatch && eventMatch[1] ? eventMatch[1] : null
    }
  });
}

export async function recordPresence(
  prisma: PrismaClient,
  params: {
    userId: string;
    kind: PresenceKind;
    page?: unknown;
    detail?: unknown;
    sandboxId?: string | null;
    displayName?: string | null;
  },
  now = new Date()
): Promise<{ recorded: boolean }> {
  if (params.kind === "PING") {
    await touchLastSeen(prisma, params.userId, now);
    emitPresence(params, sanitizePage(params.page));
    return { recorded: false };
  }

  const page = params.kind === "PAGE" ? sanitizePage(params.page) : sanitizePage(params.page);
  if (params.kind === "PAGE" && !page) {
    emitPresence(params, null);
    return { recorded: false };
  }

  const detail = sanitizeDetail(params.detail);
  const dedupeMs = params.kind === "ACTION" ? ACTION_DEDUPE_MS : PAGE_DEDUPE_MS;
  const since = new Date(now.getTime() - dedupeMs);

  const dup = await prisma.userPresenceEvent.findFirst({
    where: {
      userId: params.userId,
      kind: params.kind,
      page: page ?? null,
      detail: detail ?? null,
      createdAt: { gte: since }
    },
    select: { id: true }
  });
  if (dup) {
    await touchLastSeen(prisma, params.userId, now);
    emitPresence(params, page);
    return { recorded: false };
  }

  await prisma.$transaction([
    prisma.userPresenceEvent.create({
      data: {
        userId: params.userId,
        kind: params.kind,
        page,
        detail,
        createdAt: now
      }
    }),
    prisma.user.update({
      where: { id: params.userId },
      data: { lastSeenAt: now }
    })
  ]);
  emitPresence(params, page);
  return { recorded: true };
}

export async function prunePresenceEvents(prisma: PrismaClient, now = new Date()): Promise<number> {
  const cutoff = addUtcDays(now, -PRESENCE_RETENTION_DAYS);
  const res = await prisma.userPresenceEvent.deleteMany({
    where: { createdAt: { lt: cutoff } }
  });
  return res.count;
}

export async function queryMyPresence(
  prisma: PrismaClient,
  params: { userId: string; limit: number; offset: number; kind?: "LOGIN" | "PAGE" }
) {
  const kindFilter = params.kind ? { kind: params.kind } : { kind: { in: ["LOGIN", "PAGE"] } };
  const where = { userId: params.userId, ...kindFilter };

  const [total, items, grouped] = await Promise.all([
    prisma.userPresenceEvent.count({ where }),
    prisma.userPresenceEvent.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: params.limit,
      skip: params.offset,
      select: { id: true, kind: true, page: true, detail: true, createdAt: true }
    }),
    prisma.userPresenceEvent.groupBy({
      by: ["kind"],
      where: { userId: params.userId, kind: { in: ["LOGIN", "PAGE"] } },
      _count: { _all: true }
    })
  ]);

  const byKind = { LOGIN: 0, PAGE: 0 };
  for (const row of grouped) {
    if (row.kind === "LOGIN" || row.kind === "PAGE") byKind[row.kind] = row._count._all;
  }

  return {
    ok: true as const,
    total,
    limit: params.limit,
    offset: params.offset,
    byKind,
    items: items.map((row) => ({
      id: row.id,
      kind: row.kind as "LOGIN" | "PAGE" | "ACTION" | "PING",
      page: row.page,
      detail: row.detail,
      createdAt: row.createdAt.toISOString()
    }))
  };
}

export type PresenceHeatmap = {
  lastLoginAt: string | null;
  lastSeenAt: string | null;
  days: Array<{ date: string; count: number; logins: number; pages: number; edits: number }>;
  hours: number[][];
  pages: Array<{ page: string; count: number }>;
  recent: Array<{
    createdAt: string;
    kind: string;
    page: string | null;
    detail: string | null;
    email?: string;
    displayName?: string | null;
    lastName?: string | null;
    firstName?: string | null;
  }>;
};

export type PresencePerson = {
  id: string;
  email: string;
  displayName: string | null;
  lastName?: string | null;
  firstName?: string | null;
  isActive: boolean;
  count: number;
  logins: number;
  pages: number;
  edits: number;
  lastLoginAt: string | null;
  lastSeenAt: string | null;
};

/** Дольше этого порога без пинга человек уже не «в системе». Пинг уходит раз в 2 минуты. */
export const PRESENCE_ONLINE_MS = 10 * 60 * 1000;

type DayBucket = { date: string; count: number; logins: number; pages: number; edits: number };

function emptyHeat(keys: string[]) {
  return {
    dayMap: new Map<string, DayBucket>(keys.map((date) => [date, { date, count: 0, logins: 0, pages: 0, edits: 0 }])),
    hours: Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0)),
    pageCounts: new Map<string, number>()
  };
}

function addPresenceHit(
  heat: ReturnType<typeof emptyHeat>,
  row: { createdAt: Date; kind: string; page: string | null }
) {
  const key = mskDayKey(row.createdAt);
  const bucket = heat.dayMap.get(key);
  if (bucket) {
    bucket.count += 1;
    if (row.kind === "LOGIN") bucket.logins += 1;
    if (row.kind === "PAGE") bucket.pages += 1;
  }
  const p = mskParts(row.createdAt);
  heat.hours[p.weekday]![p.hour]! += 1;
  if (row.page) heat.pageCounts.set(row.page, (heat.pageCounts.get(row.page) ?? 0) + 1);
}

function addEditHit(heat: ReturnType<typeof emptyHeat>, createdAt: Date) {
  const key = mskDayKey(createdAt);
  const bucket = heat.dayMap.get(key);
  if (bucket) {
    bucket.edits += 1;
    bucket.count += 1;
  }
  const p = mskParts(createdAt);
  heat.hours[p.weekday]![p.hour]! += 1;
}

function pagesOf(pageCounts: Map<string, number>) {
  return [...pageCounts.entries()]
    .map(([page, count]) => ({ page, count }))
    .sort((a, b) => b.count - a.count);
}

export async function queryPresenceHeatmap(
  prisma: PrismaClient,
  params: { userId: string; email: string; now?: Date }
): Promise<PresenceHeatmap> {
  const now = params.now ?? new Date();
  const { from, keys } = heatmapDayRange(now);
  const user = await prisma.user.findUnique({
    where: { id: params.userId },
    select: { lastLoginAt: true, lastSeenAt: true }
  });

  const [presence, audits] = await Promise.all([
    prisma.userPresenceEvent.findMany({
      where: { userId: params.userId, createdAt: { gte: from } },
      select: { createdAt: true, kind: true, page: true, detail: true },
      orderBy: { createdAt: "desc" }
    }),
    prisma.maintenanceEventAudit.findMany({
      where: { actor: params.email, createdAt: { gte: from } },
      select: { createdAt: true }
    })
  ]);

  const heat = emptyHeat(keys);
  for (const row of presence) addPresenceHit(heat, row);
  for (const row of audits) addEditHit(heat, row.createdAt);

  return {
    lastLoginAt: user?.lastLoginAt?.toISOString() ?? null,
    lastSeenAt: user?.lastSeenAt?.toISOString() ?? null,
    days: keys.map((k) => heat.dayMap.get(k)!),
    hours: heat.hours,
    pages: pagesOf(heat.pageCounts),
    recent: presence.slice(0, 40).map((r) => ({
      createdAt: r.createdAt.toISOString(),
      kind: r.kind,
      page: r.page,
      detail: r.detail
    }))
  };
}

export async function queryAllPresenceHeatmap(prisma: PrismaClient, now = new Date(), userIds?: string[] | null) {
  const { from, keys } = heatmapDayRange(now);
  const onlineSince = new Date(now.getTime() - PRESENCE_ONLINE_MS);
  const idFilter = userIds && userIds.length > 0 ? { id: { in: userIds } } : undefined;
  const [users, presence, audits] = await Promise.all([
    prisma.user.findMany({
      where: idFilter,
      select: { id: true, email: true, displayName: true, lastName: true, firstName: true, isActive: true, lastLoginAt: true, lastSeenAt: true }
    }),
    prisma.userPresenceEvent.findMany({
      where: { createdAt: { gte: from }, ...(userIds && userIds.length > 0 ? { userId: { in: userIds } } : {}) },
      select: { userId: true, createdAt: true, kind: true, page: true, detail: true },
      orderBy: { createdAt: "desc" }
    }),
    prisma.maintenanceEventAudit.findMany({
      where: { createdAt: { gte: from } },
      select: { actor: true, createdAt: true }
    })
  ]);

  const byEmail = new Map(users.map((user) => [user.email.trim().toLowerCase(), user]));
  const totals = new Map(users.map((user) => [user.id, { count: 0, logins: 0, pages: 0, edits: 0 }]));
  const heat = emptyHeat(keys);

  for (const row of presence) {
    addPresenceHit(heat, row);
    const bucket = totals.get(row.userId);
    if (!bucket) continue;
    bucket.count += 1;
    if (row.kind === "LOGIN") bucket.logins += 1;
    if (row.kind === "PAGE") bucket.pages += 1;
  }

  for (const row of audits) {
    const user = byEmail.get(row.actor.trim().toLowerCase());
    const bucket = user ? totals.get(user.id) : undefined;
    if (!bucket) continue;
    addEditHit(heat, row.createdAt);
    bucket.edits += 1;
    bucket.count += 1;
  }

  const people: PresencePerson[] = users
    .filter((user) => user.isActive || (totals.get(user.id)?.count ?? 0) > 0)
    .map((user) => {
      const bucket = totals.get(user.id)!;
      return {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        lastName: user.lastName,
        firstName: user.firstName,
        isActive: user.isActive,
        count: bucket.count,
        logins: bucket.logins,
        pages: bucket.pages,
        edits: bucket.edits,
        lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
        lastSeenAt: user.lastSeenAt?.toISOString() ?? null
      };
    })
    .sort((a, b) => b.count - a.count || String(b.lastSeenAt ?? "").localeCompare(String(a.lastSeenAt ?? "")));

  let lastLoginAt: string | null = null;
  let lastSeenAt: string | null = null;
  for (const user of users) {
    const login = user.lastLoginAt?.toISOString() ?? null;
    const seen = user.lastSeenAt?.toISOString() ?? null;
    if (login && (!lastLoginAt || login > lastLoginAt)) lastLoginAt = login;
    if (seen && (!lastSeenAt || seen > lastSeenAt)) lastSeenAt = seen;
  }

  const byId = new Map(users.map((user) => [user.id, user]));
  return {
    lastLoginAt,
    lastSeenAt,
    activeNow: users.filter((user) => user.lastSeenAt != null && user.lastSeenAt >= onlineSince).length,
    days: keys.map((key) => heat.dayMap.get(key)!),
    hours: heat.hours,
    pages: pagesOf(heat.pageCounts),
    people,
    recent: presence.slice(0, 40).map((row) => {
      const user = byId.get(row.userId);
      return {
        createdAt: row.createdAt.toISOString(),
        kind: row.kind,
        page: row.page,
        detail: row.detail,
        email: user?.email,
        displayName: user?.displayName ?? null,
        lastName: user?.lastName ?? null,
        firstName: user?.firstName ?? null
      };
    })
  };
}
