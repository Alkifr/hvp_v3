import type { PrismaClient } from "@prisma/client";

const HOUR_MS = 60 * 60 * 1000;

export type ExistingFlex = "pending" | "approved" | "locked";

export type AdjustmentKind = "layout" | "stand" | "hangar" | "shift" | "shift_layout" | "shift_hangar";

export type OptimizationRuleInput = {
  code: string;
  value: number;
  isActive?: boolean;
};

export type MassAdjustPolicy = {
  allowAdjust: boolean;
  layoutPenalty: number;
  hangarPenalty: number;
  shiftBasePenalty: number;
  shiftPerHourPenalty: number;
  maxShiftHoursPending: number;
  maxShiftHoursApproved: number;
  pendingMultiplier: number;
  approvedMultiplier: number;
  placeReward: number;
};

export type AdjustStand = {
  hangarId: string;
  layoutId: string;
  standId: string;
};

export type AdjustReservation = {
  id: string;
  eventId: string;
  placementId: string | null;
  status: string;
  statusSortOrder: number | null;
  title: string;
  label: string;
  hangarId: string;
  layoutId: string;
  standId: string;
  startMs: number;
  endMs: number;
  blockStartMs: number;
  blockEndMs: number;
  coversEvent: boolean;
  stands: AdjustStand[];
};

export type AdjustJob = {
  id: string;
  index: number;
  earliestMs: number;
  latestStartMs: number;
  fixedStart: boolean;
  tatMs: number;
  towBeforeMs: number;
  towAfterMs: number;
  stands: AdjustStand[];
};

export type FixedOccupancy = {
  id: string;
  hangarId: string;
  layoutId: string;
  standId: string;
  startMs: number;
  endMs: number;
  blockStartMs: number;
  blockEndMs: number;
};

export type ExistingAdjustment = {
  reservationId: string;
  eventId: string;
  placementId: string | null;
  title: string;
  label: string;
  status: string;
  flex: Exclude<ExistingFlex, "locked">;
  kind: AdjustmentKind;
  fromHangarId: string;
  toHangarId: string;
  fromLayoutId: string;
  toLayoutId: string;
  fromStandId: string;
  toStandId: string;
  fromStartMs: number;
  toStartMs: number;
  fromEndMs: number;
  toEndMs: number;
  shiftHours: number;
  penalty: number;
  coversEvent: boolean;
};

export type AdjustedPlacement = {
  jobId: string;
  hangarId: string;
  layoutId: string;
  standId: string;
  startMs: number;
  endMs: number;
  viaAdjustment: boolean;
};

type SeedRule = {
  id: string;
  code: string;
  name: string;
  category: "REWARD" | "PENALTY" | "LIMIT";
  scope: "NEW_EVENT" | "EXISTING_EVENT" | "PLACEMENT" | "LAYOUT" | "STAND" | "PRIORITY";
  value: number;
  unit: "POINTS" | "POINTS_PER_HOUR" | "HOURS" | "BOOLEAN" | "MULTIPLIER";
};

type ProfileSeed = {
  id: string;
  code: string;
  name: string;
  description: string;
  isDefault: boolean;
  rules: SeedRule[];
};

const DEFAULT_POLICY: MassAdjustPolicy = {
  allowAdjust: true,
  layoutPenalty: 200,
  hangarPenalty: 1000,
  shiftBasePenalty: 1500,
  shiftPerHourPenalty: 50,
  maxShiftHoursPending: 12,
  maxShiftHoursApproved: 4,
  pendingMultiplier: 1,
  approvedMultiplier: 3,
  placeReward: 10000
};

function rule(
  id: string,
  code: string,
  name: string,
  category: SeedRule["category"],
  scope: SeedRule["scope"],
  value: number,
  unit: SeedRule["unit"]
): SeedRule {
  return { id, code, name, category, scope, value, unit };
}

const SHARED_RULE_NAMES = {
  placed: "Размещено новое событие",
  unplaced: "Новое событие не размещено",
  layout: "Смена схемы существующего события",
  hangar: "Смена ангара существующего события",
  shiftBase: "Факт сдвига существующего события",
  shiftHour: "Сдвиг существующего события за час",
  maxPending: "Максимальный сдвиг события на согласовании, часы",
  maxApproved: "Максимальный сдвиг согласованного события, часы",
  pendingMult: "Множитель штрафа для события на согласовании",
  approvedMult: "Множитель штрафа для согласованного события",
  allow: "Разрешить корректировку уже расставленных событий",
  wide: "Приоритет размещения широкофюзеляжного ВС",
  narrow: "Приоритет размещения узкофюзеляжного ВС"
} as const;

