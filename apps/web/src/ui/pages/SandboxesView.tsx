import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPatch, apiPost, getActiveSandboxId, setActiveSandboxId } from "../../lib/api";
import { formatMskDateTime, fromInputMskOptional, toInputMsk } from "../../lib/localDate";
import { sandboxIsArchived, type SandboxSummary } from "../components/SandboxSwitcher";
import { SwitchToggle } from "../components/SwitchToggle";
import { grantAccessToUsers, isAllUsersShare, UserSharePicker, type DirectoryUser } from "../components/UserSharePicker";
import {
  defaultPromoteSelection,
  promoteEventSelectable,
  selectAllPromoteEvents
} from "../../lib/sandboxPromoteSelect";

type CopyScope = "full" | "range";
type SandboxTab = "mine" | "shared" | "archived";

function formatDate(v: string | Date | null | undefined) {
  const text = formatMskDateTime(v);
  return text || "—";
}

function toInputLocal(d: Date): string {
  return toInputMsk(d);
}

function fromInputLocal(v: string): Date {
  const iso = fromInputMskOptional(v);
  return iso ? new Date(iso) : new Date(Number.NaN);
}

export function SandboxesView(props: { permissions?: string[] }) {
  const permissions = props.permissions ?? [];
  const qc = useQueryClient();
  const [tab, setTab] = useState<SandboxTab>("mine");
  const [createOpen, setCreateOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [shareFor, setShareFor] = useState<SandboxSummary | null>(null);
  const [renameFor, setRenameFor] = useState<SandboxSummary | null>(null);
  const [promoteFor, setPromoteFor] = useState<SandboxSummary | null>(null);

  const listQ = useQuery<SandboxSummary[]>({
    queryKey: ["sandboxes", "mine"],
    queryFn: () => apiGet<SandboxSummary[]>("/api/sandboxes"),
    staleTime: 5_000
  });

  const list = listQ.data ?? [];
  const activeId = getActiveSandboxId();

  const mine = list.filter((s) => s.isOwner && !sandboxIsArchived(s));
  const shared = list.filter((s) => !s.isOwner && !sandboxIsArchived(s));
  const archived = list.filter((s) => sandboxIsArchived(s));
  const visible = tab === "mine" ? mine : tab === "shared" ? shared : archived;
  const editableSandboxes = list.filter(
    (s) => !sandboxIsArchived(s) && (s.myRole === "OWNER" || s.myRole === "EDITOR")
  );
  const currentShareFor = shareFor ? (list.find((s) => s.id === shareFor.id) ?? shareFor) : null;
  const currentRenameFor = renameFor ? (list.find((s) => s.id === renameFor.id) ?? renameFor) : null;
  const currentPromoteFor = promoteFor ? (list.find((s) => s.id === promoteFor.id) ?? promoteFor) : null;

  const deleteM = useMutation({
    mutationFn: (id: string) => apiDelete(`/api/sandboxes/${id}`),
    onSuccess: (_d, id) => {
      if (getActiveSandboxId() === id) setActiveSandboxId(null);
      void qc.invalidateQueries({ queryKey: ["sandboxes"] });
    }
  });

  const archiveM = useMutation({
    mutationFn: ({ id, status }: { id: string; status: "ACTIVE" | "ARCHIVED" }) =>
      apiPatch(`/api/sandboxes/${id}`, { status }),
    onSuccess: (_d, vars) => {
      if (vars.status === "ARCHIVED" && getActiveSandboxId() === vars.id) setActiveSandboxId(null);
      void qc.invalidateQueries({ queryKey: ["sandboxes"] });
    }
  });

  const setActive = (id: string | null) => {
    setActiveSandboxId(id);
    void qc.invalidateQueries();
  };

  return (
    <div className="sandboxesPage">
      <section className="massHero">
        <div className="massHeroText">
          <div className="massEyebrow">Сценарное планирование</div>
          <h1>Песочницы плана</h1>
        </div>
        <div className="massHeroStats" aria-label="Песочницы">
          <span><b>{mine.length}</b> мои</span>
          <span><b>{shared.length}</b> доступны</span>
          <span><b>{archived.length}</b> в архиве</span>
          <button type="button" className="btn" onClick={() => setMergeOpen(true)} disabled={editableSandboxes.length < 2}>
            Слить песочницы
          </button>
          <button type="button" className="btn btnPrimary" onClick={() => setCreateOpen(true)}>
            + Создать песочницу
          </button>
        </div>
      </section>

      <div className="sandboxesTabs">
        <button
          type="button"
          className={tab === "mine" ? "sandboxesTab active" : "sandboxesTab"}
          onClick={() => setTab("mine")}
        >
          Мои <span className="sandboxesTabCount">{mine.length}</span>
        </button>
        <button
          type="button"
          className={tab === "shared" ? "sandboxesTab active" : "sandboxesTab"}
          onClick={() => setTab("shared")}
        >
          Расшарены / все <span className="sandboxesTabCount">{shared.length}</span>
        </button>
        <button
          type="button"
          className={tab === "archived" ? "sandboxesTab active" : "sandboxesTab"}
          onClick={() => setTab("archived")}
        >
          Архив <span className="sandboxesTabCount">{archived.length}</span>
        </button>
      </div>

      {listQ.isLoading ? (
        <div className="muted">Загрузка…</div>
      ) : visible.length === 0 ? (
        <div className="sandboxesEmpty">
          {tab === "mine"
            ? "У вас пока нет песочниц. Создайте первую — скопируйте текущий план и спокойно поэкспериментируйте."
            : tab === "shared"
              ? "Нет других доступных песочниц."
              : "Архив пуст."}
        </div>
      ) : (
        <div className="sandboxesGrid">
          {visible.map((s) => (
            <SandboxCard
              key={s.id}
              sandbox={s}
              active={activeId === s.id}
              onOpen={() => setActive(s.id)}
              onRename={() => setRenameFor(s)}
              onShare={() => setShareFor(s)}
              onDelete={() => {
                if (!confirm(`Удалить песочницу «${s.name}»? Все её события и связанные данные будут удалены.`)) return;
                deleteM.mutate(s.id);
              }}
              onArchive={() => {
                if (!confirm(`Отправить песочницу «${s.name}» в архив?`)) return;
                archiveM.mutate({ id: s.id, status: "ARCHIVED" });
              }}
              onRestore={() => archiveM.mutate({ id: s.id, status: "ACTIVE" })}
              onPromote={() => setPromoteFor(s)}
            />
          ))}
        </div>
      )}

      {createOpen ? <CreateSandboxModal onClose={() => setCreateOpen(false)} /> : null}
      {mergeOpen ? (
        <MergeSandboxesModal sandboxes={editableSandboxes} onClose={() => setMergeOpen(false)} />
      ) : null}
      {currentShareFor ? <ShareSandboxModal sandbox={currentShareFor} onClose={() => setShareFor(null)} /> : null}
      {currentRenameFor ? <RenameSandboxModal sandbox={currentRenameFor} onClose={() => setRenameFor(null)} /> : null}
      {currentPromoteFor ? (
        <PromoteSandboxModal
          sandbox={currentPromoteFor}
          canDeleteProd={permissions.includes("admin:cleanup")}
          onClose={() => setPromoteFor(null)}
        />
      ) : null}
    </div>
  );
}

function SandboxCard(props: {
  sandbox: SandboxSummary;
  active: boolean;
  onOpen: () => void;
  onRename: () => void;
  onShare: () => void;
  onDelete: () => void;
  onArchive: () => void;
  onRestore: () => void;
  onPromote: () => void;
}) {
  const { sandbox: s, active, onOpen, onRename, onShare, onDelete, onArchive, onRestore, onPromote } = props;
  const canWrite = s.myRole === "OWNER" || s.myRole === "EDITOR";
  const archived = sandboxIsArchived(s);
  return (
    <div className={active ? "sandboxCard sandboxCardActive" : "sandboxCard"}>
      <div className="sandboxCardHead">
        <div className="sandboxCardTitle">{s.name}</div>
        {active ? <span className="sandboxCardActiveBadge">Активна</span> : null}
        {s.sharedWithAllRole ? <span className="sandboxCardSharedBadge">Для всех</span> : null}
        {s.viaAdmin ? <span className="sandboxCardSharedBadge">Админ-просмотр</span> : null}
        {archived ? <span className="sandboxCardArchivedBadge">Архив</span> : null}
      </div>
      {s.description ? <div className="sandboxCardDesc">{s.description}</div> : null}
      <div className="sandboxCardMeta">
        <span>События: <b>{s.eventCount}</b></span>
        <span>Обновлено: {formatDate(s.updatedAt)}</span>
        <span>Владелец: {s.owner.displayName ?? s.owner.email}</span>
        <span>
          Роль:{" "}
          <b>
            {s.isOwner
              ? "Владелец"
              : s.viaAdmin
                ? "Наблюдатель (админ)"
                : s.myRole === "EDITOR"
                  ? "Редактор"
                  : s.myRole === "VIEWER"
                    ? "Наблюдатель"
                    : s.myRole ?? "—"}
          </b>
        </span>
        <span>Участников: {s.members.length + 1}</span>
      </div>
      <div className="sandboxCardActions">
        {!archived ? (
          <SandboxActionButton
            icon={active ? "check" : "open"}
            label={active ? "Песочница открыта" : "Открыть песочницу"}
            onClick={onOpen}
            disabled={active}
            primary
          />
        ) : null}
        {!archived && canWrite ? (
          <SandboxActionButton icon="promote" label="Перенести в рабочий контур" onClick={onPromote} />
        ) : null}
        {s.isOwner ? (
          <>
            {!archived ? <SandboxActionButton icon="share" label="Настроить доступ" onClick={onShare} /> : null}
            <SandboxActionButton icon="rename" label="Переименовать" onClick={onRename} />
            {archived ? (
              <SandboxActionButton icon="restore" label="Вернуть из архива" onClick={onRestore} />
            ) : (
              <SandboxActionButton icon="archive" label="Перенести в архив" onClick={onArchive} />
            )}
            <SandboxActionButton icon="delete" label="Удалить" onClick={onDelete} danger />
          </>
        ) : null}
      </div>
    </div>
  );
}

type SandboxActionIcon = "open" | "check" | "promote" | "share" | "rename" | "restore" | "archive" | "delete";

function SandboxActionButton(props: {
  icon: SandboxActionIcon;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  danger?: boolean;
}) {
  const paths: Record<SandboxActionIcon, React.ReactNode> = {
    open: <><path d="M8 5H5v14h14v-3" /><path d="M11 13 20 4M14 4h6v6" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    promote: <><path d="M12 16V4m0 0L7 9m5-5 5 5" /><path d="M5 15v4h14v-4" /></>,
    share: <><circle cx="8" cy="8" r="3" /><circle cx="17" cy="7" r="2.5" /><path d="M3 19c.5-4 2.2-6 5-6s4.5 2 5 6M14 13c3.8-.6 6 1.4 6.5 5" /></>,
    rename: <><path d="m4 20 4.2-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z" /><path d="m13.8 7.4 3 3" /></>,
    restore: <><path d="M4 9V4h5" /><path d="M5.5 5.5A8 8 0 1 1 4 14" /></>,
    archive: <><path d="M4 7h16v13H4zM3 4h18v3H3z" /><path d="M9 11h6" /></>,
    delete: <><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13" /><path d="M10 11v5m4-5v5" /></>
  };
  return (
    <button
      type="button"
      className={`btn sandboxActionIcon${props.primary ? " btnPrimary" : ""}${props.danger ? " btnDanger" : ""}`}
      onClick={props.onClick}
      disabled={props.disabled}
      aria-label={props.label}
      title={props.label}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {paths[props.icon]}
      </svg>
    </button>
  );
}

function MergeSandboxesModal({
  sandboxes,
  onClose
}: {
  sandboxes: SandboxSummary[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState("Слияние песочниц");
  const [description, setDescription] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [useRange, setUseRange] = useState(false);
  const [from, setFrom] = useState<string>(() => toInputLocal(new Date()));
  const [to, setTo] = useState<string>(() => toInputLocal(new Date(Date.now() + 365 * 24 * 60 * 60 * 1000)));
  const [preview, setPreview] = useState<any | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const toggleId = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    setPreview(null);
  };

  const rangePayload = useRange
    ? { from: fromInputLocal(from).toISOString(), to: fromInputLocal(to).toISOString() }
    : undefined;

  const previewM = useMutation({
    mutationFn: () =>
      apiPost("/api/sandboxes/merge/preview", {
        sourceSandboxIds: selectedIds,
        ...(rangePayload ? { range: rangePayload } : {})
      }),
    onSuccess: (res) => {
      setPreview(res);
      setPreviewError(null);
    },
    onError: (e: any) => {
      setPreview(null);
      setPreviewError(String(e?.message ?? e));
    }
  });

  const mergeM = useMutation({
    mutationFn: () =>
      apiPost<{ ok: boolean; sandbox: { id: string; name: string }; totals: any }>("/api/sandboxes/merge", {
        name: name.trim(),
        description: description.trim() || undefined,
        sourceSandboxIds: selectedIds,
        ...(rangePayload ? { range: rangePayload } : {})
      }),
    onSuccess: (res) => {
      setActiveSandboxId(res.sandbox.id);
      void qc.invalidateQueries({ queryKey: ["sandboxes"] });
      void qc.invalidateQueries();
      onClose();
    }
  });

  const canPreview = selectedIds.length >= 2 && !previewM.isPending && !mergeM.isPending;
  const canMerge = canPreview && !!preview?.ok && !!name.trim();

  return (
    <ModalShell title="Слияние песочниц" onClose={() => !mergeM.isPending && onClose()}>
      <div className="modalBody sandboxModalBody">
        <div className="muted small">
          Создаётся новая песочница. Дубликаты по связи с рабочим контуром (`originEventId`) и по совпадению
          борт+тип+период пропускаются — остаётся более свежая версия. Нужны права редактора на все источники.
        </div>

        <label className="refLabel">
          <span>Название новой песочницы</span>
          <input className="refInput" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </label>
        <label className="refLabel">
          <span>Описание (необязательно)</span>
          <textarea
            className="refInput"
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={1000}
          />
        </label>

        <div className="refLabel">
          <span>Источники (минимум 2)</span>
          <div className="sandboxMergeList">
            {sandboxes.map((s) => (
              <label key={s.id} className="sandboxModeOption">
                <input
                  type="checkbox"
                  checked={selectedIds.includes(s.id)}
                  onChange={() => toggleId(s.id)}
                  disabled={mergeM.isPending}
                />
                <div>
                  <b>{s.name}</b>
                  <div className="muted small">
                    {s.eventCount} событий · {s.isOwner ? "владелец" : s.myRole === "EDITOR" ? "редактор" : s.myRole}
                  </div>
                </div>
              </label>
            ))}
          </div>
        </div>

        <SwitchToggle
          checked={useRange}
          onChange={(v) => {
            setUseRange(v);
            setPreview(null);
          }}
          label="Ограничить диапазоном дат"
          hint="Копируются только события, пересекающие период"
        />
        {useRange ? (
          <div className="sandboxRangeRow">
            <label className="refLabel">
              <span>С</span>
              <input className="refInput" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="refLabel">
              <span>По</span>
              <input className="refInput" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
          </div>
        ) : null}

        {previewError ? <div className="errorMsg">{previewError}</div> : null}
        {mergeM.isError ? <div className="errorMsg">{String((mergeM.error as Error)?.message ?? mergeM.error)}</div> : null}

        {preview?.summary ? (
          <div className="sandboxMergePreview">
            <div className="sandboxMergeStats">
              <span>Кандидатов: <b>{preview.summary.totalCandidates}</b></span>
              <span>Будет скопировано: <b>{preview.summary.wouldCopy}</b></span>
              <span>Дублей пропущено: <b>{preview.summary.wouldSkipDuplicates}</b></span>
              <span>Конфликтов мест: <b>{preview.summary.standConflicts}</b></span>
            </div>
            {preview.duplicateGroups?.length > 0 ? (
              <div className="sandboxMergeSection">
                <strong>Дубликаты (оставляем свежую версию)</strong>
                <div className="sandboxMergeDupList">
                  {preview.duplicateGroups.slice(0, 12).map((g: any) => (
                    <div key={`${g.kind}:${g.key}`} className="sandboxMergeDupItem">
                      <div>
                        <span className="sandboxRoleBadge">{g.kind === "origin" ? "origin" : "fingerprint"}</span>{" "}
                        <b>{g.keep.title}</b> · {g.keep.aircraftLabel}
                      </div>
                      <div className="muted small">
                        Оставляем: {g.keep.sandboxName} · пропускаем: {g.skip.map((s: any) => s.sandboxName).join(", ")}
                      </div>
                    </div>
                  ))}
                  {preview.duplicateGroups.length > 12 ? (
                    <div className="muted small">и ещё {preview.duplicateGroups.length - 12}…</div>
                  ) : null}
                </div>
              </div>
            ) : null}
            {preview.standConflicts?.length > 0 ? (
              <div className="sandboxMergeSection">
                <strong>Предупреждение: пересечения по месту среди оставляемых</strong>
                <div className="muted small">Слияние всё равно выполнится — проверьте после открытия новой песочницы.</div>
                <div className="sandboxMergeDupList">
                  {preview.standConflicts.slice(0, 8).map((c: any, idx: number) => (
                    <div key={idx} className="sandboxMergeDupItem">
                      <div className="muted small">
                        {c.a.sandboxName}: {c.a.title} ↔ {c.b.sandboxName}: {c.b.title}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {(previewM.isPending || mergeM.isPending) && (
          <div className="massCalculationPanel eventImportProgress" role="status" aria-live="polite">
            <div className="massCalculationIcon" aria-hidden="true" />
            <div className="massCalculationText">
              <strong>{mergeM.isPending ? "Слияние песочниц" : "Предпросмотр слияния"}</strong>
              <span>
                {mergeM.isPending
                  ? `Копируем события из ${selectedIds.length} источников…`
                  : `Сверяем дубликаты по ${selectedIds.length} песочницам…`}
              </span>
            </div>
            <div className="massProgressTrack" aria-hidden="true">
              <div className="massProgressBar" />
            </div>
          </div>
        )}
      </div>
      <div className="modalFooter">
        <button type="button" className="btn" onClick={onClose} disabled={mergeM.isPending}>
          Отмена
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => previewM.mutate()}
          disabled={!canPreview}
        >
          {previewM.isPending ? "Проверяем…" : "Предпросмотр"}
        </button>
        <button
          type="button"
          className="btn btnPrimary"
          onClick={() => mergeM.mutate()}
          disabled={!canMerge}
        >
          {mergeM.isPending ? "Сливаем…" : "Создать слияние"}
        </button>
      </div>
    </ModalShell>
  );
}

function CreateSandboxModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("Моя песочница");
  const [description, setDescription] = useState("");
  /** "empty" | "prod" | sandboxId */
  const [sourceKey, setSourceKey] = useState("prod");
  const [scope, setScope] = useState<CopyScope>("full");
  const [from, setFrom] = useState<string>(() => toInputLocal(new Date()));
  const [to, setTo] = useState<string>(() => toInputLocal(new Date(Date.now() + 365 * 24 * 60 * 60 * 1000)));

  const sandboxesQ = useQuery<SandboxSummary[]>({
    queryKey: ["sandboxes", "mine"],
    queryFn: () => apiGet<SandboxSummary[]>("/api/sandboxes"),
    staleTime: 5_000
  });
  // GET /api/sandboxes уже отдаёт только доступные пользователю; архив не предлагаем как источник.
  const sourceOptions = useMemo(
    () => (sandboxesQ.data ?? []).filter((s) => !sandboxIsArchived(s)),
    [sandboxesQ.data]
  );

  const isEmpty = sourceKey === "empty";
  const copyEnabled = !isEmpty;
  const rangeEnabled = copyEnabled && scope === "range";

  const createM = useMutation({
    mutationFn: async () => {
      const payload: any = { name: name.trim(), description: description.trim() || undefined };
      if (sourceKey === "empty") {
        payload.copyFrom = "empty";
      } else if (sourceKey === "prod") {
        payload.copyFrom =
          scope === "full"
            ? "prod"
            : { source: "prod", from: fromInputLocal(from).toISOString(), to: fromInputLocal(to).toISOString() };
      } else {
        payload.copyFrom =
          scope === "full"
            ? { source: "sandbox", sandboxId: sourceKey }
            : {
                source: "sandbox",
                sandboxId: sourceKey,
                from: fromInputLocal(from).toISOString(),
                to: fromInputLocal(to).toISOString()
              };
      }
      return await apiPost<{ ok: boolean; sandbox: { id: string; name: string }; copied: any }>("/api/sandboxes", payload);
    },
    onSuccess: (res) => {
      setActiveSandboxId(res.sandbox.id);
      void qc.invalidateQueries({ queryKey: ["sandboxes"] });
      void qc.invalidateQueries();
      onClose();
    }
  });

  return (
    <ModalShell title="Создать песочницу" onClose={() => !createM.isPending && onClose()}>
      <div className="modalBody sandboxModalBody">
        <label className="refLabel">
          <span>Название</span>
          <input className="refInput" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </label>
        <label className="refLabel">
          <span>Описание (необязательно)</span>
          <textarea className="refInput" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} />
        </label>

        <label className="refLabel">
          <span>Источник</span>
          <select className="refInput" value={sourceKey} onChange={(e) => setSourceKey(e.target.value)}>
            <option value="empty">Пустая (без копирования)</option>
            <option value="prod">Рабочий контур</option>
            {sourceOptions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.eventCount})
              </option>
            ))}
          </select>
        </label>

        <div className={`refLabel${copyEnabled ? "" : " sandboxFieldDisabled"}`}>
          <span>Объём копирования</span>
          <div className="sandboxModeRow">
            <label className={`sandboxModeOption${copyEnabled ? "" : " isDisabled"}`}>
              <input
                type="radio"
                checked={scope === "full"}
                onChange={() => setScope("full")}
                disabled={!copyEnabled}
              />
              <div>
                <b>Целиком</b>
                <div className="muted small">Все события и связанные записи</div>
              </div>
            </label>
            <label className={`sandboxModeOption${copyEnabled ? "" : " isDisabled"}`}>
              <input
                type="radio"
                checked={scope === "range"}
                onChange={() => setScope("range")}
                disabled={!copyEnabled}
              />
              <div>
                <b>Диапазон дат</b>
                <div className="muted small">Только события, пересекающие период</div>
              </div>
            </label>
          </div>
        </div>

        <div className={`sandboxRangeRow${rangeEnabled ? "" : " sandboxFieldDisabled"}`}>
          <label className="refLabel">
            <span>С</span>
            <input
              className="refInput"
              type="datetime-local"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              disabled={!rangeEnabled}
            />
          </label>
          <label className="refLabel">
            <span>По</span>
            <input
              className="refInput"
              type="datetime-local"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              disabled={!rangeEnabled}
            />
          </label>
        </div>

        {createM.isError ? <div className="errorMsg">{String((createM.error as Error)?.message ?? createM.error)}</div> : null}
      </div>
      <div className="modalFooter">
        <button type="button" className="btn" onClick={onClose} disabled={createM.isPending}>Отмена</button>
        <button
          type="button"
          className="btn btnPrimary"
          onClick={() => createM.mutate()}
          disabled={createM.isPending || !name.trim()}
        >
          {createM.isPending ? "Создаём…" : "Создать"}
        </button>
      </div>
    </ModalShell>
  );
}

function RenameSandboxModal({ sandbox, onClose }: { sandbox: SandboxSummary; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(sandbox.name);
  const [description, setDescription] = useState(sandbox.description ?? "");
  const saveM = useMutation({
    mutationFn: () => apiPatch(`/api/sandboxes/${sandbox.id}`, { name: name.trim(), description: description.trim() || null }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["sandboxes"] });
      onClose();
    }
  });
  return (
    <ModalShell title={`Переименовать «${sandbox.name}»`} onClose={() => !saveM.isPending && onClose()}>
      <div className="modalBody sandboxModalBody">
        <label className="refLabel">
          <span>Название</span>
          <input className="refInput" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </label>
        <label className="refLabel">
          <span>Описание</span>
          <textarea className="refInput" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} />
        </label>
        {saveM.isError ? <div className="errorMsg">{String((saveM.error as Error)?.message ?? saveM.error)}</div> : null}
      </div>
      <div className="modalFooter">
        <button type="button" className="btn" onClick={onClose} disabled={saveM.isPending}>Отмена</button>
        <button type="button" className="btn btnPrimary" onClick={() => saveM.mutate()} disabled={saveM.isPending || !name.trim()}>
          Сохранить
        </button>
      </div>
    </ModalShell>
  );
}

