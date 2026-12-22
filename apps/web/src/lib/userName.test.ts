import assert from "node:assert/strict";
import test from "node:test";

import { composeDisplayName, namesFromUser, splitDisplayName, userInitialsFromNames } from "./userName";

test("composeDisplayName joins last name then first name", () => {
  assert.equal(composeDisplayName("Иванов", "Иван"), "Иванов Иван");
  assert.equal(composeDisplayName("", "Иван"), "Иван");
});

test("namesFromUser prefers stored last and first name", () => {
  assert.deepEqual(namesFromUser({ lastName: "Петрова", firstName: "Анна", displayName: "Старое" }), {
    lastName: "Петрова",
    firstName: "Анна"
  });
  assert.deepEqual(namesFromUser({ displayName: "Иванов Иван" }), { lastName: "Иванов", firstName: "Иван" });
  assert.deepEqual(splitDisplayName("Иван"), { lastName: "", firstName: "Иван" });
});

test("userInitialsFromNames uses last and first name", () => {
  assert.equal(userInitialsFromNames({ lastName: "Иванов", firstName: "Иван" }), "ИИ");
});
