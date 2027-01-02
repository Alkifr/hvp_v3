/** Ангар и место карточки и реестра буксировок: последняя постановка в ангар, иначе этап вне ангара. */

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
