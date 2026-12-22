import assert from "node:assert/strict";
import test from "node:test";

import { composeDisplayName, resolveUserNames, splitDisplayName } from "./userName.js";

test("composeDisplayName joins last name then first name", () => {
  assert.equal(composeDisplayName("Иванов", "Иван"), "Иванов Иван");
  assert.equal(composeDisplayName("Иванов", ""), "Иванов");
  assert.equal(composeDisplayName("", "Иван"), "Иван");
  assert.equal(composeDisplayName("  ", null), null);
});

test("splitDisplayName treats two words as last name then first name", () => {
  assert.deepEqual(splitDisplayName("Иванов Иван"), { lastName: "Иванов", firstName: "Иван" });
  assert.deepEqual(splitDisplayName("Иван"), { lastName: null, firstName: "Иван" });
  assert.deepEqual(splitDisplayName("  "), { lastName: null, firstName: null });
});

test("resolveUserNames prefers explicit last and first name", () => {
  assert.deepEqual(resolveUserNames({ lastName: "Петрова", firstName: "Анна", displayName: "Старое" }), {
    lastName: "Петрова",
    firstName: "Анна",
    displayName: "Петрова Анна"
  });
  assert.deepEqual(resolveUserNames({ displayName: "Иванов Иван" }), {
    lastName: "Иванов",
    firstName: "Иван",
    displayName: "Иванов Иван"
  });
});
