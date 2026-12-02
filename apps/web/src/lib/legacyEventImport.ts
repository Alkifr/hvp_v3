import { cellToIsoLocal, MSK_OFFSET_MINUTES } from "./localDate";

/**
 * Книги «Проработка слотов» и Hangar visit → строки текущего импорта событий.
 * Часы квалификаций пишутся в MPS. ОТО — тип события. KJA и REN — ангары.
 * Внутри одной книги и между несколькими файлами одинаковый заезд склеивается:
 * остаётся более полный источник, пустые поля добираются из остальных.
 */

export type LegacySheet = { name: string; rows: unknown[][] };
export type LegacyWorkbook = { fileName: string; sheets: LegacySheet[] };

export type LegacySourceStat = {
  fileName: string;
  sheet: string;
  seen: number;
  kept: number;
  merged: number;
  skipped: number;
};

export type LegacyConversion = {
  rows: Array<Record<string, unknown>>;
  sources: LegacySourceStat[];
  skipped: Array<{ reason: string; count: number }>;
};

type Draft = {
  fileName: string;
  sheet: string;
  source: string;
  priority: number;
  tailKey: string;
  eventType: string;
  startMs: number;
  endMs: number;
  unplanned: boolean;
  row: Record<string, unknown>;
};

type SheetParse = {
  drafts: Draft[];
  seen: number;
  skipped: Map<string, number>;
};

const SKILLS = ["ME", "AV", "INT", "NDT", "SHOP", "CabRep"] as const;
type Skill = (typeof SKILLS)[number];

const LABOR_PREFIX = {
  mps: "laborMps",
  nrcPlan: "laborNrcPlan",
  addPlan: "laborAddPlan",
  actual: "laborActual",
  nrcActual: "laborNrcActual",
  addActual: "laborAddActual"
} as const;

type LaborBucket = keyof typeof LABOR_PREFIX;

export function isLegacyWorkbook(sheetNames: string[]): boolean {
  return legacySheetNames(sheetNames).length > 0;
}

export function legacySheetNames(sheetNames: string[]): string[] {
  return sheetNames.filter((name) => sheetKind(name) != null);
}

export function convertLegacyWorkbooks(books: LegacyWorkbook[]): LegacyConversion {
  const drafts: Draft[] = [];
  const sources: LegacySourceStat[] = [];
  const skipped = new Map<string, number>();

  for (const book of books) {
    for (const sheet of book.sheets) {
      const kind = sheetKind(sheet.name);
      if (!kind) continue;
      const parsed = parseSheet(book.fileName, sheet, kind);
      drafts.push(...parsed.drafts);
      for (const [reason, count] of parsed.skipped) addCount(skipped, reason, count);
      sources.push({
        fileName: book.fileName,
        sheet: sheet.name.trim(),
        seen: parsed.seen,
        kept: 0,
        merged: 0,
        skipped: [...parsed.skipped.values()].reduce((sum, n) => sum + n, 0)
      });
    }
  }

  drafts.sort((a, b) => a.priority - b.priority || a.startMs - b.startMs);
  const kept: Draft[] = [];
  for (const draft of drafts) {
    const host = kept.find((item) => isSameVisit(item, draft));
    const stat = sources.find((item) => item.fileName === draft.fileName && item.sheet === draft.sheet.trim());
    if (!host) {
      kept.push(draft);
      if (stat) stat.kept += 1;
      continue;
    }
    if (stat) stat.merged += 1;
    if (draft.priority >= 7) continue;
    fillGaps(host, draft);
  }

  return {
    rows: kept.map((item) => item.row),
    sources,
    skipped: [...skipped.entries()].map(([reason, count]) => ({ reason, count }))
  };
}

export function formatLegacySummary(conversion: LegacyConversion): string {
  const kept = conversion.rows.length;
  const merged = conversion.sources.reduce((sum, item) => sum + item.merged, 0);
  const skipped = conversion.skipped.reduce((sum, item) => sum + item.count, 0);
  const sheets = conversion.sources.length;
  const skipText = skipped
    ? ` Пропущено ${skipped}: ${conversion.skipped.map((item) => `${item.reason} ${item.count}`).join(", ")}.`
    : "";
  return `Собрано ${kept} событий из ${sheets} листов. Склеено повторов ${merged}.${skipText}`;
}

export function classifyEventType(norm: unknown, form: unknown, status: unknown): string {
  if (isOto(status)) return "ОТО";
  const fromNorm = canonEventType(cellStr(norm));
  if (fromNorm) return fromNorm;
  if (isOto(form)) return "ОТО";
  const fromStatus = canonEventType(cellStr(status));
  if (fromStatus) return fromStatus;
  return inferEventType(cellStr(form));
}

type SheetKind = "slots" | "svo" | "conditions" | "old" | "ren" | "operator" | "refusals" | "cancellations";

function sheetKind(name: string): SheetKind | null {
  const n = name.trim().toLowerCase().replace(/\s+/g, " ");
  if (n.includes("слоты")) return "slots";
  if (n.startsWith("list svo")) return "svo";
  if (/^list ren$/.test(n)) return "ren";
  if (n === "отказы") return "refusals";
  if (n === "отмены") return "cancellations";
  if (n.includes("список то") && n.includes("old")) return "old";
  if (n.includes("список то")) return "conditions";
  if (isOperatorSheet(n)) return "operator";
  return null;
}

function isOperatorSheet(name: string): boolean {
  const compact = name.trim().toLowerCase().replace(/\s+/g, "");
  const ru = compact.replace(/c/g, "с").replace(/e/g, "е");
  return (
    compact === "akr" ||
    compact === "afl" ||
    compact === "alrosa" ||
    compact === "pobeda" ||
    compact === "nordwind" ||
    compact === "азимут" ||
    compact === "azimuth" ||
    compact === "алроса" ||
    ru === "северсталь"
  );
}

