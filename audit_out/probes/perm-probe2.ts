import { hasPermission } from "../../apps/api/src/lib/permissionCatalog.ts";
const cases: Array<[string[], string]> = [
  [["events:write"], "delete_maintenanceevent"],
  [["events:write"], "admin:cleanup"],
  [["import:write"], "delete_maintenanceevent"],
  [["hangar:write"], "delete_maintenanceevent"],
  [["gantt:write"], "delete_maintenanceevent"],
  [["hangar:write"], "add_maintenanceevent"],
  [["add_maintenanceevent"], "change_maintenanceevent"],
  [["add_maintenanceevent"], "delete_maintenanceevent"],
  [["delete_maintenanceevent"], "change_maintenanceevent"],
  [["gantt:read"], "gantt:write"],
];
for (const [have, need] of cases) console.log(JSON.stringify(have), "=>", need, "=", hasPermission(have, need));
