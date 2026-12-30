import assert from "node:assert/strict";
import test from "node:test";

import { APRON_STAND_LABEL, buildTowReportRow, fillsStandOccupancy, formatDurationLabel, formatMskDateTime, inferTowRoute } from "./towReport.js";

test("formatMskDateTime uses +3 offset", () => {
  assert.equal(formatMskDateTime(new Date("2026-09-18T09:00:00.000Z")), "18.09.2026 12:00");
});

test("fillsStandOccupancy leaves hangar standing and inbound empty", () => {
  assert.equal(fillsStandOccupancy({ hasTow: false, toStand: "A1" }), false);
  assert.equal(fillsStandOccupancy({ hasTow: true, direction: "IN", toStand: "A1" }), false);
  assert.equal(fillsStandOccupancy({ hasTow: true, directionLabel: "Закатка", toStand: "B2" }), false);
  assert.equal(fillsStandOccupancy({ hasTow: true, direction: "OUT", toStand: "МС" }), true);
  assert.equal(fillsStandOccupancy({ hasTow: true, toStand: "МС" }), true);
});

test("formatDurationLabel", () => {
  assert.equal(formatDurationLabel(90 * 60_000), "1 ч 30 мин");
  assert.equal(formatDurationLabel(2 * 60 * 60_000), "2 ч");
  assert.equal(formatDurationLabel(15 * 60_000), "15 мин");
  assert.equal(formatDurationLabel(0), "");
});

test("infer inbound tow onto first placement from apron МС", () => {
  const placementStart = new Date("2026-09-18T10:00:00.000Z");
  const route = inferTowRoute(
    new Date("2026-09-18T09:30:00.000Z"),
    placementStart,
    [
      {
        id: "p1",
        startAt: placementStart,
        endAt: new Date("2026-09-18T18:00:00.000Z"),
        hangarId: "h1",
        hangarCode: "1",
        hangarName: "Ангар 1",
        standCode: "A1"
      }
    ]
  );
  assert.equal(route.direction, "IN");
  assert.equal(route.fromStand, APRON_STAND_LABEL);
  assert.equal(route.toStand, "A1");
  assert.equal(route.hangarCode, "1");
  assert.equal(route.placementId, "p1");
});

test("infer outbound to apron and transfer between placements", () => {
  const p1 = {
    id: "p1",
    startAt: new Date("2026-09-18T08:00:00.000Z"),
    endAt: new Date("2026-09-18T12:00:00.000Z"),
    hangarId: "h1",
    hangarCode: "1",
    hangarName: "Ангар 1",
    standCode: "A1"
  };
  const p2 = {
    id: "p2",
    startAt: new Date("2026-09-18T13:00:00.000Z"),
    endAt: new Date("2026-09-18T18:00:00.000Z"),
    hangarId: "h2",
    hangarCode: "2",
    hangarName: "Ангар 2",
    standCode: "B2"
  };
  const out = inferTowRoute(p1.endAt, new Date("2026-09-18T12:20:00.000Z"), [p1, p2]);
  assert.equal(out.direction, "OUT");
  const late = inferTowRoute(new Date("2026-09-18T14:00:00.000Z"), new Date("2026-09-18T14:30:00.000Z"), [p1], undefined, p1);
  assert.equal(late.direction, "OUT");
  assert.equal(late.fromStand, "A1");
  assert.equal(late.toStand, APRON_STAND_LABEL);
  assert.equal(out.fromStand, "A1");
  assert.equal(out.toStand, APRON_STAND_LABEL);

  const xfer = inferTowRoute(p1.endAt, p2.startAt, [p1, p2]);
  assert.equal(xfer.direction, "TRANSFER");
  assert.equal(xfer.fromStand, "A1");
  assert.equal(xfer.toStand, "B2");
  assert.equal(xfer.hangarCode, "2");
  assert.equal(xfer.placementId, "p2");
});

