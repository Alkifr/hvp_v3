import assert from "node:assert/strict";
import test from "node:test";

import { isCCheckType } from "./cCheck.js";

test("C-check is recognized by code or name", () => {
  assert.equal(isCCheckType({ code: "C-CHECK", name: "C-check" }), true);
  assert.equal(isCCheckType({ name: "С-чек" }), true);
  assert.equal(isCCheckType({ code: "C", name: "C" }), true);
  assert.equal(isCCheckType({ code: "A-CHECK", name: "A-check" }), false);
  assert.equal(isCCheckType({ name: "Занятость" }), false);
  assert.equal(isCCheckType(null), false);
});
