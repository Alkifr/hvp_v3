import assert from "node:assert/strict";
import test from "node:test";

import { buildDndReasonPreview, type DndReasonPreviewInput } from "./dndReasonPreview.ts";

const period = (start: string, end: string) => (start && end ? `${start} – ${end}` : "—");

const move: DndReasonPreviewInput = {
  eventId: "ev-1",
  label: "RA-12345 · ТО",
  fromStart: "10.11 10:00",
  fromEnd: "12.11 10:00",
  toStart: "11.11 10:00",
  toEnd: "13.11 10:00",
  fromPlace: "Ангар 1 / A1",
  toPlace: "Ангар 2 / B3"
};

test("diagram move preview keeps only the fields that change", () => {
  const [row] = buildDndReasonPreview([move], period);
  assert.equal(row?.label, "RA-12345 · ТО");
  assert.deepEqual(
    row?.lines.map((line) => line.field),
    ["Период", "Место"]
  );
  assert.equal(row?.lines[0]?.from, "10.11 10:00 – 12.11 10:00");
  assert.equal(row?.lines[0]?.to, "11.11 10:00 – 13.11 10:00");
  assert.equal(row?.lines[1]?.from, "Ангар 1 / A1");
  assert.equal(row?.lines[1]?.to, "Ангар 2 / B3");
});

test("unchanged period and place are omitted, status change stays", () => {
  const [row] = buildDndReasonPreview(
    [
      {
        ...move,
        toStart: move.fromStart,
        toEnd: move.fromEnd,
        toPlace: move.fromPlace,
        fromStatus: "IN_PROGRESS",
        toStatus: "PENDING_EXECUTOR_APPROVAL",
        note: "Смещение с места"
      }
    ],
    period,
    (code) => (code === "PENDING_EXECUTOR_APPROVAL" ? "Ожидает согласования" : code)
  );
  assert.equal(row?.note, "Смещение с места");
  assert.deepEqual(row?.lines, [{ field: "Статус", from: "IN_PROGRESS", to: "Ожидает согласования" }]);
});

test("an event without a visible change is left out of the dialog", () => {
  assert.deepEqual(
    buildDndReasonPreview([{ ...move, toStart: move.fromStart, toEnd: move.fromEnd, toPlace: move.fromPlace }], period),
    []
  );
});
