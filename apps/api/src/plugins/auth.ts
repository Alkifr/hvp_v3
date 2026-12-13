import { randomUUID } from "node:crypto";

import cookie from "@fastify/cookie";
import jwt from "@fastify/jwt";
import fp from "fastify-plugin";

import type { FastifyReply, FastifyRequest } from "fastify";

import {
  AUTH_SESSION_MAX_AGE_SEC,
  AUTH_SESSION_REFRESH_AFTER_MS,
  type AuthTokenClaims,
  authSessionStartMs,
  shouldRefreshAuthToken
} from "../lib/authSession.js";
import { errorBody } from "../lib/userErrors.js";
import { resolveJwtSecret } from "../lib/bootEnv.js";
import { getRuntimeConfig, isMutatingHttpMethod, isWriteBlockedExempt } from "../lib/writeBlocked.js";
import { parseMutedNotificationKinds } from "../lib/userPrefs.js";
import { effectivePermissionCodes, USER_ACCESS_INCLUDE } from "../lib/userAccess.js";

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: AuthTokenClaims;
    user: AuthTokenClaims;
  }
}

declare module "fastify" {
  interface FastifyRequest {
    auth?: {
      id: string;
      email: string;
      displayName?: string | null;
      roles: string[];
      permissions: string[];
      mustChangePassword: boolean;
      mutedNotificationKinds: string[];
      /** Начало текущего входа. Объявление видно, только если опубликовано не позже этого момента. */
      sessionStartedAt: Date;
    };
  }
}

const AUTH_COOKIE = "hp_token";
const refreshedAt = new Map<string, number>();

function getJwtSecret() {
  return resolveJwtSecret(process.env.JWT_SECRET, process.env.NODE_ENV ?? "development");
}

function cookieOptions(_req: FastifyRequest) {
  const isProd = process.env.NODE_ENV === "production";
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isProd && process.env.COOKIE_SECURE !== "0",
    path: "/",
    maxAge: AUTH_SESSION_MAX_AGE_SEC,
    domain: undefined as string | undefined
  };
}

async function loadUser(app: any, userId: string, tokenVer?: number) {
  const u = await app.prisma.user.findUnique({
    where: { id: userId },
    include: USER_ACCESS_INCLUDE
  });
  if (!u || !u.isActive) return null;
  if ((tokenVer ?? 0) !== (u.tokenVersion ?? 0)) return null;

  const roles = u.roles.map((ur: { role: { code: string } }) => ur.role.code);
  const permissions = effectivePermissionCodes(u);

  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    roles,
    permissions,
    mustChangePassword: u.mustChangePassword,
    mutedNotificationKinds: parseMutedNotificationKinds(u.mutedNotificationKinds)
  };
}

export const authPlugin = fp(async (app) => {
  await app.register(cookie);
  await app.register(jwt, {
    secret: getJwtSecret(),
    sign: { expiresIn: "5h" },
    cookie: { cookieName: AUTH_COOKIE, signed: false }
  });

  // Вешаем пользователя на req.auth для /api/**
  app.addHook("preHandler", async (req, reply) => {
    if (!req.url.startsWith("/api")) return;
    if (req.url.startsWith("/api/auth/")) return;
    // Ссылка из письма снимает подписку без входа: адрес подписан, сессии нет.
    if (req.url.startsWith("/api/unsubscribe")) return;

    try {
      const decoded = await req.jwtVerify<AuthTokenClaims>();
      const user = await loadUser(app, decoded.sub, decoded.ver);
      if (!user) {
        reply.clearCookie(AUTH_COOKIE, cookieOptions(req));
        return reply.code(401).send(errorBody("UNAUTHORIZED"));
      }
      req.auth = { ...user, sessionStartedAt: new Date(authSessionStartMs(decoded)) };
      await touchAuthSession(reply, req, decoded).catch((err) => {
        req.log.warn({ err }, "failed to refresh auth session");
      });
      if (user.mustChangePassword) {
        return reply.code(403).send(errorBody("MUST_CHANGE_PASSWORD"));
      }
      if (isMutatingHttpMethod(req.method) && !isWriteBlockedExempt(req.url, user.permissions)) {
        const runtime = await getRuntimeConfig(app.prisma);
        if (runtime.writeBlocked) {
          return reply.code(403).send(errorBody("WRITE_BLOCKED"));
        }
      }
    } catch {
      return reply.code(401).send(errorBody("UNAUTHORIZED"));
    }
  });

  app.decorate("setAuthCookie", async (reply: FastifyReply, req: FastifyRequest, userId: string) => {
    const row = await app.prisma.user.findUnique({ where: { id: userId }, select: { tokenVersion: true } });
    const now = Date.now();
    const token = await reply.jwtSign({
      sub: userId,
      ver: row?.tokenVersion ?? 0,
      sid: randomUUID(),
      sst: now
    });
    refreshedAt.set(userId, now);
    reply.setCookie(AUTH_COOKIE, token, cookieOptions(req));
  });

  app.decorate("touchAuthSession", async (reply: FastifyReply, req: FastifyRequest, decoded: AuthTokenClaims) => {
    await touchAuthSession(reply, req, decoded);
  });

  app.decorate("clearAuthCookie", (reply: FastifyReply, req: FastifyRequest) => {
    reply.clearCookie(AUTH_COOKIE, cookieOptions(req));
  });
});

async function touchAuthSession(reply: FastifyReply, req: FastifyRequest, decoded: AuthTokenClaims) {
  const now = Date.now();
  const needsClaims = !decoded.sid || typeof decoded.sst !== "number" || !Number.isFinite(decoded.sst);
  if (!needsClaims && !shouldRefreshAuthToken(decoded, now)) return;
  const recent = refreshedAt.get(decoded.sub) ?? 0;
  if (!needsClaims && now - recent < AUTH_SESSION_REFRESH_AFTER_MS) return;
  refreshedAt.set(decoded.sub, now);
  const token = await reply.jwtSign({
    sub: decoded.sub,
    ver: decoded.ver ?? 0,
    sid: decoded.sid ?? randomUUID(),
    sst: authSessionStartMs(decoded, now)
  });
  reply.setCookie(AUTH_COOKIE, token, cookieOptions(req));
}

declare module "fastify" {
  interface FastifyInstance {
    setAuthCookie: (reply: FastifyReply, req: FastifyRequest, userId: string) => Promise<void>;
    clearAuthCookie: (reply: FastifyReply, req: FastifyRequest) => void;
    touchAuthSession: (reply: FastifyReply, req: FastifyRequest, decoded: AuthTokenClaims) => Promise<void>;
  }
}

