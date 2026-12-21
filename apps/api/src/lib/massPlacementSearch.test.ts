import assert from "node:assert/strict";
import test from "node:test";

import { findLatestEventStart, findMassPlacementStart } from "./massPlacementSearch.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const start = Date.UTC(2027, 1, 1);
const end = Date.UTC(2027, 1, 28);
const laterWindowEnd = start + 31 * DAY;

test("even spread takes a later free slot before looking backward", () => {
  const busy = [{ start: start + 20 * DAY, end: start + 20 * DAY + 12 * HOUR }];
  const intended = start + 20 * DAY;
  const slot = findMassPlacementStart(busy, intended, start, 3 * DAY, laterWindowEnd, 0, 0, true);
  assert.equal(slot, start + 20 * DAY + 12 * HOUR);
});

test("even spread falls back to the latest earlier start, not the first free day", () => {
  const busy = [{ start: start + 20 * DAY, end: end + DAY }];
  const intended = start + 27 * DAY;
  const slot = findMassPlacementStart(busy, intended, start, 3 * DAY, end, 0, 0, true);
  assert.equal(slot, start + 17 * DAY);
});

test("latest earlier search keeps a short free window that a duration step would skip", () => {
  const busy = [
    { start: start + 10 * DAY, end: start + 16 * DAY },
    { start: start + 19 * DAY + 6 * HOUR, end: end + DAY }
  ];
  const latest = findLatestEventStart(busy, start, start + 27 * DAY, 3 * DAY, 0, 0);
  assert.equal(latest, start + 16 * DAY + 6 * HOUR);
});

test("compact search stays empty when the target and later window are busy", () => {
  const busy = [{ start: start, end: end + DAY }];
  const slot = findMassPlacementStart(busy, start, start, 3 * DAY, end, 0, 0, false);
  assert.equal(slot, null);
});
