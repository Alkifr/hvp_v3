/** Участок бара вне ангара в группировке «Борт / событие». */
export const OUTSIDE_HANGAR_BAR_COLOR = "#facc15";

export type HangarPresence = {
  placementOrigin?: "MANUAL" | "AUTO_GAP" | null;
  hangar?: { id?: string | null; name?: string | null } | null;
  layout?: { hangarId?: string | null } | null;
};

export type PlacementPresence = {
  origin?: "MANUAL" | "AUTO_GAP" | null;
  hangarId?: string | null;
  hangar?: { id?: string | null; name?: string | null } | null;
  layout?: {
    hangarId?: string | null;
    hangar?: { id?: string | null; name?: string | null } | null;
  } | null;
};

function filled(value: string | null | undefined): string {
  return String(value ?? "").trim();
}

/** Этап без ангара: автоматический разрыв или размещение, где ангар не задан. */
export function placementOutsideHangar(placement: PlacementPresence): boolean {
  if (placement.origin === "AUTO_GAP") return true;
  const hangarId = filled(
    placement.hangarId ?? placement.hangar?.id ?? placement.layout?.hangarId ?? placement.layout?.hangar?.id
  );
  const hangarName = filled(placement.hangar?.name ?? placement.layout?.hangar?.name);
  return !hangarId && !hangarName;
}

/** Сегмент бара или целое событие без ангара. Стоянка без места остаётся «в ангаре». */
export function eventBarOutsideHangar(ev: HangarPresence): boolean {
  if (ev.placementOrigin === "AUTO_GAP") return true;
  const hangarId = filled(ev.hangar?.id ?? ev.layout?.hangarId);
  const hangarName = filled(ev.hangar?.name);
  return !hangarId && !hangarName;
}

/** Цвет заливки полосы «Борт / событие». Отменённые остаются серыми в barVisualStyle. */
export function ganttAircraftBarColor(status: string, outsideHangar: boolean, paletteColor: string): string {
  if (status === "CANCELLED" || status === "DELETED") return paletteColor;
  return outsideHangar ? OUTSIDE_HANGAR_BAR_COLOR : paletteColor;
}
