/** Сколько живёт вход с последней выдачи токена. Пока человек работает, токен продлевается. */
export const AUTH_SESSION_MS = 5 * 60 * 60 * 1000;

/** Как часто заново подписывать cookie, чтобы активная работа не упиралась в срок. */
export const AUTH_SESSION_REFRESH_AFTER_MS = 15 * 60 * 1000;

export const AUTH_SESSION_MAX_AGE_SEC = Math.floor(AUTH_SESSION_MS / 1000);

export type AuthTokenClaims = {
  sub: string;
  ver?: number;
  sid?: string;
  /** Начало этого входа, мс. Не меняется при продлении cookie. */
  sst?: number;
  iat?: number;
};

/** Момент входа: явная метка токена или время его выпуска. */
export function authSessionStartMs(payload: Pick<AuthTokenClaims, "sst" | "iat">, now = Date.now()): number {
  if (typeof payload.sst === "number" && Number.isFinite(payload.sst)) return payload.sst;
  if (typeof payload.iat === "number" && Number.isFinite(payload.iat)) return payload.iat * 1000;
  return now;
}

/** Продлевать cookie, если в токене ещё нет сессии входа или он выдан достаточно давно. */
export function shouldRefreshAuthToken(payload: Pick<AuthTokenClaims, "sid" | "sst" | "iat">, now = Date.now()): boolean {
  if (!payload.sid || typeof payload.sst !== "number" || !Number.isFinite(payload.sst)) return true;
  if (typeof payload.iat !== "number" || !Number.isFinite(payload.iat)) return true;
  return now - payload.iat * 1000 >= AUTH_SESSION_REFRESH_AFTER_MS;
}
