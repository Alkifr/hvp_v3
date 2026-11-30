import { EventStatus } from "./eventStatusCatalog.js";

const INACTIVE_EVENT_STATUSES: string[] = [EventStatus.CANCELLED, EventStatus.DELETED];

export type OccupancyWindow = { startAt: Date; endAt: Date };

function asInstant(value: Date | string | null | undefined): Date | null {
  if (value == null || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/**
 * Стоянка занята непрерывно от более раннего начала до более позднего конца
 * оперативного слота и факта. Факт внутри плана стоянку не освобождает.
 * Факт, закрытый позже плана, продолжает её занимать.
 */
export function standOccupancyWindow(slot: {
  startAt: Date | string;
  endAt: Date | string;
  actualStartAt?: Date | string | null;
  actualEndAt?: Date | string | null;
}): OccupancyWindow {
  const startAt = asInstant(slot.startAt)!;
  const endAt = asInstant(slot.endAt)!;
  const actualStartAt = asInstant(slot.actualStartAt);
  const actualEndAt = asInstant(slot.actualEndAt);
  if (!actualStartAt || !actualEndAt) return { startAt, endAt };
  return {
    startAt: actualStartAt < startAt ? actualStartAt : startAt,
    endAt: actualEndAt > endAt ? actualEndAt : endAt
  };
}

/** Без права gantt:overlap клиент не включает и не снимает флаг: остаётся сохранённое значение. */
export function gateAllowOverlapRequest(requested: boolean | undefined, canAllowOverlap: boolean): boolean | undefined {
  return canAllowOverlap ? requested : undefined;
}

export type OccupancyIdentity = {
  standId?: string | null;
  layoutId?: string | null;
  startAt: Date | string;
  endAt: Date | string;
  actualStartAt?: Date | string | null;
  actualEndAt?: Date | string | null;
};

export function occupancyIdentityKey(slot: OccupancyIdentity): string {
  const window = standOccupancyWindow(slot);
  return `${slot.standId ?? ""}|${slot.layoutId ?? ""}|${window.startAt.getTime()}|${window.endAt.getTime()}`;
}

/** Та же стоянка и то же окно занятости. Порядок слотов не важен. */
export function sameStandOccupancy(before: OccupancyIdentity[], after: OccupancyIdentity[]): boolean {
  const left = before.filter((slot) => slot.standId).map(occupancyIdentityKey).sort();
  const right = after.filter((slot) => slot.standId).map(occupancyIdentityKey).sort();
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

/**
 * Пропуск проверки только на явное разрешение в этом запросе.
 * Сохранённый флаг без смены стоянки позволяет править карточку и не расширяет исключение на новое место.
 * Снятие флага всегда включает проверку.
 */
export function resolveAllowOverlap(params: {
  requested?: boolean;
  stored?: boolean;
  sameOccupancy?: boolean;
}): { skipChecks: boolean; storedValue: boolean } {
  const stored = Boolean(params.stored);
  const explicitAllow = params.requested === true;
  const clearing = params.requested === false;
  const skipChecks = explicitAllow || (stored && !clearing && params.sameOccupancy === true);
  let storedValue = stored;
  if (explicitAllow) storedValue = true;
  else if (clearing) storedValue = false;
  return { skipChecks, storedValue };
}

export async function eventHasExistingSlotOverlap(
  tx: any,
  params: { sandboxId: string | null; eventId: string }
): Promise<boolean> {
  const reservations = await tx.standReservation.findMany({
    where: { eventId: params.eventId, sandboxId: params.sandboxId },
    select: {
      standId: true,
      layoutId: true,
      startAt: true,
      endAt: true,
      layout: { select: { hangarId: true } }
    }
  });
  if (reservations.length === 0) return false;

  for (const reservation of reservations) {
    const standConflict = await tx.standReservation.findFirst({
      where: {
        sandboxId: params.sandboxId,
        standId: reservation.standId,
        eventId: { not: params.eventId },
        startAt: { lt: reservation.endAt },
        endAt: { gt: reservation.startAt },
        event: { status: { notIn: INACTIVE_EVENT_STATUSES } }
      },
      select: { id: true }
    });
    if (standConflict) return true;

    const hangarId = reservation.layout?.hangarId;
    if (!hangarId) continue;

    const layoutConflict = await tx.standReservation.findFirst({
      where: {
        sandboxId: params.sandboxId,
        eventId: { not: params.eventId },
        layoutId: { not: reservation.layoutId },
        startAt: { lt: reservation.endAt },
        endAt: { gt: reservation.startAt },
        layout: { hangarId },
        event: { status: { notIn: INACTIVE_EVENT_STATUSES } }
      },
      select: { id: true }
    });
    if (layoutConflict) return true;
  }

  return false;
}