function parseSheet(fileName: string, sheet: LegacySheet, kind: SheetKind): SheetParse {
  if (kind === "slots") return parseSlots(fileName, sheet);
  if (kind === "ren") return parseRen(fileName, sheet);
  if (kind === "operator") return parseOperator(fileName, sheet);
  if (kind === "cancellations") return parseCancellations(fileName, sheet);
  return parseVisitList(fileName, sheet, kind);
}

function parseSlots(fileName: string, sheet: LegacySheet): SheetParse {
  const skipped = new Map<string, number>();
  const headerAt = findRow(sheet.rows, (row) => hasHeader(row, "номер вс") && hasHeader(row, "форма то"));
  if (headerAt < 0) return { drafts: [], seen: 0, skipped };
  const header = headerIndex(sheet.rows[headerAt] ?? []);
  const col = (...names: string[]) => headerPick(header, ...names);
  const tailCol = col("номер вс");
  const formCol = col("форма то");
  const normCol = col("нормализованная форма");
  const planCol = col("слот для то (плановый/внеплановый)");
  const startCol = col("дата начала слота");
  const startTimeCol = col("время начала слота");
  const endCol = col("дата окончания слота");
  const endTimeCol = col("время окончания слота");
  const factStartCol = col("факт. дата начала слота");
  const factStartTimeCol = col("факт. время начала слота");
  const factEndCol = col("факт. дата окончания слота");
  const factEndTimeCol = col("факт. время окончания слота");
  const hangarCol = col("номер ангара");
  const standCol = col("номер мс в ангаре");
  const workshopCol = col("подразделение");
  const statusCol = col("статус");
  const customerCol = col("заказчик");
  const typeCol = col("тип вс");
  const commentCol = col("комментарии итп / специфические работы, влияющие на увеличение слота") ?? headerFind(header, (key) => key.startsWith("комментарии итп"));
  const reasonCol = col("причины отклонения");
  const drafts: Draft[] = [];
  let seen = 0;
  for (const raw of sheet.rows.slice(headerAt + 1)) {
    if (!rowHasAny(raw)) continue;
    seen += 1;
    const tail = canonicalTail(cellAt(raw, tailCol));
    if (!tail) {
      addCount(skipped, looksPlaceholder(cellAt(raw, tailCol)) ? "борт-заглушка" : "нет борта или пустая строка", 1);
      continue;
    }
    const start = combineDateTime(cellAt(raw, startCol), cellAt(raw, startTimeCol), "start");
    const end = combineDateTime(cellAt(raw, endCol), cellAt(raw, endTimeCol), "end");
    if (!start || !end) {
      addCount(skipped, "нет дат слота", 1);
      continue;
    }
    const statusRaw = cellStr(cellAt(raw, statusCol));
    const form = cellStr(cellAt(raw, formCol));
    const eventType = classifyEventType(cellAt(raw, normCol), form, statusRaw);
    const unplanned = /внеплан/i.test(cellStr(cellAt(raw, planCol)));
    const comments = [
      cellStr(cellAt(raw, commentCol)),
      regNote(cellAt(raw, tailCol), tail)
    ];
    const row: Record<string, unknown> = {
      Aircraft: tail,
      Event_name: eventType,
      Event_Title: form || eventType,
      startAt: start,
      endAt: orderEnd(start, end)
    };
    putText(row, "Operator", operatorFromLabel(cellStr(cellAt(raw, customerCol))));
    putText(row, "AircraftType", cellStr(cellAt(raw, typeCol)));
    applyPlace(row, comments, cellAt(raw, hangarCol), cellAt(raw, standCol));
    applyWorkshop(row, comments, cellAt(raw, workshopCol));
    applyStatus(row, comments, statusRaw);
    putText(row, "Reason", cleanReason(cellStr(cellAt(raw, reasonCol))));
    applySkillHours(row, comments, raw, header, "mps");
    if (!unplanned) {
      row.budgetStartAt = row.startAt;
      row.budgetEndAt = row.endAt;
    }
    const actualStart = combineDateTime(cellAt(raw, factStartCol), cellAt(raw, factStartTimeCol), "start");
    const actualEnd = combineDateTime(cellAt(raw, factEndCol), cellAt(raw, factEndTimeCol), "end");
    if (actualStart && actualEnd) {
      row.actualStartAt = actualStart;
      row.actualEndAt = orderEnd(actualStart, actualEnd);
    }
    putComment(row, comments);
    drafts.push(makeDraft(fileName, sheet.name, "slots", 1, tail, eventType, row, unplanned));
  }
  return { drafts, seen, skipped };
}