function adjustmentRules(prefix: string, values: {
  placed: number;
  layout: number;
  hangar: number;
  shiftBase: number;
  shiftHour: number;
  maxPending: number;
  maxApproved: number;
  pendingMult: number;
  approvedMult: number;
  allow: number;
  wide: number;
  narrow: number;
  unplaced?: number;
}): SeedRule[] {
  const id = (n: number) => `${prefix}${String(n).padStart(2, "0")}`;
  return [
    rule(id(1), "placed_new_event", SHARED_RULE_NAMES.placed, "REWARD", "NEW_EVENT", values.placed, "POINTS"),
    rule(id(2), "unplaced_new_event", SHARED_RULE_NAMES.unplaced, "PENALTY", "NEW_EVENT", values.unplaced ?? -20000, "POINTS"),
    rule(id(3), "change_layout", SHARED_RULE_NAMES.layout, "PENALTY", "LAYOUT", values.layout, "POINTS"),
    rule(id(4), "change_hangar", SHARED_RULE_NAMES.hangar, "PENALTY", "PLACEMENT", values.hangar, "POINTS"),
    rule(id(5), "existing_event_shift_base", SHARED_RULE_NAMES.shiftBase, "PENALTY", "EXISTING_EVENT", values.shiftBase, "POINTS"),
    rule(id(6), "existing_event_shift_per_hour", SHARED_RULE_NAMES.shiftHour, "PENALTY", "EXISTING_EVENT", values.shiftHour, "POINTS_PER_HOUR"),
    rule(id(7), "max_existing_event_shift_hours", SHARED_RULE_NAMES.maxPending, "LIMIT", "EXISTING_EVENT", values.maxPending, "HOURS"),
    rule(id(8), "max_confirmed_event_shift_hours", SHARED_RULE_NAMES.maxApproved, "LIMIT", "EXISTING_EVENT", values.maxApproved, "HOURS"),
    rule(id(9), "pending_adjustment_multiplier", SHARED_RULE_NAMES.pendingMult, "LIMIT", "EXISTING_EVENT", values.pendingMult, "MULTIPLIER"),
    rule(id(10), "approved_adjustment_multiplier", SHARED_RULE_NAMES.approvedMult, "LIMIT", "EXISTING_EVENT", values.approvedMult, "MULTIPLIER"),
    rule(id(11), "allow_adjust_existing", SHARED_RULE_NAMES.allow, "LIMIT", "EXISTING_EVENT", values.allow, "BOOLEAN"),
    rule(id(12), "wide_body_placement_priority", SHARED_RULE_NAMES.wide, "REWARD", "PRIORITY", values.wide, "POINTS"),
    rule(id(13), "narrow_body_placement_priority", SHARED_RULE_NAMES.narrow, "REWARD", "PRIORITY", values.narrow, "POINTS")
  ];
}

