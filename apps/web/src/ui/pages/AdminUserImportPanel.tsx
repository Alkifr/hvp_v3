import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { apiPost } from "../../lib/api";
import { downloadUserImportTemplate, readImportTableCsv } from "../../lib/importTemplates";
import { parseUserImportTable, type UserImportDraft } from "../../lib/userImport";

function decodeCsv(buffer: ArrayBuffer) {
  const utf8 = new TextDecoder("utf-8").decode(buffer);
  const cp1251 = new TextDecoder("windows-1251").decode(buffer);
  const replacementCount = (utf8.match(/\uFFFD/g) ?? []).length;
  const mojibakeCount = (utf8.match(/[ÐÑ][\u0080-\u00BF]/g) ?? []).length;
  return replacementCount > 0 || mojibakeCount > 1 ? cp1251 : utf8;
}

type ImportRow = {
  rowIndex: number;
  email: string;
  displayName?: string | null;
  action: "create" | "skip" | "error";
  roles?: string[];
  password?: string;
  invite?: "sent" | "failed";
  error?: string;
};

type ImportResult = {
  summary?: {
    dryRun?: boolean;
    okRows?: number;
    skipRows?: number;
    errorRows?: number;
    created?: number;
    invited?: number;
    inviteFailed?: number;
  };
  created?: number;
  invited?: number;
  inviteFailed?: number;
  rows?: ImportRow[];
};

