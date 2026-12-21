import { EventStatus } from "./eventStatusCatalog.js";
import { firstHoldBlock, spaceHoldConflictMessage, type SpaceHoldSpan } from "./spaceHold.js";

const INACTIVE = new Set<string>([EventStatus.CANCELLED, EventStatus.DELETED]);

export function eventIsInactive(status: string | null | undefined): boolean {
  return INACTIVE.has(String(status ?? ""));
}

export function rangesOverlap(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean {
  return aStart < bEnd && aEnd > bStart;
}

export type PromoteReservation = {
  eventId: string;
  standId: string;
  layoutId: string;
  hangarId: string | null;
  startAt: Date;
  endAt: Date;
};

export type PromoteConflict = {
  prodEventId: string;
  title: string;
  aircraftLabel: string;
  standCode: string | null;
  startAt: string;
  endAt: string;
};

type IndexedProdReservation = PromoteReservation & {
  title: string;
  aircraftLabel: string;
  standCode: string | null;
};

function pushIndex<T>(map: Map<string, T[]>, key: string, value: T) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export type PromoteConflictIndex = {
  byStand: Map<string, IndexedProdReservation[]>;
  byHangar: Map<string, IndexedProdReservation[]>;
};

export function indexPromoteReservations(prodReservations: readonly IndexedProdReservation[]): PromoteConflictIndex {
  const byStand = new Map<string, IndexedProdReservation[]>();
  const byHangar = new Map<string, IndexedProdReservation[]>();
  for (const reservation of prodReservations) {
    pushIndex(byStand, reservation.standId, reservation);
    if (reservation.hangarId) pushIndex(byHangar, reservation.hangarId, reservation);
  }
  return { byStand, byHangar };
}

/** Конфликты места и схемы: индекс по месту и ангару вместо полного перебора прода. */
function isPromoteConflictIndex(
  value: readonly IndexedProdReservation[] | PromoteConflictIndex
): value is PromoteConflictIndex {
  return !Array.isArray(value);
}

export function findPromoteConflicts(
  sandboxReservations: readonly PromoteReservation[],
  prodReservations: readonly IndexedProdReservation[] | PromoteConflictIndex
): PromoteConflict[] {
  if (sandboxReservations.length === 0) return [];
  const index = isPromoteConflictIndex(prodReservations)
    ? prodReservations
    : indexPromoteReservations(prodReservations);
  if (index.byStand.size === 0 && index.byHangar.size === 0) return [];
  const { byStand, byHangar } = index;

  const seen = new Set<string>();
  const conflicts: PromoteConflict[] = [];
  for (const sandbox of sandboxReservations) {
    const candidates = [
      ...(byStand.get(sandbox.standId) ?? []),
      ...(sandbox.hangarId ? byHangar.get(sandbox.hangarId) ?? [] : [])
    ];
    for (const prod of candidates) {
      if (seen.has(prod.eventId)) continue;
      if (!rangesOverlap(sandbox.startAt, sandbox.endAt, prod.startAt, prod.endAt)) continue;
      const sameStand = sandbox.standId === prod.standId;
      const layoutClash = Boolean(
        sandbox.hangarId && prod.hangarId && sandbox.hangarId === prod.hangarId && sandbox.layoutId !== prod.layoutId
      );
      if (!sameStand && !layoutClash) continue;
      seen.add(prod.eventId);
      conflicts.push({
        prodEventId: prod.eventId,
        title: prod.title,
        aircraftLabel: prod.aircraftLabel,
        standCode: prod.standCode,
        startAt: prod.startAt.toISOString(),
        endAt: prod.endAt.toISOString()
      });
    }
  }
  return conflicts;
}

export type PromoteHold = SpaceHoldSpan;

export type OccupancyIndex = {
  byStand: Map<string, PromoteReservation[]>;
  byHangar: Map<string, PromoteReservation[]>;
};

export function indexOccupancyReservations(prodReservations: readonly PromoteReservation[]): OccupancyIndex {
  const byStand = new Map<string, PromoteReservation[]>();
  const byHangar = new Map<string, PromoteReservation[]>();
  for (const reservation of prodReservations) {
    pushIndex(byStand, reservation.standId, reservation);
    if (reservation.hangarId) pushIndex(byHangar, reservation.hangarId, reservation);
  }
  return { byStand, byHangar };
}

function isOccupancyIndex(
  value: readonly PromoteReservation[] | OccupancyIndex
): value is OccupancyIndex {
  return !Array.isArray(value);
}

export function promoteReservationBlockMessage(
  reservation: PromoteReservation,
  prodReservations: readonly PromoteReservation[] | OccupancyIndex,
  holds: readonly PromoteHold[]
): string | null {
  const index = isOccupancyIndex(prodReservations)
    ? prodReservations
    : indexOccupancyReservations(prodReservations);
  const candidates = [
    ...(index.byStand.get(reservation.standId) ?? []),
    ...(reservation.hangarId ? index.byHangar.get(reservation.hangarId) ?? [] : [])
  ];
  const seen = new Set<PromoteReservation>();
  for (const prod of candidates) {
    if (seen.has(prod)) continue;
    seen.add(prod);
    if (!rangesOverlap(reservation.startAt, reservation.endAt, prod.startAt, prod.endAt)) continue;
    if (prod.standId === reservation.standId) return "Перенос отменён: место уже занято в рабочем контуре";
    if (
      reservation.hangarId &&
      prod.hangarId === reservation.hangarId &&
      prod.layoutId !== reservation.layoutId
    ) {
      return "Перенос отменён: в ангаре уже используется другая схема";
    }
  }
  if (!reservation.hangarId) return null;
  const hit = firstHoldBlock([...holds], {
    hangarId: reservation.hangarId,
    layoutId: reservation.layoutId,
    standId: reservation.standId
  }, reservation.startAt, reservation.endAt);
  return hit ? `Перенос отменён: ${spaceHoldConflictMessage(hit.hold, hit.kind)}` : null;
}

export async function createManyInChunks<T>(
  write: (chunk: T[]) => Promise<unknown>,
  rows: readonly T[],
  size = 400
): Promise<void> {
  for (let index = 0; index < rows.length; index += size) {
    await write(rows.slice(index, index + size));
  }
}