export const OPTIMIZATION_PROFILE_SEEDS: ProfileSeed[] = [
  {
    id: "8ed06f3e-0a98-42df-8d07-76005a9ef001",
    code: "DEFAULT",
    name: "Базовый профиль",
    description:
      "Осторожная расстановка. События на согласовании можно сдвинуть до 12 часов, согласованные — до 4 часов. Схема дешевле ангара, перенос дороже. В работе и завершённые не двигаются.",
    isDefault: true,
    rules: [
      rule("8ed06f3e-0a98-42df-8d07-76005a9ef113", "change_layout", SHARED_RULE_NAMES.layout, "PENALTY", "LAYOUT", -200, "POINTS"),
      rule("8ed06f3e-0a98-42df-8d07-76005a9ef114", "pending_adjustment_multiplier", SHARED_RULE_NAMES.pendingMult, "LIMIT", "EXISTING_EVENT", 1, "MULTIPLIER"),
      rule("8ed06f3e-0a98-42df-8d07-76005a9ef115", "approved_adjustment_multiplier", SHARED_RULE_NAMES.approvedMult, "LIMIT", "EXISTING_EVENT", 3, "MULTIPLIER"),
      rule("8ed06f3e-0a98-42df-8d07-76005a9ef116", "allow_adjust_existing", SHARED_RULE_NAMES.allow, "LIMIT", "EXISTING_EVENT", 1, "BOOLEAN")
    ]
  },
  {
    id: "8ed06f3e-0a98-42df-8d07-76005a9ef201",
    code: "FILL",
    name: "Максимальная укомплектованность",
    description:
      "Ставит как можно больше новых событий. На согласовании чужие события можно поправить с небольшим штрафом, согласованные — с большим, но не дальше недели. Схема дешевле ангара, перенос с сохранением TAT — самый дорогой. В работе и завершённые остаются на месте.",
    isDefault: false,
    rules: adjustmentRules("8ed06f3e-0a98-42df-8d07-76005a9ef2", {
      placed: 200000,
      layout: -200,
      hangar: -1500,
      shiftBase: -5000,
      shiftHour: -40,
      maxPending: 168,
      maxApproved: 168,
      pendingMult: 1,
      approvedMult: 4,
      allow: 1,
      wide: 200,
      narrow: 50
    })
  },
  {
    id: "8ed06f3e-0a98-42df-8d07-76005a9ef203",
    code: "SCHEME",
    name: "Сначала схема",
    description:
      "В первую очередь меняет схему уже стоящих событий. Смена ангара дорогая, перенос ещё дороже и короткий: до суток на согласовании и до 8 часов у согласованных.",
    isDefault: false,
    rules: adjustmentRules("8ed06f3e-0a98-42df-8d07-76005a9ef3", {
      placed: 25000,
      layout: -100,
      hangar: -8000,
      shiftBase: -9000,
      shiftHour: -80,
      maxPending: 24,
      maxApproved: 8,
      pendingMult: 1,
      approvedMult: 4,
      allow: 1,
      wide: 500,
      narrow: 50
    })
  },
  {
    id: "8ed06f3e-0a98-42df-8d07-76005a9ef202",
    code: "STABLE",
    name: "Без перестановок",
    description:
      "Уже расставленные события не двигаются. Новые ставятся только в свободные места вокруг них.",
    isDefault: false,
    rules: adjustmentRules("8ed06f3e-0a98-42df-8d07-76005a9ef4", {
      placed: 10000,
      layout: -100000,
      hangar: -100000,
      shiftBase: -100000,
      shiftHour: -1000,
      maxPending: 0,
      maxApproved: 0,
      pendingMult: 1,
      approvedMult: 1,
      allow: 0,
      wide: 99999,
      narrow: 50
    })
  }
];

const PROFILE_LIST_ORDER = ["DEFAULT", "FILL", "SCHEME", "STABLE"];

export function existingEventFlex(status: string, sortOrder?: number | null): ExistingFlex {
  if (status === "PENDING_EXECUTOR_APPROVAL" || status === "PENDING_CUSTOMER_APPROVAL") return "pending";
  if (status === "APPROVED_BY_EXECUTOR" || status === "APPROVED_BY_CUSTOMER") return "approved";
  if (status === "IN_PROGRESS" || status === "DONE" || status === "CANCELLED" || status === "DELETED") return "locked";
  if (sortOrder == null || !Number.isFinite(sortOrder)) return "locked";
  if (sortOrder <= 20) return "pending";
  if (sortOrder <= 40) return "approved";
  return "locked";
}

function magnitude(value: number | undefined, fallback: number): number {
  if (value == null || !Number.isFinite(value)) return fallback;
  return Math.abs(value);
}

