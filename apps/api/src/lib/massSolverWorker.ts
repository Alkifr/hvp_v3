import os from "node:os";

import { runMassBatchCompute, type MassBatchComputeInput } from "./massBatchCompute.js";

try {
  os.setPriority(0, 10);
} catch {
  /* приоритет может быть недоступен в контейнере */
}

process.on("message", (message: { type?: string; id?: number; input?: MassBatchComputeInput }) => {
  if (!message || message.type !== "compute" || message.input == null || message.id == null) return;
  void runMassBatchCompute(message.input)
    .then((result) => {
      process.send?.({ id: message.id, ok: true, result });
    })
    .catch((error: unknown) => {
      process.send?.({
        id: message.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      });
    });
});

process.send?.({ type: "ready" });
