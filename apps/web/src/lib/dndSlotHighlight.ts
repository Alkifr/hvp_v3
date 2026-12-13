import { rangesOverlap } from "./ganttVirtualize";

/** Окно на шкале. Конец не входит в интервал. */
export type DndSlotWindow = { startMs: number; endMs: number };

export type DndSlotOccupant = {
  eventId: string;
  hangarId: string;
  layoutId: string;
  standId: string;
  startMs: number;
  endMs: number;
};

export type DndSlotStand = {
  standId: string;
  hangarId: string;
  layoutId: string;
  /** Пустой список — место принимает любой тип ВС. */
  allowedAircraftTypeIds: string[];
};

export type DndSlotDrag = {
  aircraftTypeId: string;
  durationMs: number;
  /** Фактические даты не едут за призраком: бронь станет объединением нового плана и факта. */
  actualStartMs: number | null;
  actualEndMs: number | null;
};

export type DndPackMember = {
  eventId: string;
  aircraftTypeId: string;
  startMs: number;
  endMs: number;
  actualStartMs: number | null;
  actualEndMs: number | null;
};

export type DndStandSlots = { standId: string; intervals: DndSlotWindow[] };

function finiteWindow(startMs: number, endMs: number): DndSlotWindow | null {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
  return { startMs, endMs };
}

/** Как сервер: факт учитывается только парой и расширяет план до более раннего начала и более позднего конца. */
export function occupancyWindow(
  startMs: number,
  endMs: number,
  actualStartMs: number | null,
  actualEndMs: number | null
): DndSlotWindow | null {
  const plan = finiteWindow(startMs, endMs);
  if (!plan) return null;
  const actual = finiteWindow(actualStartMs ?? NaN, actualEndMs ?? NaN);
  if (!actual) return plan;
  return { startMs: Math.min(plan.startMs, actual.startMs), endMs: Math.max(plan.endMs, actual.endMs) };
}

export function standAllowsAircraftType(allowedAircraftTypeIds: string[], aircraftTypeId: string): boolean {
  if (allowedAircraftTypeIds.length === 0) return true;
  return Boolean(aircraftTypeId && allowedAircraftTypeIds.includes(aircraftTypeId));
}

function mergeWindows(windows: DndSlotWindow[]): DndSlotWindow[] {
  const sorted = windows
    .filter((window) => window.endMs > window.startMs)
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const merged: DndSlotWindow[] = [];
  for (const window of sorted) {
    const last = merged[merged.length - 1];
    if (!last || window.startMs > last.endMs) merged.push({ startMs: window.startMs, endMs: window.endMs });
    else last.endMs = Math.max(last.endMs, window.endMs);
  }
  return merged;
}

function gapLength(gap: { startMs: number; endMs: number }): number {
  if (!Number.isFinite(gap.startMs) || !Number.isFinite(gap.endMs)) return Number.POSITIVE_INFINITY;
  return gap.endMs - gap.startMs;
}

/** В щель помещается план целиком, а фиксированный факт не торчит за её края. */
function gapFitsDrag(gap: { startMs: number; endMs: number }, drag: DndSlotDrag): boolean {
  if (!(gapLength(gap) >= drag.durationMs)) return false;
  const actual = finiteWindow(drag.actualStartMs ?? NaN, drag.actualEndMs ?? NaN);
  if (!actual) return true;
  return actual.startMs >= gap.startMs && actual.endMs <= gap.endMs;
}

function clipToView(gap: { startMs: number; endMs: number }, viewStartMs: number, viewEndMs: number): DndSlotWindow | null {
  const startMs = Math.max(gap.startMs, viewStartMs);
  const endMs = Math.min(gap.endMs, viewEndMs);
  return finiteWindow(startMs, endMs);
}

/**
 * Свободные куски стоянки, куда полоса события ложится целиком.
 * Чужая схема того же ангара закрывает стоянку, даже если само место пустое.
 * Ведущий и замыкающий куски считаются открытыми за края видимого периода.
 */
export function singleEventFreeSlots(params: {
  drag: DndSlotDrag;
  stands: DndSlotStand[];
  occupants: DndSlotOccupant[];
  viewStartMs: number;
  viewEndMs: number;
}): DndStandSlots[] {
  const { drag, stands, occupants, viewStartMs, viewEndMs } = params;
  if (!(drag.durationMs > 0) || !(viewEndMs > viewStartMs)) return [];

  const illegalByLayout = new Map<string, DndSlotWindow[]>();
  const busyByStand = new Map<string, DndSlotWindow[]>();
  for (const occupant of occupants) {
    const window = finiteWindow(occupant.startMs, occupant.endMs);
    if (!window || !occupant.hangarId || !occupant.layoutId || !occupant.standId) continue;
    const standBusy = busyByStand.get(occupant.standId) ?? [];
    standBusy.push(window);
    busyByStand.set(occupant.standId, standBusy);
  }

  const layoutsByHangar = new Map<string, Set<string>>();
  for (const stand of stands) {
    const layouts = layoutsByHangar.get(stand.hangarId) ?? new Set<string>();
    layouts.add(stand.layoutId);
    layoutsByHangar.set(stand.hangarId, layouts);
  }
  for (const [hangarId, layouts] of layoutsByHangar) {
    for (const layoutId of layouts) {
      const illegal: DndSlotWindow[] = [];
      for (const occupant of occupants) {
        if (occupant.hangarId !== hangarId || occupant.layoutId === layoutId) continue;
        const window = finiteWindow(occupant.startMs, occupant.endMs);
        if (window) illegal.push(window);
      }
      illegalByLayout.set(`${hangarId}|${layoutId}`, mergeWindows(illegal));
    }
  }

  const result: DndStandSlots[] = [];
  for (const stand of stands) {
    if (!standAllowsAircraftType(stand.allowedAircraftTypeIds, drag.aircraftTypeId)) continue;
    const blocked = mergeWindows([
      ...(busyByStand.get(stand.standId) ?? []),
      ...(illegalByLayout.get(`${stand.hangarId}|${stand.layoutId}`) ?? [])
    ]);
    const gaps: Array<{ startMs: number; endMs: number }> = [];
    let cursor = Number.NEGATIVE_INFINITY;
    for (const block of blocked) {
      if (block.startMs > cursor) gaps.push({ startMs: cursor, endMs: block.startMs });
      cursor = Math.max(cursor, block.endMs);
    }
    gaps.push({ startMs: cursor, endMs: Number.POSITIVE_INFINITY });

    const intervals: DndSlotWindow[] = [];
    for (const gap of gaps) {
      if (!gapFitsDrag(gap, drag)) continue;
      const visible = clipToView(gap, viewStartMs, viewEndMs);
      if (visible) intervals.push(visible);
    }
    if (intervals.length > 0) result.push({ standId: stand.standId, intervals });
  }
  return result;
}

