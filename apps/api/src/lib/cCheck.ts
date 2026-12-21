/** Тип события — C-check. Та же проверка, что в apps/web/src/lib/deadline.ts. */
export function isCCheckType(type: { code?: string | null; name?: string | null } | null | undefined): boolean {
  return [type?.code, type?.name].some((value) => {
    const compact = (value ?? "").toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, "");
    if (compact === "c" || compact === "с") return true;
    return compact.includes("ccheck") || compact.includes("счек") || compact.includes("сичек");
  });
}
