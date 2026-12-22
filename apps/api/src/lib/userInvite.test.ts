import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_PUBLIC_SERVICE_URL,
  buildUserInviteLetter,
  generateTempPassword,
  inviteHelpUrl,
  inviteServiceUrl,
  planUserImportRows,
  publicServiceUrl,
  splitRoleTokens,
  summarizeUserImport
} from "./userInvite.js";

const roles = [
  { id: "r1", code: "PLANNER", name: "Планировщик" },
  { id: "r2", code: "VIEWER", name: "Наблюдатель" }
];

test("temporary password uses the requested length and alphabet", () => {
  const password = generateTempPassword(12, (n) => Uint8Array.from({ length: n }, (_, i) => i + 1));
  assert.equal(password.length, 12);
  assert.match(password, /^[A-Za-z0-9]+$/);
  assert.equal(generateTempPassword(4).length, 8);
});

test("invite letter carries login, password, service address and help link", () => {
  const letter = buildUserInviteLetter({
    email: "user@company.com",
    displayName: "Иванов <script>",
    password: "Secret123",
    serviceUrl: "https://hvp.example"
  });
  assert.equal(letter.subject.includes("Secret123"), false);
  assert.match(letter.text, /user@company.com/);
  assert.match(letter.text, /Secret123/);
  assert.match(letter.text, /https:\/\/hvp\.example/);
  assert.match(letter.text, /https:\/\/hvp\.example\/#help/);
  assert.match(letter.text, /Интерактивная инструкция/);
  assert.match(letter.html, /Иванов &lt;script&gt;/);
  assert.match(letter.html, /href="https:\/\/hvp\.example"/);
  assert.match(letter.html, /href="https:\/\/hvp\.example\/#help"/);
  assert.match(letter.html, /Открыть инструкцию/);
});

test("public service url trims trailing slash", () => {
  assert.equal(publicServiceUrl({ HVP_PUBLIC_URL: " https://hvp.example/ " } as NodeJS.ProcessEnv), "https://hvp.example");
  assert.equal(publicServiceUrl({} as NodeJS.ProcessEnv), null);
  assert.equal(inviteServiceUrl({} as NodeJS.ProcessEnv), DEFAULT_PUBLIC_SERVICE_URL);
  assert.equal(inviteHelpUrl("https://hvp.example/"), "https://hvp.example/#help");
});

test("role tokens split and dedupe", () => {
  assert.deepEqual(splitRoleTokens(" PLANNER, viewer;PLANNER / Наблюдатель "), ["PLANNER", "viewer", "Наблюдатель"]);
});

test("import plan creates, skips existing and reports bad rows", () => {
  const rows = planUserImportRows(
    [
      { email: " New@Company.com ", displayName: "Новый", roleCodes: "planner, Наблюдатель" },
      { email: "old@company.com", password: "password1", roleCodes: "VIEWER" },
      { email: "new@company.com", password: "password1" },
      { email: "bad", displayName: "Плохой" },
      { email: "short@company.com", password: "123" },
      { email: "ghost@company.com", roleCodes: "NO_SUCH" },
      { email: "", displayName: "Пустой" }
    ],
    { existingEmails: ["old@company.com"], roles }
  );

  assert.equal(rows[0]?.action, "create");
  assert.equal(rows[0]?.email, "new@company.com");
  assert.equal(rows[0]?.password, null);
  assert.deepEqual(rows[0]?.roleCodes, ["PLANNER", "VIEWER"]);
  assert.equal(rows[1]?.action, "skip");
  assert.equal(rows[2]?.action, "error");
  assert.match(rows[2]?.error ?? "", /Дубль/);
  assert.equal(rows[3]?.action, "error");
  assert.equal(rows[4]?.action, "error");
  assert.match(rows[5]?.error ?? "", /NO_SUCH/);
  assert.equal(rows[6]?.action, "error");

  const summary = summarizeUserImport(rows, true);
  assert.equal(summary.okRows, 1);
  assert.equal(summary.skipRows, 1);
  assert.equal(summary.errorRows, 5);
  assert.equal(summary.dryRun, true);
});
