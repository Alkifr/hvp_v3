import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import dayjs from "dayjs";

import { apiGet } from "../../lib/api";
import { userVisibleName } from "../../lib/userName";
import { EmployeeActivityToolbar } from "./EmployeePicker";

export type PresenceUserOption = {
  id: string;
  email: string;
  displayName?: string | null;
  lastName?: string | null;
  firstName?: string | null;
  lastLoginAt?: string | null;
  lastSeenAt?: string | null;
};

type PresencePerson = {
  id: string;
  email: string;
  displayName?: string | null;
  lastName?: string | null;
  firstName?: string | null;
  isActive: boolean;
  count: number;
  logins: number;
  pages: number;
  edits: number;
  lastLoginAt: string | null;
  lastSeenAt: string | null;
};

type PresenceResponse = {
  ok: true;
  scope?: "all";
  user?: { id: string; email: string; displayName?: string | null };
  lastLoginAt: string | null;
  lastSeenAt: string | null;
  activeNow?: number;
  days: Array<{ date: string; count: number; logins: number; pages: number; edits: number }>;
  hours: number[][];
  pages: Array<{ page: string; count: number }>;
  people?: PresencePerson[];
  recent: Array<{
    createdAt: string;
    kind: string;
    page: string | null;
    detail: string | null;
    email?: string;
    displayName?: string | null;
    lastName?: string | null;
    firstName?: string | null;
  }>;
};

const PAGE_LABEL: Record<string, string> = {
  gantt: "План (Гантт)",
  hangar: "Ангар",
  itp: "РМ ИТП",
  tows: "РМ Буксировки",
  import: "Импорт/План · Импорт",
  mass: "Импорт/План · Планирование",
  ref: "Справочники",
  profile: "Профиль",
  admin: "Админка",
  sandboxes: "Песочницы",
  analytics: "Аналитика",
  mail: "Рассылка",
  help: "Инструкция"
};

function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "ещё не было";
  const d = dayjs(iso);
  if (!d.isValid()) return "ещё не было";
  const diffMin = dayjs().diff(d, "minute");
  if (diffMin < 2) return "только что";
  if (diffMin < 60) return `${diffMin} мин назад`;
  const diffH = dayjs().diff(d, "hour");
  if (diffH < 24) return `${diffH} ч назад`;
  return d.format("DD.MM.YYYY HH:mm");
}

function kindLabel(kind: string): string {
  if (kind === "LOGIN") return "Вход";
  if (kind === "PAGE") return "Раздел";
  if (kind === "ACTION") return "Действие";
  return kind;
}

export function UserPresencePanel(props: {
  users: PresenceUserOption[];
  selectedUserIds: string[];
  onSelectUsers: (ids: string[]) => void;
}) {
  const selectedIds = props.selectedUserIds;
  const all = selectedIds.length === 0;
  const one = selectedIds.length === 1;
  const visibleIds = useMemo(() => new Set(props.users.map((user) => user.id)), [props.users]);
  const visibleEmails = useMemo(() => new Set(props.users.map((user) => user.email)), [props.users]);
  const q = useQuery({
    queryKey: ["admin", "presence", selectedIds.slice().sort().join(",") || "all"],
    queryFn: () =>
      apiGet<PresenceResponse>(
        selectedIds.length === 0
          ? "/api/admin/presence"
          : `/api/admin/presence?userIds=${encodeURIComponent(selectedIds.join(","))}`
      ),
    enabled: true
  });

  const people = useMemo(
    () => (q.data?.people ?? []).filter((person) => visibleIds.has(person.id)),
    [q.data?.people, visibleIds]
  );
  const recent = useMemo(() => {
    const rows = q.data?.recent ?? [];
    if (!all) return rows;
    return rows.filter((row) => !row.email || visibleEmails.has(row.email));
  }, [all, q.data?.recent, visibleEmails]);
  const personLabel = (row: { email?: string; displayName?: string | null; lastName?: string | null; firstName?: string | null }) =>
    userVisibleName(row);

  return (
    <section className="card adminPanel adminPresencePanel">
      <EmployeeActivityToolbar
        title="Присутствие"
        users={props.users}
        value={selectedIds}
        onChange={props.onSelectUsers}
      />

      {q.isLoading ? <div className="muted">Загружаем присутствие…</div> : null}
      {q.error ? <div className="error">{String((q.error as Error).message || q.error)}</div> : null}

      {q.data ? (
        <>
          <div className="adminPresenceStats">
            {one ? (
              <div>
                <span className="muted">Последний вход</span>
                <strong>{formatWhen(q.data.lastLoginAt)}</strong>
              </div>
            ) : (
              <div>
                <span className="muted">Сейчас в системе</span>
                <strong>{q.data.activeNow ?? 0}</strong>
              </div>
            )}
            <div>
              <span className="muted">{one ? "Был в системе" : "Последняя активность"}</span>
              <strong>{formatWhen(q.data.lastSeenAt)}</strong>
            </div>
            <div>
              <span className="muted">Событий за период</span>
              <strong>{q.data.days.reduce((s, d) => s + d.count, 0)}</strong>
            </div>
          </div>

          {!one ? (
            <div>
              <strong>По людям</strong>
              {people.length === 0 ? (
                <div className="muted">За период активности нет.</div>
              ) : (
                <div className="adminTableWrap">
                  <table className="table adminTable adminPresencePeople">
                    <thead>
                      <tr>
                        <th>Пользователь</th>
                        <th>События</th>
                        <th>Входы</th>
                        <th>Разделы</th>
                        <th>Правки</th>
                        <th>Был в системе</th>
                      </tr>
                    </thead>
                    <tbody>
                      {people.map((person) => (
                        <tr key={person.id}>
                          <td>
                            <button type="button" className="adminPresencePerson" onClick={() => props.onSelectUsers([person.id])}>
                              {userVisibleName(person)}
                            </button>
                            {person.displayName ? <div className="muted adminUserEmail">{person.email}</div> : null}
                          </td>
                          <td>{person.count}</td>
                          <td>{person.logins}</td>
                          <td>{person.pages}</td>
                          <td>{person.edits}</td>
                          <td>{formatWhen(person.lastSeenAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}

          <div className="adminPresenceSplit">
            <div>
              <strong>{one ? "Где бывал" : "Где бывали"}</strong>
              {q.data.pages.length === 0 ? (
                <div className="muted">Пока нет переходов по разделам.</div>
              ) : (
                <ul className="adminPresencePages">
                  {q.data.pages.map((p) => (
                    <li key={p.page}>
                      <span>{PAGE_LABEL[p.page] ?? p.page}</span>
                      <b>{p.count}</b>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <strong>Последние действия</strong>
              {recent.length === 0 ? (
                <div className="muted">Журнал разделов начнёт копиться после входов пользователей.</div>
              ) : (
                <ol className="adminPresenceRecent">
                  {recent.map((r, i) => (
                    <li key={`${r.createdAt}-${i}`}>
                      <span className="muted">{dayjs(r.createdAt).format("DD.MM HH:mm")}</span>
                      {!one && personLabel(r) ? <span>{personLabel(r)}</span> : null}
                      <span>{kindLabel(r.kind)}</span>
                      <span>{r.page ? PAGE_LABEL[r.page] ?? r.page : r.detail || "—"}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}

export { formatWhen as formatPresenceWhen };
