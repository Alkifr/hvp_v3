import ExcelJS from "exceljs";

import { groupTowRegistryRows } from "./towRegistryHangar";

export const TOW_EXPORT_COLUMNS: Array<{ key: string; title: string }> = [
  { key: "seq", title: "№" },
  { key: "aircraftType", title: "Тип ВС" },
  { key: "tailNumber", title: "Бортовой номер" },
  { key: "operator", title: "Оператор" },
  { key: "fromStand", title: "Откуда (с МС)" },
  { key: "toStand", title: "Куда (на МС)" },
  { key: "plannedStartMsk", title: "Плановое время начала буксировки (мск)" },
  { key: "standOccupancy", title: "Требуемая продолжительность занятия МС" },
  { key: "notes", title: "Примечание" },
  { key: "toSlotDuration", title: "Продолжительность слотов ТО" },
  { key: "positionComment", title: "Позиция" },
  { key: "startChangeReason", title: "Причина изменения времени начала буксировки (<60 мин)" }
];

export const TOW_REGISTRY_EXPORT_COLUMNS: Array<{ key: string; title: string }> = [
  { key: "seq", title: "Строка" },
  { key: "hangarNumber", title: "Ангар" },
  { key: "aircraftType", title: "Тип ВС" },
  { key: "tailNumber", title: "Бортовой номер" },
  { key: "operator", title: "Оператор" },
  { key: "eventTitle", title: "Событие" },
  { key: "eventStartMsk", title: "Начало события (мск)" },
  { key: "eventEndMsk", title: "Окончание события (мск)" },
  { key: "inMark", title: "Закатка" },
  { key: "inFrom", title: "Закатка откуда" },
  { key: "inTo", title: "Закатка куда" },
  { key: "inStartMsk", title: "Закатка начало (мск)" },
  { key: "inEndMsk", title: "Закатка окончание (мск)" },
  { key: "outMark", title: "Выкатка" },
  { key: "outFrom", title: "Выкатка откуда" },
  { key: "outTo", title: "Выкатка куда" },
  { key: "outStartMsk", title: "Выкатка начало (мск)" },
  { key: "outEndMsk", title: "Выкатка окончание (мск)" },
  { key: "changeMark", title: "Отличие от отправки" }
];

function groupRows(rows: Array<Record<string, string | number | null | undefined>>) {
  return groupTowRegistryRows(
    rows.map((row, index) => ({
      ...row,
      id: String(row.id ?? `row:${index}`),
      hangarId: String(row.hangarId ?? ""),
      hangarNumber: String(row.hangarNumber ?? ""),
      plannedStartAt: String(row.plannedStartAt ?? ""),
      seq: Number(row.seq) || index + 1,
      tailNumber: String(row.tailNumber ?? "")
    }))
  );
}

const TOW_EXPORT_WIDTHS = [6, 12, 14, 14, 12, 12, 20, 36, 18, 20, 14, 24];
const HANGAR_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFD966" } };
const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin" },
  left: { style: "thin" },
  bottom: { style: "thin" },
  right: { style: "thin" }
};

function excelLines(value: string | number | null | undefined, width: number): number {
  const room = Math.max(4, width - 1);
  return String(value ?? "")
    .split(/\r?\n/)
    .reduce((sum, part) => sum + Math.max(1, Math.ceil((part.length || 1) / room)), 0);
}

function excelRowHeight(values: Array<string | number | null | undefined>, widths: number[]): number {
  let lines = 1;
  values.forEach((value, index) => {
    lines = Math.max(lines, excelLines(value, widths[index] ?? 14));
  });
  return Math.min(64, 15 * lines + 6);
}

function writeTowSheet(
  ws: ExcelJS.Worksheet,
  columns: Array<{ key: string; title: string }>,
  groups: Array<{ label: string; rows: Array<Record<string, string | number | null | undefined>> }>
) {
  const widths = columns.map((_, index) => TOW_EXPORT_WIDTHS[index] ?? 16);
  const header = ws.addRow(columns.map((column) => column.title));
  header.height = excelRowHeight(
    columns.map((column) => column.title),
    widths
  );
  header.eachCell((cell) => {
    cell.font = { bold: true, size: 11 };
    cell.alignment = { wrapText: true, vertical: "middle", horizontal: "center" };
  });
  const labelSpan = columns.length;
  for (const group of groups) {
    const band = ws.addRow([group.label]);
    if (labelSpan > 1) ws.mergeCells(band.number, 1, band.number, labelSpan);
    for (let col = 1; col <= labelSpan; col += 1) {
      const cell = band.getCell(col);
      cell.font = { bold: true, size: 11 };
      cell.fill = HANGAR_FILL;
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    }
    band.height = 20;
    for (const row of group.rows) {
      const values = columns.map((column) => row[column.key] ?? "");
      const data = ws.addRow(values);
      data.height = excelRowHeight(values, widths);
      data.eachCell({ includeEmpty: true }, (cell) => {
        cell.font = { size: 11 };
        cell.border = THIN_BORDER;
        cell.alignment = { wrapText: true, vertical: "middle", horizontal: "center" };
      });
    }
  }
  widths.forEach((width, index) => {
    ws.getColumn(index + 1).width = width;
  });
  ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
}

export async function downloadTowReportXlsx(
  rows: Array<Record<string, string | number | null | undefined>>,
  fileName: string,
  columns: Array<{ key: string; title: string }> = TOW_EXPORT_COLUMNS
) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "HVP";
  const ws = wb.addWorksheet("Буксировки", { views: [{ state: "frozen", ySplit: 1 }] });
  writeTowSheet(ws, columns, groupRows(rows));
  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}
