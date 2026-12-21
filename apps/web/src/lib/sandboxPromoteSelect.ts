export type PromoteSelectCategory = "newOnly" | "conflictSameStand" | "cancelled";

/** Конфликт места перенести нельзя. Новые и отменённые события можно выбрать, в том числе все сразу. */
export function promoteEventSelectable(category: PromoteSelectCategory): boolean {
  return category !== "conflictSameStand";
}

export function defaultPromoteSelection(
  items: ReadonlyArray<{ sandboxEventId: string; category: PromoteSelectCategory }>
): Record<string, boolean> {
  const next: Record<string, boolean> = {};
  for (const item of items) next[item.sandboxEventId] = item.category === "newOnly";
  return next;
}

export function selectAllPromoteEvents(
  items: ReadonlyArray<{ sandboxEventId: string; category: PromoteSelectCategory }>,
  selected: boolean
): Record<string, boolean> {
  const next: Record<string, boolean> = {};
  for (const item of items) next[item.sandboxEventId] = selected && promoteEventSelectable(item.category);
  return next;
}
