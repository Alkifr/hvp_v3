export type StandCatalogStand = {
  id: string;
  hangarId: string;
  layoutId: string;
  allowedAircraftTypeIds: readonly string[];
};

export type StandCatalogSource = {
  id?: string | null;
  layout?: { id?: string | null; hangar?: { id?: string | null } | null } | null;
  aircraftTypeIds?: readonly string[] | null;
  allowedAircraftTypes?: Array<{
    aircraftTypeId?: string | null;
    aircraftType?: { id?: string | null } | null;
  } | null> | null;
};

/** Пустой список типов на месте означает «любой борт». */
export function standAcceptsAircraftType(allowedAircraftTypeIds: readonly string[], aircraftTypeId: string): boolean {
  if (!aircraftTypeId) return true;
  if (allowedAircraftTypeIds.length === 0) return true;
  return allowedAircraftTypeIds.includes(aircraftTypeId);
}

export function standCatalogStand(row: StandCatalogSource): StandCatalogStand {
  const fromLinks = (row.allowedAircraftTypes ?? [])
    .map((link) => String(link?.aircraftType?.id ?? link?.aircraftTypeId ?? "").trim())
    .filter(Boolean);
  const explicit = (row.aircraftTypeIds ?? []).map((id) => String(id).trim()).filter(Boolean);
  return {
    id: String(row.id ?? ""),
    hangarId: String(row.layout?.hangar?.id ?? ""),
    layoutId: String(row.layout?.id ?? ""),
    allowedAircraftTypeIds: explicit.length > 0 ? explicit : fromLinks
  };
}

export function filterStandCatalog(input: {
  stands: readonly StandCatalogStand[];
  aircraftTypeId: string;
  hangarId: string;
  layoutId: string;
}): {
  restrictHangars: boolean;
  hangarIds: Set<string>;
  layoutIds: Set<string>;
  standIds: Set<string>;
} {
  const typeId = input.aircraftTypeId.trim();
  const matching = typeId
    ? input.stands.filter((stand) => standAcceptsAircraftType(stand.allowedAircraftTypeIds, typeId))
    : input.stands;
  const inHangar = matching.filter((stand) => !input.hangarId || stand.hangarId === input.hangarId);
  const visible = inHangar.filter((stand) => !input.layoutId || stand.layoutId === input.layoutId);
  return {
    restrictHangars: Boolean(typeId),
    hangarIds: new Set(matching.map((stand) => stand.hangarId).filter(Boolean)),
    layoutIds: new Set(inHangar.map((stand) => stand.layoutId).filter(Boolean)),
    standIds: new Set(visible.map((stand) => stand.id).filter(Boolean))
  };
}
