import os from "node:os";

export type SolverResourceBudget = {
  cpuCount: number;
  totalMemBytes: number;
  reservedCpus: number;
  solverCpus: number;
  solverCpuList: number[];
  searchWorkers: number;
  solverHeapMb: number;
  uvThreadpoolSize: number;
  maxAssignments: number;
  maxLayoutPairChecks: number;
  maxOptimizedJobs: number;
  computeTimeoutMs: number;
};

const GIB = 1024 * 1024 * 1024;

/**
 * На сервере с 6 ядрами и ~8 ГиБ нельзя отдавать солверу все CPU:
 * иначе Гантт и остальные запросы API перестают отвечать.
 * Сервису оставляем не меньше половины ядер и минимум два.
 */
export function resolveSolverResourceBudget(input?: {
  cpuCount?: number;
  totalMemBytes?: number;
}): SolverResourceBudget {
  const cpuCount = Math.max(1, input?.cpuCount ?? os.cpus().length);
  const totalMemBytes = Math.max(512 * 1024 * 1024, input?.totalMemBytes ?? os.totalmem());
  const reservedCpus = cpuCount <= 1 ? 1 : Math.max(2, Math.ceil(cpuCount / 2));
  const solverCpus = Math.max(1, cpuCount - reservedCpus);
  const solverCpuList = Array.from({ length: solverCpus }, (_, index) => cpuCount - solverCpus + index);
  const searchWorkers = 1;
  const reservedMemBytes = Math.max(2.5 * GIB, totalMemBytes * 0.45);
  const solverMemBytes = Math.max(512 * 1024 * 1024, totalMemBytes - reservedMemBytes);
  const solverHeapMb = Math.max(512, Math.min(1536, Math.floor(solverMemBytes / (1024 * 1024))));
  const uvThreadpoolSize = Math.max(2, Math.min(4, reservedCpus));
  const memGiB = totalMemBytes / GIB;
  const maxAssignments = memGiB < 10 ? 12_000 : 24_000;
  const maxLayoutPairChecks = memGiB < 10 ? 400_000 : 600_000;
  const maxOptimizedJobs = memGiB < 10 ? 280 : 420;

  return {
    cpuCount,
    totalMemBytes,
    reservedCpus,
    solverCpus,
    solverCpuList,
    searchWorkers,
    solverHeapMb,
    uvThreadpoolSize,
    maxAssignments,
    maxLayoutPairChecks,
    maxOptimizedJobs,
    computeTimeoutMs: 180_000
  };
}

export function applyApiThreadpoolBudget(budget = resolveSolverResourceBudget()): void {
  if (!process.env.UV_THREADPOOL_SIZE) {
    process.env.UV_THREADPOOL_SIZE = String(budget.uvThreadpoolSize);
  }
}
