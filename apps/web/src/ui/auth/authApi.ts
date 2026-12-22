export type MeResponse =
  | {
      ok: true;
      user: {
        id: string;
        email: string;
        displayName?: string | null;
        lastName?: string | null;
        firstName?: string | null;
        roles: string[];
        permissions: string[];
        mustChangePassword: boolean;
        lastLoginAt?: string | null;
        lastSeenAt?: string | null;
        homePage?: string | null;
        mutedNotificationKinds?: string[];
        writeBlocked?: boolean;
        dbAccess?: {
          enabled: true;
          host: string;
          hostHint: string;
          port: number;
          database: string;
          user: string;
          password: string;
        } | null;
      };
    }
  | { ok: false; error: string; message?: string };

export async function authMe(): Promise<MeResponse> {
  const res = await fetch("/api/auth/me", { credentials: "include" });
  return (await res.json()) as MeResponse;
}

export type AuthLoginResponse = { ok: true; mustChangePassword: boolean } | { ok: false; error: string; message: string };
export type AuthActionResponse = { ok: true } | { ok: false; error: string; message: string };

function authErrorMessage(error: string, fallback?: string): string {
  if (fallback && fallback.trim() && !/^[A-Z][A-Z0-9_]{2,}$/.test(fallback.trim())) return fallback;
  if (error === "INVALID_CREDENTIALS") return "Неверный email или пароль";
  if (error === "UNAUTHORIZED") return "Требуется авторизация";
  if (error === "OLD_PASSWORD_INVALID") return "Текущий пароль указан неверно";
  if (error === "MUST_CHANGE_PASSWORD") return "Сначала смените временный пароль";
  if (error === "TOO_MANY_REQUESTS") return "Слишком много попыток входа. Подождите минуту и повторите";
  if (error === "CHANGE_PASSWORD_FAILED") return "Не удалось сменить пароль";
  if (error === "VALIDATION") return fallback?.trim() || "Проверьте заполненные поля";
  return error || "Ошибка авторизации";
}

export async function authLogin(email: string, password: string): Promise<AuthLoginResponse> {
  const res = await fetch("/api/auth/login", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ email, password })
  });
  const data = (await res.json()) as any;
  if (!res.ok) {
    const error = data?.error ?? "LOGIN_FAILED";
    return { ok: false, error, message: authErrorMessage(error, data?.message) };
  }
  return { ok: true, mustChangePassword: Boolean(data?.mustChangePassword) };
}

export async function authLogout(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
}

export async function authChangePassword(oldPassword: string, newPassword: string): Promise<AuthActionResponse> {
  const res = await fetch("/api/auth/change-password", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ oldPassword, newPassword })
  });
  const data = (await res.json()) as any;
  if (!res.ok) {
    const error = data?.error ?? "CHANGE_PASSWORD_FAILED";
    return { ok: false, error, message: authErrorMessage(error, data?.message) };
  }
  return { ok: true };
}

export async function authUpdateProfile(body: {
  displayName?: string;
  lastName?: string;
  firstName?: string;
  homePage?: string | null;
  mutedNotificationKinds?: string[];
}): Promise<MeResponse> {
  const res = await fetch("/api/auth/me", {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body)
  });
  const data = (await res.json()) as MeResponse & { message?: string };
  if (!res.ok || !data.ok) {
    const error = !data.ok ? data.error : "VALIDATION";
    return { ok: false, error, message: authErrorMessage(error, !data.ok ? data.message : undefined) };
  }
  return data;
}

export type MyActivityItem = {
  id: string;
  actor?: string;
  action: "CREATE" | "UPDATE" | "RESERVE" | "UNRESERVE" | "SANDBOX_CREATE" | "SANDBOX_DELETE" | "CLEANUP";
  reason: string | null;
  changes: any;
  createdAt: string;
  eventId: string | null;
  event: {
    id: string;
    title: string;
    startAt: string;
    endAt: string;
    tailNumber: string | null;
  } | null;
  source: {
    kind: "prod" | "sandbox";
    sandboxId: string | null;
    sandboxName: string | null;
  };
};

export type MyActivityResponse = {
  ok: true;
  total: number;
  limit: number;
  offset: number;
  byAction: Record<
    "CREATE" | "UPDATE" | "RESERVE" | "UNRESERVE" | "SANDBOX_CREATE" | "SANDBOX_DELETE" | "CLEANUP",
    number
  >;
  items: MyActivityItem[];
};

