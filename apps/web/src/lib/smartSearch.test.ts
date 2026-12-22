import assert from "node:assert/strict";
import test from "node:test";

import { employeeSearchHaystack, matchesSmartSearch } from "./smartSearch";

test("smart search matches all tokens in any order", () => {
  const hay = employeeSearchHaystack({
    lastName: "Иванов",
    firstName: "Иван",
    email: "ivanov@company.com"
  });
  assert.equal(matchesSmartSearch(hay, "иван иванов"), true);
  assert.equal(matchesSmartSearch(hay, "ivanov"), true);
  assert.equal(matchesSmartSearch(hay, "петров"), false);
});

test("smart search treats ё as е and recovers wrong keyboard layout", () => {
  assert.equal(matchesSmartSearch("Семён Петров", "семен"), true);
  assert.equal(matchesSmartSearch("Иванов Иван", "bdfyjd"), true);
});
