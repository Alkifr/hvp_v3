export type BusyInterval = { start: number; end: number };

export function overlapsMs(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && aEnd > bStart;
}

export function isEventStartFree(
  busy: Array<BusyInterval>,
  eventStart: number,
  eventDurationMs: number,
  towBeforeMs: number,
  towAfterMs: number
): boolean {
  const blockStart = eventStart - towBeforeMs;
  const blockEnd = eventStart + eventDurationMs + towAfterMs;
  return !busy.some((block) => overlapsMs(blockStart, blockEnd, block.start, block.end));
}

export function findFirstEventStart(
  busy: Array<BusyInterval>,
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

/** Самый поздний допустимый старт в окне [minEventStart, maxEventStart]. */
export function findLatestEventStart(
  busy: Array<BusyInterval>,
  minEventStart: number,
  maxEventStart: number,
  eventDurationMs: number,
  towBeforeMs: number,
  towAfterMs: number
): number | null {
  if (minEventStart > maxEventStart) return null;
  const blocks = [...busy].sort((a, b) => a.start - b.start);
  let candidate = maxEventStart;
  for (let guard = 0; guard < 10_000 && candidate >= minEventStart; guard += 1) {
    if (isEventStartFree(blocks, candidate, eventDurationMs, towBeforeMs, towAfterMs)) return candidate;
    const blockStart = candidate - towBeforeMs;
    const blockEnd = candidate + eventDurationMs + towAfterMs;
    let next = candidate - 1;
    for (const block of blocks) {
      if (!overlapsMs(blockStart, blockEnd, block.start, block.end)) continue;
      const shifted = block.start - eventDurationMs - towAfterMs;
      if (shifted < next) next = shifted;
    }
    if (next >= candidate) next = candidate - 1;
    candidate = next;
  }
  return null;
}

export function findMassPlacementStart(
  busy: Array<BusyInterval>,
  intendedStart: number,
  startFromMs: number,
  eventDurationMs: number,
  maxEventStartMs: number,
  towBeforeMs: number,
  towAfterMs: number,
  spreadEvenly: boolean
): number | null {
  const slot = findFirstEventStart(busy, intendedStart, eventDurationMs, maxEventStartMs, towBeforeMs, towAfterMs);
  if (slot != null && slot <= maxEventStartMs) return slot;
  if (!spreadEvenly || intendedStart <= startFromMs) return null;
  return findLatestEventStart(
    busy,
    startFromMs,
    Math.min(maxEventStartMs, intendedStart - 1),
    eventDurationMs,
    towBeforeMs,
    towAfterMs
  );
}
