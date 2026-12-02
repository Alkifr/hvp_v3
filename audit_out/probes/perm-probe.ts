import { hasPermission, expandPermissionCodes } from "../../apps/api/src/lib/permissionCatalog.ts";
const cases: Array<[string[], string]> = [
  [["delete_maintenanceevent"], "events:write"],
  [["add_maintenanceevent"], "events:write"],
  [["view_maintenanceevent"], "events:write"],
  [["import:write"], "events:write"],
  [["gantt:overlap"], "events:read"],
  [["delete_maintenanceevent"], "admin:cleanup"],
  [["change_maintenanceevent"], "admin:cleanup"],
  [["hangar:write"], "events:write"],
  [["tows:write"], "events:write"],
  [["resources:plan"], "events:write"],
  [["gantt:read"], "events:write"],
];
for (const [have, need] of cases) console.log(JSON.stringify(have), "=>", need, "=", hasPermission(have, need));
console.log("expand(import:write) =", JSON.stringify(expandPermissionCodes(["import:write"])));
console.log("expand(hangar:write) =", JSON.stringify(expandPermissionCodes(["hangar:write"])));