export function policyFromRules(rules: readonly OptimizationRuleInput[]): MassAdjustPolicy {
  const byCode = new Map<string, number>();
  for (const ruleRow of rules) {
    if (ruleRow.isActive === false) continue;
    if (!Number.isFinite(ruleRow.value)) continue;
    byCode.set(ruleRow.code, ruleRow.value);
  }
  const allow = byCode.get("allow_adjust_existing");
  const pendingMax = magnitude(byCode.get("max_existing_event_shift_hours"), DEFAULT_POLICY.maxShiftHoursPending);
  return {
    allowAdjust: allow == null ? DEFAULT_POLICY.allowAdjust : allow !== 0,
    layoutPenalty: magnitude(byCode.get("change_layout"), DEFAULT_POLICY.layoutPenalty),
    hangarPenalty: magnitude(byCode.get("change_hangar"), DEFAULT_POLICY.hangarPenalty),
    shiftBasePenalty: magnitude(byCode.get("existing_event_shift_base"), DEFAULT_POLICY.shiftBasePenalty),
    shiftPerHourPenalty: magnitude(byCode.get("existing_event_shift_per_hour"), DEFAULT_POLICY.shiftPerHourPenalty),
    maxShiftHoursPending: pendingMax,
    maxShiftHoursApproved: magnitude(byCode.get("max_confirmed_event_shift_hours"), pendingMax),
    pendingMultiplier: Math.max(magnitude(byCode.get("pending_adjustment_multiplier"), DEFAULT_POLICY.pendingMultiplier), 0.0001),
    approvedMultiplier: Math.max(magnitude(byCode.get("approved_adjustment_multiplier"), DEFAULT_POLICY.approvedMultiplier), 0.0001),
    placeReward: magnitude(byCode.get("placed_new_event"), DEFAULT_POLICY.placeReward)
  };
}

export function adjustmentKindLabel(kind: AdjustmentKind): string {
  switch (kind) {
    case "layout":
      return "Смена схемы";
    case "stand":
      return "Смена места";
    case "hangar":
      return "Смена ангара";
    case "shift":
      return "Перенос";
    case "shift_layout":
      return "Перенос и смена схемы";
    case "shift_hangar":
      return "Перенос и смена ангара";
  }
}

export function adjustmentFlexLabel(flex: ExistingFlex): string {
  if (flex === "pending") return "На согласовании";
  if (flex === "approved") return "Согласовано";
  return "Закреплено";
}

export function adjustmentPenalty(
  move: { hangarChanged: boolean; placeChanged: boolean; shiftHours: number },
  flex: Exclude<ExistingFlex, "locked">,
  policy: MassAdjustPolicy
): number {
  const multiplier = flex === "approved" ? policy.approvedMultiplier : policy.pendingMultiplier;
  let cost = 0;
  if (move.hangarChanged) cost += policy.hangarPenalty;
  else if (move.placeChanged) cost += policy.layoutPenalty;
  if (move.shiftHours > 0) cost += policy.shiftBasePenalty + move.shiftHours * policy.shiftPerHourPenalty;
  return cost * multiplier;
}

function isUniqueConflict(err: unknown): boolean {
  return typeof err === "object" && err != null && "code" in err && (err as { code?: string }).code === "P2002";
}

export async function ensureOptimizationProfiles(prisma: PrismaClient): Promise<void> {
  for (const seed of OPTIMIZATION_PROFILE_SEEDS) {
    const existing = await prisma.optimizationProfile.findUnique({
      where: { code: seed.code },
      select: { id: true, rules: { select: { code: true } } }
    });
    if (!existing) {
      try {
        await prisma.optimizationProfile.create({
          data: {
            id: seed.id,
            code: seed.code,
            name: seed.name,
            description: seed.description,
            isDefault: seed.isDefault,
            isActive: true,
            rules: {
              create: seed.rules.map((item) => ({
                id: item.id,
                code: item.code,
                name: item.name,
                category: item.category,
                scope: item.scope,
                value: item.value,
                unit: item.unit
              }))
            }
          }
        });
      } catch (err) {
        if (!isUniqueConflict(err)) throw err;
      }
      continue;
    }
    const codes = new Set(existing.rules.map((item) => item.code));
    const missing = seed.rules.filter((item) => !codes.has(item.code));
    if (missing.length > 0) {
      await prisma.optimizationScoreRule.createMany({
        data: missing.map((item) => ({
          id: item.id,
          profileId: existing.id,
          code: item.code,
          name: item.name,
          category: item.category,
          scope: item.scope,
          value: item.value,
          unit: item.unit
        })),
        skipDuplicates: true
      });
    }
  }

  await prisma.optimizationProfile.updateMany({
    where: { code: "DEFAULT", description: "Стартовые веса для массового планирования." },
    data: { description: OPTIMIZATION_PROFILE_SEEDS[0]!.description }
  });
  await prisma.optimizationScoreRule.updateMany({
    where: { code: "existing_event_shift_base", value: -300, profile: { code: "DEFAULT" } },
    data: { value: -1500 }
  });
  await prisma.optimizationScoreRule.updateMany({
    where: { code: "existing_event_shift_per_hour", value: -20, profile: { code: "DEFAULT" } },
    data: { value: -50 }
  });
}

