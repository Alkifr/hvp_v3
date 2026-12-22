import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import argon2 from "argon2";
import { EventAuditAction, UserActivityAction } from "@prisma/client";

import { diffPermissionOverrides, expandPermissionCodes } from "../../lib/permissionCatalog.js";
import { zDateTime, zId, zUuid } from "../../lib/zod.js";
import { assertAnyPermission, assertPermission } from "../../lib/rbac.js";
import { logUserActivity } from "../../lib/userActivity.js";
import { queryActivityCharts, queryActivityFeed } from "../../lib/activityFeed.js";
import { resolveUserNames } from "../../lib/userName.js";
import { noteBulk } from "../../lib/liveBus.js";
import { UserMsg } from "../../lib/userErrors.js";
import { EventStatus } from "../../lib/eventStatusCatalog.js";
import { CLEANUP_TX, CLEANUP_WRITE_BATCH, chunkList } from "../../lib/cleanupBatch.js";
import { queryAllPresenceHeatmap, queryPresenceHeatmap } from "../../lib/userPresence.js";
import { syncUserDbAccess } from "../../lib/pgAccess.js";
import { isSmtpReady, sendMail, smtpConfigFromSettings, type SmtpConfig } from "../../lib/mailer.js";
import {
  USER_IMPORT_MAX_ROWS,
  buildUserInviteLetter,
  generateTempPassword,
  inviteServiceUrl,
  planUserImportRows,
  smtpNotReadyMessage,
  summarizeUserImport,
  type UserImportRequestRow
} from "../../lib/userInvite.js";
import { mailDigestRoutes } from "./mailDigest.js";
import { announcementAdminRoutes } from "./announcements.js";
import { runtimeAdminRoutes } from "./runtime.js";
import { serverAdminRoutes } from "./server.js";
import { sandboxAdminRoutes } from "./sandboxes.js";
import { reportAdminRoutes } from "./reports.js";

async function expandRolePermissionIds(
  app: any,
  permissionIds: string[]
): Promise<string[]> {
  const rows = await app.prisma.permission.findMany();
  const byId = new Map(rows.map((p: { id: string; code: string }) => [p.id, p.code]));
  const byCode = new Map(rows.map((p: { id: string; code: string }) => [p.code, p.id]));
  const codes = permissionIds.map((id) => byId.get(id)).filter((code): code is string => Boolean(code));
  return expandPermissionCodes(codes)
    .map((code) => byCode.get(code))
    .filter((id): id is string => Boolean(id));
}

async function rolePermissionCodes(app: any, roleIds: string[]): Promise<string[]> {
  if (roleIds.length === 0) return [];
  const roles = await app.prisma.role.findMany({
    where: { id: { in: roleIds } },
    include: { permissions: { include: { permission: true } } }
  });
  return [
    ...new Set<string>(
      roles.flatMap((r: { permissions: Array<{ permission: { code: string } }> }) =>
        r.permissions.map((rp: { permission: { code: string } }) => rp.permission.code)
      )
    )
  ];
}

async function replaceUserPermissionOverrides(
  app: any,
  userId: string,
  roleIds: string[],
  permissionIds: string[]
) {
  const [desiredIds, roleCodes, rows] = await Promise.all([
    expandRolePermissionIds(app, permissionIds),
    rolePermissionCodes(app, roleIds),
    app.prisma.permission.findMany()
  ]);
  const byId = new Map(rows.map((p: { id: string; code: string }) => [p.id, p.code]));
  const byCode = new Map(rows.map((p: { id: string; code: string }) => [p.code, p.id]));
  const desiredCodes = desiredIds.map((id) => byId.get(id)).filter((code): code is string => Boolean(code));
  const overrides = diffPermissionOverrides(roleCodes, desiredCodes)
    .map((row) => {
      const permissionId = byCode.get(row.code);
      return permissionId ? { userId, permissionId, effect: row.effect } : null;
    })
    .filter((row): row is { userId: string; permissionId: string; effect: "GRANT" | "DENY" } => Boolean(row));

  await app.prisma.userPermission.deleteMany({ where: { userId } });
  if (overrides.length > 0) {
    await app.prisma.userPermission.createMany({ data: overrides });
  }
}