function parseRen(fileName: string, sheet: LegacySheet): SheetParse {
  const skipped = new Map<string, number>();
  const headerAt = findRow(sheet.rows, (row) => hasHeader(row, "рег номер вс"));
  if (headerAt < 0) return { drafts: [], seen: 0, skipped };
  const headerRow = sheet.rows[headerAt] ?? [];
  const header = headerIndex(headerRow);
  const regCol = headerPick(header, "рег номер вс");
  const tailCol = regCol == null ? null : regCol - 1;
  const formCol = headerPick(header, "описание то");
  const planStartCol = headerPick(header, "начало план");
  const factStartCol = headerPick(header, "начало факт");
  const customerCol = headerPick(header, "customer", "заказчик");
  const reasonCol = headerPick(header, "причина");
  const planEndCol = nextHeader(headerRow, planStartCol, "окончание");
  const factEndCol = nextHeader(headerRow, factStartCol, "окончание");
  const drafts: Draft[] = [];
  let seen = 0;
  for (const raw of sheet.rows.slice(headerAt + 1)) {
    if (!rowHasAny(raw)) continue;
    seen += 1;
    const numeric = cellAt(raw, tailCol);
    const reg = cellAt(raw, regCol);
    const tail = canonicalTail(numeric) ?? canonicalTail(reg);
    if (!tail) {
      addCount(skipped, looksPlaceholder(numeric) || looksPlaceholder(reg) ? "борт-заглушка" : "нет борта или пустая строка", 1);
      continue;
    }
    const start = combineDateTime(cellAt(raw, planStartCol), null, "start");
    const end = combineDateTime(cellAt(raw, planEndCol), null, "end");
    if (!start || !end) {
      addCount(skipped, "нет дат слота", 1);
      continue;
    }
    const form = cellStr(cellAt(raw, formCol));
    const eventType = classifyEventType("", form, "");
    const comments = [regNote(numeric, tail) || regNote(reg, tail)];
    const row: Record<string, unknown> = {
      Aircraft: tail,
      Event_name: eventType,
      Event_Title: form || eventType,
      Hangar: "REN",
      startAt: start,
      endAt: orderEnd(start, end),
      budgetStartAt: start,
      budgetEndAt: orderEnd(start, end)
    };
    putText(row, "Operator", operatorFromLabel(cellStr(cellAt(raw, customerCol))));
    putText(row, "Reason", cleanReason(cellStr(cellAt(raw, reasonCol))));
    const actualStart = combineDateTime(cellAt(raw, factStartCol), null, "start");
    const actualEnd = combineDateTime(cellAt(raw, factEndCol), null, "end");
    if (actualStart && actualEnd) {
      row.actualStartAt = actualStart;
      row.actualEndAt = orderEnd(actualStart, actualEnd);
    }
    putComment(row, comments);
    drafts.push(makeDraft(fileName, sheet.name, "ren", 5, tail, eventType, row, false));
  }
  return { drafts, seen, skipped };
}

function parseOperator(fileName: string, sheet: LegacySheet): SheetParse {
  const skipped = new Map<string, number>();
  const headerAt = findRow(sheet.rows, (row) => hasHeader(row, "a/c") && (hasHeader(row, "description") || hasHeader(row, "plan")));
  if (headerAt < 0) return { drafts: [], seen: 0, skipped };
  const headerRow = sheet.rows[headerAt] ?? [];
  const subRow = sheet.rows[headerAt + 1] ?? [];
  const cols = groupedColumns(headerRow, subRow);
  const tailCol = colWhere(cols, (_g, name) => name === "a/c");
  const typeCol = colWhere(cols, (_g, name) => name === "a/c type");
  const formCol = colWhere(cols, (_g, name) => name === "description");
  const statusCol = colWhere(cols, (_g, name) => name === "status");
  const reasonCol = colWhere(cols, (_g, name) => name.includes("reason"));
  const planStart = colWhere(cols, (g, name) => g.includes("plan") && name.includes("start"));
  const planEnd = colWhere(cols, (g, name) => g.includes("plan") && name.includes("end"));
  const factStart = colWhere(cols, (g, name) => g.includes("fact") && name.includes("start"));
  const factEnd = colWhere(cols, (g, name) => g.includes("fact") && name.includes("end"));
  const drafts: Draft[] = [];
  let seen = 0;
  const dataFrom = headerAt + (subRow.some((cell) => /start/i.test(cellStr(cell))) ? 2 : 1);
  for (const raw of sheet.rows.slice(dataFrom)) {
    if (!rowHasAny(raw)) continue;
    const tail = canonicalTail(cellAt(raw, tailCol));
    if (!tail) continue;
    seen += 1;
    const start = combineDateTime(cellAt(raw, planStart), null, "start");
    const end = combineDateTime(cellAt(raw, planEnd), null, "end");
    if (!start || !end) {
      addCount(skipped, "нет дат слота", 1);
      continue;
    }
    const form = cellStr(cellAt(raw, formCol));
    const statusRaw = cellStr(cellAt(raw, statusCol));
    const eventType = classifyEventType("", form, statusRaw);
    const comments: string[] = [];
    const row: Record<string, unknown> = {
      Aircraft: tail,
      Operator: operatorFromLabel(sheet.name),
      Event_name: eventType,
      Event_Title: form || eventType,
      startAt: start,
      endAt: orderEnd(start, end),
      budgetStartAt: start,
      budgetEndAt: orderEnd(start, end)
    };
    putText(row, "AircraftType", cellStr(cellAt(raw, typeCol)));
    applyStatus(row, comments, statusRaw);
    putText(row, "Reason", cleanReason(cellStr(cellAt(raw, reasonCol))));
    applyGroupedHours(row, comments, raw, cols);
    const actualStart = combineDateTime(cellAt(raw, factStart), null, "start");
    const actualEnd = combineDateTime(cellAt(raw, factEnd), null, "end");
    if (actualStart && actualEnd) {
      row.actualStartAt = actualStart;
      row.actualEndAt = orderEnd(actualStart, actualEnd);
    }
    putComment(row, comments);
    drafts.push(makeDraft(fileName, sheet.name, "operator", 4, tail, eventType, row, false));
  }
  return { drafts, seen, skipped };
}

