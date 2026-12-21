import type { Prisma } from "@prisma/client";

type LockClient = {
  $executeRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>;
};

/** Ключ блокировки стоянки внутри контура. null sandbox — рабочий контур. */
export function standLockKey(sandboxId: string | null | undefined, standId: string): string {
  return `stand:${sandboxId ?? "prod"}:${standId}`;
}

/** Ключ блокировки схем одного ангара: чужая схема проверяется после этой блокировки. */
export function hangarLockKey(sandboxId: string | null | undefined, hangarId: string): string {
  return `hangar:${sandboxId ?? "prod"}:${hangarId}`;
}

/**
 * Сериализует запись занятости до конца транзакции.
 * Повторный вызов с тем же ключом в той же транзакции ничего не ждёт.
 * Ключи берутся в одном порядке, чтобы два сохранения не встали друг на друга.
 */
export async function lockOccupancy(tx: LockClient | Prisma.TransactionClient, keys: string[]) {
  const unique = [...new Set(keys.filter((key) => key.length > 0))].sort();
  if (unique.length === 0) return;
  if (unique.length === 1) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${unique[0]}, 0))`;
    return;
  }
  // Один запрос вместо сотен round-trip: ключи уже отсортированы, порядок блокировок сохраняется.
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtextextended(ordered.k, 0))
    FROM (
      SELECT k
      FROM unnest(${unique}::text[]) AS k
      ORDER BY k
    ) AS ordered
  `;
}
