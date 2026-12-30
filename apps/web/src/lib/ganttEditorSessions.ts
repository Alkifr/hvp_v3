export type LaborDraftMap = Record<string, string>;

export type GanttEditorSession<TDraft extends { id?: string }, TTow> = {
  key: string;
  eventId: string | null;
  draft: TDraft;
  original: TDraft;
  towRows: TTow[];
  towBaseline: TTow[];
  changeReason: string;
  changeReasonIds: string[];
  copyFromTitle: string | null;
  remoteHint: boolean;
  saveError: string | null;
  laborDraft: LaborDraftMap | null;
  laborDirty: boolean;
  unsavedCount: number;
  summary: string;
};

export function eventEditorSessionKey(eventId: string): string {
  return `event:${eventId}`;
}

export function localEditorSessionKey(kind: "new" | "copy", nonce: number): string {
  return `${kind}:${nonce}`;
}

export function parkEditorSession<T extends { key: string }>(parked: T[], session: T): T[] {
  return [...parked.filter((item) => item.key !== session.key), session];
}

export function takeParkedSession<T extends { key: string }>(
  parked: T[],
  key: string
): { session: T | null; parked: T[] } {
  const session = parked.find((item) => item.key === key) ?? null;
  if (!session) return { session: null, parked };
  return { session, parked: parked.filter((item) => item.key !== key) };
}

export function findParkedByEventId<T extends { eventId: string | null }>(
  parked: T[],
  eventId: string
): T | undefined {
  return parked.find((item) => item.eventId === eventId);
}

export function findParkedNewSession<T extends { eventId: string | null; copyFromTitle: string | null }>(
  parked: T[]
): T | undefined {
  return parked.find((item) => !item.eventId && !item.copyFromTitle);
}

export function parkedEventIds<T extends { eventId: string | null }>(parked: T[]): string[] {
  return parked.map((item) => item.eventId).filter((id): id is string => Boolean(id));
}

export function parkedDirtyEventIds<T extends { eventId: string | null; unsavedCount: number }>(
  parked: T[]
): string[] {
  return parked
    .filter((item) => item.eventId && item.unsavedCount > 0)
    .map((item) => item.eventId as string);
}

export function parkedHasUnsaved<T extends { unsavedCount: number }>(parked: T[]): boolean {
  return parked.some((item) => item.unsavedCount > 0);
}

export function unsavedEditorCount(parts: {
  eventDiffCount: number;
  laborDirty: boolean;
  towDirty: boolean;
  hasEventId: boolean;
}): number {
  return parts.eventDiffCount + (parts.hasEventId && parts.laborDirty ? 1 : 0) + (parts.towDirty ? 1 : 0);
}

export function collapsedUnsavedLabel(unsavedCount: number): string {
  return `Не сохранено: ${unsavedCount}`;
}

export function closeParkedConfirmMessage(summary: string, unsavedCount: number): string {
  return `Закрыть карточку «${summary}»? Несохранённых изменений: ${unsavedCount}.`;
}

export function sandboxSwitchConfirmMessage(dirtyCount: number): string {
  return `Есть несохранённые карточки: ${dirtyCount}. Сменить контур и закрыть их?`;
}

export function markParkedRemoteHint<T extends { eventId: string | null; remoteHint: boolean }>(
  parked: T[],
  eventId: string
): T[] {
  let changed = false;
  const next = parked.map((item) => {
    if (item.eventId !== eventId || item.remoteHint) return item;
    changed = true;
    return { ...item, remoteHint: true };
  });
  return changed ? next : parked;
}