const EMPTY_BY_ACTION: MyActivityResponse["byAction"] = {
  CREATE: 0,
  UPDATE: 0,
  RESERVE: 0,
  UNRESERVE: 0,
  SANDBOX_CREATE: 0,
  SANDBOX_DELETE: 0,
  CLEANUP: 0
};

async function fetchActivity(
  url: string,
  params: {
    limit?: number;
    offset?: number;
    action?: MyActivityItem["action"];
    q?: string;
    actor?: string;
    actors?: string[];
  }
): Promise<MyActivityResponse> {
  const u = new URLSearchParams();
  if (params.limit != null) u.set("limit", String(params.limit));
  if (params.offset != null) u.set("offset", String(params.offset));
  if (params.action) u.set("action", params.action);
  if (params.q) u.set("q", params.q);
  if (params.actor) u.set("actor", params.actor);
  if (params.actors && params.actors.length > 0) u.set("actors", params.actors.join(","));
  const res = await fetch(`${url}?${u.toString()}`, { credentials: "include" });
  if (!res.ok) {
    return {
      ok: true,
      total: 0,
      limit: params.limit ?? 50,
      offset: params.offset ?? 0,
      byAction: { ...EMPTY_BY_ACTION },
      items: []
    };
  }
  return (await res.json()) as MyActivityResponse;
}

export async function authMyActivity(params: {
  limit?: number;
  offset?: number;
  action?: MyActivityItem["action"];
  q?: string;
} = {}): Promise<MyActivityResponse> {
  return fetchActivity("/api/auth/me/activity", params);
}

export async function adminActivity(params: {
  limit?: number;
  offset?: number;
  action?: MyActivityItem["action"];
  q?: string;
  actor?: string;
  actors?: string[];
} = {}): Promise<MyActivityResponse> {
  return fetchActivity("/api/admin/activity", params);
}

export type ActivityChartsResponse = {
  ok: true;
  days: Array<{ date: string; count: number; CREATE: number; UPDATE: number; RESERVE: number; people: number }>;
  byAction: MyActivityResponse["byAction"];
  people: Array<{
    email: string;
    displayName: string | null;
    lastName: string | null;
    firstName: string | null;
    count: number;
    CREATE: number;
    UPDATE: number;
    RESERVE: number;
    UNRESERVE: number;
    SANDBOX_CREATE: number;
    SANDBOX_DELETE: number;
    CLEANUP: number;
  }>;
};

export async function adminActivityCharts(params: { actor?: string; actors?: string[] } = {}): Promise<ActivityChartsResponse> {
  const u = new URLSearchParams();
  if (params.actor) u.set("actor", params.actor);
  if (params.actors && params.actors.length > 0) u.set("actors", params.actors.join(","));
  const res = await fetch(`/api/admin/activity/charts?${u.toString()}`, { credentials: "include" });
  if (!res.ok) {
    return {
      ok: true,
      days: [],
      byAction: { ...EMPTY_BY_ACTION },
      people: []
    };
  }
  return (await res.json()) as ActivityChartsResponse;
}

export type MyPresenceItem = {
  id: string;
  kind: "LOGIN" | "PAGE" | "ACTION" | "PING";
  page: string | null;
  detail: string | null;
  createdAt: string;
};

export type MyPresenceResponse = {
  ok: true;
  total: number;
  limit: number;
  offset: number;
  byKind: { LOGIN: number; PAGE: number };
  items: MyPresenceItem[];
};

export async function authMyPresence(params: {
  limit?: number;
  offset?: number;
  kind?: "LOGIN" | "PAGE";
} = {}): Promise<MyPresenceResponse> {
  const u = new URLSearchParams();
  if (params.limit != null) u.set("limit", String(params.limit));
  if (params.offset != null) u.set("offset", String(params.offset));
  if (params.kind) u.set("kind", params.kind);
  const res = await fetch(`/api/auth/me/presence?${u.toString()}`, { credentials: "include" });
  if (!res.ok) {
    return { ok: true, total: 0, limit: params.limit ?? 50, offset: params.offset ?? 0, byKind: { LOGIN: 0, PAGE: 0 }, items: [] };
  }
  return (await res.json()) as MyPresenceResponse;
}