export function AdminUserImportPanel() {
  const qc = useQueryClient();
  const [fileName, setFileName] = useState("");
  const [drafts, setDrafts] = useState<UserImportDraft[]>([]);
  const [sendInvite, setSendInvite] = useState(true);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const importM = useMutation({
    mutationFn: async (payload: { dryRun?: boolean; sendInvite?: boolean; rows: UserImportDraft[] }) =>
      apiPost<ImportResult>("/api/admin/users/import", {
        dryRun: payload.dryRun,
        sendInvite: payload.sendInvite,
        rows: payload.rows.map((row) => ({
          rowIndex: row.rowIndex,
          email: row.email,
          displayName: row.displayName || undefined,
          password: row.password || undefined,
          roleCodes: row.roles || undefined
        }))
      }),
    onSuccess: async (res, payload) => {
      setResult(res);
      setLocalError(null);
      if (!payload.dryRun) await qc.invalidateQueries({ queryKey: ["admin", "users"] });
    }
  });

  const run = (dryRun: boolean) => {
    setLocalError(null);
    if (drafts.length === 0) {
      setLocalError("В файле нет строк для импорта.");
      return;
    }
    importM.mutate({ dryRun, sendInvite: dryRun ? false : sendInvite, rows: drafts });
  };

  const problems = (result?.rows ?? []).filter((row) => row.action === "error" || row.invite === "failed");
  const skipped = (result?.rows ?? []).filter((row) => row.action === "skip");
  const revealed = (result?.rows ?? []).filter((row) => row.password);

  return (
    <section className="card adminPanel">
      <div className="adminListToolbar">
        <div className="adminListTitle">
          <strong>Импорт пользователей</strong>
        </div>
        <button type="button" className="btn" onClick={() => downloadUserImportTemplate()}>
          Скачать шаблон
        </button>
      </div>
      <p className="muted adminHint">
        Одна строка — одна учётная запись. Колонки: email, имя, временный пароль и роли. Пустой пароль сервис
        сгенерирует сам. Уже существующие адреса пропускаются. Отметьте отправку, чтобы письмо с логином и паролем
        ушло сразу после создания. Нужен настроенный SMTP.
      </p>

      <div className="operatorImportRow">
        <label className="refLabel">
          <span>Файл Excel / CSV</span>
          <input
            className="refInput"
            type="file"
            accept=".xlsx,.xls,.csv,text/csv"
            onChange={async (e) => {
              const file = e.target.files?.[0] ?? null;
              setResult(null);
              setLocalError(null);
              setDrafts([]);
              setFileName(file?.name ?? "");
              if (!file) return;
              try {
                const buffer = await file.arrayBuffer();
                const excel = /\.xlsx?$/i.test(file.name);
                const text = excel ? readImportTableCsv(buffer) : decodeCsv(buffer);
                setDrafts(parseUserImportTable(text));
              } catch (err: unknown) {
                setLocalError(String((err as { message?: string })?.message ?? err));
              }
            }}
          />
        </label>
        <label className="adminCheckRow">
          <input type="checkbox" checked={sendInvite} onChange={(e) => setSendInvite(e.target.checked)} />
          <span>Отправить письма-приглашения</span>
        </label>
        <div className="operatorImportActions">
          <button type="button" className="btn" disabled={importM.isPending || drafts.length === 0} onClick={() => run(true)}>
            Предпросмотр
          </button>
          <button
            type="button"
            className="btn btnPrimary"
            disabled={importM.isPending || !(result?.summary?.okRows && result.summary.okRows > 0 && result.summary.dryRun)}
            onClick={() => run(false)}
          >
            {importM.isPending ? "Загрузка…" : "Импортировать"}
          </button>
        </div>
      </div>

      {fileName ? (
        <div className="muted">
          Файл: {fileName}
          {drafts.length > 0 ? `, строк: ${drafts.length}` : ""}
        </div>
      ) : null}
      {localError || importM.error ? (
        <div className="error">{localError || String((importM.error as { message?: string })?.message ?? importM.error)}</div>
      ) : null}

      {result?.summary ? (
        <div className="refImportResult">
          <span className="gpChip gpChipInfo">{result.summary.dryRun ? "предпросмотр" : "импорт"}</span>
          <span className="gpChip gpChipInfo">к созданию: {result.summary.okRows ?? 0}</span>
          <span className="gpChip">пропуск: {result.summary.skipRows ?? 0}</span>
          <span className="gpChip gpChipError">ошибок: {result.summary.errorRows ?? 0}</span>
          {result.created != null && !result.summary.dryRun ? <span className="gpChip">создано: {result.created}</span> : null}
          {result.invited != null && !result.summary.dryRun ? <span className="gpChip">писем: {result.invited}</span> : null}
          {result.inviteFailed ? <span className="gpChip gpChipError">писем не ушло: {result.inviteFailed}</span> : null}
        </div>
      ) : null}

      {skipped.length > 0 ? (
        <div className="muted adminHint">
          Уже есть: {skipped
            .slice(0, 8)
            .map((row) => row.email || `строка ${row.rowIndex}`)
            .join(", ")}
          {skipped.length > 8 ? ` и ещё ${skipped.length - 8}` : ""}
        </div>
      ) : null}

      {problems.length > 0 ? (
        <div className="error" style={{ marginTop: 8 }}>
          {problems
            .slice(0, 12)
            .map((row) => {
              const inviteNote = row.invite === "failed" ? `письмо не отправлено${row.error ? `: ${row.error}` : ""}` : row.error;
              return `Строка ${row.rowIndex}${row.email ? ` (${row.email})` : ""}: ${inviteNote ?? row.action}`;
            })
            .join(" ")}
          {problems.length > 12 ? ` …ещё ${problems.length - 12}` : ""}
        </div>
      ) : null}

      {revealed.length > 0 ? (
        <div className="adminImportPasswords">
          <div className="adminHint">
            Временные пароли показаны один раз: письмо не запрашивали или оно не ушло. Сохраните их сейчас.
          </div>
          <div className="adminTableWrap">
            <table className="table adminTable">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Временный пароль</th>
                </tr>
              </thead>
              <tbody>
                {revealed.map((row) => (
                  <tr key={`${row.rowIndex}-${row.email}`}>
                    <td>{row.email}</td>
                    <td>{row.password}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  );
}
