import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  canonicalTail,
  classifyEventType,
  convertLegacyWorkbooks,
  mapStatus,
  operatorFromLabel,
  type LegacyWorkbook
} from "./legacyEventImport.ts";
import { readLegacyWorkbook } from "./legacyEventWorkbook.ts";

test("event type: ОТО overrides ADD, forms fall into A/C/ADD", () => {
  assert.equal(classifyEventType("ADD", "Демонтаж двигателя", "ОТО"), "ОТО");
  assert.equal(classifyEventType("A-check", "A03, ADD", ""), "A-check");
  assert.equal(classifyEventType("C-check", "1C+2C", ""), "C-check");
  assert.equal(classifyEventType("", "C+2C+6Y", ""), "C-check");
  assert.equal(classifyEventType("", "C", ""), "C-check");
  assert.equal(classifyEventType("", "Замена двигателя", ""), "ADD");
  assert.equal(classifyEventType("", "B", ""), "B-check");
});

test("tails, operators and statuses", () => {
  assert.equal(canonicalTail("73702"), "RA-73702");
  assert.equal(canonicalTail("VQ-BQM/RA-73149"), "RA-73149");
  assert.equal(canonicalTail("VP-BGB"), "VP-BGB");
  assert.equal(canonicalTail("RA-737XX"), null);
  assert.equal(operatorFromLabel("АКР"), "AKR");
  assert.equal(operatorFromLabel("Nord Wind"), "Nordwind");
  assert.equal(operatorFromLabel("Cеверсталь"), "Severstal");
  assert.equal(mapStatus("Завершен"), "Завершено");
  assert.equal(mapStatus("Согласовано"), "Согласовано с заказчиком");
  assert.equal(mapStatus("Отправлен на цех"), "На согласовании с исполнителем");
  assert.equal(mapStatus("Сonfirmed"), "Согласовано с заказчиком");
  assert.equal(mapStatus("ОТО"), null);
  assert.equal(mapStatus("Not Confirmed"), "На согласовании с исполнителем");
});

test("slot row becomes an unplanned ОТО with MPS hours and hangar", () => {
  const book: LegacyWorkbook = {
    fileName: "slots.xlsx",
    sheets: [
      {
        name: "Слоты ПТО",
        rows: [
          ["Номер ВС", "Форма ТО", "Нормализованная форма", "Слот для ТО (плановый/внеплановый)", "Дата начала слота", "Время начала слота", "Дата окончания слота", "Время окончания слота", "ME", "AV", "Статус", "Номер ангара", "Номер МС в ангаре", "Подразделение", "Заказчик", "Тип ВС", "Комментарии ИТП / Специфические работы, влияющие на увеличение слота"],
          ["89062", "Демонтаж двигателя", "ADD", "внеплановый", "2026-12-01", "08:00", "2026-12-03", "20:00", 12.5, "-", "ОТО", 2, "MC-1", "ЦОТО 5 + ЦПТО 4", "АКР", "RRJ-95", "ночная работа"]
        ]
      }
    ]
  };
  const [row] = convertLegacyWorkbooks([book]).rows;
  assert.equal(row?.Aircraft, "RA-89062");
  assert.equal(row?.Event_name, "ОТО");
  assert.equal(row?.Event_Title, "Демонтаж двигателя");
  assert.equal(row?.Operator, "AKR");
  assert.equal(row?.Hangar, "Ангар 2");
  assert.equal(row?.HangarStand, "МС-1");
  assert.equal(row?.Workshop, "ЦОТО 5");
  assert.equal(row?.Status, undefined);
  assert.equal(row?.budgetStartAt, undefined);
  assert.equal(row?.laborMps_ME, 12.5);
  assert.equal(row?.laborMps_AV, undefined);
  assert.match(String(row?.Comment), /ночная работа/);
  assert.match(String(row?.Comment), /ЦОТО 5 \+ ЦПТО 4/);
  assert.ok(Date.parse(String(row?.endAt)) > Date.parse(String(row?.startAt)));
});

