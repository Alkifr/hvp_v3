export const DEADLINE_SLOT_HINT = "Дата начала слота позже DeadLine.";

/** Тип события — C-check. Слот позже DeadLine предупреждает только у таких событий. */
export function isCCheckType(type: { code?: string | null; name?: string | null } | null | undefined): boolean {
  return [type?.code, type?.name].some((value) => {
    const compact = (value ?? "").toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, "");
    if (compact === "c" || compact === "с") return true;
    return compact.includes("ccheck") || compact.includes("счек") || compact.includes("сичек");
  });
}

/** Календарный день начала оперативного слота позже DeadLine. Время не учитывается. */
export function slotStartAfterDeadline(startAtLocal: string, deadlineLocal: string): boolean {
  const startDay = startAtLocal.slice(0, 10);
  const deadlineDay = deadlineLocal.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDay) || !/^\d{4}-\d{2}-\d{2}$/.test(deadlineDay)) return false;
  return startDay > deadlineDay;
}