test("bound placement on split event uses that stand for inbound", () => {
  const p1 = {
    id: "p1",
    startAt: new Date("2026-09-18T08:00:00.000Z"),
    endAt: new Date("2026-09-18T12:00:00.000Z"),
    hangarId: "h1",
    hangarCode: "1",
    hangarName: "Ангар 1",
    standCode: "A1"
  };
  const p2 = {
    id: "p2",
    startAt: new Date("2026-09-18T13:00:00.000Z"),
    endAt: new Date("2026-09-18T18:00:00.000Z"),
    hangarId: "h2",
    hangarCode: "2",
    hangarName: "Ангар 2",
    standCode: "B2"
  };
  const route = inferTowRoute(
    new Date("2026-09-18T12:30:00.000Z"),
    p2.startAt,
    [p1, p2],
    undefined,
    p2
  );
  assert.equal(route.direction, "IN");
  assert.equal(route.fromStand, APRON_STAND_LABEL);
  assert.equal(route.toStand, "B2");
  assert.equal(route.hangarCode, "2");
  assert.equal(route.placementId, "p2");
});

test("inside-stage tow with apron label is inbound", () => {
  const placementStart = new Date("2026-09-18T10:00:00.000Z");
  const placement = {
    id: "p1",
    startAt: placementStart,
    endAt: new Date("2026-09-18T18:00:00.000Z"),
    hangarId: "h1",
    hangarCode: "1",
    hangarName: "Ангар 1",
    standCode: "A1"
  };
  const route = inferTowRoute(
    placementStart,
    new Date("2026-09-18T10:30:00.000Z"),
    [placement],
    undefined,
    placement
  );
  assert.equal(route.direction, "IN");

  const row = buildTowReportRow({
    id: "t-in",
    eventId: "e1",
    startAt: placementStart,
    endAt: new Date("2026-09-18T10:30:00.000Z"),
    fromLabel: APRON_STAND_LABEL,
    toLabel: "A1",
    notes: null,
    positionComment: null,
    startChangeReason: null,
    occupancyEndAt: null,
    fromStandCode: null,
    toStandCode: null,
    placementId: "p1",
    eventTitle: "C-check",
    eventStatus: "IN_PROGRESS",
    eventTypeId: "et1",
    eventType: "C-check",
    eventNotes: null,
    eventStartAt: placementStart,
    eventEndAt: placement.endAt,
    hangarId: "h1",
    hangarCode: "1",
    hangarName: "Ангар 1",
    reservationStandCode: "A1",
    tailNumber: "VP-BXX",
    aircraftId: "ac1",
    aircraftType: "A320",
    aircraftTypeId: "t1",
    operator: "AFL",
    operatorId: "op1",
    customerSlotStartAt: null,
    customerSlotEndAt: null,
    placements: [placement]
  });
  assert.equal(row.directionLabel, "Закатка");
  assert.equal(row.fromStand, APRON_STAND_LABEL);
  assert.equal(row.toStand, "A1");
  assert.equal(row.notes, "Требуется буксировочная бригада");
  assert.equal(row.standOccupancy, "");
});

test("buildTowReportRow prefers stored labels and customer slot", () => {
  const row = buildTowReportRow({
    id: "t1",
    eventId: "e1",
    startAt: new Date("2026-09-18T09:30:00.000Z"),
    endAt: new Date("2026-09-18T10:00:00.000Z"),
    fromLabel: "МС 12",
    toLabel: "",
    notes: "ночь",
    positionComment: "у ворот",
    startChangeReason: "сдвиг слота",
    occupancyEndAt: null,
    fromStandCode: null,
    toStandCode: "A1",
    placementId: "p1",
    eventTitle: "C-check",
    eventStatus: "IN_PROGRESS",
    eventTypeId: "et1",
    eventType: "C-check",
    eventNotes: "событие",
    eventStartAt: new Date("2026-09-18T10:00:00.000Z"),
    eventEndAt: new Date("2026-09-18T18:00:00.000Z"),
    hangarId: "h1",
    hangarCode: "1",
    hangarName: "Ангар 1",
    reservationStandCode: "A1",
    tailNumber: "VP-BXX",
    aircraftId: "ac1",
    aircraftType: "A320",
    aircraftTypeId: "t1",
    operator: "AFL",
    operatorId: "op1",
    customerSlotStartAt: new Date("2026-09-18T10:00:00.000Z"),
    customerSlotEndAt: new Date("2026-09-18T16:00:00.000Z"),
    placements: [
      {
        id: "p1",
        startAt: new Date("2026-09-18T10:00:00.000Z"),
        endAt: new Date("2026-09-18T18:00:00.000Z"),
        hangarId: "h1",
        hangarCode: "1",
        hangarName: "Ангар 1",
        standCode: "A1"
      }
    ]
  });
  assert.equal(row.fromStand, "МС 12");
  assert.equal(row.toStand, "A1");
  assert.equal(row.hangarNumber, "Ангар 1");
  assert.equal(row.aircraftId, "ac1");
  assert.equal(row.plannedStartMsk, "18.09.2026 12:30");
  assert.equal(row.occupancyEndMsk, "18.09.2026 21:00");
  assert.equal(row.standOccupancy, "");
  assert.equal(row.toSlotDuration, "Слот до 18.09.2026 21:00 мск");
  assert.equal(row.toSlotEndMsk, "18.09.2026 21:00");
  assert.equal(row.notes, "ночь");
  assert.equal(row.positionComment, "у ворот");
  assert.equal(row.directionLabel, "Закатка");
  assert.equal(row.eventType, "C-check");
  assert.equal(row.towDurationMinutes, 30);
});