export type LoadedMassOptimization = {
  missing: boolean;
  profile: { id: string; code: string; name: string; description: string | null } | null;
  policy: MassAdjustPolicy;
  bodyTypeScoreByCode: Map<string, number>;
};

export async function loadMassOptimization(prisma: PrismaClient, profileId?: string | null): Promise<LoadedMassOptimization> {
  await ensureOptimizationProfiles(prisma);
  const include = { rules: { where: { isActive: true } } } as const;
  const profile = profileId
    ? await prisma.optimizationProfile.findFirst({ where: { id: profileId, isActive: true }, include })
    : await prisma.optimizationProfile.findFirst({ where: { isDefault: true, isActive: true }, include });
  if (profileId && !profile) {
    return { missing: true, profile: null, policy: DEFAULT_POLICY, bodyTypeScoreByCode: new Map() };
  }
  const rules = profile?.rules ?? [];
  const bodyTypeScoreByCode = new Map<string, number>();
  for (const item of rules) {
    if (item.code === "wide_body_placement_priority" || item.code === "narrow_body_placement_priority") {
      bodyTypeScoreByCode.set(item.code, item.value);
    }
  }
  return {
    missing: false,
    profile: profile
      ? { id: profile.id, code: profile.code, name: profile.name, description: profile.description }
      : null,
    policy: policyFromRules(rules),
    bodyTypeScoreByCode
  };
}

export async function listMassOptimizationProfiles(prisma: PrismaClient) {
  await ensureOptimizationProfiles(prisma);
  const rows = await prisma.optimizationProfile.findMany({
    where: { isActive: true },
    select: { id: true, code: true, name: true, description: true, isDefault: true },
    orderBy: [{ name: "asc" }]
  });
  return rows.sort((a, b) => {
    const ai = PROFILE_LIST_ORDER.indexOf(a.code);
    const bi = PROFILE_LIST_ORDER.indexOf(b.code);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });
}

type Occupancy = FixedOccupancy;

type Candidate = {
  hangarId: string;
  layoutId: string;
  standId: string;
  startMs: number;
  endMs: number;
  blockStartMs: number;
  blockEndMs: number;
  kind: AdjustmentKind;
  shiftHours: number;
  hangarChanged: boolean;
  placeChanged: boolean;
};

function mergeIntervals(items: Array<{ start: number; end: number }>): Array<{ start: number; end: number }> {
  const sorted = items.filter((item) => item.end > item.start).sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Array<{ start: number; end: number }> = [];
  for (const item of sorted) {
    const last = merged[merged.length - 1];
    if (!last || item.start > last.end) merged.push({ start: item.start, end: item.end });
    else last.end = Math.max(last.end, item.end);
  }
  return merged;
}

function findFirstEventStart(
  busy: Array<{ start: number; end: number }>,
  minEventStart: number,
  eventDurationMs: number,
  maxEventStartMs: number,
  towBeforeMs: number,
  towAfterMs: number
): number | null {
  if (minEventStart > maxEventStartMs) return null;
  let cursor = minEventStart;
  for (const block of busy) {
    const blockStart = cursor - towBeforeMs;
    const blockEnd = cursor + eventDurationMs + towAfterMs;
    if (block.end <= blockStart) continue;
    if (blockEnd <= block.start) return cursor;
    cursor = Math.max(cursor, block.end + towBeforeMs);
    if (cursor > maxEventStartMs) return null;
  }
  return cursor <= maxEventStartMs ? cursor : null;
}

function conflicts(item: Occupancy, stand: AdjustStand, blockStart: number, blockEnd: number): boolean {
  if (item.blockEndMs <= blockStart || item.blockStartMs >= blockEnd) return false;
  if (item.standId === stand.standId) return true;
  return item.hangarId === stand.hangarId && item.layoutId !== stand.layoutId;
}

function busyFor(occ: Occupancy[], stand: AdjustStand, ignoreId?: string): Array<{ start: number; end: number }> {
  return mergeIntervals(
    occ
      .filter((item) => item.id !== ignoreId && conflicts(item, stand, item.blockStartMs, item.blockEndMs))
      .filter((item) => {
        if (item.standId === stand.standId) return true;
        return item.hangarId === stand.hangarId && item.layoutId !== stand.layoutId;
      })
      .map((item) => ({ start: item.blockStartMs, end: item.blockEndMs }))
  );
}