function parseVisitList(fileName: string, sheet: LegacySheet, kind: SheetKind): SheetParse {
  const skipped = new Map<string, number>();
  const headerAt = findRow(sheet.rows, (row) => hasHeader(row, "a/c") && (hasHeader(row, "customer") || hasHeader(row, "заказчик")));
  if (headerAt < 0) return { drafts: [], seen: 0, skipped };
  const nameRow = sheet.rows[headerAt] ?? [];
  const groupRow = headerAt > 0 ? sheet.rows[headerAt - 1] ?? [] : [];
  const cols = groupedColumns(groupRow, nameRow);
  const tailCol = colWhere(cols, (_g, name) => name === "a/c");
  const customerCol = colWhere(cols, (_g, name) => name === "customer" || name === "заказчик");
  const typeCol = colWhere(cols, (_g, name) => name === "type" || name === "тип вс");
  const checkCol = colWhere(cols, (_g, name) => name.replace(/^с/, "c") === "check");
  const normCol = colWhere(cols, (_g, name) => name.startsWith("нормализованная форма") && !name.includes("подроб"));
  const detailCol = colWhere(cols, (_g, name) => name.includes("подроб"));
  const hangarCol = colWhere(cols, (_g, name) => name === "hangar" || name === "номер ангара");
  const standCol = colWhere(cols, (_g, name) => name === "мс" || name === "mc");
  const workshopCol = colWhere(cols, (_g, name) => name === "цех");
  const statusCol = colWhere(cols, (_g, name) => name === "status" || name === "статус");
  const comments1 = colWhere(cols, (_g, name) => name === "comments1");
  const comments2 = colWhere(cols, (_g, name) => name === "comments2" || name === "комментарии");
  const reasonCol = colWhere(cols, (_g, name) => name.includes("причина"));
  const deadlineCol = colWhere(cols, (g, name) => (name === "d/l" || name === "dl" || name === "deadline") && !g.includes("факт"));
  const at = periodCols(cols, (g) => g.includes("slot at"));
  const approved = periodCols(cols, (g) => g.includes("утвержден"));
  const customer = periodCols(cols, (g) => g.includes("slot customer") || g.includes("customers"));
  const fact = periodCols(cols, (g) => g.includes("slot fact") || (g.includes("fact") && !g.includes("nrc") && !g.includes("add") && !g.includes("фиксир") && !g.includes("t&m")));
  const priority = kind === "svo" ? 2 : kind === "conditions" ? 3 : kind === "old" ? 6 : 7;
  const source = kind === "svo" ? "svo" : kind === "conditions" ? "conditions" : kind === "old" ? "old" : "refusals";
  const drafts: Draft[] = [];
  let seen = 0;
  for (const raw of sheet.rows.slice(headerAt + 1)) {
    if (!rowHasAny(raw)) continue;
    const tail = canonicalTail(cellAt(raw, tailCol));
    if (!tail) {
      if (rowHasAny(raw.slice(0, 8))) {
        seen += 1;
        addCount(skipped, looksPlaceholder(cellAt(raw, tailCol)) ? "борт-заглушка" : "нет борта или пустая строка", 1);
      }
      continue;
    }
    seen += 1;
    const operational = firstPeriod(raw, [at, approved, customer, fact]);
    if (!operational) {
      addCount(skipped, "нет дат слота", 1);
      continue;
    }
    const form = cellStr(cellAt(raw, checkCol));
    const detail = cellStr(cellAt(raw, detailCol));
    const statusCell = meaningfulStatus(cellStr(cellAt(raw, statusCol)));
    const commentStatus = meaningfulStatus(cellStr(cellAt(raw, comments1)));
    const statusRaw = statusCell || (commentStatus.length <= 40 ? commentStatus : "");
    const eventType = classifyEventType(cellAt(raw, normCol), form || detail, kind === "refusals" ? "" : statusRaw);
    const title = [form, detail].filter(Boolean).join(" · ") || eventType;
    const comments = [
      kind === "refusals" || commentStatus.length > 40 ? commentStatus : "",
      cellStr(cellAt(raw, comments2)),
      regNote(cellAt(raw, tailCol), tail)
    ];
    const row: Record<string, unknown> = {
      Aircraft: tail,
      Event_name: eventType,
      Event_Title: title,
      startAt: operational.start,
      endAt: operational.end
    };
    putText(row, "Operator", operatorFromLabel(cellStr(cellAt(raw, customerCol))));
    putText(row, "AircraftType", cellStr(cellAt(raw, typeCol)));
    applyPlace(row, comments, cellAt(raw, hangarCol), cellAt(raw, standCol));
    applyWorkshop(row, comments, cellAt(raw, workshopCol));
    if (kind === "refusals") row.Status = "Отменено";
    else applyStatus(row, comments, statusRaw);
    putText(row, "Reason", cleanReason(cellStr(cellAt(raw, reasonCol))));
    const deadline = combineDateTime(cellAt(raw, deadlineCol), null, "start");
    if (deadline) row.DeadLine = mskDay(Date.parse(deadline));
    const budget = readPeriod(raw, customer);
    if (budget) {
      row.budgetStartAt = budget.start;
      row.budgetEndAt = budget.end;
    } else {
      row.budgetStartAt = row.startAt;
      row.budgetEndAt = row.endAt;
    }
    const actual = readPeriod(raw, fact);
    if (actual) {
      row.actualStartAt = actual.start;
      row.actualEndAt = actual.end;
    }
    applyGroupedHours(row, comments, raw, cols);
    putComment(row, comments);
    drafts.push(makeDraft(fileName, sheet.name, source, priority, tail, eventType, row, false));
  }
  return { drafts, seen, skipped };
}

