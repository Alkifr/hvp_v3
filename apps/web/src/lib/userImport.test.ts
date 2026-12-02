import assert from "node:assert/strict";
import test from "node:test";

import { parseUserImportTable } from "./userImport.ts";

test("user import table reads aliases and keeps source line numbers", () => {
  const text = ["почта;фио;пароль;роли", "new@company.com;Иванов;;PLANNER,VIEWER", "", "old@company.com;Петров;password1;Наблюдатель"].join("\n");
  const rows = parseUserImportTable(text);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    rowIndex: 2,
    email: "new@company.com",
    displayName: "Иванов",
    password: "",
    roles: "PLANNER,VIEWER"
  });
  assert.equal(rows[1]?.rowIndex, 4);
  assert.equal(rows[1]?.roles, "Наблюдатель");
});

test("user import table requires an email column", () => {
  assert.throws(() => parseUserImportTable("имя;пароль\nИван;password1"), /email/);
});
