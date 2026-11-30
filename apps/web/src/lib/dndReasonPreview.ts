/** Снимок изменения для окна причины при переносе на диаграмме. На сервер не отправляется. */

export type DndReasonPreviewInput = {
  eventId: string;
  label: string;
  note?: string;
  fromStart: string;
  fromEnd: string;
  toStart: string;
  toEnd: string;
  fromPlace: string;
  toPlace: string;
  fromStatus?: string;
  toStatus?: string;
};

export type DndReasonLine = {
  field: string;
  from: string;
  to: string;
};

export type DndReasonPreview = {
  eventId: string;
  label: string;
  note?: string;
  lines: DndReasonLine[];
};

function sameText(a: string, b: string): boolean {
  return a.trim() === b.trim();
}

/** Оставляет только поля, которые реально меняются: период, место, статус. */
export function buildDndReasonPreview(
  items: DndReasonPreviewInput[],
  formatPeriod: (start: string, end: string) => string,
  formatStatus: (code: string) => string = (code) => code
): DndReasonPreview[] {
  const out: DndReasonPreview[] = [];
  for (const item of items) {
    const lines: DndReasonLine[] = [];
    const fromPeriod = formatPeriod(item.fromStart, item.fromEnd);
    const toPeriod = formatPeriod(item.toStart, item.toEnd);
    if (!sameText(fromPeriod, toPeriod)) lines.push({ field: "Период", from: fromPeriod, to: toPeriod });
    if (!sameText(item.fromPlace, item.toPlace)) {
      lines.push({ field: "Место", from: item.fromPlace.trim() || "—", to: item.toPlace.trim() || "—" });
    }
    const fromStatus = item.fromStatus ? formatStatus(item.fromStatus) : "";
    const toStatus = item.toStatus ? formatStatus(item.toStatus) : "";
    if (fromStatus && toStatus && !sameText(fromStatus, toStatus)) {
      lines.push({ field: "Статус", from: fromStatus, to: toStatus });
    }
    if (lines.length === 0) continue;
    out.push({
      eventId: item.eventId,
      label: item.label,
      ...(item.note ? { note: item.note } : {}),
      lines
    });
  }
  return out;
}