function parseCancellations(fileName: string, sheet: LegacySheet): SheetParse {
  const skipped = new Map<string, number>();
  const drafts: Draft[] = [];
  let seen = 0;
  for (const raw of sheet.rows) {
    for (const cell of raw ?? []) {
      const text = cellStr(cell);
      const date = text.match(/(\d{2})\.(\d{2})\.(\d{4})/);
      const tailMatch = text.match(/\b(\d{5})\b/);
      if (!date || !tailMatch) continue;
      seen += 1;
      const tail = canonicalTail(tailMatch[1]);
      if (!tail) {
        addCount(skipped, "борт-заглушка", 1);
        continue;
      }
      const parts = text.split("|").map((part) => part.trim()).filter(Boolean);
      const form = parts.find((part) => !/^\d{5}$/.test(part) && !/^\d{2}\.\d{2}\.\d{4}$/.test(part) && !/rrj|a320|a321|b737|b777/i.test(part)) ?? parts[2] ?? "";
      const start = combineDateTime(`${date[3]}-${date[2]}-${date[1]}`, null, "start");
      const end = combineDateTime(`${date[3]}-${date[2]}-${date[1]}`, null, "end");
      if (!start || !end) continue;
      const eventType = classifyEventType("", form, "");
      const row: Record<string, unknown> = {
        Aircraft: tail,
        Event_name: eventType,
        Event_Title: form || eventType,
        Status: "Отменено",
        startAt: start,
        endAt: orderEnd(start, end),
        Comment: "Лист «отмены»"
      };
      drafts.push(makeDraft(fileName, sheet.name, "cancellations", 8, tail, eventType, row, false));
    }
  }
  return { drafts, seen, skipped };
}

function makeDraft(
  fileName: string,
  sheet: string,
  source: string,
  priority: number,
  tail: string,
  eventType: string,
  row: Record<string, unknown>,
  unplanned: boolean
): Draft {
  return {
    fileName,
    sheet: sheet.trim(),
    source,
    priority,
    tailKey: tailKey(tail),
    eventType,
    startMs: Date.parse(String(row.startAt)),
    endMs: Date.parse(String(row.endAt)),
    unplanned,
    row
  };
}

function isSameVisit(host: Draft, next: Draft): boolean {
  if (host.tailKey !== next.tailKey || host.eventType !== next.eventType) return false;
  if (host.source === next.source && host.sheet === next.sheet && host.fileName === next.fileName) {
    return mskDay(host.startMs) === mskDay(next.startMs) && mskDay(host.endMs) === mskDay(next.endMs);
  }
  if (next.priority >= 8 || host.priority >= 8) {
    const point = next.priority >= 8 ? next.startMs : host.startMs;
    const span = next.priority >= 8 ? host : next;
    return point >= span.startMs && point <= span.endMs;
  }
  const ratio = overlapRatio(host.startMs, host.endMs, next.startMs, next.endMs);
  const lengths = lengthRatio(host.startMs, host.endMs, next.startMs, next.endMs);
  return ratio >= 0.5 && lengths <= 2.5;
}

function fillGaps(host: Draft, extra: Draft) {
  for (const key of ["Hangar", "HangarStand", "Workshop", "Operator", "AircraftType", "DeadLine", "Status", "Reason", "Event_Title", "actualStartAt", "actualEndAt"]) {
    if (isEmpty(host.row[key]) && !isEmpty(extra.row[key])) host.row[key] = extra.row[key];
  }
  if (!host.unplanned && isEmpty(host.row.budgetStartAt) && !isEmpty(extra.row.budgetStartAt)) {
    host.row.budgetStartAt = extra.row.budgetStartAt;
    host.row.budgetEndAt = extra.row.budgetEndAt;
  }
  for (const [key, value] of Object.entries(extra.row)) {
    if (!key.startsWith("labor")) continue;
    if (isEmpty(host.row[key]) && typeof value === "number") host.row[key] = value;
  }
  const extraComment = cellStr(extra.row.Comment);
  if (extraComment) {
    const have = cellStr(host.row.Comment);
    if (!have.includes(extraComment)) putComment(host.row, [extraComment]);
  }
}

function applyPlace(row: Record<string, unknown>, comments: string[], hangarCell: unknown, standCell: unknown) {
  const hangar = hangarFrom(hangarCell);
  const stand = standFrom(standCell);
  if (hangar?.hangar) row.Hangar = hangar.hangar;
  if (hangar?.note) comments.push(hangar.note);
  if (stand?.code) row.HangarStand = stand.code;
  if (stand?.note) comments.push(stand.note);
}

function applyWorkshop(row: Record<string, unknown>, comments: string[], cell: unknown) {
  const workshop = workshopFrom(cell);
  if (!workshop) return;
  if (workshop.code) row.Workshop = workshop.code;
  if (workshop.note) comments.push(`Цех в файле: ${workshop.note}`);
}

function applyStatus(row: Record<string, unknown>, comments: string[], raw: string) {
  const mapped = mapStatus(raw);
  if (mapped) row.Status = mapped;
  else if (raw && !canonEventType(raw) && !isOto(raw)) comments.push(`Статус в файле: ${raw}`);
}

function applySkillHours(
  row: Record<string, unknown>,
  comments: string[],
  raw: unknown[],
  header: Map<string, number>,
  bucket: LaborBucket
) {
  const strParts: string[] = [];
  for (const skill of SKILLS) {
    const index = header.get(skill.toLowerCase());
    const value = hours(cellAt(raw, index ?? null));
    if (value == null || index == null) continue;
    addHours(row, bucket, skill, value);
  }
  const strIndex = header.get("str");
  const str = hours(cellAt(raw, strIndex ?? null));
  if (str != null) strParts.push(`${bucketLabel(bucket)} ${str} ч`);
  if (strParts.length) comments.push(`STR: ${strParts.join(", ")}`);
}

function applyGroupedHours(row: Record<string, unknown>, comments: string[], raw: unknown[], cols: GroupCol[]) {
  const str = new Map<LaborBucket, number>();
  for (const col of cols) {
    const bucket = laborBucket(col.group);
    const skill = skillOf(col.name);
    if (!bucket) continue;
    const value = hours(raw[col.index]);
    if (value == null) continue;
    if (skill) addHours(row, bucket, skill, value);
    if (col.name.toLowerCase() === "str") str.set(bucket, (str.get(bucket) ?? 0) + value);
  }
  if (str.size) {
    const text = [...str.entries()].map(([bucket, value]) => `${bucketLabel(bucket)} ${trimHours(value)} ч`).join(", ");
    comments.push(`STR: ${text}`);
  }
}