test("позиция строки важнее запасного текста события", () => {
  const placement = {
    id: "p1",
    startAt: new Date("2026-09-18T10:00:00.000Z"),
    endAt: new Date("2026-09-18T18:00:00.000Z"),
    hangarId: "h1",
    hangarCode: "1",
    hangarName: "Ангар 1",
    standCode: "A1"
  };
  const base = {
    id: "t1",
    eventId: "e1",
    startAt: new Date("2026-09-18T09:30:00.000Z"),
    endAt: new Date("2026-09-18T10:00:00.000Z"),
    fromLabel: "МС",
    toLabel: "A1",
    notes: null,
    startChangeReason: null,
    occupancyEndAt: null,
    fromStandCode: null,
    toStandCode: "A1",
    placementId: "p1",
    eventTitle: "C-check",
    eventStatus: "IN_PROGRESS",
    eventTypeId: "et1",
    eventType: "C-check",
    eventNotes: null,
    eventStartAt: placement.startAt,
    eventEndAt: placement.endAt,
    hangarId: "h1",
    hangarCode: "1",
    hangarName: "Ангар 1",
    reservationStandCode: "A1",
    tailNumber: "VP-BXX",
    aircraftId: "ac1",
    aircraftType: "A320",
    aircraftTypeId: "t1",
    operator: "AFL",
    operatorId: "op1",
    customerSlotStartAt: null,
    customerSlotEndAt: null,
    placements: [placement],
    eventTowInfo: "конфигурация"
  };
  assert.equal(buildTowReportRow({ ...base, positionComment: null }).positionComment, "конфигурация");
  assert.equal(buildTowReportRow({ ...base, positionComment: "требуется хоуч" }).positionComment, "требуется хоуч");
  assert.equal(buildTowReportRow({ ...base, positionComment: "" }).positionComment, "");
});

test("выкатка на перрон заполняет занятие МС", () => {
  const placement = {
    id: "p1",
    startAt: new Date("2026-09-18T10:00:00.000Z"),
    endAt: new Date("2026-09-18T18:00:00.000Z"),
    hangarId: "h1",
    hangarCode: "1",
    hangarName: "Ангар 1",
    standCode: "A1"
  };
  const row = buildTowReportRow({
    id: "t-out",
    eventId: "e1",
    startAt: placement.endAt,
    endAt: new Date("2026-09-18T18:30:00.000Z"),
    fromLabel: "A1",
    toLabel: APRON_STAND_LABEL,
    notes: null,
    positionComment: null,
    startChangeReason: null,
    occupancyEndAt: new Date("2026-09-18T21:00:00.000Z"),
    fromStandCode: "A1",
    toStandCode: null,
    placementId: "p1",
    eventTitle: "C-check",
    eventStatus: "IN_PROGRESS",
    eventTypeId: "et1",
    eventType: "C-check",
    eventNotes: null,
    eventStartAt: placement.startAt,
    eventEndAt: placement.endAt,
    hangarId: "h1",
    hangarCode: "1",
    hangarName: "Ангар 1",
    reservationStandCode: "A1",
    tailNumber: "VP-BXX",
    aircraftId: "ac1",
    aircraftType: "A320",
    aircraftTypeId: "t1",
    operator: "AFL",
    operatorId: "op1",
    customerSlotStartAt: null,
    customerSlotEndAt: null,
    placements: [placement]
  });
  assert.equal(row.directionLabel, "Выкатка");
  assert.equal(row.toStand, APRON_STAND_LABEL);
  assert.equal(row.standOccupancy, "18.09.2026 21:00 - 19.09.2026 00:00");
});