function windowsOverlap(a: DndSlotWindow, b: DndSlotWindow): boolean {
  return rangesOverlap(a.startMs, a.endMs, b.startMs, b.endMs);
}

/**
 * Пачка садится в один ангар одной схемой: сервер не кладёт её на строку под курсором.
 * Зелёные окна — стоянки выбранной схемы на время каждого события пачки.
 * Схемы, которые не вмещают пачку целиком, не подсвечиваются.
 * Если в ангаре уже действует одна схема, другие варианты не рассматриваются.
 */
export function packFreeSlots(params: {
  hangarId: string;
  members: DndPackMember[];
  stands: DndSlotStand[];
  occupants: DndSlotOccupant[];
}): DndStandSlots[] {
  const hangarStands = params.stands.filter((stand) => stand.hangarId === params.hangarId);
  const members = params.members
    .map((member) => {
      const plan = finiteWindow(member.startMs, member.endMs);
      const occupied = occupancyWindow(member.startMs, member.endMs, member.actualStartMs, member.actualEndMs);
      if (!plan || !occupied) return null;
      return { ...member, plan, occupied };
    })
    .filter((member): member is DndPackMember & { plan: DndSlotWindow; occupied: DndSlotWindow } => Boolean(member))
    .sort((a, b) => a.occupied.startMs - b.occupied.startMs || a.eventId.localeCompare(b.eventId));
  if (members.length === 0 || hangarStands.length === 0) return [];

  const hangarOccupants = params.occupants.filter((occupant) => occupant.hangarId === params.hangarId);
  const activeLayoutIds = new Set<string>();
  for (const member of members) {
    for (const occupant of hangarOccupants) {
      if (!windowsOverlap(member.occupied, occupant)) continue;
      if (occupant.layoutId) activeLayoutIds.add(occupant.layoutId);
    }
  }
  if (activeLayoutIds.size > 1) return [];

  const layouts = Array.from(new Set(hangarStands.map((stand) => stand.layoutId)))
    .filter((layoutId) => activeLayoutIds.size === 0 || activeLayoutIds.has(layoutId))
    .sort((a, b) => a.localeCompare(b));

  const assignments: DndStandSlots[][] = [];
  for (const layoutId of layouts) {
    const stands = hangarStands
      .filter((stand) => stand.layoutId === layoutId)
      .sort((a, b) => {
        const specific = Number(b.allowedAircraftTypeIds.length > 0) - Number(a.allowedAircraftTypeIds.length > 0);
        if (specific !== 0) return specific;
        return a.standId.localeCompare(b.standId);
      });
    const taken: DndSlotWindow[][] = stands.map(() => []);
    const placed = new Map<string, DndSlotWindow[]>();
    let ok = true;
    for (const member of members) {
      const layoutBlocked = hangarOccupants.some(
        (occupant) => occupant.layoutId !== layoutId && windowsOverlap(member.occupied, occupant)
      );
      if (layoutBlocked) {
        ok = false;
        break;
      }
      const standIndex = stands.findIndex((stand, index) => {
        if (!standAllowsAircraftType(stand.allowedAircraftTypeIds, member.aircraftTypeId)) return false;
        const busy = hangarOccupants.some(
          (occupant) => occupant.standId === stand.standId && windowsOverlap(member.occupied, occupant)
        );
        if (busy) return false;
        return !taken[index]!.some((prior) => windowsOverlap(member.occupied, prior));
      });
      if (standIndex < 0) {
        ok = false;
        break;
      }
      const stand = stands[standIndex]!;
      taken[standIndex]!.push(member.occupied);
      const intervals = placed.get(stand.standId) ?? [];
      intervals.push(member.plan);
      placed.set(stand.standId, intervals);
    }
    if (!ok) continue;
    assignments.push(
      Array.from(placed.entries()).map(([standId, intervals]) => ({
        standId,
        intervals: mergeWindows(intervals)
      }))
    );
  }
  if (assignments.length === 0) return [];

  const byStand = new Map<string, DndSlotWindow[]>();
  for (const assignment of assignments) {
    for (const row of assignment) {
      const intervals = byStand.get(row.standId) ?? [];
      intervals.push(...row.intervals);
      byStand.set(row.standId, mergeWindows(intervals));
    }
  }
  return Array.from(byStand.entries()).map(([standId, intervals]) => ({ standId, intervals }));
}
