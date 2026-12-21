import assert from "node:assert/strict";
import test from "node:test";

import {
  eventIsInactive,
  findPromoteConflicts,
  indexOccupancyReservations,
  promoteReservationBlockMessage
} from "./sandboxPromote.js";

const day = (hour: number) => new Date(Date.UTC(2026, 11, 21, hour));

test("cancelled and deleted events are inactive for occupancy checks", () => {
  assert.equal(eventIsInactive("CANCELLED"), true);
  assert.equal(eventIsInactive("DELETED"), true);
  assert.equal(eventIsInactive("APPROVED_BY_EXECUTOR"), false);
});

test("conflict lookup finds the same stand and a foreign layout in the hangar", () => {
  const conflicts = findPromoteConflicts(
    [
      {
        eventId: "sb-1",
        standId: "stand-a",
        layoutId: "layout-1",
        hangarId: "hangar-1",
        startAt: day(8),
        endAt: day(12)
      }
    ],
    [
      {
        eventId: "prod-stand",
        standId: "stand-a",
        layoutId: "layout-1",
        hangarId: "hangar-1",
        startAt: day(10),
        endAt: day(14),
        title: "На том же месте",
        aircraftLabel: "RA-1",
        standCode: "A"
      },
      {
        eventId: "prod-layout",
        standId: "stand-b",
        layoutId: "layout-2",
        hangarId: "hangar-1",
        startAt: day(9),
        endAt: day(11),
        title: "Другая схема",
        aircraftLabel: "RA-2",
        standCode: "B"
      },
      {
        eventId: "prod-free",
        standId: "stand-c",
        layoutId: "layout-1",
        hangarId: "hangar-2",
        startAt: day(8),
        endAt: day(12),
        title: "Другой ангар",
        aircraftLabel: "RA-3",
        standCode: "C"
      }
    ]
  );
  assert.deepEqual(
    conflicts.map((item) => item.prodEventId).sort(),
    ["prod-layout", "prod-stand"]
  );
});

test("promote block message reports stand and layout conflicts", () => {
  const reservation = {
    eventId: "sb-1",
    standId: "stand-a",
    layoutId: "layout-1",
    hangarId: "hangar-1",
    startAt: day(8),
    endAt: day(12)
  };
  assert.equal(
    promoteReservationBlockMessage(
      reservation,
      [{ ...reservation, eventId: "prod", standId: "stand-a" }],
      []
    ),
    "Перенос отменён: место уже занято в рабочем контуре"
  );
  assert.equal(
    promoteReservationBlockMessage(
      reservation,
      [{ ...reservation, eventId: "prod", standId: "stand-b", layoutId: "layout-2" }],
      []
    ),
    "Перенос отменён: в ангаре уже используется другая схема"
  );
  assert.equal(promoteReservationBlockMessage(reservation, [], []), null);
  assert.equal(
    promoteReservationBlockMessage(
      reservation,
      indexOccupancyReservations([{ ...reservation, eventId: "prod", standId: "stand-a" }]),
      []
    ),
    "Перенос отменён: место уже занято в рабочем контуре"
  );
});
