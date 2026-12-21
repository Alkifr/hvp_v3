export type DndCatalogMode = "all" | "current" | "aircraft";

export function parseDndCatalogMode(value: unknown): DndCatalogMode {
  return value === "current" || value === "aircraft" ? value : "all";
}

/** Пустой список типов на месте означает «любой борт». */
export function standAllowedAircraftTypeIds(
  links: Array<{ aircraftTypeId?: string | null } | null> | null | undefined
): string[] {
  const ids: string[] = [];
  for (const link of links ?? []) {
    const id = String(link?.aircraftTypeId ?? "").trim();
    if (id) ids.push(id);
  }
  return ids;
}

function standAcceptsType(allowedAircraftTypeIds: readonly string[], aircraftTypeId: string): boolean {
  if (allowedAircraftTypeIds.length === 0) return true;
  return Boolean(aircraftTypeId && allowedAircraftTypeIds.includes(aircraftTypeId));
}

/**
 * Пустую стоянку добавляем как drop-зону только в выбранном режиме каталога.
 * «Текущие» не добавляет пустые строки: на экране остаются схемы, где уже стоят события.
 * «Под тип» добавляет места, которые принимают выбранный тип. Уже занятые строки этим не управляются.
 */
export function dndStandIsDropZone(input: {
  mode: DndCatalogMode;
  aircraftTypeId: string;
  allowedAircraftTypeIds: readonly string[];
}): boolean {
  if (input.mode === "current") return false;
  if (input.mode === "all") return true;
  const typeId = input.aircraftTypeId.trim();
  if (!typeId) return false;
  return standAcceptsType(input.allowedAircraftTypeIds, typeId);
}