function laborBucket(group: string): LaborBucket | null {
  const g = normHeader(group);
  if (!g) return null;
  if (g.includes("nrc") && g.includes("факт")) return "nrcActual";
  if (g.includes("add") && g.includes("факт")) return "addActual";
  if ((g.includes("фиксир") || g.includes("t&m")) && g.includes("факт")) return "actual";
  if (g.includes("nrc")) return "nrcPlan";
  if (g.includes("add")) return "addPlan";
  if (g === "total" || g.includes("фиксир") || g.includes("t&m") || g.includes("доступ")) return "mps";
  return null;
}

function bucketLabel(bucket: LaborBucket): string {
  if (bucket === "mps") return "MPS";
  if (bucket === "actual") return "факт";
  if (bucket === "nrcPlan") return "NRC план";
  if (bucket === "nrcActual") return "NRC факт";
  if (bucket === "addPlan") return "ADD план";
  return "ADD факт";
}

function skillOf(name: string): Skill | null {
  const key = name.trim().toLowerCase();
  if (key === "me") return "ME";
  if (key === "av") return "AV";
  if (key === "int") return "INT";
  if (key === "ndt") return "NDT";
  if (key === "shop") return "SHOP";
  if (key === "cabrep" || key === "cab_rep") return "CabRep";
  return null;
}

function addHours(row: Record<string, unknown>, bucket: LaborBucket, skill: Skill, value: number) {
  const key = `${LABOR_PREFIX[bucket]}_${skill}`;
  const prev = typeof row[key] === "number" ? row[key] : 0;
  row[key] = trimHours(prev + value);
}

type GroupCol = { index: number; group: string; name: string };

function groupedColumns(groupRow: unknown[], nameRow: unknown[]): GroupCol[] {
  let group = "";
  const width = Math.max(groupRow.length, nameRow.length);
  const cols: GroupCol[] = [];
  for (let i = 0; i < width; i += 1) {
    const head = cellStr(groupRow[i]);
    if (head) group = head;
    const sub = cellStr(nameRow[i]);
    const name = sub || head;
    if (!name) continue;
    cols.push({ index: i, group, name: normHeader(name) });
  }
  return cols;
}

function colWhere(cols: GroupCol[], pred: (group: string, name: string) => boolean): number | null {
  const found = cols.find((col) => pred(normHeader(col.group), col.name));
  return found ? found.index : null;
}

function periodCols(cols: GroupCol[], groupTest: (group: string) => boolean): { start: number; end: number } | null {
  const inGroup = cols.filter((col) => groupTest(normHeader(col.group)));
  const start = inGroup.find((col) => col.name === "начало");
  const end = inGroup.find((col) => col.name === "окончание");
  if (!start || !end) return null;
  return { start: start.index, end: end.index };
}

function readPeriod(raw: unknown[], period: { start: number; end: number } | null): { start: string; end: string } | null {
  if (!period) return null;
  const start = combineDateTime(raw[period.start], null, "start");
  const end = combineDateTime(raw[period.end], null, "end");
  if (!start || !end) return null;
  return { start, end: orderEnd(start, end) };
}

function firstPeriod(raw: unknown[], periods: Array<{ start: number; end: number } | null>): { start: string; end: string } | null {
  for (const period of periods) {
    const read = readPeriod(raw, period);
    if (read) return read;
  }
  return null;
}

export function canonicalTail(value: unknown): string | null {
  if (looksPlaceholder(value)) return null;
  const text = cellStr(value).toUpperCase().replace(/\s+/g, "");
  if (!text || text === "0" || text === "-" || text === "—") return null;
  const parts = text.split("/").filter(Boolean);
  const ra = parts.find((part) => /^RA-\d{4,6}$/.test(part));
  if (ra) return ra;
  const digits = parts.map((part) => part.replace(/^RA-/, "")).find((part) => /^\d{4,6}$/.test(part));
  if (digits) return `RA-${digits}`;
  const reg = parts.find((part) => /^[A-Z]{1,2}-[A-Z0-9]{2,5}$/.test(part));
  if (reg) return reg;
  if (/^[A-Z]{1,2}-[A-Z0-9]{2,5}$/.test(text)) return text;
  return null;
}

function looksPlaceholder(value: unknown): boolean {
  const text = cellStr(value).toUpperCase().replace(/\s+/g, "");
  if (!text) return false;
  return text.split("/").some((part) => {
    const body = part.replace(/^RA-/, "");
    return /\d/.test(body) && /X/.test(body);
  });
}

function regNote(value: unknown, tail: string): string {
  const text = cellStr(value).toUpperCase().replace(/\s+/g, "");
  if (!text) return "";
  const digits = tail.replace(/^RA-/i, "");
  const extra = text.split("/").filter((part) => part && part !== tail && part.replace(/^RA-/, "") !== digits);
  if (!extra.length) return "";
  return `Прежний рег. номер: ${extra.join("/")}`;
}

export function operatorFromLabel(raw: string): string {
  const text = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (!text) return "";
  const ru = text.replace(/c/g, "с").replace(/e/g, "е");
  if (text === "akr" || text === "акр" || text.includes("россия")) return "AKR";
  if (text === "afl" || text.includes("аэрофлот") || text === "новое afl") return "AFL";
  if (text === "pbd" || text === "pobeda" || text.includes("победа")) return "PBD";
  if (text.includes("nord") || text === "nwa") return "Nordwind";
  if (text.includes("alrosa") || text.includes("алроса")) return "Alrosa";
  if (ru.includes("северсталь")) return "Severstal";
  if (text.includes("azimuth") || text.includes("азимут")) return "Azimuth";
  if (text.replace(/\s+/g, "") === "ifly" || text === "i fly") return "I Fly";
  if (text.includes("yamal") || text.includes("ямал")) return "Yamal";
  if (text.includes("якут")) return "Якутия";
  if (text.includes("lukoil") || text.includes("лукойл")) return "Lukoil";
  return raw.trim();
}