function slotFits(occ: Occupancy[], stand: AdjustStand, start: number, tatMs: number, towBeforeMs: number, towAfterMs: number, ignoreId?: string): boolean {
  const blockStart = start - towBeforeMs;
  const blockEnd = start + tatMs + towAfterMs;
  return !occ.some((item) => item.id !== ignoreId && conflicts(item, stand, blockStart, blockEnd));
}

function firstSlot(
  occ: Occupancy[],
  stand: AdjustStand,
  earliestMs: number,
  latestStartMs: number,
  tatMs: number,
  towBeforeMs: number,
  towAfterMs: number
): number | null {
  return findFirstEventStart(busyFor(occ, stand), earliestMs, tatMs, latestStartMs, towBeforeMs, towAfterMs);
}

function assignJobs(jobs: AdjustJob[], occ: Occupancy[]): Map<string, { stand: AdjustStand; startMs: number; endMs: number }> {
  const placed = new Map<string, { stand: AdjustStand; startMs: number; endMs: number }>();
  const next = occ.slice();
  for (const job of jobs) {
    let chosen: { stand: AdjustStand; startMs: number } | null = null;
    for (const stand of job.stands) {
      const start = job.fixedStart
        ? slotFits(next, stand, job.earliestMs, job.tatMs, job.towBeforeMs, job.towAfterMs)
          ? job.earliestMs
          : null
        : firstSlot(next, stand, job.earliestMs, job.latestStartMs, job.tatMs, job.towBeforeMs, job.towAfterMs);
      if (start == null) continue;
      chosen = { stand, startMs: start };
      break;
    }
    if (!chosen) continue;
    const endMs = chosen.startMs + job.tatMs;
    next.push({
      id: `job:${job.id}`,
      hangarId: chosen.stand.hangarId,
      layoutId: chosen.stand.layoutId,
      standId: chosen.stand.standId,
      startMs: chosen.startMs,
      endMs,
      blockStartMs: chosen.startMs - job.towBeforeMs,
      blockEndMs: endMs + job.towAfterMs
    });
    placed.set(job.id, { stand: chosen.stand, startMs: chosen.startMs, endMs });
  }
  return placed;
}

function shiftSteps(maxHours: number): number[] {
  if (!(maxHours > 0)) return [];
  const step = maxHours <= 24 ? 4 : 24;
  const steps: number[] = [];
  for (let hour = step; hour <= maxHours + 1e-9; hour += step) steps.push(hour);
  return steps;
}

function classifyMove(reservation: AdjustReservation, stand: AdjustStand, shiftHours: number): Pick<Candidate, "kind" | "hangarChanged" | "placeChanged"> {
  const hangarChanged = stand.hangarId !== reservation.hangarId;
  const placeChanged = !hangarChanged && (stand.layoutId !== reservation.layoutId || stand.standId !== reservation.standId);
  const timed = shiftHours > 0;
  let kind: AdjustmentKind;
  if (timed && hangarChanged) kind = "shift_hangar";
  else if (timed && placeChanged) kind = "shift_layout";
  else if (timed) kind = "shift";
  else if (hangarChanged) kind = "hangar";
  else if (stand.layoutId !== reservation.layoutId) kind = "layout";
  else kind = "stand";
  return { kind, hangarChanged, placeChanged };
}

