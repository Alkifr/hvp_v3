import assert from "node:assert/strict";
import test from "node:test";

import { evenSpreadStartMs, evenSpreadStartsForWindows } from "./massEvenSpread.js";

const DAY = 24 * 60 * 60 * 1000;
const start = Date.UTC(2026, 6, 1);
const end = start + 30 * DAY;

test("a single event stays at the beginning of the window", () => {
  assert.equal(evenSpreadStartMs({ startFromMs: start, endToMs: end, itemIndex: 0, count: 1 }), start);
});

test("two events take the window endpoints", () => {
  assert.equal(evenSpreadStartMs({ startFromMs: start, endToMs: end, itemIndex: 0, count: 2 }), start);
  assert.equal(evenSpreadStartMs({ startFromMs: start, endToMs: end, itemIndex: 1, count: 2 }), end);
});

test("five events are spaced evenly, including both ends", () => {
  const starts = [0, 1, 2, 3, 4].map((itemIndex) =>
    evenSpreadStartMs({ startFromMs: start, endToMs: end, itemIndex, count: 5 })
  );
  assert.deepEqual(starts, [start, start + 7.5 * DAY, start + 15 * DAY, start + 22.5 * DAY, end]);
  const gaps = starts.slice(1).map((value, index) => value - starts[index]!);
  assert.ok(gaps.every((gap) => gap === gaps[0]));
});

test("jobs that share a window are spread together, other windows stay independent", () => {
  const julyEnd = start + 30 * DAY;
  const augustStart = Date.UTC(2026, 7, 1);
  const augustEnd = augustStart + 30 * DAY;
  const starts = evenSpreadStartsForWindows([
    { startFromMs: start, endToMs: julyEnd },
    { startFromMs: augustStart, endToMs: augustEnd },
    { startFromMs: start, endToMs: julyEnd },
    { startFromMs: start, endToMs: julyEnd }
  ]);
  assert.deepEqual(starts, [start, augustStart, start + 15 * DAY, julyEnd]);
});

test("an inverted or empty window does not move the start", () => {
  assert.equal(evenSpreadStartMs({ startFromMs: end, endToMs: start, itemIndex: 2, count: 5 }), end);
  assert.equal(evenSpreadStartMs({ startFromMs: start, endToMs: start, itemIndex: 1, count: 3 }), start);
});
