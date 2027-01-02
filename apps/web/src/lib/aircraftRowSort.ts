/** Порядок строк гантта в группировке «Борт / событие». */
export type AircraftRowSort = "time" | "hangar-stand";

export const AIRCRAFT_ROW_SORT_OPTIONS: Array<{ id: AircraftRowSort; label: string }> = [
  { id: "hangar-stand", label: "Ангар / место / начало ТО" },
  { id: "time", label: "По началу ТО" }
];

const HANGAR_STAND_ORDER: Record<number, readonly number[]> = {
  1: [1, 2, 3],
  4: [3, 2, 1],
  5: [5, 2, 3, 1, 4]
};

const HANGAR3_WIDE_ORDER = [3, 5, 1] as const;
const HANGAR3_NARROW_ORDER = [3, 4, 2, 6, 5, 1] as const;
const HANGAR3_NARROW_STANDS = new Set([2, 4, 6]);
const HANGAR3_NARROW_LAYOUTS = new Set(["UNI_2", "UNI_3", "UNI_4", "UNI_5", "UNI_6"]);

export type AircraftRowSortEvent = {
  id: string;
  startAt: string;
  hangarName: string;
  station?: string | null;
  standCode: string;
  layoutCode: string;
  tailNumber: string;
};

export type AircraftRowSortPlacement = {
  origin?: "MANUAL" | "AUTO_GAP" | string | null;
  hangarId?: string | null;
  hangar?: { id?: string | null; name?: string | null; isApron?: boolean | null } | null;
  layout?: {
    name?: string | null;
    hangarId?: string | null;
    hangar?: { id?: string | null; name?: string | null; isApron?: boolean | null } | null;
  } | null;
  stand?: { code?: string | null } | null;
};

export type AircraftRowHangarMeta = {
  name: string;
  isApron?: boolean | null;
};

function filled(value: string | null | undefined): string {
  return String(value ?? "").trim();
}

function hangarNameLabel(name: string | null | undefined): string {
  return filled(name)
    .replace(/[–—−]/g, "-")
    .replace(/\s+/g, " ");
}

/** Имя площадки «без ангара»: «Без ангара» или станция и «Без ангара», например «SVO - Без ангара». */
export function hangarNameGoesLast(name: string | null | undefined): boolean {
  const label = hangarNameLabel(name);
  return Boolean(label) && /(?:^|[\s-])без ангара$/i.test(label);
}

/** В группировке «Ангар / место» вниз уходят перрон и площадка «без ангара» любой станции. */
export function hangarPadGoesLast(name: string | null | undefined, isApron?: boolean | null): boolean {
  return isApron === true || hangarNameGoesLast(name);
}

/** Площадка «без ангара»: пустое имя, «Без ангара» или «SVO - Без ангара». */
export function hangarNameIsWithoutHangar(name: string | null | undefined): boolean {
  return !hangarNameLabel(name) || hangarNameGoesLast(name);
}

function placementHangarId(placement: AircraftRowSortPlacement): string {
  return filled(
    placement.hangarId ?? placement.hangar?.id ?? placement.layout?.hangarId ?? placement.layout?.hangar?.id
  );
}

function placementHangarName(
  placement: AircraftRowSortPlacement,
  hangarById?: ReadonlyMap<string, AircraftRowHangarMeta>
): string {
  const hangarId = placementHangarId(placement);
  const meta = hangarId ? hangarById?.get(hangarId) : undefined;
  return filled(meta?.name ?? placement.hangar?.name ?? placement.layout?.hangar?.name);
}

function placementIsApron(
  placement: AircraftRowSortPlacement,
  hangarById?: ReadonlyMap<string, AircraftRowHangarMeta>
): boolean {
  if (placement.hangar?.isApron === true || placement.layout?.hangar?.isApron === true) return true;
  const hangarId = placementHangarId(placement);
  return Boolean(hangarId && hangarById?.get(hangarId)?.isApron);
}

/** Этап внутри ангара: не разрыв, не перрон и не площадка «без ангара». */
export function placementInsideHangarForRowSort(
  placement: AircraftRowSortPlacement,
  hangarById?: ReadonlyMap<string, AircraftRowHangarMeta>
): boolean {
  if ((placement.origin ?? "MANUAL") === "AUTO_GAP") return false;
  if (placementIsApron(placement, hangarById)) return false;
  const hangarName = placementHangarName(placement, hangarById);
  if (hangarNameGoesLast(hangarName)) return false;
  return Boolean(placementHangarId(placement) || hangarName);
}

/**
 * Для порядка «ангар / место» берём первый этап в ангаре.
 * Если слот начинается без ангара и только потом встаёт на МС, строка идёт вместе с этим местом.
 */
export function pickPlacementForAircraftRowSort<T extends AircraftRowSortPlacement>(
  placements: readonly T[],
  hangarById?: ReadonlyMap<string, AircraftRowHangarMeta>
): T | undefined {
  const inside = placements.find((placement) => placementInsideHangarForRowSort(placement, hangarById));
  if (inside) return inside;
  return placements.find((placement) => {
    if ((placement.origin ?? "MANUAL") === "AUTO_GAP") return false;
    return Boolean(placementHangarId(placement) || placementHangarName(placement, hangarById));
  });
}

