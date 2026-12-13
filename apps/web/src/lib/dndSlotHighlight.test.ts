import assert from "node:assert/strict";
import test from "node:test";

import {
  occupancyWindow,
  packFreeSlots,
  singleEventFreeSlots,
  standAllowsAircraftType,
  type DndSlotDrag,
  type DndSlotOccupant,
  type DndSlotStand
} from "./dndSlotHighlight.ts";

const hour = 60 * 60 * 1000;
const view = { viewStartMs: 0, viewEndMs: 100 * hour };

function stand(patch: Partial<DndSlotStand> & Pick<DndSlotStand, "standId">): DndSlotStand {
  return {
    hangarId: "h1",
    layoutId: "L1",
    allowedAircraftTypeIds: [],
    ...patch
  };
}

function occupant(patch: Partial<DndSlotOccupant> & Pick<DndSlotOccupant, "eventId">): DndSlotOccupant {
  return {
    hangarId: "h1",
    layoutId: "L1",
    standId: "s1",
    startMs: 10 * hour,
    endMs: 20 * hour,
    ...patch
  };
}

function drag(patch: Partial<DndSlotDrag> = {}): DndSlotDrag {
  return {
    aircraftTypeId: "A320",
    durationMs: 5 * hour,
    actualStartMs: null,
    actualEndMs: null,
    ...patch
  };
}

test("пустой список типов принимает любой борт, заполненный — только свой", () => {
  assert.equal(standAllowsAircraftType([], "A320"), true);
  assert.equal(standAllowsAircraftType(["A321"], "A320"), false);
  assert.equal(standAllowsAircraftType(["A320"], ""), false);
});

test("факт расширяет окно только полной парой", () => {
  assert.deepEqual(occupancyWindow(10, 20, null, null), { startMs: 10, endMs: 20 });
  assert.deepEqual(occupancyWindow(10, 20, 5, null), { startMs: 10, endMs: 20 });
  assert.deepEqual(occupancyWindow(10, 20, 8, 25), { startMs: 8, endMs: 25 });
});

test("пустая стоянка своего типа зелёная на весь видимый период", () => {
  const slots = singleEventFreeSlots({
    drag: drag(),
    stands: [stand({ standId: "s1" }), stand({ standId: "s2", allowedAircraftTypeIds: ["A321"] })],
    occupants: [],
    ...view
  });
  assert.deepEqual(slots, [{ standId: "s1", intervals: [{ startMs: 0, endMs: view.viewEndMs }] }]);
});

test("занятый кусок и чужая схема вырезаются, своя схема на соседнем месте не мешает", () => {
  const slots = singleEventFreeSlots({
    drag: drag(),
    stands: [stand({ standId: "s1" }), stand({ standId: "s2" })],
    occupants: [
      occupant({ eventId: "on-s1", standId: "s1", startMs: 40 * hour, endMs: 50 * hour }),
      occupant({ eventId: "same-layout", standId: "s2", startMs: 0, endMs: 30 * hour }),
      occupant({ eventId: "other-layout", standId: "s3", layoutId: "L2", startMs: 10 * hour, endMs: 15 * hour })
    ],
    ...view
  });
  const s1 = slots.find((row) => row.standId === "s1");
  assert.deepEqual(s1?.intervals, [
    { startMs: 0, endMs: 10 * hour },
    { startMs: 15 * hour, endMs: 40 * hour },
    { startMs: 50 * hour, endMs: view.viewEndMs }
  ]);
});

test("факт переносимого события оставляет зелёным только щель, которая его накрывает", () => {
  const slots = singleEventFreeSlots({
    drag: drag({ actualStartMs: 80 * hour, actualEndMs: 90 * hour }),
    stands: [stand({ standId: "s1" })],
    occupants: [occupant({ eventId: "block", startMs: 40 * hour, endMs: 50 * hour })],
    ...view
  });
  assert.deepEqual(slots, [{ standId: "s1", intervals: [{ startMs: 50 * hour, endMs: view.viewEndMs }] }]);
});

test("короткая щель короче длительности не подсвечивается", () => {
  const slots = singleEventFreeSlots({
    drag: drag({ durationMs: 20 * hour }),
    stands: [stand({ standId: "s1" })],
    occupants: [
      occupant({ eventId: "a", startMs: 0, endMs: 10 * hour }),
      occupant({ eventId: "b", startMs: 25 * hour, endMs: view.viewEndMs })
    ],
    ...view
  });
  assert.deepEqual(slots, []);
});

test("пачка из двух пересекающихся событий требует две стоянки одной схемы", () => {
  const members = [
    { eventId: "a", aircraftTypeId: "A320", startMs: 0, endMs: 10 * hour, actualStartMs: null, actualEndMs: null },
    { eventId: "b", aircraftTypeId: "A320", startMs: 5 * hour, endMs: 15 * hour, actualStartMs: null, actualEndMs: null }
  ];
  const one = packFreeSlots({
    hangarId: "h1",
    members,
    stands: [stand({ standId: "s1" })],
    occupants: []
  });
  assert.deepEqual(one, []);

  const two = packFreeSlots({
    hangarId: "h1",
    members,
    stands: [stand({ standId: "s1" }), stand({ standId: "s2" })],
    occupants: []
  });
  assert.deepEqual(
    two.map((row) => row.standId).sort(),
    ["s1", "s2"]
  );
});

test("непересекающаяся пачка садится на одну стоянку, чужая действующая схема гасит остальные", () => {
  const members = [
    { eventId: "a", aircraftTypeId: "A320", startMs: 0, endMs: 10 * hour, actualStartMs: null, actualEndMs: null },
    { eventId: "b", aircraftTypeId: "A320", startMs: 20 * hour, endMs: 30 * hour, actualStartMs: null, actualEndMs: null }
  ];
  const shared = packFreeSlots({
    hangarId: "h1",
    members,
    stands: [stand({ standId: "s1" }), stand({ standId: "s2", layoutId: "L2" })],
    occupants: [occupant({ eventId: "keep", layoutId: "L1", standId: "s9", startMs: 0, endMs: 4 * hour })]
  });
  assert.deepEqual(shared, [
    {
      standId: "s1",
      intervals: [
        { startMs: 0, endMs: 10 * hour },
        { startMs: 20 * hour, endMs: 30 * hour }
      ]
    }
  ]);
});

test("две действующие схемы в окне пачки не дают зелёного", () => {
  const slots = packFreeSlots({
    hangarId: "h1",
    members: [
      { eventId: "a", aircraftTypeId: "A320", startMs: 0, endMs: 10 * hour, actualStartMs: null, actualEndMs: null }
    ],
    stands: [stand({ standId: "s1" }), stand({ standId: "s2", layoutId: "L2" })],
    occupants: [
      occupant({ eventId: "on-l1", layoutId: "L1", standId: "sx", startMs: 0, endMs: 5 * hour }),
      occupant({ eventId: "on-l2", layoutId: "L2", standId: "sy", startMs: 2 * hour, endMs: 8 * hour })
    ]
  });
  assert.deepEqual(slots, []);
});
