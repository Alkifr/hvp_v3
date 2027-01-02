/** Подпись жёлтой полосы ангара и порядок строк реестра буксировок. */

export type TowRegistrySortRow = {
  id: string;
  hangarId?: string;
  hangarNumber?: string;
  plannedStartAt?: string;
  seq?: number;
  tailNumber?: string;
};

export function hangarBandLabel(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || /^без ангара$/i.test(trimmed) || trimmed === "0") return "Без ангара";
  if (/^ангар\b/i.test(trimmed)) return trimmed.replace(/^ангар/i, "Ангар");
  if (/^\d+$/.test(trimmed)) return `Ангар ${trimmed}`;
  return trimmed;
}

export function hangarSortKey(name: string): number {
  const label = hangarBandLabel(name);
  if (label === "Без ангара" || /(?:^|[\s\-–—−])без ангара$/i.test(label)) return Number.MAX_SAFE_INTEGER;
  const numbered = label.match(/^Ангар\s+(\d+)$/i);
  if (numbered) return Number(numbered[1]);
  return Number.MAX_SAFE_INTEGER - 1;
}

export function rowHasAssignedTow(row: { id: string; plannedStartAt?: string | null }): boolean {
  return Boolean(row.plannedStartAt) && !row.id.startsWith("plan:");
}

function groupHangarLabel(items: Array<{ hangarNumber?: string }>): string {
  const labels = items.map((row) => hangarBandLabel(row.hangarNumber ?? ""));
  return labels.find((label) => label !== "Без ангара") ?? "Без ангара";
}

function hangarGroupKey(row: TowRegistrySortRow): string {
  return row.hangarId || hangarBandLabel(row.hangarNumber ?? "") || "none";
}

function compareHangarEvents(a: TowRegistrySortRow, b: TowRegistrySortRow): number {
  const aTow = rowHasAssignedTow(a);
  const bTow = rowHasAssignedTow(b);
  if (aTow !== bTow) return aTow ? 1 : -1;
  if (aTow && bTow) {
    const byStart = String(a.plannedStartAt ?? "").localeCompare(String(b.plannedStartAt ?? ""));
    if (byStart) return byStart;
  }
  return (a.seq ?? 0) - (b.seq ?? 0)
    || String(a.tailNumber ?? "").localeCompare(String(b.tailNumber ?? ""), "ru")
    || a.id.localeCompare(b.id);
}

function compareHangarGroups(a: { label: string }, b: { label: string }): number {
  return hangarSortKey(a.label) - hangarSortKey(b.label) || a.label.localeCompare(b.label, "ru");
}

/** Группы ангаров: без буксировки сверху, затем буксировки по плановому началу. */
export function groupTowRegistryRows<T extends TowRegistrySortRow>(rows: T[]): Array<{ key: string; label: string; rows: T[] }> {
  const buckets = new Map<string, T[]>();
  for (const row of rows) {
    const key = hangarGroupKey(row);
    const list = buckets.get(key);
    if (list) list.push(row);
    else buckets.set(key, [row]);
  }
  return [...buckets.entries()]
    .map(([key, items]) => {
      const label = groupHangarLabel(items);
      const sorted = [...items].sort(compareHangarEvents).map((row, index) => ({ ...row, seq: index + 1 }));
      return { key, label, rows: sorted };
    })
    .sort(compareHangarGroups);
}