export function parseAircraftRowSort(raw: unknown): AircraftRowSort {
  return raw === "time" ? "time" : "hangar-stand";
}

/** Номер ангара 1–5 из «Ангар N» или «SVO - АN» / «SVO-A1». */
export function hangarNumberFromLabel(name: string | null | undefined): number | null {
  const label = String(name ?? "")
    .trim()
    .replace(/[–—−]/g, "-")
    .replace(/\s+/g, " ");
  const plain = label.match(/^Ангар\s*([1-5])$/i);
  if (plain) return Number(plain[1]);
  const svo = label.match(/^SVO\s*-?\s*[AАaа]\s*([1-5])$/i);
  return svo ? Number(svo[1]) : null;
}

/**
 * Бизнес-порядок мест только для станции SVO.
 * «Ангар N» принимается при станции SVO. «SVO - АN» принимается и без заполненной станции.
 * REN, KJA и SVO-Перрон сюда не входят.
 */
export function svoHangarNumber(name: string | null | undefined, station?: string | null): number | null {
  const number = hangarNumberFromLabel(name);
  if (number == null) return null;
  const stationCode = String(station ?? "").trim().toUpperCase();
  if (stationCode && stationCode !== "SVO") return null;
  if (stationCode === "SVO") return number;
  return /^SVO\b/i.test(String(name ?? "").trim()) ? number : null;
}

/** Номер места: MC-1, МС-1, 1. Места вида MC-5A не входят в бизнес-порядок. */
export function standSortNumber(code: string | null | undefined): number | null {
  const compact = String(code ?? "")
    .trim()
    .replace(/\s+/g, "")
    .replace(/мс/gi, "MC")
    .toUpperCase();
  const match = compact.match(/^(?:MC-?)?(\d+)$/);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

export function hangar3UsesNarrowLayout(events: readonly AircraftRowSortEvent[]): boolean {
  for (const event of events) {
    if (svoHangarNumber(event.hangarName, event.station) !== 3) continue;
    const stand = standSortNumber(event.standCode);
    if (stand != null && HANGAR3_NARROW_STANDS.has(stand)) return true;
    const layout = String(event.layoutCode ?? "")
      .trim()
      .toUpperCase()
      .replace(/\s+/g, "_");
    if (HANGAR3_NARROW_LAYOUTS.has(layout) || layout.includes("УФ") || /(^|_)UF(_|$)/.test(layout)) return true;
  }
  return false;
}

function hangarGroupRank(event: AircraftRowSortEvent): number {
  const svo = svoHangarNumber(event.hangarName, event.station);
  if (svo != null) return svo;
  if (hangarNameIsWithoutHangar(event.hangarName)) return 1000;
  if (event.hangarName.trim()) return 100;
  return 1000;
}

function standOrderForHangar(hangarNumber: number, hangar3Narrow: boolean): readonly number[] | null {
  if (hangarNumber === 2) return null;
  if (hangarNumber === 3) return hangar3Narrow ? HANGAR3_NARROW_ORDER : HANGAR3_WIDE_ORDER;
  return HANGAR_STAND_ORDER[hangarNumber] ?? null;
}

function standRank(order: readonly number[] | null, standCode: string): number {
  if (!order) return 0;
  const stand = standSortNumber(standCode);
  if (stand == null) return order.length + 1;
  const index = order.indexOf(stand);
  return index >= 0 ? index : order.length;
}

function startMs(value: string): number {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
}

function cmpRu(a: string, b: string): number {
  return a.localeCompare(b, "ru");
}

export function compareAircraftRowsByHangarStand(
  a: AircraftRowSortEvent,
  b: AircraftRowSortEvent,
  hangar3Narrow: boolean
): number {
  const hangarA = a.hangarName.trim();
  const hangarB = b.hangarName.trim();
  const rankA = hangarGroupRank(a);
  const rankB = hangarGroupRank(b);
  if (rankA !== rankB) return rankA - rankB;
  if (rankA === 100) {
    const byHangar = cmpRu(hangarA, hangarB);
    if (byHangar) return byHangar;
  }

  const svo = svoHangarNumber(hangarA, a.station);
  if (svo != null && svo === svoHangarNumber(hangarB, b.station)) {
    const order = standOrderForHangar(svo, hangar3Narrow);
    if (order) {
      const byStand = standRank(order, a.standCode) - standRank(order, b.standCode);
      if (byStand) return byStand;
    }
  } else if (rankA === 100) {
    const byStand = cmpRu(a.standCode, b.standCode);
    if (byStand) return byStand;
  }

  const byStart = startMs(a.startAt) - startMs(b.startAt);
  if (byStart) return byStart;
  const byTail = cmpRu(a.tailNumber, b.tailNumber);
  if (byTail) return byTail;
  return a.id.localeCompare(b.id);
}

export function sortAircraftEventsByHangarStand<T>(
  events: readonly T[],
  toSortEvent: (event: T) => AircraftRowSortEvent
): T[] {
  const keyed = events.map((event) => ({ event, key: toSortEvent(event) }));
  const hangar3Narrow = hangar3UsesNarrowLayout(keyed.map((row) => row.key));
  keyed.sort((a, b) => compareAircraftRowsByHangarStand(a.key, b.key, hangar3Narrow));
  return keyed.map((row) => row.event);
}
