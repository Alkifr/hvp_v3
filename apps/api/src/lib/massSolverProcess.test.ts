import assert from "node:assert/strict";
import test from "node:test";

import { resolveSolverResourceBudget } from "./massSolverResources.js";

test("solver process budget keeps API cores free on the production box", () => {
  const budget = resolveSolverResourceBudget({ cpuCount: 6, totalMemBytes: Math.round(7.7 * 1024 ** 3) });
  assert.ok(budget.reservedCpus >= 3);
  assert.ok(budget.solverCpuList.every((cpu) => cpu >= budget.reservedCpus));
  assert.equal(budget.searchWorkers, 1);
});
