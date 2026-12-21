export type TimedInterval = {
  start: number;
  end: number;
};

export function intervalsOverlap(a: TimedInterval, b: TimedInterval): boolean {
  return a.start < b.end && b.start < a.end;
}

function countOverlapsAgainst(interval: TimedInterval, others: TimedInterval[]): number {
  let count = 0;
  for (const other of others) {
    if (intervalsOverlap(interval, other)) count += 1;
  }
  return count;
}

/**
 * Считает только пары интервалов разных схем, которые реально пересекаются во времени.
 * Пары без пересечения в CP-SAT не нужны: фиксированные optional-interval не конфликтуют.
 */
export function countOverlappingLayoutPairs(
  hangars: Iterable<{
    newByLayout: Map<string, TimedInterval[]>;
    existingByLayout: Map<string, TimedInterval[]>;
  }>,
  limit = Number.POSITIVE_INFINITY
): number {
  let checks = 0;
  for (const hangar of hangars) {
    const layoutIds = Array.from(new Set([...hangar.newByLayout.keys(), ...hangar.existingByLayout.keys()]));
    for (let i = 0; i < layoutIds.length; i++) {
      for (let j = i + 1; j < layoutIds.length; j++) {
        const a = layoutIds[i]!;
        const b = layoutIds[j]!;
        const newA = hangar.newByLayout.get(a) ?? [];
        const newB = hangar.newByLayout.get(b) ?? [];
        const existingA = hangar.existingByLayout.get(a) ?? [];
        const existingB = hangar.existingByLayout.get(b) ?? [];
        for (const intervalA of newA) {
          checks += countOverlapsAgainst(intervalA, newB);
          checks += countOverlapsAgainst(intervalA, existingB);
          if (checks > limit) return checks;
        }
        for (const intervalB of newB) {
          checks += countOverlapsAgainst(intervalB, existingA);
          if (checks > limit) return checks;
        }
      }
    }
  }
  return checks;
}

export function fitStandAndSlotBudget(params: {
  jobCount: number;
  maxAssignments: number;
  preferredStands: number;
  preferredSlots: number;
  minStands: number;
  minSlots: number;
}): { maxStandsPerJob: number; maxSlotsPerStand: number } {
  let maxSlotsPerStand = Math.max(params.minSlots, params.preferredSlots);
  let maxStandsPerJob = Math.max(params.minStands, params.preferredStands);
  const fits = () => params.jobCount * maxStandsPerJob * maxSlotsPerStand <= params.maxAssignments;
  while (!fits() && maxSlotsPerStand > params.minSlots) maxSlotsPerStand -= 1;
  while (!fits() && maxStandsPerJob > params.minStands) maxStandsPerJob -= 1;
  if (!fits()) {
    maxStandsPerJob = 1;
    maxSlotsPerStand = Math.max(1, Math.floor(params.maxAssignments / Math.max(1, params.jobCount)));
  }
  return { maxStandsPerJob, maxSlotsPerStand };
}
