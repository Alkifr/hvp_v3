import assert from "node:assert/strict";
import test from "node:test";

import { resolveSolverResourceBudget } from "./massSolverResources.js";

test("prod-like 6 CPU / 7.7 GiB reserves half the cores for the API", () => {
  const budget = resolveSolverResourceBudget({
    cpuCount: 6,
    totalMemBytes: Math.round(7.7 * 1024 * 1024 * 1024)
  });
  assert.equal(budget.reservedCpus, 3);
  assert.equal(budget.solverCpus, 3);
  assert.deepEqual(budget.solverCpuList, [3, 4, 5]);
  assert.equal(budget.searchWorkers, 1);
  assert.ok(budget.solverHeapMb <= 1536);
  assert.ok(budget.maxLayoutPairChecks <= 400_000);
  assert.ok(budget.uvThreadpoolSize <= 4);
});

test("small machines still keep one core for the solver and one for the API when possible", () => {
  const budget = resolveSolverResourceBudget({ cpuCount: 2, totalMemBytes: 4 * 1024 * 1024 * 1024 });
  assert.equal(budget.reservedCpus, 2);
  assert.equal(budget.solverCpus, 1);
  assert.deepEqual(budget.solverCpuList, [1]);
});
