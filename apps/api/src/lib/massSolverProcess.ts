import { fork, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";

import type { MassBatchComputeInput, MassBatchComputeOutput } from "./massBatchCompute.js";
import { resolveSolverResourceBudget, type SolverResourceBudget } from "./massSolverResources.js";

type Pending = {
  id: number;
  resolve: (value: MassBatchComputeOutput) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

let child: ChildProcess | null = null;
let childReady: Promise<ChildProcess> | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();
let queue: Promise<void> = Promise.resolve();

function workerPath(): string {
  const js = fileURLToPath(new URL("./massSolverWorker.js", import.meta.url));
  if (existsSync(js)) return js;
  return fileURLToPath(new URL("./massSolverWorker.ts", import.meta.url));
}

function pinSolverCpus(pid: number, budget: SolverResourceBudget): void {
  if (process.platform !== "linux" || budget.solverCpuList.length === 0) return;
  spawnSync("taskset", ["-cp", budget.solverCpuList.join(","), String(pid)], { stdio: "ignore" });
}

function rejectAll(error: Error): void {
  for (const item of pending.values()) {
    clearTimeout(item.timer);
    item.reject(error);
  }
  pending.clear();
}

function attachChild(instance: ChildProcess, budget: SolverResourceBudget): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const onReady = (message: { type?: string }) => {
      if (message?.type !== "ready") return;
      instance.off("message", onReady);
      if (instance.pid) {
        try {
          os.setPriority(instance.pid, 10);
        } catch {
          /* ignore */
        }
        pinSolverCpus(instance.pid, budget);
      }
      resolve(instance);
    };
    instance.on("message", onReady);
    instance.on("message", (message: { id?: number; ok?: boolean; result?: MassBatchComputeOutput; error?: string }) => {
      if (message?.id == null) return;
      const item = pending.get(message.id);
      if (!item) return;
      pending.delete(message.id);
      clearTimeout(item.timer);
      if (message.ok && message.result) item.resolve(message.result);
      else item.reject(new Error(message.error ?? "Солвер завершился без результата"));
    });
    instance.on("error", (error) => {
      reject(error);
      rejectAll(error instanceof Error ? error : new Error(String(error)));
    });
    instance.on("exit", (code, signal) => {
      child = null;
      childReady = null;
      rejectAll(new Error(`Солвер остановился (code=${code ?? "null"}, signal=${signal ?? "null"})`));
    });
  });
}

async function ensureChild(): Promise<ChildProcess> {
  if (child && child.connected) return child;
  if (childReady) return childReady;
  const budget = resolveSolverResourceBudget();
  const instance = fork(workerPath(), [], {
    execArgv: [
      ...process.execArgv.filter((arg) => !arg.startsWith("--inspect")),
      `--max-old-space-size=${budget.solverHeapMb}`
    ],
    serialization: "advanced",
    stdio: ["ignore", "inherit", "inherit", "ipc"]
  });
  child = instance;
  childReady = attachChild(instance, budget);
  return childReady;
}

export function runMassBatchComputeInSolverProcess(input: MassBatchComputeInput): Promise<MassBatchComputeOutput> {
  const budget = resolveSolverResourceBudget();
  const run = queue.then(async () => {
    const instance = await ensureChild();
    const id = nextId++;
    return await new Promise<MassBatchComputeOutput>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        instance.kill("SIGKILL");
        child = null;
        childReady = null;
        reject(new Error(`Расчёт расстановки превысил ${Math.round(budget.computeTimeoutMs / 1000)} с и был остановлен`));
      }, budget.computeTimeoutMs);
      pending.set(id, { id, resolve, reject, timer });
      instance.send({ type: "compute", id, input });
    });
  });
  queue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

export async function stopMassSolverProcess(): Promise<void> {
  if (!child) return;
  child.kill("SIGTERM");
  child = null;
  childReady = null;
}
