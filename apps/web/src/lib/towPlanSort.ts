/**
 * Порядок строк «Плана» буксировок: ангары 5→1, места как на Ганте,
 * затем начало ТО и начало буксировки. Жёлтая полоса — название ангара.
 */

import {
  hangarNameIsWithoutHangar,
  hangarNumberFromLabel,
  standSortNumber
} from "./aircraftRowSort";
import { hangarBandLabel } from "./towRegistryHangar";

const HANGAR_STAND_ORDER: Record<number, readonly number[]> = {
  1: [1, 2, 3],
  4: [3, 2, 1],
  5: [5, 2, 3, 1, 4]
};

const HANGAR3_WIDE_ORDER = [3, 5, 1] as const;
const HANGAR3_NARROW_ORDER = [3, 4, 2, 6, 5, 1] as const;
const HANGAR3_NARROW_STANDS = new Set([2, 4, 6]);
const HANGAR3_NARROW_LAYOUTS = new Set(["UNI_2", "UNI_3", "UNI_4", "UNI_5", "UNI_6"]);

export type TowPlanSortRow = {
  id: string;
  hangarId?: string;
  hangarNumber: string;
  layoutName?: string;
  parkedStand?: string;
  eventStartAt?: string;
  towStartAt?: string;
  startLocal?: string;
  tailNumber?: string;
};

function firstToken(value: string | undefined): string {
  return String(value ?? "")
    .split(",")[0]
    ?.trim() ?? "";
}

function hangarParts(row: TowPlanSortRow): string[] {
  return String(row.hangarNumber ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Номер ангара 1–5 из названия плана, в том числе из «5» и «SVO - А5». */
export function towPlanHangarNumber(row: Pick<TowPlanSortRow, "hangarNumber">): number | null {
  for (const part of hangarParts(row as TowPlanSortRow)) {
    const numbered = hangarNumberFromLabel(hangarBandLabel(part)) ?? hangarNumberFromLabel(part);
    if (numbered != null) return numbered;
  }
  return null;
}

export function towPlanHangarLabel(row: Pick<TowPlanSortRow, "hangarNumber">): string {
  const numbered = towPlanHangarNumber(row);
  if (numbered != null) {
    const part = hangarParts(row as TowPlanSortRow).find((item) => {
      const value = hangarNumberFromLabel(hangarBandLabel(item)) ?? hangarNumberFromLabel(item);
      return value === numbered;
    });
    return hangarBandLabel(part || `Ангар ${numbered}`);
  }
  const named = hangarParts(row as TowPlanSortRow).find((part) => !hangarNameIsWithoutHangar(part));
  return hangarBandLabel(named || row.hangarNumber || "");
}

function layoutIsNarrow(layoutName: string | undefined): boolean {
  const layout = String(layoutName ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "_");
  return HANGAR3_NARROW_LAYOUTS.has(layout) || layout.includes("УФ") || /(^|_)UF(_|$)/.test(layout);
}

export function towPlanHangar3Narrow(rows: readonly TowPlanSortRow[]): boolean {
  for (const row of rows) {
    if (towPlanHangarNumber(row) !== 3) continue;
    const stand = standSortNumber(firstToken(row.parkedStand));
    if (stand != null && HANGAR3_NARROW_STANDS.has(stand)) return true;
    if (layoutIsNarrow(row.layoutName)) return true;
  }
  return false;
}

function standOrderForHangar(hangarNumber: number, hangar3Narrow: boolean): readonly number[] | null {
  if (hangarNumber === 2) return null;
  if (hangarNumber === 3) return hangar3Narrow ? HANGAR3_NARROW_ORDER : HANGAR3_WIDE_ORDER;
  return HANGAR_STAND_ORDER[hangarNumber] ?? null;
}

function standRank(order: readonly number[] | null, standCode: string | undefined): number {
  if (!order) return 0;
  const stand = standSortNumber(firstToken(standCode));
  if (stand == null) return order.length + 1;
  const index = order.indexOf(stand);
  return index >= 0 ? index : order.length;
}

function hangarGroupRank(row: TowPlanSortRow): number {
  const numbered = towPlanHangarNumber(row);
  if (numbered != null) return 6 - numbered;
  if (hangarNameIsWithoutHangar(towPlanHangarLabel(row))) return 1000;
  if (towPlanHangarLabel(row)) return 100;
  return 1000;
}

function startMs(value: string | undefined): number {
  const ms = Date.parse(String(value ?? ""));
  return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
}

function towStartKey(row: TowPlanSortRow): string {
  return String(row.startLocal || row.towStartAt || "");
}

function cmpRu(a: string, b: string): number {
  return a.localeCompare(b, "ru");
}

export function compareTowPlanRows(a: TowPlanSortRow, b: TowPlanSortRow, hangar3Narrow: boolean): number {
  const rankA = hangarGroupRank(a);
  const rankB = hangarGroupRank(b);
  if (rankA !== rankB) return rankA - rankB;
  if (rankA === 100) {
    const byHangar = cmpRu(towPlanHangarLabel(a), towPlanHangarLabel(b));
    if (byHangar) return byHangar;
  }

  const hangarA = towPlanHangarNumber(a);
  const hangarB = towPlanHangarNumber(b);
  if (hangarA != null && hangarA === hangarB) {
    const order = standOrderForHangar(hangarA, hangar3Narrow);
    if (order) {
      const byStand = standRank(order, a.parkedStand) - standRank(order, b.parkedStand);
      if (byStand) return byStand;
    }
  }

  const byEvent = startMs(a.eventStartAt) - startMs(b.eventStartAt);
  if (byEvent) return byEvent;
  const byTow = towStartKey(a).localeCompare(towStartKey(b));
  if (byTow) return byTow;
  const byTail = cmpRu(String(a.tailNumber ?? ""), String(b.tailNumber ?? ""));
  if (byTail) return byTail;
  return a.id.localeCompare(b.id);
}

export function sortTowPlanRows<T extends TowPlanSortRow>(rows: readonly T[]): T[] {
  const hangar3Narrow = towPlanHangar3Narrow(rows);
  return [...rows].sort((a, b) => compareTowPlanRows(a, b, hangar3Narrow));
}

/** Группы ангаров в порядке плана. Внутри группы порядок строк уже задан сортировкой. */
export function groupTowPlanRows<T extends TowPlanSortRow>(rows: readonly T[]): Array<{ key: string; label: string; rows: T[] }> {
  const sorted = sortTowPlanRows(rows);
  const groups: Array<{ key: string; label: string; rows: T[] }> = [];
  for (const row of sorted) {
    const label = towPlanHangarLabel(row);
    const key = row.hangarId || label || "none";
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.rows.push(row);
    else groups.push({ key, label, rows: [row] });
  }
  return groups;
}
