import { randomBytes } from "node:crypto";

import { z } from "zod";

/** Сколько учётных записей принимаем за один импорт. Argon2 на каждую строку. */
export const USER_IMPORT_MAX_ROWS = 200;

const EMAIL = z.string().trim().toLowerCase().email().max(320);

const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

export function generateTempPassword(size = 12, random: (n: number) => Uint8Array = (n) => randomBytes(n)): string {
  const count = Math.max(8, size);
  const raw = random(count);
  let out = "";
  for (let i = 0; i < count; i++) {
    out += PASSWORD_ALPHABET[raw[i]! % PASSWORD_ALPHABET.length];
  }
  return out;
}

/** Публичный адрес стенда, если в окружении не задан HVP_PUBLIC_URL. */
export const DEFAULT_PUBLIC_SERVICE_URL = "https://hvp.atechnics.ru";

export function publicServiceUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const base = env.HVP_PUBLIC_URL?.trim().replace(/\/$/, "");
  return base || null;
}

export function inviteServiceUrl(env: NodeJS.ProcessEnv = process.env): string {
  return publicServiceUrl(env) ?? DEFAULT_PUBLIC_SERVICE_URL;
}

export function inviteHelpUrl(serviceUrl: string): string {
  return `${serviceUrl.replace(/\/$/, "")}/#help`;
}

export function smtpNotReadyMessage(): string {
  return "SMTP не настроен. Укажите host и адрес отправителя в разделе «Коммуникации → SMTP».";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const INVITE_HELP_TEXT =
  "После входа откройте внутреннюю инструкцию: в ней поиск по разделам, пошаговые сценарии и ответы на частые вопросы. Тот же раздел доступен внизу левого меню, пункт «Инструкция».";

function inviteButtonHtml(href: string, label: string, background: string): string {
  return `<a href="${escapeHtml(href)}" style="display:inline-block;padding:8px 14px;border-radius:8px;background:${background};color:#ffffff;font-size:13px;font-weight:600;text-decoration:none">${escapeHtml(label)}</a>`;
}

export function buildUserInviteLetter(input: {
  email: string;
  displayName?: string | null;
  password: string;
  serviceUrl?: string | null;
}): { subject: string; text: string; html: string } {
  const email = input.email.trim();
  const name = input.displayName?.trim() || email;
  const url = input.serviceUrl?.trim().replace(/\/$/, "") || "";
  const helpUrl = url ? inviteHelpUrl(url) : "";
  const subject = "Доступ в HVP: учётная запись создана";
  const intro =
    "Для вас создана учётная запись в HVP — системе планирования технического обслуживания и расстановки воздушных судов.";
  const passwordHint =
    "При первом входе система попросит задать постоянный пароль. До смены пароля остальные разделы недоступны.";
  const unexpected = "Если вы не ожидали это письмо, сообщите администратору.";

  const text = [
    `Здравствуйте, ${name}!`,
    "",
    intro,
    "",
    url ? `Адрес сервиса: ${url}` : "Откройте сервис планирования по адресу, который выдал администратор.",
    url ? `Открыть HVP: ${url}` : "",
    "",
    `Логин: ${email}`,
    `Временный пароль: ${input.password}`,
    "",
    passwordHint,
    "",
    "Интерактивная инструкция",
    INVITE_HELP_TEXT,
    helpUrl ? `Открыть инструкцию: ${helpUrl}` : "",
    "",
    unexpected
  ]
    .filter((line, index, lines) => line !== "" || lines[index - 1] !== "")
    .join("\n");

  const urlHtml = url
    ? [
        `<div style="margin:0 0 12px;padding:12px 14px;border:1px solid #dbe3ee;border-radius:10px;background:#f8fafc">`,
        `<div style="color:#64748b;font-size:12px">Адрес сервиса</div>`,
        `<div style="margin:4px 0 10px"><a href="${escapeHtml(url)}" style="color:#1d4ed8;font-weight:600;text-decoration:none">${escapeHtml(url)}</a></div>`,
        inviteButtonHtml(url, "Открыть HVP", "#2563eb"),
        `</div>`
      ].join("")
    : `<p>Откройте сервис планирования по адресу, который выдал администратор.</p>`;

  const helpHtml = [
    `<div style="margin:0 0 12px;padding:12px 14px;border:1px solid #dbe3ee;border-radius:10px;background:#f8fafc">`,
    `<div style="color:#64748b;font-size:12px">Интерактивная инструкция</div>`,
    `<p style="margin:6px 0 8px">${INVITE_HELP_TEXT}</p>`,
    helpUrl
      ? `<div style="margin:4px 0 10px"><a href="${escapeHtml(helpUrl)}" style="color:#1d4ed8;font-weight:600;text-decoration:none">${escapeHtml(helpUrl)}</a></div>${inviteButtonHtml(helpUrl, "Открыть инструкцию", "#0f172a")}`
      : "",
    `</div>`
  ].join("");

  const html = [
    `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.5;color:#0f172a">`,
    `<div style="margin:0 0 14px;color:#1d4ed8;font-size:18px;font-weight:700;letter-spacing:0.04em">HVP</div>`,
    `<p style="margin:0 0 12px">Здравствуйте, ${escapeHtml(name)}!</p>`,
    `<p style="margin:0 0 12px">${intro}</p>`,
    urlHtml,
    `<div style="margin:0 0 12px;padding:12px 14px;border:1px solid #dbe3ee;border-radius:10px;background:#f8fafc">`,
    `<div style="margin:0 0 8px"><span style="display:block;color:#64748b;font-size:12px">Логин</span><strong>${escapeHtml(email)}</strong></div>`,
    `<div><span style="display:block;color:#64748b;font-size:12px">Временный пароль</span><strong>${escapeHtml(input.password)}</strong></div>`,
    `</div>`,
    `<p style="margin:0 0 12px">${passwordHint}</p>`,
    helpHtml,
    `<p style="margin:0;color:#475569;font-size:13px">${unexpected}</p>`,
    `</div>`
  ].join("");

  return { subject, text, html };
}

export type UserImportRole = { id: string; code: string; name: string };

export type UserImportRequestRow = {
  rowIndex?: number;
  email?: string | null;
  displayName?: string | null;
  password?: string | null;
  roleCodes?: string | string[] | null;
};

export type PlannedUserImportRow = {
  rowIndex: number;
  email: string;
  displayName: string | null;
  /** null — пароль сгенерирует сервис в момент создания. */
  password: string | null;
  roleIds: string[];
  roleCodes: string[];
  action: "create" | "skip" | "error";
  error?: string;
};

function normKey(value: string): string {
  return value.trim().toLocaleLowerCase("ru-RU");
}

export function splitRoleTokens(raw: string | string[] | null | undefined): string[] {
  const text = Array.isArray(raw) ? raw.join(",") : String(raw ?? "");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[,;|/]+/)) {
    const token = part.trim();
    if (!token) continue;
    const key = normKey(token);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(token);
  }
  return out;
}