function ShareSandboxModal({ sandbox, onClose }: { sandbox: SandboxSummary; onClose: () => void }) {
  const qc = useQueryClient();
  const [shareUsers, setShareUsers] = useState<DirectoryUser[]>([]);
  const [role, setRole] = useState<"EDITOR" | "VIEWER">("EDITOR");

  const shareAllM = useMutation({
    mutationFn: (nextRole: "EDITOR" | "VIEWER" | null) =>
      apiPatch(`/api/sandboxes/${sandbox.id}`, { sharedWithAllRole: nextRole }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["sandboxes"] });
    }
  });

  const addM = useMutation({
    mutationFn: async () => {
      if (shareUsers.length === 0) throw new Error("Выберите пользователей");
      const people = shareUsers.filter((user) => !isAllUsersShare(user));
      if (shareUsers.some(isAllUsersShare)) {
        await apiPatch(`/api/sandboxes/${sandbox.id}`, { sharedWithAllRole: role });
      }
      if (people.length) {
        await grantAccessToUsers(people, (user) =>
          apiPost(`/api/sandboxes/${sandbox.id}/members`, { email: user.email, role })
        );
      }
    },
    onSuccess: () => setShareUsers([]),
    onError: (err) => {
      const ids = (err as { failedIds?: string[] }).failedIds;
      if (ids?.length) setShareUsers((prev) => prev.filter((user) => ids.includes(user.id)));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["sandboxes"] });
    }
  });

  const removeM = useMutation({
    mutationFn: (userId: string) => apiDelete(`/api/sandboxes/${sandbox.id}/members/${userId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["sandboxes"] });
    }
  });

  return (
    <ModalShell title={`Поделиться «${sandbox.name}»`} onClose={onClose}>
      <div className="modalBody sandboxModalBody">
        <div className="sandboxShareAddRow">
          <UserSharePicker
            value={shareUsers.map((user) => user.id)}
            onChange={setShareUsers}
            placeholder="Выберите пользователей"
          />
          <select className="refInput" value={role} onChange={(e) => setRole(e.target.value as "EDITOR" | "VIEWER")}>
            <option value="EDITOR">Редактор</option>
            <option value="VIEWER">Наблюдатель</option>
          </select>
          <button type="button" className="btn btnPrimary" onClick={() => addM.mutate()} disabled={addM.isPending || shareUsers.length === 0}>
            Добавить
          </button>
        </div>
        {addM.isError ? <div className="errorMsg">{String((addM.error as Error)?.message ?? addM.error)}</div> : null}
        <p className="muted small shareAccessHint">
          «Все пользователи» открывает доступ каждому, включая новых. Роль конкретного человека заменяет её: всем можно дать просмотр, а отдельным — редактирование.
        </p>

        <div className="sandboxMembersList">
          <div className="sandboxMembersHead">
            <div>Участник</div>
            <div>Роль</div>
            <div></div>
          </div>
          <div className="sandboxMembersRow">
            <div>{sandbox.owner.displayName ?? sandbox.owner.email}</div>
            <div><span className="sandboxRoleBadge">Владелец</span></div>
            <div></div>
          </div>
          {sandbox.sharedWithAllRole ? (
            <div className="sandboxMembersRow">
              <div>Все пользователи</div>
              <div><span className="sandboxRoleBadge">{sandbox.sharedWithAllRole === "EDITOR" ? "Редактор" : "Наблюдатель"}</span></div>
              <div>
                <button type="button" className="btn btnDanger btnSmall" onClick={() => shareAllM.mutate(null)} disabled={shareAllM.isPending}>
                  Убрать
                </button>
              </div>
            </div>
          ) : null}
          {shareAllM.isError ? <div className="errorMsg">{String((shareAllM.error as Error)?.message ?? shareAllM.error)}</div> : null}
          {sandbox.members.length === 0 && !sandbox.sharedWithAllRole ? (
            <div className="sandboxMembersEmpty muted">Ещё нет участников</div>
          ) : (
            sandbox.members.map((m) => (
              <div key={m.userId} className="sandboxMembersRow">
                <div>{m.displayName ?? m.email}</div>
                <div><span className="sandboxRoleBadge">{m.role === "EDITOR" ? "Редактор" : "Наблюдатель"}</span></div>
                <div>
                  <button type="button" className="btn btnDanger btnSmall" onClick={() => removeM.mutate(m.userId)} disabled={removeM.isPending}>
                    Убрать
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
      <div className="modalFooter">
        <button type="button" className="btn" onClick={onClose}>Закрыть</button>
      </div>
    </ModalShell>
  );
}

function ModalShell({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="modalBackdrop" onMouseDown={onClose}>
      <div className="modalWindow sandboxModal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modalHeader">
          <div className="modalTitle">{title}</div>
          <button type="button" className="modalClose" aria-label="Закрыть" onClick={onClose}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

type DiffItem = {
  sandboxEventId: string;
  title: string;
  aircraftLabel: string;
  eventTypeName: string | null;
  hangarName: string | null;
  standCode: string | null;
  startAt: string;
  endAt: string;
  status: "PENDING_EXECUTOR_APPROVAL" | "PENDING_CUSTOMER_APPROVAL" | "APPROVED_BY_EXECUTOR" | "APPROVED_BY_CUSTOMER" | "IN_PROGRESS" | "DONE" | "CANCELLED" | "DELETED";
  category: "newOnly" | "conflictSameStand" | "cancelled";
  conflicts: Array<{ prodEventId: string; title: string; aircraftLabel: string; standCode: string | null; startAt: string; endAt: string }>;
};

type DiffResponse = {
  ok: boolean;
  range: { from: string; to: string };
  summary: { total: number; newOnly: number; conflictSameStand: number; cancelled: number; prodEventsInRange: number };
  items: DiffItem[];
};

function PromoteSandboxModal({
  sandbox,
  onClose,
  canDeleteProd
}: {
  sandbox: SandboxSummary;
  onClose: () => void;
  canDeleteProd: boolean;
}) {
  const qc = useQueryClient();
  const [from, setFrom] = useState<string>(() => toInputLocal(new Date()));
  const [to, setTo] = useState<string>(() => toInputLocal(new Date(Date.now() + 90 * 24 * 60 * 60 * 1000)));
  const [deleteProd, setDeleteProd] = useState(false);
  const [deleteConfirmed, setDeleteConfirmed] = useState(false);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [diff, setDiff] = useState<DiffResponse | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewPending, setPreviewPending] = useState(false);
  const [page, setPage] = useState(0);
  const selectAllRef = useRef<HTMLInputElement | null>(null);
  const pageSize = 80;

  const loadDiff = async () => {
    setPreviewError(null);
    setPreviewPending(true);
    try {
      const fromIso = fromInputLocal(from).toISOString();
      const toIso = fromInputLocal(to).toISOString();
      const data = await apiGet<DiffResponse>(`/api/sandboxes/${sandbox.id}/diff?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`);
      setDiff(data);
      setSelected(defaultPromoteSelection(data.items));
      setPage(0);
    } catch (e: any) {
      setPreviewError(String(e?.message ?? e));
      setDiff(null);
    } finally {
      setPreviewPending(false);
    }
  };

  const promoteM = useMutation({
    mutationFn: async () => {
      const items = (diff?.items ?? [])
        .filter((it) => promoteEventSelectable(it.category) && selected[it.sandboxEventId])
        .map((it) => ({
          sandboxEventId: it.sandboxEventId,
          action: "add" as const
        }));
      return await apiPost<{ ok: boolean; promoted: number; deletedProd: number; createdReservations: number; createdTows: number }>(
        `/api/sandboxes/${sandbox.id}/promote`,
        {
          from: fromInputLocal(from).toISOString(),
          to: fromInputLocal(to).toISOString(),
          items,
          deleteProdInRange: canDeleteProd && deleteProd && deleteConfirmed
        }
      );
    },
    onSuccess: (res) => {
      void qc.invalidateQueries();
      alert(`Готово. Добавлено событий: ${res.promoted}${res.deletedProd ? ", удалено из прода: " + res.deletedProd : ""}.`);
      onClose();
    }
  });

  const selectedCount = useMemo(() => Object.values(selected).filter(Boolean).length, [selected]);
  const selectableItems = useMemo(
    () => (diff?.items ?? []).filter((item) => promoteEventSelectable(item.category)),
    [diff]
  );
  const allSelectableSelected =
    selectableItems.length > 0 && selectableItems.every((item) => selected[item.sandboxEventId]);
  const someSelectableSelected = selectableItems.some((item) => selected[item.sandboxEventId]);
  const pageCount = Math.max(1, Math.ceil((diff?.items.length ?? 0) / pageSize));
  const pageItems = (diff?.items ?? []).slice(page * pageSize, page * pageSize + pageSize);

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelectableSelected && !allSelectableSelected;
  }, [someSelectableSelected, allSelectableSelected]);

  return (
    <ModalShell title={`Перенести «${sandbox.name}» в рабочий контур`} onClose={() => !promoteM.isPending && onClose()}>
      <div className="modalBody sandboxModalBody sandboxPromoteBody">
        <div className="sandboxRangeRow">
          <label className="refLabel">
            <span>С</span>
            <input className="refInput" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="refLabel">
            <span>По</span>
            <input className="refInput" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <button type="button" className="btn btnPrimary" onClick={() => void loadDiff()} disabled={previewPending || promoteM.isPending}>
            {previewPending ? "Загружаем…" : "Загрузить предпросмотр"}
          </button>
        </div>

        {previewError ? <div className="errorMsg">{previewError}</div> : null}

        {diff ? (
          <>
            <div className="sandboxPromoteSummary">
              <span className="sandboxPromoteChip new">Новые: {diff.summary.newOnly}</span>
              <span className="sandboxPromoteChip conflict">Конфликт места: {diff.summary.conflictSameStand}</span>
              <span className="sandboxPromoteChip cancelled">Отменено: {diff.summary.cancelled}</span>
              <span className="sandboxPromoteChip neutral">В проде за период: {diff.summary.prodEventsInRange}</span>
              <span className="sandboxPromoteChip selected">Выбрано: {selectedCount}</span>
            </div>

            <label className="sandboxPromoteSelectAll">
              <input
                ref={selectAllRef}
                type="checkbox"
                checked={allSelectableSelected}
                disabled={selectableItems.length === 0 || promoteM.isPending}
                onChange={(e) => setSelected(selectAllPromoteEvents(diff.items, e.target.checked))}
              />
              <span>Выделить все</span>
              <span className="muted small">Новые и отменённые события. Конфликт места перенести нельзя.</span>
            </label>

            <div className="sandboxPromoteTableWrap">
              <table className="sandboxPromoteTable">
                <thead>
                  <tr>
                    <th style={{ width: 30 }}></th>
                    <th>Тип</th>
                    <th>Название</th>
                    <th>Борт</th>
                    <th>Ангар / Место</th>
                    <th>Период</th>
                    <th>Конфликты</th>
                  </tr>
                </thead>
                <tbody>
                  {diff.items.length === 0 ? (
                    <tr><td colSpan={7} className="muted">Нет событий в песочнице за выбранный период</td></tr>
                  ) : null}
                  {pageItems.map((it) => (
                    <tr
                      key={it.sandboxEventId}
                      className={
                        it.category === "conflictSameStand"
                          ? "rowConflict"
                          : it.category === "cancelled"
                            ? "rowCancelled"
                            : ""
                      }
                    >
                      <td>
                        <input
                          type="checkbox"
                          checked={promoteEventSelectable(it.category) && Boolean(selected[it.sandboxEventId])}
                          disabled={!promoteEventSelectable(it.category) || promoteM.isPending}
                          onChange={(e) => setSelected((prev) => ({ ...prev, [it.sandboxEventId]: e.target.checked }))}
                        />
                      </td>
                      <td>
                        {it.category === "newOnly" ? (
                          <span className="badge ok">новое</span>
                        ) : it.category === "cancelled" ? (
                          <span className="badge neutral">отменено</span>
                        ) : (
                          <span className="badge warn">конфликт места</span>
                        )}
                      </td>
                      <td>
                        {it.title}
                        <div className="muted small">
                          {it.eventTypeName ?? ""}{it.category === "cancelled" ? " · можно выбрать вручную или через «Выделить все»" : ""}
                        </div>
                      </td>
                      <td>{it.aircraftLabel}</td>
                      <td>{it.hangarName ?? "—"}{it.standCode ? ` / ${it.standCode}` : ""}</td>
                      <td>{formatDate(it.startAt)}<br />{formatDate(it.endAt)}</td>
                      <td>
                        {it.conflicts.length === 0 ? "—" : (
                          <ul className="sandboxPromoteConflicts">
                            {it.conflicts.map((c) => (
                              <li key={c.prodEventId}>{c.title} ({c.aircraftLabel}) · место {c.standCode ?? "—"}</li>
                            ))}
                          </ul>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {diff.items.length > pageSize ? (
              <div className="sandboxPromotePager">
                <button type="button" className="btn btnSmall" disabled={page === 0} onClick={() => setPage((value) => Math.max(0, value - 1))}>
                  Назад
                </button>
                <span className="muted small">
                  {page * pageSize + 1}–{Math.min(diff.items.length, (page + 1) * pageSize)} из {diff.items.length}
                </span>
                <button
                  type="button"
                  className="btn btnSmall"
                  disabled={page + 1 >= pageCount}
                  onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))}
                >
                  Дальше
                </button>
              </div>
            ) : null}

            <div className="sandboxPromoteDangerZone">
              {canDeleteProd ? (
                <>
                  <SwitchToggle
                    checked={deleteProd}
                    onChange={(v) => {
                      setDeleteProd(v);
                      setDeleteConfirmed(false);
                    }}
                    label="Удалить события рабочего контура за период перед переносом"
                  />
                  {deleteProd ? (
                    <SwitchToggle
                      checked={deleteConfirmed}
                      onChange={setDeleteConfirmed}
                      label={`Я понимаю, что это необратимо удалит ${diff.summary.prodEventsInRange} событий из прода.`}
                    />
                  ) : null}
                </>
              ) : (
                <div className="muted small">
                  Удаление событий рабочего контура за период доступно только главному администратору.
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="muted">Нажмите «Загрузить предпросмотр», чтобы посмотреть, что будет перенесено.</div>
        )}

        {promoteM.isError ? <div className="errorMsg">{String((promoteM.error as Error)?.message ?? promoteM.error)}</div> : null}
      </div>
      <div className="modalFooter">
        <button type="button" className="btn" onClick={onClose} disabled={promoteM.isPending}>Отмена</button>
        <button
          type="button"
          className="btn btnPrimary"
          onClick={() => promoteM.mutate()}
          disabled={
            promoteM.isPending || !diff || selectedCount === 0 || (deleteProd && !deleteConfirmed)
          }
        >
          {promoteM.isPending ? "Переносим…" : `Применить (${selectedCount})`}
        </button>
      </div>
    </ModalShell>
  );
}
