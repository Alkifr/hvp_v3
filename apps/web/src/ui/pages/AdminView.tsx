import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import dayjs from "dayjs";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as XLSX from "xlsx";

import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from "../../lib/api";
import { applyCleanupChunks } from "../../lib/cleanupBatch";
import { isValidDateInput } from "../../lib/dateInput";
import { endOfMskDayIso, startOfMskDayIso } from "../../lib/localDate";
import { ganttIndexWindow } from "../../lib/ganttVirtualize";
import { statusCatalogLabel } from "../../lib/eventStatusCatalog";
import {
  adminTabFromHash,
  buildAdminHash,
  parseHashPage,
  type AdminHashTab
} from "../../lib/eventDeepLink";
import { permissionCodesFromIds, permissionIdsFromCodes, summarizeRolePermissions, previewNavLabels, nextCloneRoleCode, applyPermissionOverrides, diffPermissionOverrides, systemRoleGuide } from "../../lib/permissionCatalog";
import { ActivityFeed } from "../components/ActivityFeed";
import { EmployeeChartsPanel } from "../components/EmployeeChartsPanel";
import { namesFromUser, userInitialsFromNames, userVisibleName } from "../../lib/userName";
import { MultiSelectDropdown } from "../components/MultiSelectDropdown";
import { DjangoPermissionPicker } from "../components/DjangoPermissionPicker";
import type { SandboxSummary } from "../components/SandboxSwitcher";
import { SwitchToggle } from "../components/SwitchToggle";
import { formatPresenceWhen, UserPresencePanel } from "../components/UserPresencePanel";
import { AdminAnnouncementsPanel } from "./AdminAnnouncementsPanel";
import { AdminAircraftImportPanel, AdminAircraftTypeImportPanel } from "./AdminFleetImportPanels";
import { AdminLayoutImportPanel } from "./AdminLayoutImportPanel";
import { AdminPriorityImportPanel } from "./AdminPriorityImportPanel";
import { AdminOperatorImportPanel } from "./AdminOperatorImportPanel";
import { AdminWorkshopImportPanel } from "./AdminWorkshopImportPanel";
import { AdminOverview } from "./AdminOverview";
import { AdminReportsPanel } from "./AdminReportsPanel";
import { AdminServerPanel } from "./AdminServerPanel";
import { AdminSandboxesPanel } from "./AdminSandboxesPanel";
import { AdminUserImportPanel } from "./AdminUserImportPanel";

type Role = {
  id: string;
  code: string;
  name: string;
  isSystem: boolean;
  permissions: { permission: Permission }[];
  _count?: { users: number };
};
type Permission = { id: string; code: string; name: string; appLabel?: string | null; model?: string | null; action?: string | null };
type PermissionOverride = { effect: "GRANT" | "DENY"; permission: Permission };
type User = {
  id: string;
  email: string;
  displayName?: string | null;
  lastName?: string | null;
  firstName?: string | null;
  isActive: boolean;
  mustChangePassword: boolean;
  dbAccessEnabled?: boolean;
  pgRoleName?: string | null;
  lastLoginAt?: string | null;
  lastSeenAt?: string | null;
  roles: { role: { id: string; code: string; name: string } }[];
  permissionOverrides?: PermissionOverride[];
};
type EventTypeRef = { id: string; code: string; name: string };
type AircraftTypeRef = { id: string; icaoType?: string | null; name: string };
type AircraftRef = { id: string; tailNumber: string; type?: AircraftTypeRef | null };
type CleanupEventItem = {
  id: string;
  title: string;
  status: string;
  startAt: string;
  endAt: string;
  aircraft?: { tailNumber: string; type?: AircraftTypeRef | null } | null;
  virtualAircraft?: { operatorId?: string; aircraftTypeId?: string; label?: string } | null;
  eventType?: { name: string; code?: string | null } | null;
};
type CleanupPreview = { ok: true; total: number; items: CleanupEventItem[]; truncated?: boolean };

function cleanupAircraftLabel(item: CleanupEventItem): string {
  return item.aircraft?.tailNumber ?? item.virtualAircraft?.label ?? (item.virtualAircraft ? "VIRT" : "—");
}

function formatCleanupWhen(iso: string): string {
  return dayjs(iso).format("DD.MM.YYYY HH:mm");
}

function exportCleanupEvents(items: CleanupEventItem[]) {
  const rows = items.map((item) => ({
    Событие: item.title,
    ID: item.id,
    Борт: cleanupAircraftLabel(item),
    "Тип события": item.eventType?.name ?? "—",
    Начало: formatCleanupWhen(item.startAt),
    Окончание: formatCleanupWhen(item.endAt),
    Статус: statusCatalogLabel(item.status)
  }));
  const sheet = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ Событие: "" }]);
  sheet["!cols"] = [
    { wch: 36 },
    { wch: 38 },
    { wch: 16 },
    { wch: 24 },
    { wch: 20 },
    { wch: 20 },
    { wch: 22 }
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, "К удалению");
  XLSX.writeFile(wb, "события-к-удалению.xlsx");
}