function candidatesFor(reservation: AdjustReservation, policy: MassAdjustPolicy, flex: Exclude<ExistingFlex, "locked">): Candidate[] {
  const maxHours = flex === "approved" ? policy.maxShiftHoursApproved : policy.maxShiftHoursPending;
  const duration = reservation.endMs - reservation.startMs;
  const blockLead = reservation.startMs - reservation.blockStartMs;
  const blockTail = reservation.blockEndMs - reservation.endMs;
  const sameHangar = reservation.stands.filter((stand) => stand.hangarId === reservation.hangarId && stand.standId !== reservation.standId);
  const otherHangars = reservation.stands.filter((stand) => stand.hangarId !== reservation.hangarId).slice(0, 8);
  const shifts = shiftSteps(maxHours);
  const out: Candidate[] = [];

  const push = (stand: AdjustStand, deltaHours: number) => {
    if (out.length >= 60) return;
    const shiftHours = Math.abs(deltaHours);
    const delta = deltaHours * HOUR_MS;
    const samePlace = stand.standId === reservation.standId && stand.layoutId === reservation.layoutId && stand.hangarId === reservation.hangarId;
    if (samePlace && delta === 0) return;
    const startMs = reservation.startMs + delta;
    const endMs = startMs + duration;
    const classified = classifyMove(reservation, stand, shiftHours);
    out.push({
      hangarId: stand.hangarId,
      layoutId: stand.layoutId,
      standId: stand.standId,
      startMs,
      endMs,
      blockStartMs: startMs - blockLead,
      blockEndMs: endMs + blockTail,
      shiftHours,
      ...classified
    });
  };

  for (const stand of sameHangar) push(stand, 0);
  for (const stand of otherHangars) push(stand, 0);
  const current: AdjustStand = { hangarId: reservation.hangarId, layoutId: reservation.layoutId, standId: reservation.standId };
  for (const hour of shifts) {
    push(current, hour);
    push(current, -hour);
  }
  for (const hour of shifts) {
    for (const stand of sameHangar.slice(0, 4)) {
      push(stand, hour);
      push(stand, -hour);
    }
    for (const stand of otherHangars.slice(0, 4)) {
      push(stand, hour);
      push(stand, -hour);
    }
  }
  return out;
}

function reservationOccupancy(reservation: AdjustReservation): Occupancy {
  return {
    id: reservation.id,
    hangarId: reservation.hangarId,
    layoutId: reservation.layoutId,
    standId: reservation.standId,
    startMs: reservation.startMs,
    endMs: reservation.endMs,
    blockStartMs: reservation.blockStartMs,
    blockEndMs: reservation.blockEndMs
  };
}

function candidateFits(occ: Occupancy[], reservationId: string, candidate: Candidate): boolean {
  const stand = { hangarId: candidate.hangarId, layoutId: candidate.layoutId, standId: candidate.standId };
  return !occ.some((item) => item.id !== reservationId && conflicts(item, stand, candidate.blockStartMs, candidate.blockEndMs));
}

function blocksJob(reservation: AdjustReservation, job: AdjustJob, maxShiftMs: number): boolean {
  const windowStart = job.earliestMs - job.towBeforeMs - maxShiftMs;
  const windowEnd = job.latestStartMs + job.tatMs + job.towAfterMs + maxShiftMs;
  if (reservation.blockEndMs <= windowStart || reservation.blockStartMs >= windowEnd) return false;
  return job.stands.some((stand) => stand.standId === reservation.standId || stand.hangarId === reservation.hangarId);
}

