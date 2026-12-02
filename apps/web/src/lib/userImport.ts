export type UserImportDraft = {
  /** Номер строки в исходной таблице, с 1. Шапка — первая непустая строка. */
  rowIndex: number;
  email: string;
  displayName: string;
  password: string;
  roles: string;
};

function headerIndex(headers: string[], aliases: string[]) {
  const norm = (value: string) => value.replace(/^\uFEFF/, "").trim().toLowerCase().replace(/[\s_-]+/g, "");
  const keys = headers.map(norm);
  return keys.findIndex((header) => aliases.includes(header));
}

function parseCsv(text: string): Array<{ line: number; cells: string[] }> {
  const lines = text.replace(/^\uFEFF/, "").replace(/\r/g, "").split("\n");
  const filled = lines
    .map((line, index) => ({ line: index + 1, raw: line }))
    .filter((row) => row.raw.trim());
  if (filled.length < 2) throw new Error("Файл должен содержать шапку и хотя бы одну строку данных.");
  const headerLine = filled[0]?.raw ?? "";
  const delimiter = [";", "\t", ","].sort((a, b) => headerLine.split(b).length - headerLine.split(a).length)[0] ?? ";";
  return filled.map((row) => {
    const cells: string[] = [];
    let cell = "";
    let inQuotes = false;
    for (let i = 0; i < row.raw.length; i++) {
      const ch = row.raw[i];
      const next = row.raw[i + 1];
      if (ch === '"' && inQuotes && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === delimiter && !inQuotes) {
        cells.push(cell.trim().replace(/^"+|"+$/g, ""));
        cell = "";
      } else {
        cell += ch;
      }
    }
    cells.push(cell.trim().replace(/^"+|"+$/g, ""));
    return { line: row.line, cells };
  });
}

export function parseUserImportTable(text: string): UserImportDraft[] {
  const rows = parseCsv(text);
  const headers = rows[0]?.cells ?? [];
  const emailIdx = headerIndex(headers, ["email", "e-mail", "mail", "почта", "логин"]);
  const nameIdx = headerIndex(headers, ["displayname", "name", "имя", "фио"]);
  const passwordIdx = headerIndex(headers, ["password", "пароль", "временныйпароль"]);
  const rolesIdx = headerIndex(headers, ["roles", "role", "rolecodes", "роли", "роль"]);
  if (emailIdx < 0) throw new Error("В файле нужна колонка email (алиасы: почта, логин).");

  const drafts: UserImportDraft[] = [];
  for (const row of rows.slice(1)) {
    const email = String(row.cells[emailIdx] ?? "").trim();
    const displayName = nameIdx >= 0 ? String(row.cells[nameIdx] ?? "").trim() : "";
    const password = passwordIdx >= 0 ? String(row.cells[passwordIdx] ?? "").trim() : "";
    const roles = rolesIdx >= 0 ? String(row.cells[rolesIdx] ?? "").trim() : "";
    if (!email && !displayName && !password && !roles) continue;
    drafts.push({ rowIndex: row.line, email, displayName, password, roles });
  }
  return drafts;
}
