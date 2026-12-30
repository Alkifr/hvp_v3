/**
 * Колонка «занятие МС» нужна, когда борт после движения встаёт на перрон.
 * Стоянка в ангаре и закатка на место в ангаре колонку не заполняют.
 */

function text(value: string | null | undefined): string {
  return String(value ?? "").trim();
}

function isApronStandLabel(label: string | null | undefined): boolean {
  const value = text(label).toLowerCase().replace(/ё/g, "е");
  return value === "мс" || value === "mc";
}

export function fillsStandOccupancy(input: {
  hasTow: boolean;
  direction?: string | null;
  directionLabel?: string | null;
  toStand?: string | null;
}): boolean {
  if (!input.hasTow) return false;
  const direction = text(input.direction).toUpperCase();
  const label = text(input.directionLabel).toLowerCase().replace(/ё/g, "е");
  if (direction === "IN" || label === "закатка") return false;
  if (direction === "OUT" || label === "выкатка") return true;
  const toStand = text(input.toStand);
  return Boolean(toStand) && isApronStandLabel(toStand);
}
