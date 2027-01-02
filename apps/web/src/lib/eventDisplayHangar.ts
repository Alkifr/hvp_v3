/** Ангар и место карточки: последняя постановка в ангар, иначе этап вне ангара. */

export type DisplayHangarStage = {
  origin?: "MANUAL" | "AUTO_GAP" | string | null;
  hangarId?: string | null;
  layoutId?: string | null;
  standId?: string | null;
  hangarName?: string | null;
  hangarIsApron?: boolean | null;
  startAt?: Date | string | null;
  sortOrder?: number | null;
};

function text(value: string | null | undefined): string {
  return String(value ?? "").trim();
}

function startMs(value: Date | string | null | undefined): number {
  if (!value) return 0;
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : 0;
}

/** Этап вне ангара: автоматический разрыв, пустой ангар, перрон или площадка «Без ангара». */
export function stageOutsideHangar(stage: DisplayHangarStage): boolean {
  if (stage.origin === "AUTO_GAP") return true;
  if (stage.hangarIsApron === true) return true;
  if (/без ангара/i.test(text(stage.hangarName))) return true;
  return !text(stage.hangarId);
}

function compareStages(a: DisplayHangarStage, b: DisplayHangarStage): number {
  const byStart = startMs(a.startAt) - startMs(b.startAt);
  if (byStart) return byStart;
  return (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
}

/**
 * Если борт хотя бы раз стоит в ангаре, берётся последняя такая постановка.
 * Слот, который начинается вне ангара, показывает ангар этапа постановки.
 * Более поздняя перестановка в другой ангар заменяет этот ангар.
 * «Без ангара» остаётся только когда борт в ангар не встаёт.
 */
export function pickEventDisplayStage<T extends DisplayHangarStage>(stages: readonly T[]): T | null {
  if (!stages.length) return null;
  const sorted = [...stages].sort(compareStages);
  let lastHangar: T | null = null;
  for (const stage of sorted) {
    if (!stageOutsideHangar(stage)) lastHangar = stage;
  }
  return lastHangar ?? sorted[0] ?? null;
}

export type HangarFlag = { id: string; name?: string | null; isApron?: boolean | null };

export type EventHangarSource = {
  hangar?: { id?: string | null; name?: string | null; isApron?: boolean | null } | null;
  layout?: { id?: string | null } | null;
  reservation?: { stand?: { id?: string | null } | null } | null;
  placements?: Array<{
    origin?: "MANUAL" | "AUTO_GAP" | string | null;
    hangarId?: string | null;
    layoutId?: string | null;
    standId?: string | null;
    sortOrder?: number | null;
    startAt?: string | null;
    hangar?: { id?: string | null; name?: string | null; isApron?: boolean | null } | null;
    layout?: { id?: string | null; hangarId?: string | null } | null;
    stand?: { id?: string | null } | null;
  }> | null;
};

export type PlacementDraftHangarSource = {
  origin?: "MANUAL" | "AUTO_GAP" | string | null;
  hangarId?: string | null;
  layoutId?: string | null;
  standId?: string | null;
  startAtLocal?: string | null;
};

export function eventCardHangarFields(event: EventHangarSource): { hangarId: string; layoutId: string; standId: string } {
  const stages = (event.placements ?? []).map((placement, index) => ({
    origin: placement.origin,
    hangarId: placement.hangarId ?? placement.hangar?.id ?? placement.layout?.hangarId ?? "",
    layoutId: placement.layoutId ?? placement.layout?.id ?? "",
    standId: placement.standId ?? placement.stand?.id ?? "",
    hangarName: placement.hangar?.name ?? "",
    hangarIsApron: placement.hangar?.isApron === true,
    startAt: placement.startAt,
    sortOrder: placement.sortOrder ?? index
  }));
  const picked = pickEventDisplayStage(stages);
  if (picked) {
    return {
      hangarId: text(picked.hangarId),
      layoutId: text(picked.layoutId),
      standId: text(picked.standId)
    };
  }
  return {
    hangarId: text(event.hangar?.id),
    layoutId: text(event.layout?.id),
    standId: text(event.reservation?.stand?.id)
  };
}

export function draftDisplayHangarFields(
  placements: readonly PlacementDraftHangarSource[],
  hangars: readonly HangarFlag[]
): { hangarId: string; layoutId: string; standId: string } | null {
  const hangarById = new Map(hangars.map((hangar) => [hangar.id, hangar]));
  const stages = placements.map((placement, index) => {
    const hangar = placement.hangarId ? hangarById.get(placement.hangarId) : undefined;
    return {
      origin: placement.origin,
      hangarId: placement.hangarId ?? "",
      layoutId: placement.layoutId ?? "",
      standId: placement.standId ?? "",
      hangarName: hangar?.name ?? "",
      hangarIsApron: hangar?.isApron === true,
      startAt: placement.startAtLocal,
      sortOrder: index
    };
  });
  const picked = pickEventDisplayStage(stages);
  if (!picked) return null;
  return {
    hangarId: text(picked.hangarId),
    layoutId: text(picked.layoutId),
    standId: text(picked.standId)
  };
}
