import assert from "node:assert/strict";
import test from "node:test";

import { nextHangarCode } from "./hangarCode.js";

test("picks the first free H-number and skips occupied codes", () => {
  assert.equal(nextHangarCode(["H1", "H2", "h3"]), "H4");
  assert.equal(nextHangarCode(["H2", "H10"]), "H1");
  assert.equal(nextHangarCode([]), "H1");
});

test("ignores blank codes and does not reuse a code that differs only by case", () => {
  assert.equal(nextHangarCode(["  ", "h1", "H2"]), "H3");
});
