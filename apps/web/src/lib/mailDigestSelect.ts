export type DigestSelectKind = "added" | "moved" | "cancelled";

export type DigestSelectRow = {
  eventId: string;
  kind: DigestSelectKind;
};

export function defaultDigestSelection(rows: ReadonlyArray<DigestSelectRow>): Record<string, boolean> {
  const next: Record<string, boolean> = {};
  for (const row of rows) next[row.eventId] = true;
  return next;
}

export function selectedDigestEventIds(
  rows: ReadonlyArray<DigestSelectRow>,
  selected: Record<string, boolean>
): string[] {
  return rows.filter((row) => selected[row.eventId]).map((row) => row.eventId);
}

export function setDigestSelectionAll(
  rows: ReadonlyArray<DigestSelectRow>,
  selected: boolean,
  current?: Record<string, boolean>
): Record<string, boolean> {
  const next: Record<string, boolean> = { ...(current ?? {}) };
  for (const row of rows) next[row.eventId] = selected;
  return next;
}

export function setDigestSelectionByKind(
  rows: ReadonlyArray<DigestSelectRow>,
  selected: Record<string, boolean>,
  kind: DigestSelectKind,
  on: boolean
): Record<string, boolean> {
  const next = { ...selected };
  for (const row of rows) {
    if (row.kind === kind) next[row.eventId] = on;
  }
  return next;
}

export function digestKindFullySelected(
  rows: ReadonlyArray<DigestSelectRow>,
  selected: Record<string, boolean>,
  kind: DigestSelectKind
): boolean {
  const subset = rows.filter((row) => row.kind === kind);
  return subset.length > 0 && subset.every((row) => selected[row.eventId]);
}