function resolveRoles(
  tokens: string[],
  roles: UserImportRole[]
): { ids: string[]; codes: string[]; unknown: string[] } {
  const byCode = new Map<string, UserImportRole>();
  const byName = new Map<string, UserImportRole>();
  for (const role of roles) {
    byCode.set(normKey(role.code), role);
    const nameKey = normKey(role.name);
    if (!byName.has(nameKey)) byName.set(nameKey, role);
  }
  const ids: string[] = [];
  const codes: string[] = [];
  const unknown: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const role = byCode.get(normKey(token)) ?? byName.get(normKey(token));
    if (!role) {
      unknown.push(token);
      continue;
    }
    if (seen.has(role.id)) continue;
    seen.add(role.id);
    ids.push(role.id);
    codes.push(role.code);
  }
  return { ids, codes, unknown };
}

export function planUserImportRows(
  rows: UserImportRequestRow[],
  ctx: { existingEmails: Iterable<string>; roles: UserImportRole[] }
): PlannedUserImportRow[] {
  const existing = new Set<string>();
  for (const email of ctx.existingEmails) existing.add(normKey(email));
  const seen = new Set<string>();
  const planned: PlannedUserImportRow[] = [];

  rows.forEach((row, index) => {
    const rowIndex = row.rowIndex && row.rowIndex > 0 ? row.rowIndex : index + 2;
    const emailRaw = String(row.email ?? "").trim();
    const displayRaw = String(row.displayName ?? "").trim();
    const passwordRaw = String(row.password ?? "");
    const password = passwordRaw.trim();
    const tokens = splitRoleTokens(row.roleCodes);
    const base = {
      rowIndex,
      email: emailRaw.toLowerCase(),
      displayName: displayRaw || null,
      password: null as string | null,
      roleIds: [] as string[],
      roleCodes: [] as string[]
    };

    const fail = (error: string): PlannedUserImportRow => ({ ...base, action: "error", error });

    if (!emailRaw) {
      planned.push(fail("Не указан email"));
      return;
    }
    const emailParsed = EMAIL.safeParse(emailRaw);
    if (!emailParsed.success) {
      planned.push(fail("Некорректный email"));
      return;
    }
    const email = emailParsed.data;
    base.email = email;
    if (displayRaw.length > 200) {
      planned.push(fail("Имя длиннее 200 символов"));
      return;
    }
    if (password && (password.length < 8 || password.length > 200)) {
      planned.push(fail("Пароль должен быть от 8 до 200 символов, либо оставьте ячейку пустой"));
      return;
    }
    if (seen.has(email)) {
      planned.push({ ...base, action: "error", error: `Дубль в файле: ${email}` });
      return;
    }
    seen.add(email);

    const resolved = resolveRoles(tokens, ctx.roles);
    if (resolved.unknown.length > 0) {
      planned.push({ ...base, action: "error", error: `Неизвестная роль: ${resolved.unknown.join(", ")}` });
      return;
    }
    base.roleIds = resolved.ids;
    base.roleCodes = resolved.codes;

    if (existing.has(email)) {
      planned.push({ ...base, action: "skip", error: "Учётная запись уже есть" });
      return;
    }

    planned.push({
      ...base,
      password: password || null,
      action: "create"
    });
  });

  return planned;
}

export function summarizeUserImport(rows: PlannedUserImportRow[], dryRun: boolean) {
  return {
    dryRun,
    totalRows: rows.length,
    okRows: rows.filter((row) => row.action === "create").length,
    skipRows: rows.filter((row) => row.action === "skip").length,
    errorRows: rows.filter((row) => row.action === "error").length
  };
}