export const adminRoutes: FastifyPluginAsync = async (app) => {
  await app.register(mailDigestRoutes);
  await app.register(announcementAdminRoutes);
  await app.register(runtimeAdminRoutes);
  await app.register(serverAdminRoutes);
  await app.register(sandboxAdminRoutes);
  await app.register(reportAdminRoutes);

  // Журнал активности по всем пользователям (или фильтр по email)
  app.get("/activity", async (req) => {
    assertPermission(req as any, "admin:users");
    const query = z
      .object({
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
        action: z
          .enum(["CREATE", "UPDATE", "RESERVE", "UNRESERVE", "SANDBOX_CREATE", "SANDBOX_DELETE", "CLEANUP"])
          .optional(),
        q: z.string().trim().max(200).optional(),
        actor: z.string().trim().max(80).optional(),
        actors: z.string().trim().max(4000).optional()
      })
      .parse(req.query);

    const actors = (query.actors ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
      .slice(0, 80);

    return await queryActivityFeed(app.prisma, {
      actor: query.actor ?? null,
      actors: actors.length > 0 ? actors : null,
      limit: query.limit,
      offset: query.offset,
      action: query.action,
      q: query.q
    });
  });

  app.get("/activity/charts", async (req) => {
    assertPermission(req as any, "admin:users");
    const query = z
      .object({
        actor: z.string().trim().max(80).optional(),
        actors: z.string().trim().max(4000).optional()
      })
      .parse(req.query);
    const actors = (query.actors ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
      .slice(0, 80);
    return await queryActivityCharts(app.prisma, {
      actor: query.actor ?? null,
      actors: actors.length > 0 ? actors : null
    });
  });

  const zCleanupFilters = z
    .object({
      eventId: zUuid.optional(),
      eventTypeId: zUuid.optional(),
      aircraftTypeId: zUuid.optional(),
      aircraftId: zUuid.optional(),
      sandboxId: zUuid.nullable().optional(),
      from: zDateTime.optional(),
      to: zDateTime.optional(),
      confirmBulk: z.boolean().optional()
    })
    .refine((v) => Boolean(v.eventId || v.eventTypeId || v.aircraftTypeId || v.aircraftId || v.from || v.to || v.confirmBulk), {
      message: "Нужно указать хотя бы один фильтр очистки"
    })
    .refine((v) => Boolean(v.eventId || v.from || v.to || v.confirmBulk), {
      message: "Для массовой очистки без конкретного события укажите период или confirmBulk=true"
    })
    .refine((v) => !v.from || !v.to || v.to > v.from, {
      message: "Дата окончания периода должна быть позже даты начала"
    });

  const buildCleanupWhere = (filters: z.infer<typeof zCleanupFilters>) => ({
    sandboxId: filters.sandboxId ?? null,
    status: { not: EventStatus.DELETED },
    ...(filters.eventId ? { id: filters.eventId } : {}),
    ...(filters.eventTypeId ? { eventTypeId: filters.eventTypeId } : {}),
    ...(filters.aircraftId ? { aircraftId: filters.aircraftId } : {}),
    ...(filters.aircraftTypeId
      ? {
          OR: [
            { aircraft: { typeId: filters.aircraftTypeId } },
            { virtualAircraft: { path: ["aircraftTypeId"], equals: filters.aircraftTypeId } }
          ]
        }
      : {}),
    ...(filters.from || filters.to
      ? {
          ...(filters.to ? { startAt: { lt: filters.to } } : {}),
          ...(filters.from ? { endAt: { gt: filters.from } } : {})
        }
      : {})
  });

  const CLEANUP_LIST_LIMIT = 5000;

  const cleanupSelect = {
    id: true,
    title: true,
    status: true,
    startAt: true,
    endAt: true,
    aircraft: { select: { id: true, tailNumber: true, type: { select: { id: true, name: true, icaoType: true } } } },
    virtualAircraft: true,
    eventType: { select: { id: true, name: true, code: true } }
  };

  // permissions list
  app.get("/permissions", async (req) => {
    assertAnyPermission(req as any, ["admin:roles", "admin:users"]);
    return await app.prisma.permission.findMany({
      orderBy: [{ appLabel: "asc" }, { model: "asc" }, { action: "asc" }, { code: "asc" }]
    });
  });

  // roles
  app.get("/roles", async (req) => {
    assertAnyPermission(req as any, ["admin:roles", "admin:users"]);
    return await app.prisma.role.findMany({
      include: { permissions: { include: { permission: true } }, _count: { select: { users: true } } },
      orderBy: [{ isSystem: "desc" }, { code: "asc" }]
    });
  });

  app.post("/roles", async (req) => {
    assertPermission(req as any, "admin:roles");
    const body = z
      .object({
        code: z.string().trim().min(2).max(32),
        name: z.string().trim().min(1).max(200),
        permissionIds: z.array(zId).default([])
      })
      .parse(req.body);

    const permissionIds = await expandRolePermissionIds(app, body.permissionIds);

    const role = await app.prisma.role.create({
      data: { code: body.code, name: body.name, isSystem: false }
    });

    await Promise.all(
      permissionIds.map((permissionId) =>
        app.prisma.rolePermission.create({ data: { roleId: role.id, permissionId } })
      )
    );

    return await app.prisma.role.findUniqueOrThrow({
      where: { id: role.id },
      include: { permissions: { include: { permission: true } }, _count: { select: { users: true } } }
    });
  });

  app.patch("/roles/:id", async (req) => {
    assertPermission(req as any, "admin:roles");
    const id = zUuid.parse((req.params as any).id);
    const body = z
      .object({
        code: z.string().trim().min(2).max(32).optional(),
        name: z.string().trim().min(1).max(200).optional(),
        permissionIds: z.array(zId).optional()
      })
      .parse(req.body);

    if (body.code) {
      const taken = await app.prisma.role.findFirst({
        where: { code: body.code, NOT: { id } },
        select: { id: true }
      });
      if (taken) {
        const err: any = new Error(`Роль с кодом «${body.code}» уже есть.`);
        err.statusCode = 409;
        throw err;
      }
    }

    const role = await app.prisma.role.update({
      where: { id },
      data: { name: body.name, code: body.code }
    });

    if (body.permissionIds) {
      const permissionIds = await expandRolePermissionIds(app, body.permissionIds);
      await app.prisma.rolePermission.deleteMany({ where: { roleId: id } });
      await Promise.all(
        permissionIds.map((permissionId) =>
          app.prisma.rolePermission.create({ data: { roleId: id, permissionId } })
        )
      );
    }

    void role;
    return await app.prisma.role.findUniqueOrThrow({
      where: { id },
      include: { permissions: { include: { permission: true } }, _count: { select: { users: true } } }
    });
  });

  app.delete("/roles/:id", async (req) => {
    assertPermission(req as any, "admin:roles");
    const id = zUuid.parse((req.params as any).id);
    const role = await app.prisma.role.findUnique({
      where: { id },
      include: {
        users: { include: { user: { select: { email: true, displayName: true } } } }
      }
    });
    if (!role) {
      const err: any = new Error("RECORD_NOT_FOUND");
      err.statusCode = 404;
      throw err;
    }
    if (role.isSystem) {
      const err: any = new Error("Системную роль нельзя удалить.");
      err.statusCode = 409;
      throw err;
    }
    if (role.users.length > 0) {
      const names = role.users
        .map((row) => row.user.displayName?.trim() || row.user.email)
        .slice(0, 8);
      const extra = role.users.length > names.length ? ` и ещё ${role.users.length - names.length}` : "";
      const err: any = new Error(
        `Нельзя удалить роль: она назначена сотрудникам (${names.join(", ")}${extra}). Сначала снимите роль.`
      );
      err.statusCode = 409;
      throw err;
    }
    await app.prisma.role.delete({ where: { id } });
    return { ok: true as const };
  });

  const USER_LIST_SELECT = {
    id: true,
    email: true,
    displayName: true,
    lastName: true,
    firstName: true,
    isActive: true,
    mustChangePassword: true,
    dbAccessEnabled: true,
    pgRoleName: true,
    createdAt: true,
    lastLoginAt: true,
    lastSeenAt: true,
    roles: { include: { role: true } },
    permissionOverrides: { include: { permission: { select: { id: true, code: true, name: true } } } }
  } as const;

  // users
  app.get("/users", async (req) => {
    assertPermission(req as any, "admin:users");
    return await app.prisma.user.findMany({
      select: USER_LIST_SELECT,
      orderBy: [{ isActive: "desc" }, { email: "asc" }]
    });
  });

  app.get("/presence", async (req) => {
    assertPermission(req as any, "admin:users");
    const query = z
      .object({
        userIds: z.string().trim().max(4000).optional()
      })
      .parse(req.query);
    const userIds = (query.userIds ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
      .slice(0, 80);
    const heatmap = await queryAllPresenceHeatmap(app.prisma, new Date(), userIds.length > 0 ? userIds : null);
    return { ok: true as const, scope: userIds.length === 1 ? ("user" as const) : ("all" as const), ...heatmap };
  });

  app.get("/users/:id/presence", async (req) => {
    assertPermission(req as any, "admin:users");
    const id = zUuid.parse((req.params as any).id);
    const user = await app.prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, displayName: true, lastName: true, firstName: true }
    });
    if (!user) {
      const err: any = new Error("USER_NOT_FOUND");
      err.statusCode = 404;
      throw err;
    }
    const heatmap = await queryPresenceHeatmap(app.prisma, { userId: user.id, email: user.email });
    return {
      ok: true as const,
      user: { id: user.id, email: user.email, displayName: user.displayName, lastName: user.lastName, firstName: user.firstName },
      ...heatmap
    };
  });

  async function readySmtp(): Promise<SmtpConfig> {
    const settings = await app.prisma.mailDigestSettings.findUnique({ where: { id: "default" } });
    const smtp = settings ? smtpConfigFromSettings(settings) : null;
    if (!settings || !smtp || !isSmtpReady(settings)) {
      const err: any = new Error(smtpNotReadyMessage());
      err.statusCode = 400;
      throw err;
    }
    return smtp;
  }

  async function deliverInvite(smtp: SmtpConfig, user: { email: string; displayName: string | null }, password: string) {
    const letter = buildUserInviteLetter({
      email: user.email,
      displayName: user.displayName,
      password,
      serviceUrl: inviteServiceUrl()
    });
    return await sendMail(smtp, { to: [user.email], subject: letter.subject, text: letter.text, html: letter.html });
  }

  app.post("/users", async (req) => {
    assertPermission(req as any, "admin:users");
    const body = z
      .object({
        email: z.string().trim().toLowerCase().email(),
        displayName: z.string().trim().min(1).max(200).optional(),
        lastName: z.string().trim().max(100).optional(),
        firstName: z.string().trim().max(100).optional(),
        password: z.string().min(8).max(200),
        roleIds: z.array(zUuid).default([]),
        sendInvite: z.boolean().optional()
      })
      .parse(req.body);

    const smtp = body.sendInvite ? await readySmtp() : null;
    const passwordHash = await argon2.hash(body.password);
    const names = resolveUserNames({
      lastName: body.lastName,
      firstName: body.firstName,
      displayName: body.displayName
    });
    const user = await app.prisma.user.create({
      data: {
        email: body.email,
        lastName: names.lastName,
        firstName: names.firstName,
        displayName: names.displayName,
        passwordHash,
        isActive: true,
        mustChangePassword: true
      }
    });

    await Promise.all(body.roleIds.map((roleId) => app.prisma.userRole.create({ data: { userId: user.id, roleId } })));

    const created = await app.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: USER_LIST_SELECT
    });
    if (!smtp) return created;

    try {
      await deliverInvite(smtp, created, body.password);
      return { ...created, invite: { sent: true as const } };
    } catch (e: any) {
      return { ...created, invite: { sent: false as const, error: String(e?.message ?? e) } };
    }
  });

  app.post("/users/import", async (req) => {
    assertPermission(req as any, "admin:users");
    const body = z
      .object({
        dryRun: z.boolean().optional(),
        sendInvite: z.boolean().optional(),
        rows: z
          .array(
            z.object({
              rowIndex: z.number().int().min(1).max(100_000).optional(),
              email: z.string().max(320).optional(),
              displayName: z.string().max(400).optional(),
              password: z.string().max(500).optional(),
              roleCodes: z.union([z.string().max(500), z.array(z.string().max(64)).max(20)]).optional()
            })
          )
          .min(1)
          .max(USER_IMPORT_MAX_ROWS)
      })
      .parse(req.body ?? {});

    const [existing, roles] = await Promise.all([
      app.prisma.user.findMany({ select: { email: true } }),
      app.prisma.role.findMany({ select: { id: true, code: true, name: true } })
    ]);
    const planned = planUserImportRows(body.rows as UserImportRequestRow[], {
      existingEmails: existing.map((row: { email: string }) => row.email),
      roles
    });
    const summary = summarizeUserImport(planned, Boolean(body.dryRun));
    const preview = planned.map((row) => ({
      rowIndex: row.rowIndex,
      email: row.email,
      displayName: row.displayName,
      action: row.action,
      roles: row.roleCodes,
      ...(row.error ? { error: row.error } : {})
    }));
    if (body.dryRun) return { ok: true as const, summary, rows: preview };
    if (summary.okRows === 0) {
      return { ok: true as const, summary, rows: preview, created: 0, invited: 0, inviteFailed: 0 };
    }

    const smtp = body.sendInvite ? await readySmtp() : null;
    let created = 0;
    let invited = 0;
    let inviteFailed = 0;
    const rows = [];
    for (const row of planned) {
      if (row.action !== "create") {
        rows.push({
          rowIndex: row.rowIndex,
          email: row.email,
          displayName: row.displayName,
          action: row.action,
          roles: row.roleCodes,
          ...(row.error ? { error: row.error } : {})
        });
        continue;
      }

      const generated = !row.password;
      const password = row.password ?? generateTempPassword();
      try {
        const passwordHash = await argon2.hash(password);
        const names = resolveUserNames({ displayName: row.displayName });
        const user = await app.prisma.$transaction(async (tx) => {
          const createdUser = await tx.user.create({
            data: {
              email: row.email,
              lastName: names.lastName,
              firstName: names.firstName,
              displayName: names.displayName,
              passwordHash,
              isActive: true,
              mustChangePassword: true
            },
            select: { id: true, email: true, displayName: true }
          });
          if (row.roleIds.length > 0) {
            await tx.userRole.createMany({
              data: row.roleIds.map((roleId) => ({ userId: createdUser.id, roleId }))
            });
          }
          return createdUser;
        });
        created += 1;
        let invite: "sent" | "failed" | undefined;
        let inviteError = "";
        if (smtp) {
          try {
            await deliverInvite(smtp, user, password);
            invite = "sent";
            invited += 1;
          } catch (e: any) {
            invite = "failed";
            inviteFailed += 1;
            inviteError = String(e?.message ?? e);
          }
        }
        const revealPassword = generated && invite !== "sent";
        rows.push({
          rowIndex: row.rowIndex,
          email: row.email,
          displayName: row.displayName,
          action: "create" as const,
          roles: row.roleCodes,
          ...(invite ? { invite } : {}),
          ...(inviteError ? { error: inviteError } : {}),
          ...(revealPassword ? { password } : {})
        });
      } catch (e: any) {
        const duplicate = e?.code === "P2002";
        rows.push({
          rowIndex: row.rowIndex,
          email: row.email,
          displayName: row.displayName,
          action: duplicate ? ("skip" as const) : ("error" as const),
          roles: row.roleCodes,
          error: duplicate ? "Учётная запись уже есть" : "Не удалось создать учётную запись"
        });
      }
    }

    return {
      ok: true as const,
      summary: {
        dryRun: false,
        totalRows: rows.length,
        okRows: created,
        skipRows: rows.filter((row) => row.action === "skip").length,
        errorRows: rows.filter((row) => row.action === "error").length,
        created,
        invited,
        inviteFailed
      },
      rows,
      created,
      invited,
      inviteFailed
    };
  });

  app.post("/users/:id/invite", async (req) => {
    assertPermission(req as any, "admin:users");
    const id = zUuid.parse((req.params as any).id);
    const body = z
      .object({
        password: z.string().min(8).max(200).optional()
      })
      .parse(req.body ?? {});

    const user = await app.prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, displayName: true, isActive: true }
    });
    if (!user) {
      const err: any = new Error("USER_NOT_FOUND");
      err.statusCode = 404;
      throw err;
    }
    if (!user.isActive) {
      const err: any = new Error("Учётная запись отключена. Включите её и повторите отправку.");
      err.statusCode = 400;
      throw err;
    }

    const smtp = await readySmtp();
    const generated = !body.password;
    const password = body.password ?? generateTempPassword();
    const passwordHash = await argon2.hash(password);
    await app.prisma.user.update({
      where: { id },
      data: { passwordHash, mustChangePassword: true, tokenVersion: { increment: 1 } }
    });

    try {
      const sent = await deliverInvite(smtp, user, password);
      return {
        ok: true as const,
        email: user.email,
        emailed: true as const,
        messageId: sent.messageId,
        ...(generated ? { password } : {})
      };
    } catch (e: any) {
      return {
        ok: true as const,
        email: user.email,
        emailed: false as const,
        error: String(e?.message ?? e),
        password
      };
    }
  });

  app.patch("/users/:id", async (req) => {
    assertPermission(req as any, "admin:users");
    const id = zUuid.parse((req.params as any).id);
    const body = z
      .object({
        displayName: z.string().trim().min(1).max(200).nullable().optional(),
        lastName: z.string().trim().max(100).nullable().optional(),
        firstName: z.string().trim().max(100).nullable().optional(),
        isActive: z.boolean().optional(),
        mustChangePassword: z.boolean().optional(),
        dbAccessEnabled: z.boolean().optional(),
        roleIds: z.array(zUuid).optional(),
        permissionIds: z.array(zId).optional()
      })
      .parse(req.body);

    const current = await app.prisma.user.findUnique({
      where: { id },
      select: {
        email: true,
        lastName: true,
        firstName: true,
        displayName: true,
        isActive: true,
        dbAccessEnabled: true,
        pgRoleName: true,
        pgPassword: true
      }
    });
    if (!current) {
      const err: any = new Error("USER_NOT_FOUND");
      err.statusCode = 404;
      throw err;
    }

    const accessTouched = body.dbAccessEnabled !== undefined || body.isActive !== undefined;
    const dbAccess = accessTouched
      ? await syncUserDbAccess(app.prisma, current, {
          dbAccessEnabled: body.dbAccessEnabled,
          isActive: body.isActive
        })
      : null;

    const namesTouched = body.lastName !== undefined || body.firstName !== undefined || body.displayName !== undefined;
    const names = namesTouched
      ? resolveUserNames({
          lastName: body.lastName !== undefined ? body.lastName : current.lastName,
          firstName: body.firstName !== undefined ? body.firstName : current.firstName,
          displayName:
            body.lastName !== undefined || body.firstName !== undefined
              ? undefined
              : body.displayName === undefined
                ? current.displayName
                : body.displayName
        })
      : null;

    await app.prisma.user.update({
      where: { id },
      data: {
        lastName: names ? names.lastName : undefined,
        firstName: names ? names.firstName : undefined,
        displayName: names ? names.displayName : undefined,
        isActive: body.isActive,
        mustChangePassword: body.mustChangePassword,
        dbAccessEnabled: dbAccess?.dbAccessEnabled,
        pgRoleName: dbAccess ? dbAccess.pgRoleName : undefined,
        pgPassword: dbAccess ? dbAccess.pgPassword : undefined
      }
    });

    if (body.roleIds) {
      await app.prisma.userRole.deleteMany({ where: { userId: id } });
      await Promise.all(body.roleIds.map((roleId) => app.prisma.userRole.create({ data: { userId: id, roleId } })));
    }

    if (body.permissionIds) {
      const roleIds =
        body.roleIds ??
        (await app.prisma.userRole.findMany({ where: { userId: id }, select: { roleId: true } })).map((row) => row.roleId);
      await replaceUserPermissionOverrides(app, id, roleIds, body.permissionIds);
    }

    return await app.prisma.user.findUniqueOrThrow({
      where: { id },
      select: USER_LIST_SELECT
    });
  });

  app.post("/users/:id/copy-access", async (req) => {
    assertPermission(req as any, "admin:users");
    const id = zUuid.parse((req.params as any).id);
    const body = z.object({ fromUserId: zUuid }).parse(req.body);
    if (body.fromUserId === id) {
      const err: any = new Error("Выберите другого сотрудника — копировать права на самого себя нельзя.");
      err.statusCode = 400;
      throw err;
    }

    const [target, source] = await Promise.all([
      app.prisma.user.findUnique({ where: { id }, select: { id: true } }),
      app.prisma.user.findUnique({
        where: { id: body.fromUserId },
        select: {
          id: true,
          roles: { select: { roleId: true } },
          permissionOverrides: { select: { permissionId: true, effect: true } }
        }
      })
    ]);
    if (!target || !source) {
      const err: any = new Error("USER_NOT_FOUND");
      err.statusCode = 404;
      throw err;
    }

    await app.prisma.userRole.deleteMany({ where: { userId: id } });
    await Promise.all(source.roles.map((row) => app.prisma.userRole.create({ data: { userId: id, roleId: row.roleId } })));
    await app.prisma.userPermission.deleteMany({ where: { userId: id } });
    if (source.permissionOverrides.length > 0) {
      await app.prisma.userPermission.createMany({
        data: source.permissionOverrides.map((row) => ({
          userId: id,
          permissionId: row.permissionId,
          effect: row.effect
        }))
      });
    }

    return await app.prisma.user.findUniqueOrThrow({
      where: { id },
      select: USER_LIST_SELECT
    });
  });

  app.post("/users/:id/reset-password", async (req) => {
    assertPermission(req as any, "admin:users");
    const id = zUuid.parse((req.params as any).id);
    const body = z
      .object({
        newPassword: z.string().min(8).max(200)
      })
      .parse(req.body);

    const passwordHash = await argon2.hash(body.newPassword);
    await app.prisma.user.update({
      where: { id },
      data: { passwordHash, mustChangePassword: true, tokenVersion: { increment: 1 } }
    });
    return { ok: true };
  });

  app.post("/users/:id/revoke-sessions", async (req) => {
    assertPermission(req as any, "admin:users");
    const id = zUuid.parse((req.params as any).id);
    const existing = await app.prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!existing) {
      const err: any = new Error("USER_NOT_FOUND");
      err.statusCode = 404;
      throw err;
    }
    await app.prisma.user.update({
      where: { id },
      data: { tokenVersion: { increment: 1 } }
    });
    return { ok: true as const };
  });

  app.post("/cleanup/events/preview", async (req) => {
    assertPermission(req as any, "admin:cleanup");
    const filters = zCleanupFilters.parse(req.body ?? {});
    const where = buildCleanupWhere(filters);

    const [total, items] = await Promise.all([
      app.prisma.maintenanceEvent.count({ where }),
      app.prisma.maintenanceEvent.findMany({
        where,
        select: cleanupSelect,
        orderBy: [{ startAt: "asc" }, { title: "asc" }],
        take: CLEANUP_LIST_LIMIT
      })
    ]);

    return { ok: true, total, items, truncated: total > items.length };
  });

  app.post("/cleanup/events/apply", async (req) => {
    assertPermission(req as any, "admin:cleanup");
    const body = zCleanupFilters
      .extend({
        password: z.string().min(1).max(200),
        reason: z.string().trim().max(1000).optional(),
        eventIds: z.array(zUuid).min(1).max(CLEANUP_LIST_LIMIT)
      })
      .parse(req.body ?? {});

    const currentUserId = String((req as any).auth?.id ?? "");
    const currentUser = currentUserId
      ? await app.prisma.user.findUnique({ where: { id: currentUserId }, select: { id: true, email: true, passwordHash: true, isActive: true } })
      : null;
    if (!currentUser || !currentUser.isActive) {
      throw app.httpErrors.unauthorized(UserMsg.UNAUTHORIZED);
    }

    const passwordOk = await argon2.verify(currentUser.passwordHash, body.password);
    if (!passwordOk) {
      const err: any = new Error("Пароль указан неверно");
      err.statusCode = 400;
      throw err;
    }

    const { reason } = body;
    const filters = {
      eventId: body.eventId,
      eventTypeId: body.eventTypeId,
      aircraftTypeId: body.aircraftTypeId,
      aircraftId: body.aircraftId,
      sandboxId: body.sandboxId,
      from: body.from,
      to: body.to,
      confirmBulk: body.confirmBulk
    };
    const where = buildCleanupWhere(filters);
    const events = await app.prisma.maintenanceEvent.findMany({
      where: { ...where, id: { in: body.eventIds } },
      select: { id: true, status: true, title: true }
    });

    if (events.length === 0) return { ok: true, updated: 0 };

    let sandboxName: string | null = null;
    if (filters.sandboxId) {
      const sb = await app.prisma.sandbox.findUnique({
        where: { id: filters.sandboxId },
        select: { name: true }
      });
      sandboxName = sb?.name ?? null;
    }

    const cleanupReason = reason || (filters.sandboxId ? "Очистка песочницы" : "Очистка рабочего контура");
    const sandboxId = filters.sandboxId ?? null;
    let updated = 0;

    for (const chunk of chunkList(events, CLEANUP_WRITE_BATCH)) {
      const ids = chunk.map((event) => event.id);
      const count = await app.prisma.$transaction(async (tx) => {
        const result = await tx.maintenanceEvent.updateMany({
          where: { id: { in: ids }, sandboxId, status: { not: EventStatus.DELETED } },
          data: { status: EventStatus.DELETED }
        });
        if (result.count > 0) {
          await tx.maintenanceEventAudit.createMany({
            data: chunk.map((event) => ({
              eventId: event.id,
              sandboxId,
              action: EventAuditAction.UPDATE,
              actor: currentUser.email,
              reason: cleanupReason,
              changes: {
                status: { from: event.status, to: EventStatus.DELETED },
                cleanup: { mode: "logical-delete", title: event.title, sandboxId }
              }
            }))
          });
        }
        return result.count;
      }, CLEANUP_TX);
      updated += count;
    }

    if (updated > 0) {
      try {
        await logUserActivity(app.prisma, {
          userId: currentUser.id,
          actor: currentUser.email,
          action: UserActivityAction.CLEANUP,
          title: filters.sandboxId
            ? `Массовая очистка песочницы «${sandboxName ?? filters.sandboxId}»`
            : "Массовая очистка рабочего контура",
          reason: cleanupReason,
          sourceKind: filters.sandboxId ? "sandbox" : "prod",
          sandboxId,
          sandboxName,
          changes: {
            updated,
            filters: {
              eventId: filters.eventId ?? null,
              eventTypeId: filters.eventTypeId ?? null,
              aircraftTypeId: filters.aircraftTypeId ?? null,
              aircraftId: filters.aircraftId ?? null,
              from: filters.from ?? null,
              to: filters.to ?? null
            }
          }
        });
      } catch (err) {
        app.log.warn({ err }, "cleanup activity log failed");
      }
    }

    if (updated > 0) noteBulk(req, sandboxId, ["events", "placements", "tows"]);
    return { ok: true, updated };
  });
};

