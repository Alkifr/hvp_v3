import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { apiGet } from "../../lib/api";
import { userVisibleName } from "../../lib/userName";
import { adminActivityCharts } from "../auth/authApi";
import { EmployeeActivityCharts } from "./EmployeeActivityCharts";
import { EmployeeActivityToolbar, type EmployeePickerUser } from "./EmployeePicker";

type PresenceChartsResponse = {
  ok: true;
  days: Array<{ date: string; count: number; logins: number; pages: number; edits: number }>;
  hours: number[][];
  people?: Array<{
    id: string;
    email: string;
    displayName?: string | null;
    lastName?: string | null;
    firstName?: string | null;
    logins: number;
    pages: number;
    edits: number;
  }>;
};

export function EmployeeChartsPanel(props: {
  users: EmployeePickerUser[];
  selectedUserIds: string[];
  onSelectUsers: (ids: string[]) => void;
}) {
  const selectedIds = props.selectedUserIds;
  const selectedActors = useMemo(() => {
    if (selectedIds.length === 0) return [];
    const byId = new Map(props.users.map((user) => [user.id, user.email]));
    return selectedIds.map((id) => byId.get(id)).filter((email): email is string => Boolean(email));
  }, [props.users, selectedIds]);

  const journalQ = useQuery({
    queryKey: ["admin", "activity", "charts", selectedActors.join(",")],
    queryFn: () =>
      adminActivityCharts(
        selectedActors.length === 1 ? { actor: selectedActors[0] } : selectedActors.length > 1 ? { actors: selectedActors } : {}
      ),
    staleTime: 15_000
  });

  const presenceQ = useQuery({
    queryKey: ["admin", "presence", selectedIds.slice().sort().join(",") || "all"],
    queryFn: () =>
      apiGet<PresenceChartsResponse>(
        selectedIds.length === 0
          ? "/api/admin/presence"
          : `/api/admin/presence?userIds=${encodeURIComponent(selectedIds.join(","))}`
      ),
    staleTime: 15_000
  });

  const hourTotals = useMemo(() => {
    const hours = presenceQ.data?.hours ?? [];
    return Array.from({ length: 24 }, (_, hour) => hours.reduce((sum, row) => sum + (row[hour] ?? 0), 0));
  }, [presenceQ.data?.hours]);

  const presencePeople = useMemo(() => {
    const rows = presenceQ.data?.people ?? [];
    const visible = selectedIds.length === 0 ? rows : rows.filter((person) => selectedIds.includes(person.id));
    return visible.map((person) => ({
      id: person.id,
      label: userVisibleName(person),
      values: { logins: person.logins, pages: person.pages, edits: person.edits }
    }));
  }, [presenceQ.data?.people, selectedIds]);

  const hint =
    selectedIds.length === 0
      ? "17 недель · все сотрудники · журнал, присутствие, тепловая карта и часы"
      : selectedIds.length === 1
        ? "17 недель · графики одного сотрудника"
        : `17 недель · сравнение ${selectedIds.length} сотрудников`;

  return (
    <section className="card adminPanel adminChartsPanel">
      <EmployeeActivityToolbar
        title="Графики"
        hint={hint}
        users={props.users}
        value={selectedIds}
        onChange={props.onSelectUsers}
      />

      {journalQ.isLoading || presenceQ.isLoading ? <div className="muted">Загружаем графики…</div> : null}
      {journalQ.error ? <div className="error">Не удалось загрузить графики журнала.</div> : null}
      {presenceQ.error ? <div className="error">{String((presenceQ.error as Error).message || presenceQ.error)}</div> : null}

      {journalQ.data ? (
        <EmployeeActivityCharts
          sectionTitle="Журнал"
          days={(journalQ.data.days ?? []).map((day) => ({
            date: day.date,
            count: day.count,
            series: { CREATE: day.CREATE, UPDATE: day.UPDATE, RESERVE: day.RESERVE, people: day.people }
          }))}
          daySeries={[
            { key: "count", label: "Все правки", color: "#2563eb" },
            { key: "UPDATE", label: "Изменения", color: "#0f766e" },
            { key: "CREATE", label: "Создания", color: "#f97316" }
          ]}
          mix={[
            { label: "Создано", value: journalQ.data.byAction.CREATE, color: "#2563eb" },
            { label: "Изменено", value: journalQ.data.byAction.UPDATE, color: "#0f766e" },
            { label: "Резервы", value: journalQ.data.byAction.RESERVE + journalQ.data.byAction.UNRESERVE, color: "#f97316" },
            {
              label: "Песочницы",
              value:
                journalQ.data.byAction.SANDBOX_CREATE + journalQ.data.byAction.SANDBOX_DELETE + journalQ.data.byAction.CLEANUP,
              color: "#7c3aed"
            }
          ]}
          people={(journalQ.data.people ?? []).map((person) => ({
            id: person.email,
            label: userVisibleName(person),
            values: {
              CREATE: person.CREATE,
              UPDATE: person.UPDATE,
              RESERVE: person.RESERVE + person.UNRESERVE
            }
          }))}
          peopleMetrics={[
            { key: "CREATE", label: "Создано", color: "#2563eb" },
            { key: "UPDATE", label: "Изменено", color: "#0f766e" },
            { key: "RESERVE", label: "Резервы", color: "#f97316" }
          ]}
          heatmapDays={journalQ.data.days}
          compareHint={selectedIds.length > 1 ? "Сравнение выбранных сотрудников" : "Кто правил план"}
        />
      ) : null}

      {presenceQ.data ? (
        <EmployeeActivityCharts
          sectionTitle="Присутствие"
          days={presenceQ.data.days.map((day) => ({
            date: day.date,
            count: day.count,
            series: { logins: day.logins, pages: day.pages, edits: day.edits }
          }))}
          daySeries={[
            { key: "count", label: "Все события", color: "#2563eb" },
            { key: "pages", label: "Разделы", color: "#0f766e" },
            { key: "edits", label: "Правки", color: "#f97316" }
          ]}
          mix={[
            { label: "Входы", value: presenceQ.data.days.reduce((sum, day) => sum + day.logins, 0), color: "#2563eb" },
            { label: "Разделы", value: presenceQ.data.days.reduce((sum, day) => sum + day.pages, 0), color: "#0f766e" },
            { label: "Правки", value: presenceQ.data.days.reduce((sum, day) => sum + day.edits, 0), color: "#f97316" }
          ]}
          people={presencePeople}
          peopleMetrics={[
            { key: "logins", label: "Входы", color: "#2563eb" },
            { key: "pages", label: "Разделы", color: "#0f766e" },
            { key: "edits", label: "Правки", color: "#f97316" }
          ]}
          hourTotals={hourTotals}
          hourGrid={presenceQ.data.hours}
          heatmapDays={presenceQ.data.days}
          compareHint={selectedIds.length > 1 ? "Сравнение выбранных сотрудников" : "Кто был активнее"}
        />
      ) : null}
    </section>
  );
}
