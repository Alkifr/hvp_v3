/** Равномерный плановый старт внутри окна [startFrom, endTo]. endTo — крайний допустимый старт. */
export function evenSpreadStartMs(params: {
  startFromMs: number;
  endToMs: number;
  itemIndex: number;
  count: number;
}): number {
  const { startFromMs, endToMs, itemIndex, count } = params;
  if (!Number.isFinite(startFromMs)) return startFromMs;
  if (!Number.isFinite(endToMs) || endToMs <= startFromMs) return startFromMs;
  if (!Number.isFinite(count) || count <= 1) return startFromMs;
  const lastIndex = Math.max(0, Math.floor(count) - 1);
  const clampedIndex = Math.max(0, Math.min(lastIndex, Math.floor(itemIndex)));
  return startFromMs + Math.round((clampedIndex * (endToMs - startFromMs)) / lastIndex);
}

/**
 * События с одним окном [startFrom, endTo] получают старты, равномерно разложенные по этому окну.
 * Порядок внутри группы совпадает с порядком во входном списке.
 */
export function evenSpreadStartsForWindows(
  jobs: ReadonlyArray<{ startFromMs: number; endToMs: number }>
): number[] {
  const groups = new Map<string, number[]>();
  jobs.forEach((job, index) => {
    const key = `${job.startFromMs}:${job.endToMs}`;
    const group = groups.get(key) ?? [];
    group.push(index);
    groups.set(key, group);
  });

  const starts = jobs.map((job) => job.startFromMs);
  for (const indexes of groups.values()) {
    indexes.forEach((jobIndex, order) => {
      const job = jobs[jobIndex]!;
      starts[jobIndex] = evenSpreadStartMs({
        startFromMs: job.startFromMs,
        endToMs: job.endToMs,
        itemIndex: order,
        count: indexes.length
      });
    });
  }
  return starts;
}
