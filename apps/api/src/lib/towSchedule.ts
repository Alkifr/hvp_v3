/** Начало буксировки не раньше начала события. Выкатка может начаться в момент окончания ТО и позже. */
export function towStartsBeforeEvent(towStart: Date, eventStart: Date): boolean {
  return towStart.getTime() < eventStart.getTime();
}

/** Событие в окне плана: само ТО, размещение или буксировка, в том числе после окончания ТО. */
export function towEventsInPeriodOr(from: Date, to: Date) {
  return [
    { startAt: { lt: to }, endAt: { gt: from } },
    { actualStartAt: { lt: to }, actualEndAt: { gt: from } },
    { placements: { some: { startAt: { lt: to }, endAt: { gt: from } } } },
    { placements: { some: { actualStartAt: { lt: to }, actualEndAt: { gt: from } } } },
    { towSegments: { some: { startAt: { lte: to }, endAt: { gt: from } } } }
  ];
}

/** Буксировка попадает в окно, включая начало ровно на правой границе. */
export function towIntersectsPeriod(startAt: Date, endAt: Date, from: Date, to: Date): boolean {
  return startAt.getTime() <= to.getTime() && endAt.getTime() > from.getTime();
}