export function relocateExistingEvents(input: {
  policy: MassAdjustPolicy;
  reservations: AdjustReservation[];
  fixed: FixedOccupancy[];
  jobs: AdjustJob[];
}): { adjustments: ExistingAdjustment[]; placed: AdjustedPlacement[] } {
  const placed: AdjustedPlacement[] = [];
  const adjustments: ExistingAdjustment[] = [];
  const reservations = input.reservations.map((reservation) => ({ ...reservation, stands: reservation.stands.slice() }));
  let jobs = input.jobs.filter((job) => job.stands.length > 0 && job.tatMs > 0).sort((a, b) => a.index - b.index);
  let occ: Occupancy[] = [
    ...reservations.map(reservationOccupancy),
    ...input.fixed
  ];

  const takeAssigned = (assigned: Map<string, { stand: AdjustStand; startMs: number; endMs: number }>, viaAdjustment: boolean) => {
    if (assigned.size === 0) return;
    const taken = new Set(assigned.keys());
    for (const job of jobs) {
      const slot = assigned.get(job.id);
      if (!slot) continue;
      placed.push({
        jobId: job.id,
        hangarId: slot.stand.hangarId,
        layoutId: slot.stand.layoutId,
        standId: slot.stand.standId,
        startMs: slot.startMs,
        endMs: slot.endMs,
        viaAdjustment
      });
      occ.push({
        id: `job:${job.id}`,
        hangarId: slot.stand.hangarId,
        layoutId: slot.stand.layoutId,
        standId: slot.stand.standId,
        startMs: slot.startMs,
        endMs: slot.endMs,
        blockStartMs: slot.startMs - job.towBeforeMs,
        blockEndMs: slot.endMs + job.towAfterMs
      });
    }
    jobs = jobs.filter((job) => !taken.has(job.id));
  };

  takeAssigned(assignJobs(jobs, occ), false);
  if (!input.policy.allowAdjust || jobs.length === 0) return { adjustments, placed };

  const maxShiftMs = Math.max(input.policy.maxShiftHoursPending, input.policy.maxShiftHoursApproved) * HOUR_MS;
  for (let step = 0; step < 12 && jobs.length > 0; step += 1) {
    const blockers = reservations
      .filter((reservation) => existingEventFlex(reservation.status, reservation.statusSortOrder) !== "locked")
      .filter((reservation) => jobs.some((job) => blocksJob(reservation, job, maxShiftMs)))
      .slice(0, 24);
    let best: {
      reservation: AdjustReservation;
      candidate: Candidate;
      penalty: number;
      net: number;
      assigned: Map<string, { stand: AdjustStand; startMs: number; endMs: number }>;
    } | null = null;

    for (const reservation of blockers) {
      const flex = existingEventFlex(reservation.status, reservation.statusSortOrder);
      if (flex === "locked") continue;
      for (const candidate of candidatesFor(reservation, input.policy, flex)) {
        if (!candidateFits(occ, reservation.id, candidate)) continue;
        const moved = occ.map((item) =>
          item.id === reservation.id
            ? {
                ...item,
                hangarId: candidate.hangarId,
                layoutId: candidate.layoutId,
                standId: candidate.standId,
                startMs: candidate.startMs,
                endMs: candidate.endMs,
                blockStartMs: candidate.blockStartMs,
                blockEndMs: candidate.blockEndMs
              }
            : item
        );
        const assigned = assignJobs(jobs, moved);
        if (assigned.size === 0) continue;
        const penalty = adjustmentPenalty(candidate, flex, input.policy);
        const net = input.policy.placeReward * assigned.size - penalty;
        if (net <= 0) continue;
        const better =
          !best ||
          net > best.net ||
          (net === best.net && penalty < best.penalty) ||
          (net === best.net && penalty === best.penalty && candidate.shiftHours < best.candidate.shiftHours);
        if (better) best = { reservation, candidate, penalty, net, assigned };
      }
    }

    if (!best) break;
    const { reservation, candidate, penalty, assigned } = best;
    const flex = existingEventFlex(reservation.status, reservation.statusSortOrder);
    if (flex === "locked") break;
    const origin = {
      hangarId: reservation.hangarId,
      layoutId: reservation.layoutId,
      standId: reservation.standId,
      startMs: reservation.startMs,
      endMs: reservation.endMs
    };
    occ = occ.map((item) =>
      item.id === reservation.id
        ? {
            ...item,
            hangarId: candidate.hangarId,
            layoutId: candidate.layoutId,
            standId: candidate.standId,
            startMs: candidate.startMs,
            endMs: candidate.endMs,
            blockStartMs: candidate.blockStartMs,
            blockEndMs: candidate.blockEndMs
          }
        : item
    );
    reservation.hangarId = candidate.hangarId;
    reservation.layoutId = candidate.layoutId;
    reservation.standId = candidate.standId;
    reservation.startMs = candidate.startMs;
    reservation.endMs = candidate.endMs;
    reservation.blockStartMs = candidate.blockStartMs;
    reservation.blockEndMs = candidate.blockEndMs;
    adjustments.push({
      reservationId: reservation.id,
      eventId: reservation.eventId,
      placementId: reservation.placementId,
      title: reservation.title,
      label: reservation.label,
      status: reservation.status,
      flex,
      kind: candidate.kind,
      fromHangarId: origin.hangarId,
      toHangarId: candidate.hangarId,
      fromLayoutId: origin.layoutId,
      toLayoutId: candidate.layoutId,
      fromStandId: origin.standId,
      toStandId: candidate.standId,
      fromStartMs: origin.startMs,
      toStartMs: candidate.startMs,
      fromEndMs: origin.endMs,
      toEndMs: candidate.endMs,
      shiftHours: candidate.shiftHours,
      penalty,
      coversEvent: reservation.coversEvent
    });
    takeAssigned(assigned, true);
  }

  return { adjustments, placed };
}
