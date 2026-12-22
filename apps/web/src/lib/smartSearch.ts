const EN_KEYS = "qwertyuiop[]asdfghjkl;'zxcvbnm,./`";
const RU_KEYS = "йцукенгшщзхъфывапролджэячсмитьбю.ё";

function fold(value: string): string {
  return value.toLocaleLowerCase("ru-RU").replace(/ё/g, "е").trim();
}

function swapLayout(value: string): string {
  let out = "";
  for (const ch of value) {
    const lower = ch.toLocaleLowerCase("ru-RU");
    const en = EN_KEYS.indexOf(lower);
    if (en >= 0) {
      out += RU_KEYS[en] ?? ch;
      continue;
    }
    const ru = RU_KEYS.indexOf(lower);
    if (ru >= 0) {
      out += EN_KEYS[ru] ?? ch;
      continue;
    }
    out += ch;
  }
  return out;
}

function haystackOf(value: string): string {
  return fold(value).replace(/[_./@+-]+/g, " ");
}

/** Умный поиск: все слова запроса, ё=е, и набор в неверной раскладке. */
export function matchesSmartSearch(haystack: string, query: string): boolean {
  const tokens = fold(query)
    .split(/[\s,;]+/)
    .filter(Boolean);
  if (tokens.length === 0) return true;
  const hay = haystackOf(haystack);
  return tokens.every((token) => {
    const direct = haystackOf(token);
    if (hay.includes(direct)) return true;
    const swapped = haystackOf(swapLayout(token));
    return Boolean(swapped) && hay.includes(swapped);
  });
}

export function employeeSearchHaystack(user: {
  email?: string | null;
  displayName?: string | null;
  lastName?: string | null;
  firstName?: string | null;
}): string {
  return [user.lastName, user.firstName, user.displayName, user.email].filter(Boolean).join(" ");
}
