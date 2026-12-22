/** Склеивает фамилию и имя в подпись для интерфейса: «Иванов Иван». */
export function composeDisplayName(lastName?: string | null, firstName?: string | null): string {
  return [String(lastName ?? "").trim(), String(firstName ?? "").trim()].filter(Boolean).join(" ");
}

/**
 * Разбирает старое поле «Имя».
 * Два и больше слова: первое — фамилия, остальное — имя.
 * Одно слово: считаем именем, фамилию оставляем пустой.
 */
export function splitDisplayName(displayName?: string | null): { lastName: string; firstName: string } {
  const raw = String(displayName ?? "").trim().replace(/\s+/g, " ");
  if (!raw) return { lastName: "", firstName: "" };
  const parts = raw.split(" ");
  if (parts.length === 1) return { lastName: "", firstName: parts[0]! };
  return { lastName: parts[0]!, firstName: parts.slice(1).join(" ") };
}

export function namesFromUser(user: {
  lastName?: string | null;
  firstName?: string | null;
  displayName?: string | null;
}): { lastName: string; firstName: string } {
  const lastName = String(user.lastName ?? "").trim();
  const firstName = String(user.firstName ?? "").trim();
  if (lastName || firstName) return { lastName, firstName };
  return splitDisplayName(user.displayName);
}

export function userVisibleName(user: {
  lastName?: string | null;
  firstName?: string | null;
  displayName?: string | null;
  email?: string | null;
}): string {
  return composeDisplayName(user.lastName, user.firstName) || String(user.displayName ?? "").trim() || String(user.email ?? "").trim();
}

export function userInitialsFromNames(user: {
  lastName?: string | null;
  firstName?: string | null;
  displayName?: string | null;
  email?: string | null;
}): string {
  const names = namesFromUser(user);
  if (names.lastName && names.firstName) {
    return (names.lastName[0]! + names.firstName[0]!).toUpperCase();
  }
  const base = userVisibleName(user);
  if (!base) return "?";
  const parts = base.split(/[\s._@-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  return base.slice(0, 2).toUpperCase();
}
