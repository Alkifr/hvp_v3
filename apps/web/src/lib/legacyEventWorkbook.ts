import * as XLSX from "xlsx";

import { isLegacyWorkbook, legacySheetNames, type LegacySheet, type LegacyWorkbook } from "./legacyEventImport";

function asArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

export function workbookSheetNames(buffer: ArrayBuffer | Uint8Array): string[] {
  const book = XLSX.read(asArrayBuffer(buffer), { type: "array", bookSheets: true });
  return book.SheetNames;
}

/** Читает только табличные листы миграции, без календарных сеток ангаров. */
export function readLegacyWorkbook(buffer: ArrayBuffer | Uint8Array, fileName: string): LegacyWorkbook {
  const wanted = legacySheetNames(workbookSheetNames(buffer));
  const book = XLSX.read(asArrayBuffer(buffer), { type: "array", cellDates: false, sheets: wanted });
  const sheets: LegacySheet[] = wanted.map((name) => {
    const ws = book.Sheets[name];
    const rows = ws
      ? (XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false }) as unknown[][])
      : [];
    return { name, rows };
  });
  return { fileName, sheets };
}

export { isLegacyWorkbook };
