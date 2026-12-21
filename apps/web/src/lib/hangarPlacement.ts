export const VIRTUAL_HANGAR_LABEL = "виртуальная площадка";
export const VIRTUAL_HANGAR_LABEL_TITLE = "Виртуальная площадка";
export const VIRTUAL_HANGAR_NO_PLACEMENT =
  "Виртуальная площадка не участвует в расстановке. Событие можно привязать к площадке без места.";

export function hangarAllowsStandPlacement(
  hangar: { isPhysical?: boolean | null } | null | undefined
): boolean {
  return hangar != null && hangar.isPhysical !== false;
}

export function hangarIsMassPlacementCandidate(hangar: {
  isActive?: boolean | null;
  isPhysical?: boolean | null;
}): boolean {
  return hangar.isActive !== false && hangarAllowsStandPlacement(hangar);
}

export function hangarFilterLabel(hangar: { name: string; isPhysical?: boolean | null }): string {
  return hangar.isPhysical === false ? `${hangar.name} (${VIRTUAL_HANGAR_LABEL})` : hangar.name;
}
