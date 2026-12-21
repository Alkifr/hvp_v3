/** Виртуальная площадка (`isPhysical === false`) в расстановке по местам не участвует. */
export const VIRTUAL_HANGAR_NO_PLACEMENT = "Виртуальная площадка не участвует в расстановке";

export function hangarAllowsStandPlacement(
  hangar: { isPhysical?: boolean | null } | null | undefined
): boolean {
  return hangar != null && hangar.isPhysical !== false;
}

/** Ангары, среди которых массовое планирование ищет места. */
export function hangarIsMassPlacementCandidate(hangar: {
  isActive?: boolean | null;
  isPhysical?: boolean | null;
}): boolean {
  return hangar.isActive !== false && hangarAllowsStandPlacement(hangar);
}