function hangarFrom(value: unknown): { hangar: string; note: string } | null {
  const text = cellStr(value).trim();
  if (!text || text === "-" || text === "—" || /^мс$/i.test(text)) return null;
  const key = text.toUpperCase().replace(/\s+/g, "");
  if (key === "KJA") return { hangar: "KJA", note: "" };
  if (key === "REN" || key === "РЕН") return { hangar: "REN", note: "" };
  const body = key.replace(/^АНГАР/, "").replace(/^HANGAR/, "");
  const num = body.match(/^(\d{1,2})(?:\/(\d{1,2}))?$/);
  if (num?.[1]) return { hangar: `Ангар ${num[1]}`, note: num[2] ? `В файле ангар ${text}` : "" };
  return { hangar: text.replace(/\s+/g, " "), note: "" };
}

function standFrom(value: unknown): { code: string; note: string } | null {
  const original = cellStr(value).trim();
  let text = original.toUpperCase().replace(/\s+/g, "");
  if (!text || text === "-" || text === "МС") return null;
  if (text.startsWith("MC")) text = `МС${text.slice(2)}`;
  const match = text.match(/^(МС)-?(\d)(?:\/(?:МС-?)?(\d))?/);
  if (!match?.[2]) return null;
  return {
    code: `МС-${match[2]}`,
    note: match[3] ? `В файле место ${original}` : ""
  };
}

function workshopFrom(value: unknown): { code: string; note: string } | null {
  const text = cellStr(value).replace(/\s+/g, " ").trim();
  if (!text || text === "?" || text === "-" || text === "—") return null;
  const first = text.split(/\s*(?:\+|\/)\s*/)[0]?.split("(")[0]?.trim() ?? "";
  const upper = first.toLocaleUpperCase("ru-RU").replace(/\s+/g, "");
  const match = upper.match(/^(ЦПТО|ЦОТО|ЦПУ|ЦПОИ|ЦРКВС|ЦДНК|ЦООИ|ЦРВСК)(\d+)?/);
  if (!match) return { code: "", note: text };
  const code = match[2] ? `${match[1]} ${match[2]}` : match[1]!;
  return { code, note: text !== code ? text : "" };
}

const LATIN_LOOKALIKE: Record<string, string> = {
  а: "a",
  е: "e",
  о: "o",
  р: "p",
  с: "c",
  у: "y",
  х: "x",
  к: "k",
  м: "m",
  н: "h",
  в: "b",
  т: "t"
};

export function mapStatus(raw: string): string | null {
  const text = raw.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
  if (!text || canonEventType(raw) || isOto(raw)) return null;
  const en = text.replace(/[аеорсухкмнвт]/g, (ch) => LATIN_LOOKALIKE[ch] ?? ch);
  if (text.includes("не согласован") || text.includes("нет слота") || text.includes("не устроил") || en === "cancelled" || en === "canceled" || text.includes("отмен")) {
    return "Отменено";
  }
  if (en === "performed" || text === "завершено" || text === "завершен") return "Завершено";
  if (en === "in progress" || text === "в работе") return "В работе";
  if (en.includes("preliminary") || en === "tender" || text.includes("прорабатывает")) return "На согласовании с заказчиком";
  if (en === "not confirmed" || text.includes("не отправлен") || text.includes("отправлен на цех") || text.includes("не определен") || text.includes("на согласовании") || text.includes("не помещается")) {
    return "На согласовании с исполнителем";
  }
  if (en === "confirmed" || text === "согласовано" || text === "согласован") return "Согласовано с заказчиком";
  return null;
}

function canonEventType(raw: string): string | null {
  const text = raw.trim().toLowerCase().replace(/\s+/g, "");
  if (!text) return null;
  if (text === "ото" || text === "oto") return "ОТО";
  if (["a-check", "а-чек", "a-чек", "acheck", "ачек"].includes(text)) return "A-check";
  if (["c-check", "с-чек", "c-чек", "ccheck", "си-чек", "сичек"].includes(text)) return "C-check";
  if (text === "add") return "ADD";
  if (["b-check", "bcheck", "б-чек"].includes(text)) return "B-check";
  return null;
}

function inferEventType(form: string): string {
  const text = form.trim().toLowerCase().replace(/\s+/g, " ");
  if (!text) return "ADD";
  if (text === "c" || text === "с") return "C-check";
  if (text === "a" || text === "а") return "A-check";
  if (text === "b" || text === "б") return "B-check";
  if (/(^|[^a-zа-яё])ото([^a-zа-яё]|$)/i.test(text) || /\boto\b/i.test(text)) return "ОТО";
  if (/a-?\s*check|а-?\s*чек|\ba\d{2}\b/i.test(text)) return "A-check";
  if (/c-?\s*check|с-?\s*чек|си-?\s*чек|\d+\s*[cс]\b|[cс]\s*\+/i.test(text)) return "C-check";
  return "ADD";
}

function isOto(value: unknown): boolean {
  const text = cellStr(value).trim().toLowerCase();
  return text === "ото" || text === "oto";
}

function cleanReason(value: string): string {
  if (!value) return "";
  if (/отклонений нет/i.test(value)) return "";
  return value;
}

function combineDateTime(dateCell: unknown, timeCell: unknown, role: "start" | "end"): string | null {
  if (isBlank(dateCell)) return null;
  const iso = cellToIsoLocal(dateCell);
  if (!iso) return null;
  const parts = wallParts(iso);
  if (parts.y < 2000 || parts.y > 2040) return null;
  const clock = timeOf(timeCell);
  let hour = parts.H;
  let minute = parts.M;
  const dateHasClock = parts.H !== 0 || parts.M !== 0;
  if (clock) {
    hour = clock.H;
    minute = clock.M;
  } else if (!dateHasClock && role === "end") {
    hour = 23;
    minute = 59;
  }
  const text = `${parts.y}-${pad(parts.m)}-${pad(parts.d)} ${pad(hour)}:${pad(minute)}`;
  return cellToIsoLocal(text);
}

