import assert from "node:assert/strict";
import test from "node:test";

import { nextHangarCode } from "./hangarCode";

test("picks the first free H-number and skips occupied codes", () => {
  assert.equal(nextHangarCode(["H1", "H2", "h3"]), "H4");
  assert.equal(nextHangarCode(["H0", "H1", "H2", "H3", "H4", "H5", "H6", "H7", "H8", "H9", "H10", "H11", "H12", "H13"]), "H14");
  assert.equal(nextHangarCode([]), "H1");
});