function CleanupSelectAll(props: { checked: boolean; indeterminate: boolean; onChange: (checked: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = props.indeterminate;
  }, [props.indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={props.checked}
      onChange={(e) => props.onChange(e.target.checked)}
      aria-label="Отметить все события к удалению"
    />
  );
}
type CleanupApplyResult = { ok: true; updated: number };

const CLEANUP_ROW_PX = 64;
const CLEANUP_OVERSCAN = 6;

const CleanupEventList = memo(function CleanupEventList(props: {
  items: CleanupEventItem[];
  keepIds: Set<string>;
  allMarked: boolean;
  someMarked: boolean;
  onToggleAll: (checked: boolean) => void;
  onToggle: (id: string, checked: boolean) => void;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef(420);
  const count = props.items.length;
  const [range, setRange] = useState(() => ganttIndexWindow(0, 420, CLEANUP_ROW_PX, count, CLEANUP_OVERSCAN));

  useEffect(() => {
    const el = scrollerRef.current;
    if (el) el.scrollTop = 0;
    setRange(ganttIndexWindow(0, viewportRef.current, CLEANUP_ROW_PX, count, CLEANUP_OVERSCAN));
  }, [props.items, count]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const measure = () => {
      const next = el.clientHeight || 420;
      viewportRef.current = next;
      const top = el.scrollTop;
      setRange((prev) => {
        const windowed = ganttIndexWindow(top, next, CLEANUP_ROW_PX, count, CLEANUP_OVERSCAN);
        return prev.startIdx === windowed.startIdx && prev.endIdx === windowed.endIdx ? prev : windowed;
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(measure);
    obs.observe(el);
    return () => obs.disconnect();
  }, [count]);

  const slice = props.items.slice(range.startIdx, range.endIdx);

  return (
    <div
      className="adminCleanupScroll"
      ref={scrollerRef}
      onScroll={(e) => {
        const top = e.currentTarget.scrollTop;
        const next = ganttIndexWindow(top, viewportRef.current, CLEANUP_ROW_PX, count, CLEANUP_OVERSCAN);
        setRange((prev) => (prev.startIdx === next.startIdx && prev.endIdx === next.endIdx ? prev : next));
      }}
    >
      <div className="adminCleanupInner">
        <div className="adminCleanupGrid adminCleanupHead">
          <div className="adminCleanupCheck">
            <CleanupSelectAll checked={props.allMarked} indeterminate={props.someMarked} onChange={props.onToggleAll} />
          </div>
          <div>Событие</div>
          <div>Борт</div>
          <div>Тип</div>
          <div>Период</div>
          <div>Статус</div>
        </div>
        {count === 0 ? (
          <div className="muted adminCleanupEmpty">Ничего не найдено</div>
        ) : (
          <div className="adminCleanupBody" style={{ height: count * CLEANUP_ROW_PX }}>
            {slice.map((item, i) => {
              const index = range.startIdx + i;
              const checked = !props.keepIds.has(item.id);
              return (
                <div
                  key={item.id}
                  className="adminCleanupGrid adminCleanupRow"
                  style={{ top: index * CLEANUP_ROW_PX, height: CLEANUP_ROW_PX }}
                >
                  <div className="adminCleanupCheck">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => props.onToggle(item.id, e.target.checked)}
                      aria-label={`Удалить «${item.title}»`}
                    />
                  </div>
                  <div className="adminCleanupEvent">
                    <strong className="adminCleanupTitle" title={item.title}>
                      {item.title}
                    </strong>
                    <div className="muted adminMono">{item.id}</div>
                  </div>
                  <div>{cleanupAircraftLabel(item)}</div>
                  <div className="adminCleanupTitle" title={item.eventType?.name ?? ""}>
                    {item.eventType?.name ?? "—"}
                  </div>
                  <div>
                    {formatCleanupWhen(item.startAt)}
                    <div className="muted">до {formatCleanupWhen(item.endAt)}</div>
                  </div>
                  <div>{statusCatalogLabel(item.status)}</div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
});

type MailDigestSettings = {
  id: string;
  smtpHost: string | null;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string | null;
  hasPassword: boolean;
  mailFrom: string | null;
  updatedAt: string;
};

type AdminTab = AdminHashTab;
type AdminGroup = "overview" | "people" | "access" | "comms" | "imports" | "risk";
type AdminUserFilter = "all" | "active" | "inactive" | "password";

const TAB_META: Record<AdminTab, { label: string; group: AdminGroup; danger?: boolean }> = {
  overview: { label: "Обзор", group: "overview" },
  server: { label: "Сервер", group: "overview" },
  users: { label: "Список пользователей", group: "people" },
  activity: { label: "Журнал", group: "people" },
  presence: { label: "Присутствие", group: "people" },
  charts: { label: "Графики", group: "people" },
  roles: { label: "Группы", group: "access" },
  announce: { label: "Объявления", group: "comms" },
  mail: { label: "SMTP", group: "comms" },
  imports: { label: "Операторы", group: "imports" },
  "import-types": { label: "Типы ВС", group: "imports" },
  "import-aircraft": { label: "Борта", group: "imports" },
  "import-workshops": { label: "Борт и цех", group: "imports" },
  "import-layouts": { label: "Схемы", group: "imports" },
  "import-priorities": { label: "Приоритеты", group: "imports" },
  cleanup: { label: "Очистка", group: "risk", danger: true },
  sandboxes: { label: "Песочницы", group: "risk" },
  reports: { label: "Отчёты", group: "risk" }
};

const ADMIN_GROUPS: Array<{ id: AdminGroup; label: string; danger?: boolean }> = [
  { id: "overview", label: "Обзор" },
  { id: "people", label: "Пользователи" },
  { id: "access", label: "Роли" },
  { id: "comms", label: "Коммуникации" },
  { id: "imports", label: "Импорт" },
  { id: "risk", label: "Данные и риск", danger: true }
];

function writeAdminLocation(tab: AdminTab, invite: boolean) {
  const next = `#${buildAdminHash(tab, { invite: invite && tab === "users" })}`;
  const current = `#${(location.hash || "").replace(/^#/, "")}`;
  if (current === next) return;
  try {
    history.replaceState(null, "", `${location.pathname}${location.search}${next}`);
  } catch {
    location.hash = next.slice(1);
  }
}

function codesFromRoleIds(roleIds: Iterable<string>, catalog: Role[]): string[] {
  const ids = new Set(roleIds);
  return [
    ...new Set(
      catalog.filter((r) => ids.has(r.id)).flatMap((r) => r.permissions.map((p) => p.permission.code))
    )
  ];
}

type AdminUser = {
  email: string;
  displayName?: string | null;
  roles?: string[];
  writeBlocked?: boolean;
};

function userInitials(u: User): string {
  return userInitialsFromNames(u);
}

function IconSave(props: { size?: number }) {
  const s = props.size ?? 16;
  return (
    <svg width={s} height={s} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 4h10l2 2v10H4z" />
      <path d="M7 4v4h7" />
      <path d="M7 16v-5h6v5" />
    </svg>
  );
}

function IconCopy() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="10" height="12" rx="2" />
      <path d="M7 17h8a2 2 0 0 0 2-2V7" />
    </svg>
  );
}

function IconKey(props: { size?: number }) {
  const s = props.size ?? 16;
  return (
    <svg width={s} height={s} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="7.5" cy="8" r="3.25" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.5 9.5 16 15m-2.5-2.5L15 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function IconEdit() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="m4 14.5-.5 2 2-.5L15 6.5 13.5 5 4 14.5Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="m12.5 6 1.5 1.5" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

function IconTrash() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M4.5 6h11M8 3.5h4M6.5 6l.5 10h6l.5-10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconHeat() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="3" y="8" width="3" height="8" rx="0.6" stroke="currentColor" strokeWidth="1.4" />
      <rect x="8.5" y="4" width="3" height="12" rx="0.6" stroke="currentColor" strokeWidth="1.4" />
      <rect x="14" y="10" width="3" height="6" rx="0.6" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

function IconSearch() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="8.75" cy="8.75" r="5.25" stroke="currentColor" strokeWidth="1.5" />
      <path d="m12.5 12.5 4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function IconPlus() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 4v12" />
      <path d="M4 10h12" />
    </svg>
  );
}

function IconClose() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M5 5l10 10M15 5L5 15" />
    </svg>
  );
}

export function AdminView(props: { permissions: string[]; me?: AdminUser }) {
  const qc = useQueryClient();
  const canUsers = props.permissions.includes("admin:users");
  const canRoles = props.permissions.includes("admin:roles");
  const canCleanup = props.permissions.includes("admin:cleanup");
  const canMail = props.permissions.includes("admin:mail");
  const canServer = (props.me?.roles ?? []).some((code) => code === "ADMIN" || code === "SUPER_ADMIN");

  const availableTabs = useMemo(() => {
    const tabs: Array<{ id: AdminTab; label: string; group: AdminGroup; danger?: boolean }> = [];
    const add = (id: AdminTab) => tabs.push({ id, ...TAB_META[id] });
    if (canUsers || canRoles || canMail || canCleanup || canServer) add("overview");
    if (canServer) add("server");
    if (canUsers) add("users");
    if (canUsers) add("activity");
    if (canUsers) add("presence");
    if (canUsers) add("charts");
    if (canRoles) add("roles");
    if (canUsers) add("announce");
    if (canMail) add("mail");
    if (canUsers) add("imports");
    if (canUsers) add("import-types");
    if (canUsers) add("import-aircraft");
    if (canUsers) add("import-workshops");
    if (canUsers) add("import-layouts");
    if (canUsers) add("import-priorities");
    if (canCleanup) add("cleanup");
    if (canUsers) add("sandboxes");
    if (canUsers) add("reports");
    return tabs;
  }, [canUsers, canRoles, canCleanup, canMail, canServer]);

  const [tab, setTab] = useState<AdminTab>(() => adminTabFromHash(location.hash) ?? "overview");
  const [inviteOpen, setInviteOpen] = useState(() => parseHashPage(location.hash).query.get("invite") === "1");
  const [importOpen, setImportOpen] = useState(false);
  const [userNotice, setUserNotice] = useState<string | null>(null);
  const [createRoleOpen, setCreateRoleOpen] = useState(false);
  const [listSearch, setListSearch] = useState("");
  const [userFilter, setUserFilter] = useState<AdminUserFilter>("all");
  const [userRoleFilter, setUserRoleFilter] = useState("");
  const [userPage, setUserPage] = useState(0);
  const [userPageSize, setUserPageSize] = useState(10);
  const [presenceUserIds, setPresenceUserIds] = useState<string[]>([]);

  const permsQ = useQuery({
    queryKey: ["admin", "permissions"],
    queryFn: () => apiGet<Permission[]>("/api/admin/permissions"),
    enabled: canRoles || canUsers
  });
  const rolesQ = useQuery({
    queryKey: ["admin", "roles"],
    queryFn: () => apiGet<Role[]>("/api/admin/roles"),
    enabled: canRoles || canUsers
  });
  const usersQ = useQuery({
    queryKey: ["admin", "users"],
    queryFn: () => apiGet<User[]>("/api/admin/users"),
    enabled: canUsers
  });
  const cleanupEventTypesQ = useQuery({
    queryKey: ["ref", "event-types"],
    queryFn: () => apiGet<EventTypeRef[]>("/api/ref/event-types"),
    enabled: canCleanup && tab === "cleanup"
  });
  const cleanupAircraftTypesQ = useQuery({
    queryKey: ["ref", "aircraft-types"],
    queryFn: () => apiGet<AircraftTypeRef[]>("/api/ref/aircraft-types"),
    enabled: canCleanup && tab === "cleanup"
  });
  const cleanupAircraftQ = useQuery({
    queryKey: ["ref", "aircraft"],
    queryFn: () => apiGet<AircraftRef[]>("/api/ref/aircraft"),
    enabled: canCleanup && tab === "cleanup"
  });
  const cleanupSandboxesQ = useQuery({
    queryKey: ["sandboxes"],
    queryFn: () => apiGet<SandboxSummary[]>("/api/sandboxes"),
    enabled: canCleanup && tab === "cleanup"
  });

  const [uEmail, setUEmail] = useState("");
  const [uSendInvite, setUSendInvite] = useState(true);
  const [uLastName, setULastName] = useState("");
  const [uFirstName, setUFirstName] = useState("");
  const [uPass, setUPass] = useState("");
  const [uRoleIds, setURoleIds] = useState<string[]>([]);
  const [cleanupEventId, setCleanupEventId] = useState("");
  const [cleanupTarget, setCleanupTarget] = useState<"prod" | "sandbox">("prod");
  const [cleanupSandboxId, setCleanupSandboxId] = useState("");
  const [cleanupEventTypeId, setCleanupEventTypeId] = useState("");
  const [cleanupAircraftTypeId, setCleanupAircraftTypeId] = useState("");
  const [cleanupAircraftId, setCleanupAircraftId] = useState("");
  const [cleanupFrom, setCleanupFrom] = useState("");
  const [cleanupTo, setCleanupTo] = useState("");
  const [cleanupConfirmBulk, setCleanupConfirmBulk] = useState(false);
  const [cleanupPassword, setCleanupPassword] = useState("");
  const [cleanupReason, setCleanupReason] = useState("");
  const [cleanupPreview, setCleanupPreview] = useState<CleanupPreview | null>(null);
  const [cleanupKeepIds, setCleanupKeepIds] = useState<Set<string>>(() => new Set());
  const [cleanupProgress, setCleanupProgress] = useState<{ done: number; total: number } | null>(null);
  const cleanupUpdatedRef = useRef(0);

  const [mailSmtpHost, setMailSmtpHost] = useState("");
  const [mailSmtpPort, setMailSmtpPort] = useState("25");
  const [mailSmtpSecure, setMailSmtpSecure] = useState(false);
  const [mailSmtpUser, setMailSmtpUser] = useState("");
  const [mailSmtpPass, setMailSmtpPass] = useState("");
  const [mailFrom, setMailFrom] = useState("");
  const [mailHasPassword, setMailHasPassword] = useState(false);
  const [mailTestTo, setMailTestTo] = useState("");
  const [mailSettingsHydrated, setMailSettingsHydrated] = useState(false);

  const mailSettingsQ = useQuery({
    queryKey: ["admin", "mail-digest", "settings"],
    queryFn: () => apiGet<MailDigestSettings>("/api/admin/mail-digest/settings"),
    enabled: canMail && (tab === "mail" || tab === "overview")
  });

  useEffect(() => {
    if (!mailSettingsQ.data || mailSettingsHydrated) return;
    const s = mailSettingsQ.data;
    setMailSmtpHost(s.smtpHost ?? "");
    setMailSmtpPort(String(s.smtpPort ?? 25));
    setMailSmtpSecure(s.smtpSecure);
    setMailSmtpUser(s.smtpUser ?? "");
    setMailFrom(s.mailFrom ?? "");
    setMailHasPassword(s.hasPassword);
    setMailSettingsHydrated(true);
  }, [mailSettingsQ.data, mailSettingsHydrated]);

  const saveMailSettingsM = useMutation({
    mutationFn: (opts?: { clearPassword?: boolean }) =>
      apiPut<MailDigestSettings>("/api/admin/mail-digest/settings", {
        smtpHost: mailSmtpHost.trim() || null,
        smtpPort: Number(mailSmtpPort) || 25,
        smtpSecure: mailSmtpSecure,
        smtpUser: mailSmtpUser.trim() || null,
        smtpPass: opts?.clearPassword ? null : mailSmtpPass.trim() || undefined,
        mailFrom: mailFrom.trim() || null
      }),
    onSuccess: async (s) => {
      setMailSmtpPass("");
      setMailHasPassword(s.hasPassword);
      await qc.invalidateQueries({ queryKey: ["admin", "mail-digest", "settings"] });
    }
  });

  const mailTestM = useMutation({
    mutationFn: () =>
      apiPost<{ ok: true; messageId: string; to: string }>("/api/admin/mail-digest/test", {
        ...(mailTestTo.trim() ? { to: mailTestTo.trim() } : {})
      })
  });

  const cleanupPayload = () => ({
    ...(cleanupTarget === "sandbox" && cleanupSandboxId ? { sandboxId: cleanupSandboxId } : {}),
    ...(cleanupEventId.trim() ? { eventId: cleanupEventId.trim() } : {}),
    ...(cleanupEventTypeId ? { eventTypeId: cleanupEventTypeId } : {}),
    ...(cleanupAircraftTypeId ? { aircraftTypeId: cleanupAircraftTypeId } : {}),
    ...(cleanupAircraftId ? { aircraftId: cleanupAircraftId } : {}),
    ...(isValidDateInput(cleanupFrom) && startOfMskDayIso(cleanupFrom) ? { from: startOfMskDayIso(cleanupFrom) } : {}),
    ...(isValidDateInput(cleanupTo) && endOfMskDayIso(cleanupTo) ? { to: endOfMskDayIso(cleanupTo) } : {}),
    ...(cleanupConfirmBulk ? { confirmBulk: true } : {})
  });
  const cleanupHasFilters = Boolean(
    cleanupEventId.trim() ||
      cleanupEventTypeId ||
      cleanupAircraftTypeId ||
      cleanupAircraftId ||
      cleanupFrom ||
      cleanupTo ||
      cleanupConfirmBulk
  );
  const cleanupTargetReady = cleanupTarget === "prod" || Boolean(cleanupSandboxId);
  const cleanupTargetLabel =
    cleanupTarget === "sandbox"
      ? `песочницы «${(cleanupSandboxesQ.data ?? []).find((sandbox) => sandbox.id === cleanupSandboxId)?.name ?? "—"}»`
      : "рабочего контура";

  const cleanupMarked = useMemo(
    () => (cleanupPreview?.items ?? []).filter((item) => !cleanupKeepIds.has(item.id)),
    [cleanupPreview, cleanupKeepIds]
  );
  const cleanupAllMarked =
    (cleanupPreview?.items.length ?? 0) > 0 && cleanupMarked.length === cleanupPreview!.items.length;
  const cleanupSomeMarked = cleanupMarked.length > 0 && !cleanupAllMarked;
  const toggleCleanupRow = useCallback((id: string, checked: boolean) => {
    setCleanupKeepIds((prev) => {
      const next = new Set(prev);
      if (checked) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const toggleCleanupAll = useCallback(
    (checked: boolean) => {
      setCleanupKeepIds(checked ? new Set() : new Set((cleanupPreview?.items ?? []).map((item) => item.id)));
    },
    [cleanupPreview]
  );

  const cleanupPreviewM = useMutation({
    mutationFn: () => apiPost<CleanupPreview>("/api/admin/cleanup/events/preview", cleanupPayload()),
    onSuccess: (res) => {
      setCleanupKeepIds(new Set());
      setCleanupPreview(res);
      setCleanupProgress(null);
      cleanupUpdatedRef.current = 0;
    }
  });
  const cleanupApplyM = useMutation({
    mutationFn: async () => {
      const ids = cleanupMarked.map((item) => item.id);
      const payload = cleanupPayload();
      const password = cleanupPassword;
      const reason = cleanupReason.trim() || undefined;
      await applyCleanupChunks({
        ids,
        onProgress: (done, total) => setCleanupProgress({ done, total }),
        post: async (eventIds) => {
          const res = await apiPost<CleanupApplyResult>("/api/admin/cleanup/events/apply", {
            ...payload,
            eventIds,
            password,
            reason
          });
          cleanupUpdatedRef.current += res.updated;
          return res;
        }
      });
      return { ok: true as const, updated: cleanupUpdatedRef.current };
    },
    onSuccess: async () => {
      setCleanupPassword("");
      setCleanupKeepIds(new Set());
      setCleanupPreview(null);
      setCleanupProgress(null);
      await qc.invalidateQueries({ queryKey: ["events"] });
      await qc.invalidateQueries({ queryKey: ["reservations"] });
      await qc.invalidateQueries({ queryKey: ["hangar-planning"] });
      await qc.invalidateQueries({ queryKey: ["sandboxes"] });
      await qc.invalidateQueries({ queryKey: ["admin", "activity"] });
    }
  });

  const createUserM = useMutation({
    mutationFn: () =>
      apiPost<User & { invite?: { sent: boolean; error?: string } }>("/api/admin/users", {
        email: uEmail,
        lastName: uLastName.trim() || undefined,
        firstName: uFirstName.trim() || undefined,
        password: uPass,
        roleIds: uRoleIds,
        sendInvite: uSendInvite
      }),
    onSuccess: async (created) => {
      const email = created.email;
      setUEmail("");
      setULastName("");
      setUFirstName("");
      setUPass("");
      setURoleIds([]);
      setInviteOpen(false);
      if (uSendInvite) {
        setUserNotice(
          created.invite?.sent
            ? `Учётная запись создана. Письмо-приглашение отправлено на ${email}.`
            : `Учётная запись создана. Письмо не отправлено: ${created.invite?.error ?? "неизвестная ошибка"}. Его можно отправить из карточки пользователя.`
        );
      } else {
        setUserNotice(`Учётная запись ${email} создана. Передайте временный пароль самостоятельно или отправьте письмо из карточки.`);
      }
      await qc.invalidateQueries({ queryKey: ["admin", "users"] });
    }
  });

  const [rCode, setRCode] = useState("");
  const [rName, setRName] = useState("");
  const [rPermIds, setRPermIds] = useState<string[]>([]);

  const createRoleM = useMutation({
    mutationFn: () => apiPost<Role>("/api/admin/roles", { code: rCode, name: rName, permissionIds: rPermIds }),
    onSuccess: async () => {
      setRCode("");
      setRName("");
      setRPermIds([]);
      setCreateRoleOpen(false);
      await qc.invalidateQueries({ queryKey: ["admin", "roles"] });
      await qc.invalidateQueries({ queryKey: ["admin", "permissions"] });
    }
  });

  const roles = rolesQ.data ?? [];
  const permissions = permsQ.data ?? [];

  const roleOptions = useMemo(
    () =>
      roles.map((r) => ({
        id: r.id,
        label: `${r.code} • ${r.name}`,
        description: systemRoleGuide(r.code)?.who
      })),
    [roles]
  );

  const activityActors = useMemo(
    () =>
      (usersQ.data ?? []).map((u) => ({
        id: u.id,
        email: u.email,
        displayName: u.displayName,
        lastName: u.lastName,
        firstName: u.firstName,
        label: userVisibleName(u) ? `${userVisibleName(u)} (${u.email})` : u.email
      })),
    [usersQ.data]
  );

  const filteredUsers = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    const list = usersQ.data ?? [];
    return list.filter((u) => {
      const hay = [
        u.email,
        u.displayName ?? "",
        u.lastName ?? "",
        u.firstName ?? "",
        ...u.roles.map((r) => r.role.code),
        ...u.roles.map((r) => r.role.name)
      ]
        .join(" ")
        .toLowerCase();
      if (q && !hay.includes(q)) return false;
      if (userRoleFilter && !u.roles.some((r) => r.role.id === userRoleFilter)) return false;
      if (userFilter === "active" && !u.isActive) return false;
      if (userFilter === "inactive" && u.isActive) return false;
      if (userFilter === "password" && !u.mustChangePassword) return false;
      return true;
    });
  }, [usersQ.data, listSearch, userRoleFilter, userFilter]);

  const filteredRoles = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    const list = rolesQ.data ?? [];
    if (!q) return list;
    return list.filter((r) => {
      const codes = r.permissions.map((x) => x.permission.code);
      const hay = [r.name, r.code, summarizeRolePermissions(codes)].join(" ").toLowerCase();
      return hay.includes(q);
    });
  }, [rolesQ.data, listSearch]);

  const navGroups = useMemo(() => {
    return ADMIN_GROUPS.map((group) => ({
      ...group,
      tabs: availableTabs.filter((t) => t.group === group.id)
    })).filter((group) => group.tabs.length > 0);
  }, [availableTabs]);

  const activeTab = availableTabs.some((t) => t.id === tab) ? tab : availableTabs[0]?.id ?? "overview";
  const activeGroup = TAB_META[activeTab].group;
  const groupTabs = navGroups.find((g) => g.id === activeGroup)?.tabs ?? [];
  const searchPlaceholder =
    activeTab === "roles"
      ? "Поиск групп…"
      : activeTab === "users" || activeTab === "presence" || activeTab === "charts"
        ? "Поиск пользователей…"
        : activeTab === "sandboxes"
          ? "Поиск песочниц…"
          : activeTab === "reports"
            ? "Поиск отчётов…"
            : "Поиск…";
  const canCreateOnTab = (activeTab === "users" && canUsers) || (activeTab === "roles" && canRoles);
  const createOpen = activeTab === "users" ? inviteOpen : activeTab === "roles" ? createRoleOpen : false;
  const createLabel = activeTab === "roles" ? "Создать группу" : "Пригласить пользователя";

  useEffect(() => {
    if (tab !== "users") setInviteOpen(false);
    if (tab !== "roles") setCreateRoleOpen(false);
  }, [tab]);

  useEffect(() => {
    if (availableTabs.length === 0) return;
    writeAdminLocation(activeTab, inviteOpen);
  }, [activeTab, inviteOpen, availableTabs.length]);

  useEffect(() => {
    const onHashChange = () => {
      const parsed = adminTabFromHash(location.hash);
      if (parsed && availableTabs.some((t) => t.id === parsed)) setTab(parsed);
      setInviteOpen(parseHashPage(location.hash).query.get("invite") === "1");
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [availableTabs]);

  const userPageCount = Math.max(1, Math.ceil(filteredUsers.length / userPageSize));
  const safeUserPage = Math.min(userPage, userPageCount - 1);
  const pagedUsers = filteredUsers.slice(safeUserPage * userPageSize, (safeUserPage + 1) * userPageSize);
  const activeUsersCount = (usersQ.data ?? []).filter((u) => u.isActive).length;
  const tempPasswordCount = (usersQ.data ?? []).filter((u) => u.mustChangePassword).length;
  const canDeleteSandboxes = (props.me?.roles ?? []).some((code) => code === "ADMIN" || code === "SUPER_ADMIN");

  if (availableTabs.length === 0) {
    return (
      <div className="adminPage">
        <div className="card adminPanel">
          <div className="error">Нет прав администратора.</div>
        </div>
      </div>
    );
  }

  return (
    <div className="adminPage">
      <header className="adminHeader">
        <div className="adminHeaderMain">
          <div>
            <h1 className="adminTitle">Административная панель</h1>
          </div>
          <div className="adminHeaderStats" aria-label="Сводка">
            <div className="adminHeaderStat">
              <strong>{usersQ.data?.length ?? 0}</strong>
              <span>пользователей</span>
            </div>
            <div className="adminHeaderStat">
              <strong>{activeUsersCount}</strong>
              <span>активных</span>
            </div>
            <div className="adminHeaderStat">
              <strong>{roles.length}</strong>
              <span>ролей</span>
            </div>
          </div>
        </div>
        <div className="adminHeaderTools">
          {canCreateOnTab ? (
            <button
              type="button"
              className="btn btnPrimary ganttIconBtn"
              aria-pressed={createOpen}
              aria-label={createLabel}
              title={createLabel}
              onClick={() => {
                if (activeTab === "roles") setCreateRoleOpen((v) => !v);
                else setInviteOpen((v) => !v);
              }}
            >
              <IconPlus />
            </button>
          ) : null}
          <label className="adminHeaderSearch">
            <IconSearch />
            <input
              type="search"
              value={listSearch}
              onChange={(e) => {
                setListSearch(e.target.value);
                setUserPage(0);
              }}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
            />
          </label>
          <div className="adminProfileChip" title={props.me?.email}>
            <span className="adminProfileAvatar" aria-hidden="true">
              {(props.me?.displayName ?? props.me?.email ?? "A").slice(0, 2).toUpperCase()}
            </span>
            <span className="adminProfileText">
              <strong>{props.me?.displayName ?? "Администратор"}</strong>
              <small>{props.me?.email ?? "Текущий пользователь"}</small>
            </span>
          </div>
        </div>
      </header>

      <nav className="adminNav" aria-label="Разделы админки">
        <div className="adminNavGroups" role="tablist" aria-label="Группы">
          {navGroups.map((group) => (
            <button
              key={group.id}
              type="button"
              role="tab"
              aria-selected={activeGroup === group.id}
              className={`adminNavGroup${activeGroup === group.id ? " adminNavGroupActive" : ""}${group.danger ? " adminNavGroupDanger" : ""}`}
              onClick={() => {
                if (activeGroup !== group.id) setListSearch("");
                if (!group.tabs.some((t) => t.id === activeTab)) setTab(group.tabs[0]!.id);
              }}
            >
              {group.label}
            </button>
          ))}
        </div>
        {groupTabs.length > 1 ? (
          <div className="adminTabs" role="tablist" aria-label={navGroups.find((g) => g.id === activeGroup)?.label ?? "Вкладки"}>
            {groupTabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={activeTab === t.id}
                className={`adminTab${activeTab === t.id ? " adminTabActive" : ""}${t.danger ? " adminTabDanger" : ""}`}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
        ) : null}
      </nav>

      {activeTab === "server" && canServer ? <AdminServerPanel /> : null}

      {activeTab === "overview" ? (
        <AdminOverview
          canUsers={canUsers}
          canRoles={canRoles}
          canMail={canMail}
          canRuntime={canUsers || canCleanup}
          canServer={canServer}
          usersCount={usersQ.data?.length ?? 0}
          activeUsersCount={activeUsersCount}
          tempPasswordCount={tempPasswordCount}
          rolesCount={roles.length}
          writeBlocked={Boolean(props.me?.writeBlocked)}
          onGo={(next) => setTab(next)}
        />
      ) : null}

      {activeTab === "users" && canUsers ? (
        <div className="adminUsersLayout">
          {inviteOpen ? (
          <section className="card adminInviteCard">
            <div className="adminInviteHead">
              <div>
                <div className="adminInviteTitle">Пригласить пользователя</div>
                <div className="muted adminHint">
                  Создайте учётную запись с временным паролем. При первом входе потребуется смена пароля. Письмо
                  уходит через SMTP и содержит логин, пароль, адрес сервиса и ссылку на инструкцию.
                </div>
              </div>
              <button
                type="button"
                className="btn ganttIconBtn adminInviteClose"
                aria-label="Закрыть форму приглашения"
                onClick={() => setInviteOpen(false)}
              >
                <IconClose />
              </button>
            </div>
            <div className="adminInviteGrid">
              <label className="adminField">
                <span className="muted">Email</span>
                <input value={uEmail} onChange={(e) => setUEmail(e.target.value)} placeholder="user@company.com" />
              </label>
              <label className="adminField">
                <span className="muted">Фамилия</span>
                <input value={uLastName} onChange={(e) => setULastName(e.target.value)} placeholder="Иванов" />
              </label>
              <label className="adminField">
                <span className="muted">Имя</span>
                <input value={uFirstName} onChange={(e) => setUFirstName(e.target.value)} placeholder="Иван" />
              </label>
              <label className="adminField">
                <span className="muted">Временный пароль</span>
                <input
                  type="password"
                  value={uPass}
                  onChange={(e) => setUPass(e.target.value)}
                  placeholder="минимум 8 символов"
                />
              </label>
              <div className="adminField">
                <span className="muted">Роли</span>
                <MultiSelectDropdown options={roleOptions} value={uRoleIds} onChange={setURoleIds} width={240} maxHeight={220} />
              </div>
              <div className="adminInviteSubmit">
                <label className="adminCheckRow" title="Отправить письмо с логином и временным паролем">
                  <input type="checkbox" checked={uSendInvite} onChange={(e) => setUSendInvite(e.target.checked)} />
                  <span>Отправить письмо</span>
                </label>
                <button
                  className="btn btnPrimary"
                  disabled={!uEmail || uPass.length < 8 || createUserM.isPending}
                  onClick={() => createUserM.mutate()}
                >
                  Пригласить
                </button>
              </div>
            </div>
            {createUserM.error ? (
              <div className="error">{String(createUserM.error.message || createUserM.error)}</div>
            ) : null}
          </section>
          ) : null}
          {importOpen ? <AdminUserImportPanel /> : null}

          <section className="card adminPanel">
            <div className="adminListToolbar">
              <div className="adminListTitle">
                <strong>Список пользователей</strong>
                <span className="muted adminHint">
                  {filteredUsers.length}
                  {listSearch.trim() || userFilter !== "all" || userRoleFilter ? ` из ${usersQ.data?.length ?? 0}` : ""}
                </span>
              </div>
              <div className="adminFilters">
                <button
                  type="button"
                  className={`btn btnSmall${importOpen ? " adminIconBtnActive" : ""}`}
                  aria-pressed={importOpen}
                  onClick={() => setImportOpen((open) => !open)}
                >
                  Импорт
                </button>
                <label>
                  <span>Статус</span>
                  <select
                    value={userFilter}
                    onChange={(e) => {
                      setUserFilter(e.target.value as AdminUserFilter);
                      setUserPage(0);
                    }}
                  >
                    <option value="all">Все</option>
                    <option value="active">Активные</option>
                    <option value="inactive">Отключённые</option>
                    <option value="password">Требуется смена пароля</option>
                  </select>
                </label>
                <label>
                  <span>Роль</span>
                  <select
                    value={userRoleFilter}
                    onChange={(e) => {
                      setUserRoleFilter(e.target.value);
                      setUserPage(0);
                    }}
                  >
                    <option value="">Все роли</option>
                    {roles.map((role) => (
                      <option key={role.id} value={role.id}>{role.name}</option>
                    ))}
                  </select>
                </label>
                {userFilter !== "all" || userRoleFilter || listSearch ? (
                  <button
                    type="button"
                    className="adminFilterReset"
                    onClick={() => {
                      setListSearch("");
                      setUserFilter("all");
                      setUserRoleFilter("");
                      setUserPage(0);
                    }}
                  >
                    Сбросить
                  </button>
                ) : null}
              </div>
            </div>

            {userNotice ? <div className="muted adminHint">{userNotice}</div> : null}
            {usersQ.error ? <div className="error">{String(usersQ.error.message || usersQ.error)}</div> : null}

            <div className="adminTableWrap">
              <table className="table adminTable adminUsersTable">
                <thead>
                  <tr>
                    <th>Пользователь</th>
                    <th>Роли</th>
                    <th>Активен</th>
                    <th className="adminThActions">Действия</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredUsers.length === 0 ? (
                    <tr>
                      <td colSpan={4}>
                        <div className="muted adminEmpty">
                          {listSearch.trim() ? "Никого не найдено по запросу." : "Пользователей пока нет."}
                        </div>
                      </td>
                    </tr>
                  ) : (
                    pagedUsers.map((u) => (
                      <UserRow
                        key={u.id}
                        u={u}
                        roles={roles}
                        permissions={permissions}
                        users={usersQ.data ?? []}
                      />
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <footer className="adminTableFooter">
              <span className="muted">
                {filteredUsers.length === 0
                  ? "Нет записей"
                  : `${safeUserPage * userPageSize + 1}–${Math.min((safeUserPage + 1) * userPageSize, filteredUsers.length)} из ${filteredUsers.length}`}
              </span>
              <div className="adminPager">
                <label>
                  <span className="muted">На странице</span>
                  <select
                    value={userPageSize}
                    onChange={(e) => {
                      setUserPageSize(Number(e.target.value));
                      setUserPage(0);
                    }}
                  >
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                  </select>
                </label>
                <button
                  type="button"
                  className="adminPagerBtn"
                  disabled={safeUserPage === 0}
                  onClick={() => setUserPage(Math.max(0, safeUserPage - 1))}
                  aria-label="Предыдущая страница"
                >
                  ←
                </button>
                <span className="adminPagerPage">{safeUserPage + 1} / {userPageCount}</span>
                <button
                  type="button"
                  className="adminPagerBtn"
                  disabled={safeUserPage >= userPageCount - 1}
                  onClick={() => setUserPage(Math.min(userPageCount - 1, safeUserPage + 1))}
                  aria-label="Следующая страница"
                >
                  →
                </button>
              </div>
            </footer>
          </section>
        </div>
      ) : null}

      {activeTab === "roles" && canRoles ? (
        <section className="card adminPanel">
          {createRoleOpen ? (
          <div className="adminInviteCard adminInviteCardNested">
            <div className="adminInviteHead">
              <div>
                <div className="adminInviteTitle">Новая группа</div>
              </div>
              <button
                type="button"
                className="btn ganttIconBtn adminInviteClose"
                aria-label="Закрыть форму новой группы"
                onClick={() => setCreateRoleOpen(false)}
              >
                <IconClose />
              </button>
            </div>
            <div className="adminInviteGrid adminRolesCreateGrid">
              <label className="adminField">
                <span className="muted">Код</span>
                <input value={rCode} onChange={(e) => setRCode(e.target.value)} placeholder="PLANNER_EAST" />
                <span className="muted adminHint">Латиница и цифры, от 2 до 32 символов. Код можно изменить позже в карточке группы.</span>
              </label>
              <label className="adminField">
                <span className="muted">Название</span>
                <input value={rName} onChange={(e) => setRName(e.target.value)} />
              </label>
              <div className="adminInviteSubmit">
                <button
                  className="btn btnPrimary"
                  disabled={!rCode || !rName || createRoleM.isPending}
                  onClick={() => createRoleM.mutate()}
                >
                  Создать
                </button>
              </div>
            </div>
            <div className="adminRolesPermsField">
              <span className="muted">Права группы</span>
              <span className="adminRoleCardSummary">
                {summarizeRolePermissions(permissionCodesFromIds(rPermIds, permissions))}
              </span>
              <DjangoPermissionPicker catalog={permissions} value={rPermIds} onChange={setRPermIds} />
            </div>
            {createRoleM.error ? (
              <div className="error">{String(createRoleM.error.message || createRoleM.error)}</div>
            ) : null}
          </div>
          ) : null}

          {rolesQ.error ? <div className="error">{String(rolesQ.error.message || rolesQ.error)}</div> : null}
          {permsQ.error ? <div className="error">{String(permsQ.error.message || permsQ.error)}</div> : null}

          <div className="adminRoleList">
            {filteredRoles.length === 0 ? (
              <div className="muted adminEmpty">
                {listSearch.trim() ? "Групп по запросу не найдено." : "Групп пока нет."}
              </div>
            ) : (
              filteredRoles.map((r) => (
                <RoleCard key={r.id} role={r} permissions={permissions} users={usersQ.data ?? []} />
              ))
            )}
          </div>
        </section>
      ) : null}

      {activeTab === "activity" && canUsers ? (
        <ActivityFeed
          mode="admin"
          compact
          actors={activityActors}
          selectedUserIds={presenceUserIds}
          onSelectUsers={setPresenceUserIds}
        />
      ) : null}

      {activeTab === "presence" && canUsers ? (
        <UserPresencePanel
          users={(usersQ.data ?? []).filter((u) => {
            const q = listSearch.trim().toLowerCase();
            if (!q) return true;
            const hay = `${u.email} ${u.displayName ?? ""} ${u.lastName ?? ""} ${u.firstName ?? ""}`.toLowerCase();
            return hay.includes(q);
          })}
          selectedUserIds={presenceUserIds}
          onSelectUsers={setPresenceUserIds}
        />
      ) : null}

      {activeTab === "charts" && canUsers ? (
        <EmployeeChartsPanel
          users={(usersQ.data ?? []).filter((u) => {
            const q = listSearch.trim().toLowerCase();
            if (!q) return true;
            const hay = `${u.email} ${u.displayName ?? ""} ${u.lastName ?? ""} ${u.firstName ?? ""}`.toLowerCase();
            return hay.includes(q);
          })}
          selectedUserIds={presenceUserIds}
          onSelectUsers={setPresenceUserIds}
        />
      ) : null}

      {activeTab === "announce" && canUsers ? <AdminAnnouncementsPanel /> : null}

      {activeTab === "mail" && canMail ? (
        <section className="card adminPanel">
          <div className="adminSectionHead">
            <div>
              <strong>Системные настройки почты</strong>
              <div className="muted adminHint">
                SMTP остаётся в админке. Состав рассылки, превью и отправку планировщик делает в разделе «Рассылка».
                Если админ выдал релей без авторизации — User и Password оставьте пустыми (или сотрите пароль). Обязательны
                host и From: по From получатель и почтовые админы видят, что это рассылка и с какого сервиса.
              </div>
            </div>
          </div>

          <div className="adminSectionHead">
            <strong>SMTP</strong>
            <span className="muted">релей без логина: порт 25, SSL выкл.</span>
          </div>
          <div className="adminFormRow adminFormRowWrap">
            <label className="adminField">
              <span className="muted">Host</span>
              <input value={mailSmtpHost} onChange={(e) => setMailSmtpHost(e.target.value)} placeholder="smtp.atechnics.ru" />
            </label>
            <label className="adminField">
              <span className="muted">Port</span>
              <input value={mailSmtpPort} onChange={(e) => setMailSmtpPort(e.target.value)} placeholder="25" />
            </label>
            <label className="adminField">
              <span className="muted">SSL/TLS</span>
              <div style={{ paddingTop: 6 }}>
                <SwitchToggle compact checked={mailSmtpSecure} onChange={setMailSmtpSecure} label={mailSmtpSecure ? "Да" : "Нет"} />
              </div>
            </label>
            <label className="adminField">
              <span className="muted">User</span>
              <input value={mailSmtpUser} onChange={(e) => setMailSmtpUser(e.target.value)} placeholder="не обязательно" />
            </label>
            <label className="adminField">
              <span className="muted">Password {mailHasPassword ? "(задан)" : ""}</span>
              <input
                type="password"
                value={mailSmtpPass}
                onChange={(e) => setMailSmtpPass(e.target.value)}
                placeholder={mailHasPassword ? "оставьте пустым, чтобы не менять" : "не обязательно"}
                autoComplete="new-password"
              />
            </label>
            <label className="adminField">
              <span className="muted">From</span>
              <input
                value={mailFrom}
                onChange={(e) => setMailFrom(e.target.value)}
                placeholder={'HVP рассылка (prod) <hvp-prod@atechnics.ru>'}
              />
            </label>
          </div>

          <div className="adminFormRow" style={{ marginTop: 12 }}>
            <button className="btn btnPrimary" disabled={saveMailSettingsM.isPending} onClick={() => saveMailSettingsM.mutate({})}>
              Сохранить настройки
            </button>
            {mailHasPassword ? (
              <button
                className="btn"
                type="button"
                disabled={saveMailSettingsM.isPending}
                onClick={() => saveMailSettingsM.mutate({ clearPassword: true })}
              >
                Сбросить пароль
              </button>
            ) : null}
            <label className="adminField">
              <span className="muted">Тест на адрес</span>
              <input
                value={mailTestTo}
                onChange={(e) => setMailTestTo(e.target.value)}
                placeholder="куда отправить тест"
              />
            </label>
            <button className="btn" disabled={mailTestM.isPending} onClick={() => mailTestM.mutate()}>
              Тест
            </button>
          </div>
          {saveMailSettingsM.error ? (
            <div className="error">{String(saveMailSettingsM.error.message || saveMailSettingsM.error)}</div>
          ) : null}
          {saveMailSettingsM.isSuccess ? <div className="muted">Настройки сохранены</div> : null}
          {mailTestM.error ? <div className="error">{String(mailTestM.error.message || mailTestM.error)}</div> : null}
          {mailTestM.data ? <div className="muted">Тест отправлен на {mailTestM.data.to}</div> : null}
        </section>
      ) : null}

      {activeTab === "cleanup" && canCleanup ? (
        <section className="card adminPanel adminDangerZone">
          <div className="adminSectionHead">
            <div>
              <strong>Очистка событий</strong>
              <div className="muted adminHint">Логическое удаление (статус «Удалено»). Только SUPER_ADMIN.</div>
            </div>
            <span className="gpChip gpChipError">опасно</span>
          </div>

          <div className="adminFormRow adminFormRowWrap">
            <label className="adminField">
              <span className="muted">Область</span>
              <select
                value={cleanupTarget}
                onChange={(e) => {
                  const next = e.target.value === "sandbox" ? "sandbox" : "prod";
                  setCleanupTarget(next);
                  if (next === "prod") setCleanupSandboxId("");
                  setCleanupPreview(null);
                }}
              >
                <option value="prod">Рабочий контур</option>
                <option value="sandbox">Песочница</option>
              </select>
            </label>
            {cleanupTarget === "sandbox" ? (
              <label className="adminField">
                <span className="muted">Песочница</span>
                <select
                  value={cleanupSandboxId}
                  onChange={(e) => {
                    setCleanupSandboxId(e.target.value);
                    setCleanupPreview(null);
                  }}
                >
                  <option value="">— выберите —</option>
                  {(cleanupSandboxesQ.data ?? []).map((sandbox) => (
                    <option key={sandbox.id} value={sandbox.id}>
                      {sandbox.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label className="adminField">
              <span className="muted">ID события</span>
              <input
                value={cleanupEventId}
                onChange={(e) => {
                  setCleanupEventId(e.target.value);
                  setCleanupPreview(null);
                }}
                placeholder="опционально"
              />
            </label>
            <label className="adminField">
              <span className="muted">Тип события</span>
              <select
                value={cleanupEventTypeId}
                onChange={(e) => {
                  setCleanupEventTypeId(e.target.value);
                  setCleanupPreview(null);
                }}
              >
                <option value="">— любой —</option>
                {(cleanupEventTypesQ.data ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="adminField">
              <span className="muted">Тип ВС</span>
              <select
                value={cleanupAircraftTypeId}
                onChange={(e) => {
                  setCleanupAircraftTypeId(e.target.value);
                  setCleanupPreview(null);
                }}
              >
                <option value="">— любой —</option>
                {(cleanupAircraftTypesQ.data ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.icaoType ? `${t.icaoType} • ${t.name}` : t.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="adminField">
              <span className="muted">Борт</span>
              <select
                value={cleanupAircraftId}
                onChange={(e) => {
                  setCleanupAircraftId(e.target.value);
                  setCleanupPreview(null);
                }}
              >
                <option value="">— любой —</option>
                {(cleanupAircraftQ.data ?? [])
                  .filter((a) => !cleanupAircraftTypeId || a.type?.id === cleanupAircraftTypeId)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.tailNumber}
                    </option>
                  ))}
              </select>
            </label>
            <label className="adminField">
              <span className="muted">с</span>
              <input
                type="date"
                value={cleanupFrom}
                onChange={(e) => {
                  setCleanupFrom(e.target.value);
                  setCleanupPreview(null);
                }}
              />
            </label>
            <label className="adminField">
              <span className="muted">по</span>
              <input
                type="date"
                value={cleanupTo}
                onChange={(e) => {
                  setCleanupTo(e.target.value);
                  setCleanupPreview(null);
                }}
              />
            </label>
            <button
              className="btn"
              disabled={!cleanupTargetReady || !cleanupHasFilters || cleanupPreviewM.isPending}
              onClick={() => cleanupPreviewM.mutate()}
            >
              {cleanupPreviewM.isPending ? "Считаю…" : "Предпросмотр"}
            </button>
          </div>

          {!cleanupEventId.trim() && !cleanupFrom && !cleanupTo ? (
            <SwitchToggle
              compact
              checked={cleanupConfirmBulk}
              onChange={(v) => {
                setCleanupConfirmBulk(v);
                setCleanupPreview(null);
              }}
              label="Разрешить массовую очистку без периода"
            />
          ) : null}

          {cleanupPreviewM.error ? (
            <div className="error">{String(cleanupPreviewM.error.message || cleanupPreviewM.error)}</div>
          ) : null}
          {cleanupApplyM.error ? (
            <div className="error">
              {String(cleanupApplyM.error.message || cleanupApplyM.error)}
              {cleanupProgress && cleanupProgress.done > 0 && cleanupProgress.done < cleanupProgress.total
                ? ` Уже обработано ${cleanupProgress.done} из ${cleanupProgress.total}. Повторите — удалённые события будут пропущены.`
                : null}
            </div>
          ) : null}
          {cleanupApplyM.data ? (
            <div className="muted">Переведено в статус «Удалено»: {cleanupApplyM.data.updated}</div>
          ) : null}

          {cleanupPreview ? (
            <div className="adminCleanupPreview">
              <div className="adminSectionHead">
                <strong>
                  Найдено: {cleanupPreview.total}. К удалению: {cleanupMarked.length}
                </strong>
                <button
                  className="btn ganttIconBtn"
                  type="button"
                  disabled={cleanupMarked.length === 0}
                  title="Выгрузить отмеченные события в Excel"
                  aria-label="Выгрузить отмеченные события в Excel"
                  onClick={() => exportCleanupEvents(cleanupMarked)}
                >
                  <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M5 2h7l4 4v12H5z" />
                    <path d="M12 2v4h4" />
                    <path d="M7 14l2-4" />
                    <path d="M11 14l-2-4" />
                    <path d="M12.5 14h2.5" />
                    <path d="M12.5 10h2.5" />
                  </svg>
                </button>
              </div>
              {cleanupPreview.truncated ? (
                <div className="muted">
                  В списке первые {cleanupPreview.items.length} из {cleanupPreview.total}. Остальные не удаляются. Сузьте
                  фильтр, чтобы увидеть их.
                </div>
              ) : (
                <div className="muted">Снимите галочку, чтобы оставить событие. Выгрузка содержит только отмеченные.</div>
              )}
              <CleanupEventList
                items={cleanupPreview.items}
                keepIds={cleanupKeepIds}
                allMarked={cleanupAllMarked}
                someMarked={cleanupSomeMarked}
                onToggleAll={toggleCleanupAll}
                onToggle={toggleCleanupRow}
              />
              <div className="adminFormRow">
                <label className="adminField adminFieldGrow">
                  <span className="muted">Причина</span>
                  <input
                    value={cleanupReason}
                    onChange={(e) => setCleanupReason(e.target.value)}
                    placeholder={`Очистка ${cleanupTargetLabel}`}
                  />
                </label>
                <label className="adminField">
                  <span className="muted">Ваш пароль</span>
                  <input
                    type="password"
                    value={cleanupPassword}
                    onChange={(e) => setCleanupPassword(e.target.value)}
                  />
                </label>
                <button
                  className="btn btnDanger"
                  disabled={cleanupMarked.length === 0 || !cleanupPassword || cleanupApplyM.isPending}
                  onClick={() => {
                    if (cleanupMarked.length === 0) return;
                    if (
                      !confirm(
                        `Перевести в статус «Удалено» ${cleanupMarked.length} из ${cleanupPreview.items.length} событий ${cleanupTargetLabel}?`
                      )
                    )
                      return;
                    cleanupApplyM.mutate();
                  }}
                >
                  {cleanupApplyM.isPending
                    ? `Удаление ${cleanupProgress?.done ?? 0} из ${cleanupProgress?.total ?? cleanupMarked.length}…`
                    : "Удалить"}
                </button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {activeTab === "imports" && canUsers ? <AdminOperatorImportPanel /> : null}
      {activeTab === "import-types" && canUsers ? <AdminAircraftTypeImportPanel /> : null}
      {activeTab === "import-aircraft" && canUsers ? <AdminAircraftImportPanel /> : null}
      {activeTab === "import-workshops" && canUsers ? <AdminWorkshopImportPanel /> : null}
      {activeTab === "import-layouts" && canUsers ? <AdminLayoutImportPanel /> : null}
      {activeTab === "import-priorities" && canUsers ? <AdminPriorityImportPanel /> : null}

      {activeTab === "sandboxes" && canUsers ? (
        <AdminSandboxesPanel canDelete={canDeleteSandboxes} search={listSearch} />
      ) : null}

      {activeTab === "reports" && canUsers ? <AdminReportsPanel search={listSearch} /> : null}
    </div>
  );

  function UserRow(props: { u: User; roles: Role[]; permissions: Permission[]; users: User[] }) {
    const roleIds = props.u.roles.map((x) => x.role.id);
    const [selRoles, setSelRoles] = useState<string[]>(roleIds);
    const [isActive, setIsActive] = useState(props.u.isActive);
    const [dbAccess, setDbAccess] = useState(Boolean(props.u.dbAccessEnabled));
    const initialNames = namesFromUser(props.u);
    const [lastName, setLastName] = useState(initialNames.lastName);
    const [firstName, setFirstName] = useState(initialNames.firstName);
    const [tempPassword, setTempPassword] = useState("");
    const [editOpen, setEditOpen] = useState(false);
    const [resetOpen, setResetOpen] = useState(false);
    const [inviteNote, setInviteNote] = useState<string | null>(null);
    const [copyFromId, setCopyFromId] = useState("");
    const [selPerms, setSelPerms] = useState<string[]>(() =>
      permissionIdsFromCodes(
        applyPermissionOverrides(
          codesFromRoleIds(roleIds, props.roles),
          (props.u.permissionOverrides ?? []).map((row) => ({ code: row.permission.code, effect: row.effect }))
        ),
        props.permissions
      )
    );

    const saveUserM = useMutation({
      mutationFn: () =>
        apiPatch<User>(`/api/admin/users/${props.u.id}`, {
          lastName: lastName.trim() || null,
          firstName: firstName.trim() || null,
          roleIds: selRoles,
          ...(props.permissions.length ? { permissionIds: selPerms } : {}),
          isActive
        }),
      onSuccess: async () => {
        setEditOpen(false);
        await qc.invalidateQueries({ queryKey: ["admin", "users"] });
      }
    });

    const toggleActiveM = useMutation({
      mutationFn: (next: boolean) =>
        apiPatch<User>(`/api/admin/users/${props.u.id}`, { roleIds: selRoles, isActive: next }),
      onSuccess: async () => {
        await qc.invalidateQueries({ queryKey: ["admin", "users"] });
      }
    });

    const toggleDbAccessM = useMutation({
      mutationFn: (next: boolean) =>
        apiPatch<User>(`/api/admin/users/${props.u.id}`, { dbAccessEnabled: next }),
      onSuccess: async () => {
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["admin", "users"] }),
          qc.invalidateQueries({ queryKey: ["auth", "me"] })
        ]);
      }
    });

    const resetM = useMutation({
      mutationFn: () =>
        apiPost<{ ok: true }>(`/api/admin/users/${props.u.id}/reset-password`, { newPassword: tempPassword }),
      onSuccess: async () => {
        setTempPassword("");
        setResetOpen(false);
        setInviteNote(null);
        await qc.invalidateQueries({ queryKey: ["admin", "users"] });
      }
    });
    const inviteM = useMutation({
      mutationFn: () =>
        apiPost<{ ok: true; email: string; emailed: boolean; error?: string; password?: string }>(
          `/api/admin/users/${props.u.id}/invite`,
          tempPassword.length >= 8 ? { password: tempPassword } : {}
        ),
      onSuccess: async (res) => {
        setTempPassword("");
        const passwordLine = res.password ? ` Временный пароль: ${res.password}.` : "";
        setInviteNote(
          res.emailed
            ? `Письмо отправлено на ${res.email}.${passwordLine}`
            : `Пароль обновлён, письмо не ушло: ${res.error ?? "ошибка SMTP"}.${passwordLine}`
        );
        await qc.invalidateQueries({ queryKey: ["admin", "users"] });
      }
    });
    const revokeM = useMutation({
      mutationFn: () => apiPost<{ ok: true }>(`/api/admin/users/${props.u.id}/revoke-sessions`, {}),
      onSuccess: async () => {
        await qc.invalidateQueries({ queryKey: ["admin", "users"] });
      }
    });
    const copyAccessM = useMutation({
      mutationFn: (fromUserId: string) =>
        apiPost<User>(`/api/admin/users/${props.u.id}/copy-access`, { fromUserId }),
      onSuccess: async () => {
        setCopyFromId("");
        await qc.invalidateQueries({ queryKey: ["admin", "users"] });
      }
    });

    useEffect(() => {
      const nextRoles = props.u.roles.map((x) => x.role.id);
      setSelRoles(nextRoles);
      if (!props.permissions.length) return;
      setSelPerms(
        permissionIdsFromCodes(
          applyPermissionOverrides(
            codesFromRoleIds(nextRoles, props.roles),
            (props.u.permissionOverrides ?? []).map((row) => ({ code: row.permission.code, effect: row.effect }))
          ),
          props.permissions
        )
      );
    }, [
      props.permissions.length,
      props.u.id,
      props.u.roles.map((r) => r.role.id).join(","),
      (props.u.permissionOverrides ?? []).map((row) => `${row.permission.code}:${row.effect}`).join(",")
    ]);

    const changeRoles = (nextRoleIds: string[]) => {
      const live = diffPermissionOverrides(
        codesFromRoleIds(selRoles, props.roles),
        permissionCodesFromIds(selPerms, props.permissions)
      );
      const nextCodes = applyPermissionOverrides(codesFromRoleIds(nextRoleIds, props.roles), live);
      setSelRoles(nextRoleIds);
      if (props.permissions.length) setSelPerms(permissionIdsFromCodes(nextCodes, props.permissions));
    };

    const accessCodes = props.permissions.length
      ? permissionCodesFromIds(selPerms, props.permissions)
      : applyPermissionOverrides(
          codesFromRoleIds(selRoles, props.roles),
          (props.u.permissionOverrides ?? []).map((row) => ({ code: row.permission.code, effect: row.effect }))
        );
    const hasOverrides = (props.u.permissionOverrides ?? []).length > 0;
    const copySources = props.users.filter((u) => u.id !== props.u.id);

    return (
      <Fragment>
        <tr className={!isActive ? "adminUserRowOff" : undefined}>
          <td>
            <div className="adminUserCell">
              <div className="adminUserAvatar" aria-hidden="true">
                {userInitials(props.u)}
              </div>
              <div className="adminUserMeta">
                <div className="adminUserName">{userVisibleName(props.u) || props.u.email}</div>
                <div className="muted adminUserEmail">{props.u.email}</div>
                <div className="muted adminUserSeen">в системе: {formatPresenceWhen(props.u.lastSeenAt)}</div>
                {props.u.mustChangePassword ? <div className="adminUserWarn">нужна смена пароля</div> : null}
                {props.u.dbAccessEnabled ? <div className="adminUserDbBadge">доступ к БД</div> : null}
                {hasOverrides ? <div className="adminUserDbBadge">индивидуальные права</div> : null}
              </div>
            </div>
          </td>
          <td>
            <div className="adminRoleBadges">
              {props.u.roles.length === 0 ? (
                <span className="muted">Без роли</span>
              ) : (
                props.u.roles.map(({ role }) => (
                  <span key={role.id} className="adminRoleBadge">{role.name}</span>
                ))
              )}
            </div>
          </td>
          <td>
            <SwitchToggle
              compact
              checked={isActive}
              disabled={toggleActiveM.isPending}
              label={isActive ? "Да" : "Нет"}
              onChange={(next) => {
                setIsActive(next);
                toggleActiveM.mutate(next, {
                  onError: () => setIsActive(!next)
                });
              }}
            />
          </td>
          <td className="adminTdActions">
            <div className="adminIconActions">
              <button
                type="button"
                className="adminIconBtn"
                title="Графики сотрудника"
                aria-label="Графики сотрудника"
                onClick={() => {
                  setPresenceUserIds([props.u.id]);
                  setTab("charts");
                }}
              >
                <IconHeat />
              </button>
              <button
                type="button"
                className={`adminIconBtn${editOpen ? " adminIconBtnActive" : ""}`}
                title="Редактировать пользователя"
                aria-label="Редактировать пользователя"
                aria-expanded={editOpen}
                onClick={() => {
                  setEditOpen((v) => !v);
                  setResetOpen(false);
                }}
              >
                <IconEdit />
              </button>
              <button
                type="button"
                className={`adminIconBtn${resetOpen ? " adminIconBtnActive" : ""}`}
                title="Выдать временный пароль"
                aria-label="Выдать временный пароль"
                aria-expanded={resetOpen}
                onClick={() => {
                  setResetOpen((v) => !v);
                  setEditOpen(false);
                }}
              >
                <IconKey />
              </button>
              <button
                type="button"
                className="adminIconBtn adminIconBtnDanger"
                title={isActive ? "Отключить пользователя" : "Пользователь уже отключён"}
                aria-label="Отключить пользователя"
                disabled={!isActive || toggleActiveM.isPending}
                onClick={() => {
                  if (!confirm(`Отключить учётную запись ${props.u.email}? Журнал и данные пользователя сохранятся.`)) return;
                  setIsActive(false);
                  toggleActiveM.mutate(false, { onError: () => setIsActive(true) });
                }}
              >
                <IconTrash />
              </button>
            </div>
          </td>
        </tr>
        {editOpen || resetOpen ? (
          <tr className="adminUserDetailRow">
            <td colSpan={4}>
              {editOpen ? (
                <div className="adminUserEditorWrap">
                <div className="adminUserEditor">
                  <label className="adminField">
                    <span className="muted">Фамилия</span>
                    <input value={lastName} onChange={(e) => setLastName(e.target.value)} />
                  </label>
                  <label className="adminField">
                    <span className="muted">Имя</span>
                    <input value={firstName} onChange={(e) => setFirstName(e.target.value)} />
                  </label>
                  <div className="adminField adminUserEditorRoles">
                    <span className="muted">Роли</span>
                    <MultiSelectDropdown
                      options={props.roles.map((r) => ({
                        id: r.id,
                        label: `${r.code} • ${r.name}`,
                        description: systemRoleGuide(r.code)?.who
                      }))}
                      value={selRoles}
                      onChange={changeRoles}
                      width={320}
                      maxHeight={220}
                    />
                  </div>
                  <div className="adminField adminUserDbField">
                    <SwitchToggle
                      compact
                      checked={dbAccess}
                      disabled={toggleDbAccessM.isPending}
                      label="Доступ к БД"
                      hint="DBeaver / SQL IDE, только чтение. Параметры появятся в профиле пользователя."
                      onChange={(next) => {
                        setDbAccess(next);
                        toggleDbAccessM.mutate(next, { onError: () => setDbAccess(!next) });
                      }}
                    />
                  </div>
                  <button className="btn btnPrimary btnSmall" onClick={() => saveUserM.mutate()} disabled={saveUserM.isPending}>
                    <IconSave /> Сохранить
                  </button>
                  <button
                    type="button"
                    className="btn btnSmall"
                    disabled={revokeM.isPending}
                    onClick={() => {
                      if (!confirm(`Сбросить все сессии ${props.u.email}? Пользователю нужно будет войти снова.`)) return;
                      revokeM.mutate();
                    }}
                  >
                    Сбросить сессии
                  </button>
                  <button className="btn btnSmall" onClick={() => setEditOpen(false)}>Отмена</button>
                </div>
                <div className="adminUserAccess">
                  <div>{summarizeRolePermissions(accessCodes)}</div>
                  <div className="muted">Меню: {previewNavLabels(accessCodes)}</div>
                </div>
                {props.permissions.length ? (
                  <div className="adminUserPermsField">
                    <span className="muted">Индивидуальные права</span>
                    <span className="muted adminHint">
                      Поверх группы можно выдать или снять права на объекты модели только этому сотруднику.
                    </span>
                    <DjangoPermissionPicker catalog={props.permissions} value={selPerms} onChange={setSelPerms} />
                  </div>
                ) : null}
                {copySources.length > 0 ? (
                  <div className="adminUserCopyAccess">
                    <label className="adminField adminUserCopySelect">
                      <span className="muted">Скопировать права от</span>
                      <select value={copyFromId} onChange={(e) => setCopyFromId(e.target.value)}>
                        <option value="">Выберите сотрудника…</option>
                        {copySources.map((u) => (
                          <option key={u.id} value={u.id}>
                            {(u.displayName ?? u.email).trim() || u.email}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="btn btnSmall"
                      disabled={!copyFromId || copyAccessM.isPending}
                      onClick={() => {
                        const src = copySources.find((u) => u.id === copyFromId);
                        const label = src?.displayName ?? src?.email ?? "сотрудника";
                        if (
                          !confirm(
                            `Скопировать роли и индивидуальные права от «${label}» пользователю ${props.u.email}? Текущий набор прав будет заменён.`
                          )
                        ) {
                          return;
                        }
                        copyAccessM.mutate(copyFromId);
                      }}
                    >
                      Скопировать
                    </button>
                  </div>
                ) : null}
                <ActivityFeed
                  mode="admin"
                  compact
                  lockedActor={props.u.email}
                  title="Журнал изменений"
                />
                </div>
              ) : null}
              {resetOpen ? (
                <div className="adminUserEditor">
                  <label className="adminField">
                    <span className="muted">Новый временный пароль</span>
                    <input
                      type="password"
                      className="adminInlineInput"
                      placeholder="Минимум 8 символов"
                      value={tempPassword}
                      onChange={(e) => setTempPassword(e.target.value)}
                      autoFocus
                    />
                  </label>
                  <button
                    type="button"
                    className="btn btnSmall btnPrimary"
                    disabled={tempPassword.length < 8 || resetM.isPending}
                    onClick={() => resetM.mutate()}
                  >
                    Выдать пароль
                  </button>
                  <button
                    type="button"
                    className="btn btnSmall"
                    disabled={inviteM.isPending || !props.u.isActive || (tempPassword.length > 0 && tempPassword.length < 8)}
                    title={props.u.isActive ? "Задать временный пароль и отправить письмо" : "Сначала включите учётную запись"}
                    onClick={() => {
                      const generated = tempPassword.length < 8;
                      const text = generated
                        ? `Сгенерировать новый временный пароль и отправить письмо на ${props.u.email}? Текущие сессии завершатся.`
                        : `Отправить письмо на ${props.u.email} с указанным временным паролем? Текущие сессии завершатся.`;
                      if (!confirm(text)) return;
                      setInviteNote(null);
                      inviteM.mutate();
                    }}
                  >
                    {inviteM.isPending ? "Отправляем…" : "Отправить приглашение"}
                  </button>
                  <button className="btn btnSmall" onClick={() => setResetOpen(false)}>Отмена</button>
                  <span className="muted adminHint adminUserEditorHint">
                    «Отправить приглашение» с пустым полем задаёт новый временный пароль и вкладывает его в письмо. Текущие сессии завершатся.
                  </span>
                </div>
              ) : null}
              {inviteNote ? <div className="muted adminHint">{inviteNote}</div> : null}
              {saveUserM.error ? <div className="error">{String(saveUserM.error.message || saveUserM.error)}</div> : null}
              {toggleActiveM.error ? <div className="error">{String(toggleActiveM.error.message || toggleActiveM.error)}</div> : null}
              {toggleDbAccessM.error ? <div className="error">{String(toggleDbAccessM.error.message || toggleDbAccessM.error)}</div> : null}
              {resetM.error ? <div className="error">{String(resetM.error.message || resetM.error)}</div> : null}
              {inviteM.error ? <div className="error">{String(inviteM.error.message || inviteM.error)}</div> : null}
              {revokeM.error ? <div className="error">{String(revokeM.error.message || revokeM.error)}</div> : null}
              {copyAccessM.error ? <div className="error">{String(copyAccessM.error.message || copyAccessM.error)}</div> : null}
            </td>
          </tr>
        ) : null}
      </Fragment>
    );
  }

  function RoleCard(props: { role: Role; permissions: Permission[]; users: User[] }) {
    const current = props.role.permissions.map((x) => x.permission.id);
    const [sel, setSel] = useState<string[]>(current);
    const [name, setName] = useState(props.role.name);
    const [code, setCode] = useState(props.role.code);
    const [open, setOpen] = useState(false);
    const savedCodes = props.role.permissions.map((x) => x.permission.code);
    const draftCodes = props.permissions.length ? permissionCodesFromIds(sel, props.permissions) : savedCodes;
    const summary = summarizeRolePermissions(draftCodes);
    const permsDirty = [...sel].sort().join(",") !== [...current].sort().join(",");
    const nameDirty = name.trim() !== props.role.name;
    const codeValue = code.trim();
    const codeDirty = codeValue !== props.role.code;
    const dirty = permsDirty || nameDirty || codeDirty;
    const members = props.users.filter((u) => u.roles.some((r) => r.role.id === props.role.id));
    const assignedCount = members.length || props.role._count?.users || 0;
    const saveM = useMutation({
      mutationFn: () =>
        apiPatch<Role>(`/api/admin/roles/${props.role.id}`, {
          code: codeValue,
          name: name.trim(),
          permissionIds: sel
        }),
      onSuccess: async () => {
        await qc.invalidateQueries({ queryKey: ["admin", "roles"] });
        await qc.invalidateQueries({ queryKey: ["admin", "permissions"] });
        await qc.invalidateQueries({ queryKey: ["admin", "users"] });
      }
    });
    const cloneM = useMutation({
      mutationFn: () =>
        apiPost<Role>("/api/admin/roles", {
          code: nextCloneRoleCode(props.role.code, (rolesQ.data ?? []).map((r) => r.code)),
          name: `Копия: ${name.trim() || props.role.name}`.slice(0, 200),
          permissionIds: sel
        }),
      onSuccess: async () => {
        await qc.invalidateQueries({ queryKey: ["admin", "roles"] });
        await qc.invalidateQueries({ queryKey: ["admin", "permissions"] });
      }
    });
    const deleteM = useMutation({
      mutationFn: () => apiDelete<{ ok: true }>(`/api/admin/roles/${props.role.id}`),
      onSuccess: async () => {
        await qc.invalidateQueries({ queryKey: ["admin", "roles"] });
        await qc.invalidateQueries({ queryKey: ["admin", "users"] });
      }
    });

    const memberLabel =
      members.length > 0
        ? `Назначено: ${members.map((u) => u.displayName ?? u.email).join(", ")}`
        : assignedCount > 0
          ? `Назначено сотрудникам: ${assignedCount}`
          : "Никто не назначен";

    return (
      <div className={open ? "adminRoleCard adminRoleCardOpen" : "adminRoleCard"}>
        <div className="adminSectionHead adminRoleCardBar">
          <button type="button" className="adminRoleCardHead" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            <span className={open ? "adminPermChevron adminPermChevronOpen" : "adminPermChevron"} aria-hidden="true">
              ›
            </span>
            <span className="adminRoleCardTitle">
              <span className="adminRoleCardIdentity">
                <strong>{name.trim() || props.role.name}</strong>
                <span className="muted adminRoleCardCode">
                  {codeValue || props.role.code}
                  {props.role.isSystem ? " · system" : ""}
                </span>
              </span>
              {systemRoleGuide(props.role.code) ? (
                <span className="adminRoleCardSummary">{systemRoleGuide(props.role.code)?.who}</span>
              ) : null}
              <span className="adminRoleCardSummary">{summary}</span>
              <span className="muted adminRoleCardMembers">{memberLabel}</span>
            </span>
          </button>
          <div className="adminRoleCardActions">
            <button
              type="button"
              className="btn ganttIconBtn"
              disabled={cloneM.isPending}
              title="Копировать группу"
              aria-label="Копировать группу"
              onClick={() => cloneM.mutate()}
            >
              <IconCopy />
            </button>
            {!props.role.isSystem ? (
              <button
                type="button"
                className="btn ganttIconBtn adminIconBtnDanger"
                disabled={deleteM.isPending}
                title="Удалить группу"
                aria-label="Удалить группу"
                onClick={() => {
                  if (assignedCount > 0) {
                    const who =
                      members.length > 0
                        ? members.map((u) => u.displayName ?? u.email).join(", ")
                        : `${assignedCount} сотр.`;
                    window.alert(`Нельзя удалить роль: она назначена (${who}). Сначала снимите роль у сотрудников.`);
                    return;
                  }
                  if (!confirm(`Удалить роль «${props.role.name}» (${props.role.code})? Это действие нельзя отменить.`)) {
                    return;
                  }
                  deleteM.mutate();
                }}
              >
                <IconTrash />
              </button>
            ) : null}
            <button
              type="button"
              className={`btn ganttIconBtn${dirty && name.trim() ? " reportBuilderIconActive" : ""}`}
              onClick={() => saveM.mutate()}
              disabled={saveM.isPending || !dirty || !name.trim() || codeValue.length < 2}
              title={dirty ? "Сохранить изменения" : "Нет изменений"}
              aria-label="Сохранить"
            >
              <IconSave />
            </button>
          </div>
        </div>
        {open ? (
          <div className="adminRoleCardBody">
            <div className="adminRoleCardEdit">
              {systemRoleGuide(props.role.code) ? (
                <p className="muted adminHint">{systemRoleGuide(props.role.code)?.can}</p>
              ) : null}
              <label className="adminField">
                <span className="muted">Код</span>
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="PLANNER_EAST"
                  maxLength={32}
                  spellCheck={false}
                />
                <span className="muted adminHint">
                  {props.role.isSystem
                    ? "Код системной группы узнают проверки сервиса, например ADMIN, PLANNER и SUPER_ADMIN."
                    : "От 2 до 32 символов. По коду группа находится в импорте пользователей."}
                </span>
              </label>
              <label className="adminField">
                <span className="muted">Название</span>
                <input value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <DjangoPermissionPicker catalog={props.permissions} value={sel} onChange={setSel} />
            </div>
            <aside className="adminRoleMenuPreview">
              <span className="muted">Как в меню</span>
              <strong>{previewNavLabels(draftCodes)}</strong>
            </aside>
          </div>
        ) : null}
        {saveM.error ? <div className="error">{String(saveM.error.message || saveM.error)}</div> : null}
        {cloneM.error ? <div className="error">{String(cloneM.error.message || cloneM.error)}</div> : null}
        {deleteM.error ? <div className="error">{String(deleteM.error.message || deleteM.error)}</div> : null}
      </div>
    );
  }
}