function orderEnd(startIso: string, endIso: string): string {
  if (Date.parse(endIso) > Date.parse(startIso)) return endIso;
  return new Date(Date.parse(startIso) + 24 * 60 * 60 * 1000).toISOString();
}

function timeOf(value: unknown): { H: number; M: number } | null {
  if (isBlank(value)) return null;
  if (typeof value === "number" && value >= 0 && value < 1) {
    const mins = Math.round(value * 24 * 60) % (24 * 60);
    return { H: Math.floor(mins / 60), M: mins % 60 };
  }
  if (typeof value === "string") {
    const match = value.trim().match(/^(\d{1,2}):(\d{2})/);
    if (match?.[1] && match[2]) return { H: Number(match[1]) % 24, M: Number(match[2]) % 60 };
  }
  const iso = cellToIsoLocal(value);
  if (!iso) return null;
  const parts = wallParts(iso);
  if (parts.y < 1905) return { H: parts.H, M: parts.M };
  return null;
}

function wallParts(iso: string): { y: number; m: number; d: number; H: number; M: number } {
  const wall = new Date(Date.parse(iso) + MSK_OFFSET_MINUTES * 60_000);
  return {
    y: wall.getUTCFullYear(),
    m: wall.getUTCMonth() + 1,
    d: wall.getUTCDate(),
    H: wall.getUTCHours(),
    M: wall.getUTCMinutes()
  };
}

function hours(value: unknown): number | null {
  if (isBlank(value) || value instanceof Date) return null;
  const num = typeof value === "number" ? value : Number(String(value).trim().replace(/\s/g, "").replace(",", "."));
  if (!Number.isFinite(num) || num <= 0 || num > 100_000) return null;
  return trimHours(num);
}

function trimHours(value: number): number {
  return Math.round(value * 100) / 100;
}

function headerIndex(row: unknown[]): Map<string, number> {
  const map = new Map<string, number>();
  row.forEach((cell, index) => {
    const key = normHeader(cellStr(cell));
    if (key && !map.has(key)) map.set(key, index);
  });
  return map;
}

function meaningfulStatus(raw: string): string {
  if (/^[01]$/.test(raw.trim())) return "";
  return raw.trim();
}

function headerFind(map: Map<string, number>, pred: (key: string) => boolean): number | null {
  for (const [key, index] of map) {
    if (pred(key)) return index;
  }
  return null;
}

function headerPick(map: Map<string, number>, ...names: string[]): number | null {
  for (const name of names) {
    const index = map.get(normHeader(name));
    if (index != null) return index;
  }
  return null;
}

function nextHeader(row: unknown[], after: number | null, name: string): number | null {
  if (after == null) return null;
  const wanted = normHeader(name);
  for (let i = after + 1; i < row.length; i += 1) {
    if (normHeader(cellStr(row[i])) === wanted) return i;
  }
  return null;
}

function findRow(rows: unknown[][], pred: (row: unknown[]) => boolean): number {
  const limit = Math.min(rows.length, 12);
  for (let i = 0; i < limit; i += 1) {
    if (pred(rows[i] ?? [])) return i;
  }
  return -1;
}

function hasHeader(row: unknown[], name: string): boolean {
  const wanted = normHeader(name);
  return row.some((cell) => {
    const key = normHeader(cellStr(cell));
    return key === wanted || key.replace(/^с/, "c") === wanted;
  });
}

function cellAt(row: unknown[], index: number | null): unknown {
  if (index == null || index < 0) return null;
  return row[index];
}

function cellStr(value: unknown): string {
  if (value == null) return "";
  return String(value).replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function normHeader(value: string): string {
  return value.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
}

function isBlank(value: unknown): boolean {
  if (value == null || value === "") return true;
  if (typeof value === "string" && /^(nil|n\/a|null|#n\/a|#div\/0!|-|—)$/i.test(value.trim())) return true;
  return false;
}

function isEmpty(value: unknown): boolean {
  return value == null || value === "";
}

function rowHasAny(row: unknown[]): boolean {
  return row.some((cell) => !isBlank(cell));
}

function putText(row: Record<string, unknown>, key: string, value: string) {
  if (value) row[key] = value;
}

function putComment(row: Record<string, unknown>, parts: string[]) {
  const have = cellStr(row.Comment);
  const next = [...new Set([have, ...parts.map((part) => part.trim())].filter(Boolean))];
  if (next.length) row.Comment = next.join(". ").slice(0, 1500);
}

function tailKey(tail: string): string {
  const digits = tail.match(/(\d{4,6})$/);
  if (digits?.[1] && tail.toUpperCase().startsWith("RA-")) return digits[1];
  return tail.toUpperCase();
}

function mskDay(ms: number): string {
  return new Date(ms + MSK_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
}

function overlapRatio(a0: number, a1: number, b0: number, b1: number): number {
  const left = Math.max(a0, b0);
  const right = Math.min(a1, b1);
  if (right <= left) return 0;
  const shorter = Math.max(1, Math.min(a1 - a0, b1 - b0));
  return (right - left) / shorter;
}

function lengthRatio(a0: number, a1: number, b0: number, b1: number): number {
  const left = Math.max(1, a1 - a0);
  const right = Math.max(1, b1 - b0);
  return Math.max(left, right) / Math.min(left, right);
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function addCount(map: Map<string, number>, key: string, count: number) {
  map.set(key, (map.get(key) ?? 0) + count);
}
