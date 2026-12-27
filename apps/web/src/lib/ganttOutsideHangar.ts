/** Участок бара вне ангара в группировке «Борт / событие». */
export const OUTSIDE_HANGAR_BAR_COLOR = "#facc15";

export type HangarFlag = {
  id?: string | null;
  name?: string | null;
  isApron?: boolean | null;
};

export type HangarPresence = {
  placementOrigin?: "MANUAL" | "AUTO_GAP" | null;
  hangar?: HangarFlag | null;
  layout?: { hangarId?: string | null; hangar?: HangarFlag | null } | null;
};

export type PlacementPresence = {
  origin?: "MANUAL" | "AUTO_GAP" | null;
  hangarId?: string | null;
  hangar?: HangarFlag | null;
  layout?: {
    hangarId?: string | null;
    hangar?: HangarFlag | null;
  } | null;
};

function filled(value: string | null | undefined): string {
  return String(value ?? "").trim();
}

/** Перрон в справочнике ангаров: стоянка вне ангара. */
export function hangarIsApron(hangar: { isApron?: boolean | null } | null | undefined): boolean {
  return hangar?.isApron === true;
}

function hangarAssigned(hangarId: string, hangarName: string): boolean {
  return Boolean(hangarId || hangarName);
}

/** Этап без ангара: автоматический разрыв, перрон или размещение, где ангар не задан. */
export function placementOutsideHangar(placement: PlacementPresence): boolean {
  if (placement.origin === "AUTO_GAP") return true;
  if (hangarIsApron(placement.hangar) || hangarIsApron(placement.layout?.hangar)) return true;
  const hangarId = filled(
    placement.hangarId ?? placement.hangar?.id ?? placement.layout?.hangarId ?? placement.layout?.hangar?.id
  );
  const hangarName = filled(placement.hangar?.name ?? placement.layout?.hangar?.name);
  return !hangarAssigned(hangarId, hangarName);
}

/** Сегмент бара или целое событие без ангара. Стоянка без места остаётся «в ангаре». Перрон считается вне ангара. */
export function eventBarOutsideHangar(ev: HangarPresence): boolean {
  if (ev.placementOrigin === "AUTO_GAP") return true;
  if (hangarIsApron(ev.hangar) || hangarIsApron(ev.layout?.hangar)) return true;
  const hangarId = filled(ev.hangar?.id ?? ev.layout?.hangarId ?? ev.layout?.hangar?.id);
  const hangarName = filled(ev.hangar?.name ?? ev.layout?.hangar?.name);
  return !hangarAssigned(hangarId, hangarName);
}

/** Подставляет признак перрона из справочника, если в событии пришли только id и название. */
export function withApronHangarFlag<T extends HangarPresence>(ev: T, apronHangarIds: ReadonlySet<string>): T {
  if (hangarIsApron(ev.hangar) || hangarIsApron(ev.layout?.hangar)) return ev;
  const hangarId = filled(ev.hangar?.id ?? ev.layout?.hangarId ?? ev.layout?.hangar?.id);
  if (!hangarId || !apronHangarIds.has(hangarId)) return ev;
  return {
    ...ev,
    hangar: { ...(ev.hangar ?? {}), id: ev.hangar?.id ?? hangarId, name: ev.hangar?.name, isApron: true }
  };
}

/** Цвет заливки полосы «Борт / событие». Отменённые остаются серыми в barVisualStyle. */
export function ganttAircraftBarColor(status: string, outsideHangar: boolean, paletteColor: string): string {
  if (status === "CANCELLED" || status === "DELETED") return paletteColor;
  return outsideHangar ? OUTSIDE_HANGAR_BAR_COLOR : paletteColor;
}
