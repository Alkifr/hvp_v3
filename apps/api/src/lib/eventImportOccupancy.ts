/** Ошибки строк, которые предпросмотр уже отверг: импорт обязан вернуть их в ответе. */
export function skippedImportPreviewErrors(
  previewRows: Array<{ ok: boolean; rowIndex: number; error?: string }>,
): Array<{ rowIndex: number; message: string }> {
  return previewRows
    .filter((row) => !row.ok)
    .map((row) => ({
      rowIndex: row.rowIndex,
      message: row.error?.trim() || "Строка не импортирована",
    }));
}

/** События предыдущих пакетов того же файла не считаются чужим планом. */
export function sameFileImportEventFilter(
  ignoreEventIds: string[] | undefined,
): { eventId: { notIn: string[] } } | Record<string, never> {
  if (!ignoreEventIds?.length) return {};
  return { eventId: { notIn: ignoreEventIds } };
}
