/** Склеивает фамилию и имя в подпись для интерфейса: «Иванов Иван». */
export function composeDisplayName(lastName?: string | null, firstName?: string | null): string | null {
  const last = String(lastName ?? "").trim();
  const first = String(firstName ?? "").trim();
  const joined = [last, first].filter(Boolean).join(" ");
  return joined || null;
}

/**
 * Разбирает старое поле «Имя».
 * Два и больше слова: первое — фамилия, остальное — имя.
 * Одно слово: считаем именем, фамилию оставляем пустой.
 */
export function splitDisplayName(displayName?: string | null): { lastName: string | null; firstName: string | null } {
  const raw = String(displayName ?? "").trim().replace(/\s+/g, " ");
  if (!raw) return { lastName: null, firstName: null };
  const parts = raw.split(" ");
  if (parts.length === 1) return { lastName: null, firstName: parts[0]! };
  return { lastName: parts[0]!, firstName: parts.slice(1).join(" ") };
}

export function normalizeNamePart(value: unknown, max = 100): string | null {
  const text = String(value ?? "").trim().replace(/\s+/g, " ");
  if (!text) return null;
  return text.slice(0, max);
}

export function resolveUserNames(input: {
  lastName?: string | null;
  firstName?: string | null;
  displayName?: string | null;
}): { lastName: string | null; firstName: string | null; displayName: string | null } {
  const lastName = normalizeNamePart(input.lastName);
  const firstName = normalizeNamePart(input.firstName);
  if (lastName || firstName) {
    return { lastName, firstName, displayName: composeDisplayName(lastName, firstName) };
  }
  const split = splitDisplayName(input.displayName);
  return { ...split, displayName: composeDisplayName(split.lastName, split.firstName) };
}

export function userNameSearchText(user: {
  email?: string | null;
  displayName?: string | null;
  lastName?: string | null;
  firstName?: string | null;
}): string {
  return [user.lastName, user.firstName, user.displayName, user.email].filter(Boolean).join(" ");
}
