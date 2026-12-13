import assert from "node:assert/strict";
import test from "node:test";

import {
  PERMISSION_GROUPS,
  displayPermissionCodes,
  expandPermissionCodes,
  hasPermission,
  applyPermissionOverrides,
  diffPermissionOverrides,
  grantedGroupCount,
  summarizeGroupAccess,
  summarizeRolePermissions,
  nextCloneRoleCode,
  previewNavLabels,
  SYSTEM_ROLE_GUIDE
} from "./permissionCatalog.ts";

test("overlap is separate from plan editing", () => {
  assert.equal(hasPermission(["gantt:write"], "gantt:overlap"), false);
  assert.equal(hasPermission(["gantt:overlap"], "gantt:write"), false);
  assert.equal(hasPermission(["gantt:overlap"], "gantt:read"), true);
});

test("system roles name who they are for", () => {
  const codes = SYSTEM_ROLE_GUIDE.map((role) => role.code);
  assert.deepEqual(codes, ["VIEWER", "PLANNER", "PLANNER_SENIOR", "ADMIN", "SUPER_ADMIN"]);
  for (const role of SYSTEM_ROLE_GUIDE) {
    assert.ok(role.who.length > 20, role.code);
    assert.ok(role.can.length > 20, role.code);
  }
});

test("edit implies view and events data access", () => {
  assert.deepEqual(expandPermissionCodes(["gantt:write"]).sort(), [
    "change_maintenanceevent",
    "events:read",
    "events:write",
    "gantt:read",
    "gantt:write",
    "view_maintenanceevent"
  ]);
});

test("legacy events:read opens all planning modules in the matrix", () => {
  const shown = displayPermissionCodes(["events:read", "ref:read"]);
  for (const code of ["gantt:read", "hangar:read", "analytics:read", "itp:read", "tows:read", "ref:read"]) {
    assert.ok(shown.includes(code), code);
  }
});

test("legacy events:read is kept until module codes appear", () => {
  assert.deepEqual(expandPermissionCodes(["events:read"]), ["events:read"]);
});

test("granular analytics-only does not inherit gantt", () => {
  assert.equal(hasPermission(["analytics:read", "events:read"], "gantt:read"), false);
  assert.equal(hasPermission(["analytics:read", "events:read"], "analytics:read"), true);
});

test("write implies view even if read was not stored", () => {
  assert.equal(hasPermission(["hangar:write"], "hangar:read"), true);
  assert.equal(hasPermission(["hangar:write"], "gantt:write"), false);
  assert.equal(hasPermission(["gantt:read"], "events:read"), true);
});

test("personnel actions imply personnel view only", () => {
  for (const code of ["personnel:write", "personnel:lock", "personnel:unlock"]) {
    assert.equal(hasPermission([code], "personnel:read"), true);
  }
  assert.equal(hasPermission(["personnel:read"], "gantt:read"), false);
  assert.ok(previewNavLabels(["personnel:read"]).includes("РМ Персонал"));
});

test("legacy events:write opens planning editors", () => {
  assert.equal(hasPermission(["events:write"], "gantt:write"), true);
  assert.equal(hasPermission(["events:write"], "import:write"), true);
});

test("summarizeRolePermissions keeps a short role blurb", () => {
  assert.equal(
    summarizeRolePermissions(["gantt:write", "gantt:read", "analytics:read"]),
    "План (Гантт): редактирование · Аналитика"
  );
  assert.equal(summarizeRolePermissions([]), "Нет доступа к модулям");
});

test("grantedGroupCount ignores empty modules and implied events:*", () => {
  assert.equal(grantedGroupCount([]), 0);
  assert.equal(grantedGroupCount(["gantt:write", "gantt:read", "analytics:read"]), 2);
});

test("previewNavLabels follows App desktop menu rules", () => {
  assert.equal(
    previewNavLabels(["analytics:read"]),
    "Аналитика · Песочницы · Инструкция · Профиль"
  );
  assert.ok(previewNavLabels(["gantt:write"]).includes("План"));
  assert.ok(previewNavLabels(["admin:users"]).includes("Админка"));
  assert.ok(previewNavLabels(["admin:roles"]).includes("Админка"));
  assert.ok(previewNavLabels(["admin:mail"]).includes("Админка"));
  assert.ok(previewNavLabels([], ["ADMIN"]).includes("Админка"));
  assert.ok(!previewNavLabels(["view_user", "view_role", "view_maildigestsettings"]).includes("Админка"));
  assert.ok(!previewNavLabels(["analytics:read"]).includes("РМ ИТП"));
  assert.ok(!previewNavLabels(["analytics:read"]).includes("РМ Буксировки"));
  assert.ok(previewNavLabels(["tows:read"]).includes("РМ Буксировки"));
});

test("nextCloneRoleCode stays unique and within 32 chars", () => {
  assert.equal(nextCloneRoleCode("VIEWER", []), "VIEWER_COPY");
  assert.equal(nextCloneRoleCode("VIEWER", ["VIEWER_COPY"]), "VIEWER_COPY2");
  assert.ok(nextCloneRoleCode("A".repeat(30), ["A".repeat(30) + "_C"]).length <= 32);
});

test("summarizeGroupAccess drops implied view when edit is on", () => {
  const gantt = PERMISSION_GROUPS.find((group) => group.id === "gantt");
  assert.ok(gantt);
  assert.equal(summarizeGroupAccess(gantt, ["gantt:write", "gantt:read"]), "редактирование");
  assert.equal(summarizeGroupAccess(gantt, []), "нет доступа");
});

test("applyPermissionOverrides and diff keep extras relative to roles", () => {
  assert.ok(applyPermissionOverrides(["gantt:read"], [{ code: "analytics:read", effect: "GRANT" }]).includes("analytics:read"));
  assert.deepEqual(diffPermissionOverrides(["gantt:read"], ["gantt:read", "ref:read"]), [
    { code: "ref:read", effect: "GRANT" }
  ]);
});