test("same sheet keeps overlapping ADD jobs, other sheets collapse the same C-check", () => {
  const slots: LegacyWorkbook = {
    fileName: "slots.xlsx",
    sheets: [
      {
        name: "Слоты ПТО",
        rows: [
          ["Номер ВС", "Форма ТО", "Нормализованная форма", "Слот для ТО (плановый/внеплановый)", "Дата начала слота", "Дата окончания слота", "Номер ангара", "Статус"],
          ["73105", "ADD 1", "ADD", "внеплановый", "2026-03-01", "2026-03-05", "5", "Завершен"],
          ["73105", "ADD 2", "ADD", "внеплановый", "2026-03-03", "2026-03-08", "5", "Завершен"],
          ["73135", "1C", "C-check", "плановый", "2026-07-28", "2026-08-08", "4", "Согласовано"]
        ]
      }
    ]
  };
  const hangar: LegacyWorkbook = {
    fileName: "hangar.xlsx",
    sheets: [
      {
        name: "LIST SVO_KJA",
        rows: [
          [null, null, null, null, null, null, null, null, "Slot Customers", null, null, "Slot AT План", null, null, null, null, null],
          ["Флот", "Год", "Customer", "A/C", "Type", "Дата производства", "Лет", "Сheck", "Начало", "Окончание", "D/L", "Начало", "Окончание", "Days", "Hangar", "МС", "Status"],
          ["УФ", "2026", "AFL", "RA-73135", "A320 CEO", null, null, "C", "2026-07-01", "2026-07-20", "2026-07-25", "2026-07-28", "2026-08-08", 12, "KJA", "МС-3", "performed"],
          ["УФ", "2026", "AFL", "RA-73700", "A320", null, null, "Замена двигателя", "2026-04-01", "2026-04-02", null, "2026-04-01", "2026-04-02", 2, "KJA", "MC-2", ""]
        ]
      },
      {
        name: "LIST REN",
        rows: [
          ["Номер строки для ключа", null, "Рег номер ВС", "Описание ТО", "Начало ПЛАН", "Окончание", "Дней ТО", "Начало ФАКТ", "Окончание", "Дней ТО", "Задержка", "ПРИЧИНА", "Customer"],
          [2, "73192", "VQ-BUF", "C", "2016-09-17", "2016-10-07", 20, "2016-09-26", "2016-11-08", 43, 23, "детали", "AFL"]
        ]
      }
    ]
  };
  const conversion = convertLegacyWorkbooks([slots, hangar]);
  const adds = conversion.rows.filter((row) => row.Aircraft === "RA-73105");
  assert.equal(adds.length, 2);
  const check = conversion.rows.find((row) => row.Aircraft === "RA-73135");
  assert.equal(check?.Event_name, "C-check");
  assert.equal(check?.Hangar, "Ангар 4");
  assert.equal(check?.Status, "Согласовано с заказчиком");
  assert.ok(check?.DeadLine);
  const kja = conversion.rows.find((row) => row.Aircraft === "RA-73700");
  assert.equal(kja?.Hangar, "KJA");
  assert.equal(kja?.Event_name, "ADD");
  assert.equal(kja?.HangarStand, "МС-2");
  const ren = conversion.rows.find((row) => row.Aircraft === "RA-73192");
  assert.equal(ren?.Hangar, "REN");
  assert.equal(ren?.Event_name, "C-check");
  assert.match(String(ren?.Comment), /VQ-BUF/);
  assert.equal(ren?.Status, undefined);
  const merged = conversion.sources.find((item) => item.sheet === "LIST SVO_KJA");
  assert.equal(merged?.merged, 1);
  assert.equal(merged?.kept, 1);
});

test("a short ADD is not swallowed by a long ADD of the same tail", () => {
  const book: LegacyWorkbook = {
    fileName: "hangar.xlsx",
    sheets: [
      {
        name: "Слоты ПТО",
        rows: [
          ["Номер ВС", "Форма ТО", "Нормализованная форма", "Слот для ТО (плановый/внеплановый)", "Дата начала слота", "Дата окончания слота"],
          ["73700", "короткий", "ADD", "внеплановый", "2026-04-02", "2026-04-03"]
        ]
      },
      {
        name: "LIST SVO",
        rows: [
          ["Slot AT План"],
          ["Customer", "A/C", "Сheck", "Начало", "Окончание", "Hangar"],
          ["AFL", "RA-73700", "ADD jobs", "2026-04-01", "2026-05-15", "1"]
        ]
      }
    ]
  };
  // The fixture's group row must sit above the name row. Rebuild with an explicit group row.
  book.sheets[1] = {
    name: "LIST SVO",
    rows: [
      [null, null, null, "Slot AT План", null, null],
      ["Customer", "A/C", "Сheck", "Начало", "Окончание", "Hangar"],
      ["AFL", "RA-73700", "ADD jobs", "2026-04-01", "2026-05-15", "1"]
    ]
  };
  const rows = convertLegacyWorkbooks([book]).rows.filter((row) => row.Aircraft === "RA-73700");
  assert.equal(rows.length, 2);
});

const migDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../ex_mig");
const slotName = "Прoработка слотoв 2026.xlsx";
const hangarName = "NEW Hangar visit Plan 2025-2027  27.11.2027.xlsx";
const hasMigrationBooks = existsSync(path.join(migDir, slotName)) && existsSync(path.join(migDir, hangarName));

test(
  "real migration workbooks convert into import rows",
  { skip: hasMigrationBooks ? false : "локальные книги миграции не входят в репозиторий" },
  () => {
    const slot = readLegacyWorkbook(readFileSync(path.join(migDir, slotName)), slotName);
    const hangar = readLegacyWorkbook(readFileSync(path.join(migDir, hangarName)), hangarName);
    const conversion = convertLegacyWorkbooks([slot, hangar]);
    assert.ok(conversion.rows.length > 2000, `rows ${conversion.rows.length}`);
    assert.ok(conversion.rows.length < 5000, `rows ${conversion.rows.length}`);
    for (const row of conversion.rows) {
      assert.ok(row.Aircraft);
      assert.ok(row.Event_name);
      assert.ok(Date.parse(String(row.endAt)) > Date.parse(String(row.startAt)));
      assert.equal(String(row.Aircraft).includes("XX"), false);
    }
    assert.ok(conversion.rows.some((row) => row.Event_name === "ОТО"));
    assert.ok(conversion.rows.some((row) => row.Hangar === "REN"));
    assert.ok(conversion.rows.some((row) => row.Hangar === "KJA"));
    assert.ok(conversion.rows.some((row) => row.Event_name === "C-check" && row.Hangar === "REN"));
    assert.ok(conversion.rows.some((row) => typeof row.laborMps_ME === "number"));
    const merged = conversion.sources.reduce((sum, item) => sum + item.merged, 0);
    assert.ok(merged > 20, `merged ${merged}`);
    const ren = conversion.sources.find((item) => item.sheet === "LIST REN");
    assert.ok((ren?.kept ?? 0) > 200, `REN kept ${ren?.kept}`);
  }
);
