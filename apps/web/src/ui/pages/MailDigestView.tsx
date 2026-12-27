import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPost, apiPut } from "../../lib/api";
import { isValidDateInput } from "../../lib/dateInput";
import {
  defaultDigestSelection,
  digestKindFullySelected,
  selectedDigestEventIds,
  setDigestSelectionAll,
  setDigestSelectionByKind,
  type DigestSelectKind
} from "../../lib/mailDigestSelect";
import { digestRowMatchesQuery, renderDigestLetter } from "../../lib/mailDigestRender";
import { composeOutgoingLetter } from "../../lib/mailLetter";
import { resolveFieldPick, suggestFieldPick } from "../../lib/reportFieldPick";
import { authMe } from "../auth/authApi";
import { DraftNumberInput } from "../components/DraftNumberInput";
import { TowRegistryMailPanel } from "./TowRegistryMailPanel";
import { SwitchToggle } from "../components/SwitchToggle";

type PeriodMode = "today" | "last1" | "last7" | "last30" | "custom";
type ScheduleMode = "manual" | "daily" | "weekly" | "monthly" | "trigger";
type MailSource = "plan" | "tows";
type WizardTab = "what" | "when" | "who";
type PageTab = "variants" | "history" | "registry";
type SendStatus = "SENT" | "FAILED" | "EMPTY";

type DigestColumnDef = { key: string; label: string; hint: string };

type MailVariant = {
  id: string;
  name: string;
  subjectTemplate: string;
  description: string;
  recipients: string[];
  periodMode: PeriodMode;
  periodCustomFrom: string | null;
  periodCustomTo: string | null;
  scheduleMode: ScheduleMode;
  source?: MailSource;
  scheduleTime: string;
  scheduleWeekdays: number[];
  scheduleMonthDay: number;
  isActive: boolean;
  lastAutoSentAt: string | null;
  columns: string[];
  createdAt: string;
  updatedAt: string;
  lastSendAt?: string | null;
  lastSendStatus?: string | null;
  lastSendTarget?: string | null;
};

type MailList = {
  smtpReady: boolean;
  mailFrom: string | null;
  columnCatalog: DigestColumnDef[];
  sentCount: number;
  variants: MailVariant[];
};

type DigestOrigin = "manual" | "import" | "mass" | "system" | "sandbox";

type DigestPreviewRow = {
  eventId: string;
  kind: DigestSelectKind;
  operatorCode: string;
  operatorLabel: string;
  aircraftTypeName: string;
  aircraftTypeCode: string;
  aircraftName: string;
  aircraftCode: string;
  title: string;
  detail: string;
  period: string;
  previous: string;
  actors: string[];
  changedAt: string;
  origin?: DigestOrigin;
};

type MailPreview = {
  text: string;
  html: string;
  stats: {
    operators: number;
    prolonged: number;
    cancelled: number;
    added: number;
    otherChanges: number;
    audits: number;
  };
  rows?: DigestPreviewRow[];
  actors?: string[];
};

type HistoryItem = {
  id: string;
  createdAt: string;
  variantId: string | null;
  variantName: string | null;
  status: string;
  target: string;
  actorEmail: string | null;
  recipients: string[];
  subject: string;
  error: string | null;
  stats: (MailPreview["stats"] & { rows?: number }) | { rows?: number } | null;
  periodFrom: string | null;
  periodTo: string | null;
};

const WEEKDAYS: { id: number; label: string }[] = [
  { id: 1, label: "Пн" },
  { id: 2, label: "Вт" },
  { id: 3, label: "Ср" },
  { id: 4, label: "Чт" },
  { id: 5, label: "Пт" },
  { id: 6, label: "Сб" },
  { id: 7, label: "Вс" }
];

const PERIODS: { id: PeriodMode; title: string; hint: string }[] = [
  { id: "today", title: "За сегодня", hint: "Календарный день по Москве" },
  { id: "last1", title: "За вчера", hint: "Календарный день по Москве" },
  { id: "last7", title: "За 7 дней", hint: "Включая сегодня" },
  { id: "last30", title: "За 30 дней", hint: "Включая сегодня" },
  { id: "custom", title: "Произвольный период", hint: "Конкретный день или свой отрезок" }
];

const DIGEST_ORIGINS: { id: DigestOrigin; title: string; hint: string }[] = [
  { id: "manual", title: "Ручные", hint: "Правки планировщиков в карточке и на Гантте" },
  { id: "import", title: "Импорт", hint: "События из Excel, в том числе миграция" },
  { id: "mass", title: "Массовое", hint: "Создание и сдвиги массового планирования" },
  { id: "sandbox", title: "Песочница", hint: "Перенос, копия и слияние" },
  { id: "system", title: "Система", hint: "Автоматические переводы статусов" }
];

const DEFAULT_DIGEST_ORIGINS: DigestOrigin[] = ["manual", "import", "mass", "sandbox"];
const ALL_DIGEST_ORIGINS: DigestOrigin[] = DIGEST_ORIGINS.map((item) => item.id);

function sameOrigins(a: DigestOrigin[], b: DigestOrigin[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((id) => b.includes(id));
}

const KIND_PICK: { id: DigestSelectKind; label: string }[] = [
  { id: "added", label: "Добавлено" },
  { id: "moved", label: "Перенос" },
  { id: "cancelled", label: "Отменено" }
];

const DEFAULT_COLUMNS = ["kind", "aircraftType", "aircraft", "title", "detail", "previous"];
const FALLBACK_CATALOG: DigestColumnDef[] = [
  { key: "kind", label: "Тип изменения", hint: "Добавлено, перенос или отменено" },
  { key: "operator", label: "Оператор", hint: "Колонка; блоки письма по-прежнему группируются по оператору" },
  { key: "aircraftType", label: "Тип ВС", hint: "Название типа, не код ICAO" },
  { key: "aircraftTypeCode", label: "Код типа ВС", hint: "ICAO" },
  { key: "aircraft", label: "Борт", hint: "Название — бортовой номер" },
  { key: "aircraftCode", label: "Код борта", hint: "Серийный номер" },
  { key: "title", label: "Работы", hint: "Название события" },
  { key: "detail", label: "Изменение", hint: "Что изменилось в периоде" },
  { key: "period", label: "Период", hint: "Даты события" },
  { key: "previous", label: "Ранее", hint: "Предыдущие даты" }
];

const LS_VARIANT = "mailDigest:selectedVariantId";
const LS_TAB = "mailDigest:pageTab";

function defaultCustomDates(): { from: string; to: string } {
  const to = new Date();
  const from = new Date(to);
  from.setDate(from.getDate() - 7);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { from: iso(from), to: iso(to) };
}

function isEmail(v: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());
}

function formatMsk(iso: string): string {
  return new Date(iso).toLocaleString("ru-RU", {
    timeZone: "Europe/Moscow",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function formatMskDay(iso: string): string {
  return new Date(iso).toLocaleDateString("ru-RU", {
    timeZone: "Europe/Moscow",
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  });
}

function statusLabel(status: string): string {
  if (status === "SENT") return "Отправлено";
  if (status === "EMPTY") return "Нет изменений";
  if (status === "FAILED") return "Ошибка";
  return status;
}

function targetLabel(target: string): string {
  if (target === "self") return "Себе";
  if (target === "schedule") return "По расписанию";
  if (target === "trigger") return "По триггеру";
  return "Вручную всем";
}

function scheduleLabel(v: Pick<MailVariant, "scheduleMode" | "scheduleTime" | "scheduleWeekdays" | "scheduleMonthDay">): string {
  if (v.scheduleMode === "manual") return "Вручную";
  if (v.scheduleMode === "trigger") return "По триггеру";
  if (v.scheduleMode === "daily") return `Каждый день · ${v.scheduleTime}`;
  if (v.scheduleMode === "weekly") {
    const days = v.scheduleWeekdays.map((id) => WEEKDAYS.find((d) => d.id === id)?.label ?? id).join(", ");
    return `${days || "Дни не выбраны"} · ${v.scheduleTime}`;
  }
  return `${v.scheduleMonthDay} число · ${v.scheduleTime}`;
}

function readLs(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLs(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

function copyName(name: string): string {
  const base = name.replace(/\s*\(копия(?: \d+)?\)\s*$/i, "").trim() || "Рассылка";
  return `${base} (копия)`;
}

export function MailDigestView() {
  const qc = useQueryClient();
  const customDefaults = useMemo(() => defaultCustomDates(), []);
  const [pageTab, setPageTab] = useState<PageTab>(() => {
    const saved = readLs(LS_TAB);
    return saved === "history" || saved === "registry" ? saved : "variants";
  });
  const [wizardTab, setWizardTab] = useState<WizardTab>("what");
  const [selectedId, setSelectedId] = useState<string | null>(() => readLs(LS_VARIANT));
  const [hydratedId, setHydratedId] = useState<string | null>(null);
  const [name, setName] = useState("Изменения плана ТО");
  const [description, setDescription] = useState("");
  const [periodMode, setPeriodMode] = useState<PeriodMode>("last7");
  const [fromDate, setFromDate] = useState(customDefaults.from);
  const [toDate, setToDate] = useState(customDefaults.to);
  const [scheduleMode, setScheduleMode] = useState<ScheduleMode>("manual");
  const [source, setSource] = useState<MailSource>("plan");
  const [scheduleTime, setScheduleTime] = useState("09:00");
  const [weekdays, setWeekdays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [monthDay, setMonthDay] = useState(1);
  const [isActive, setIsActive] = useState(true);
  const [recipients, setRecipients] = useState<string[]>([]);
  const [columns, setColumns] = useState<string[]>(DEFAULT_COLUMNS);
  const [columnDraft, setColumnDraft] = useState("");
  const [columnPickOpen, setColumnPickOpen] = useState(false);
  const [columnPickIndex, setColumnPickIndex] = useState(0);
  const [emailDraft, setEmailDraft] = useState("");
  const [previewText, setPreviewText] = useState("");
  const [previewHtml, setPreviewHtml] = useState("");
  const [draftText, setDraftText] = useState("");
  const [textDirty, setTextDirty] = useState(false);
  const [letterNote, setLetterNote] = useState("");
  const [previewReady, setPreviewReady] = useState(false);
  const [previewStats, setPreviewStats] = useState<MailPreview["stats"] | null>(null);
  const [previewRows, setPreviewRows] = useState<DigestPreviewRow[]>([]);
  const [previewActors, setPreviewActors] = useState<string[]>([]);
  const [rowSelected, setRowSelected] = useState<Record<string, boolean>>({});
  const [mineOnly, setMineOnly] = useState(false);
  const [origins, setOrigins] = useState<DigestOrigin[]>(DEFAULT_DIGEST_ORIGINS);
  const [actorFilter, setActorFilter] = useState<string[] | null>(null);
  const [pickQuery, setPickQuery] = useState("");
  const [sendMenu, setSendMenu] = useState(false);
  const [histStatus, setHistStatus] = useState<SendStatus | "all">("all");
  const [histChannel, setHistChannel] = useState<"all" | "manual" | "schedule" | "trigger">("all");
  const [histVariantId, setHistVariantId] = useState<string>("all");

  const meQ = useQuery({ queryKey: ["auth", "me"], queryFn: () => authMe(), retry: 0, staleTime: 60_000 });
  const myEmail = meQ.data && meQ.data.ok ? meQ.data.user.email : "";

  const listQ = useQuery({
    queryKey: ["mail-digest", "list"],
    queryFn: () => apiGet<MailList>("/api/mail-digest")
  });

  const variants = listQ.data?.variants ?? [];
  const selected = variants.find((v) => v.id === selectedId) ?? (!selectedId ? variants[0] ?? null : null);
  const selectedVariantId = selected?.id ?? null;

  useEffect(() => {
    const list = listQ.data?.variants;
    if (!list) return;
    if (selectedId && list.some((v) => v.id === selectedId)) return;
    if (selectedId && listQ.isFetching) return;
    const next = list[0]?.id ?? null;
    setSelectedId(next);
    if (next) writeLs(LS_VARIANT, next);
  }, [listQ.data, listQ.isFetching, selectedId]);

  const historyQ = useQuery({
    queryKey: ["mail-digest", "history", histStatus, histChannel, histVariantId],
    queryFn: () => {
      const q = new URLSearchParams();
      q.set("limit", "120");
      if (histStatus !== "all") q.set("status", histStatus);
      if (histChannel !== "all") q.set("target", histChannel);
      if (histVariantId !== "all") q.set("variantId", histVariantId);
      return apiGet<{ items: HistoryItem[] }>(`/api/mail-digest/history?${q.toString()}`);
    },
    enabled: pageTab === "history"
  });

  useEffect(() => {
    if (!selected || hydratedId === selected.id) return;
    setName(selected.name || selected.subjectTemplate || "Изменения плана ТО");
    setDescription(selected.description || "");
    setPeriodMode(selected.periodMode || "last7");
    setFromDate(selected.periodCustomFrom || customDefaults.from);
    setToDate(selected.periodCustomTo || customDefaults.to);
    setScheduleMode(selected.scheduleMode || "manual");
    setSource(selected.source || "plan");
    setScheduleTime(selected.scheduleTime || "09:00");
    setWeekdays(selected.scheduleWeekdays?.length ? selected.scheduleWeekdays : [1, 2, 3, 4, 5]);
    setMonthDay(selected.scheduleMonthDay || 1);
    setIsActive(selected.isActive);
    setRecipients(selected.recipients);
    setColumns(selected.columns?.length ? selected.columns : DEFAULT_COLUMNS);
    setPreviewText("");
    setPreviewHtml("");
    setDraftText("");
    setTextDirty(false);
    setLetterNote("");
    setPreviewReady(false);
    setPreviewStats(null);
    setPreviewRows([]);
    setPreviewActors([]);
    setRowSelected({});
    setMineOnly(false);
    setOrigins(DEFAULT_DIGEST_ORIGINS);
    setActorFilter(null);
    setPickQuery("");
    setHydratedId(selected.id);
  }, [selected, hydratedId, customDefaults]);

  const resetPreview = () => {
    setPreviewText("");
    setPreviewHtml("");
    setDraftText("");
    setTextDirty(false);
    setPreviewReady(false);
    setPreviewStats(null);
    setPreviewRows([]);
    setPreviewActors([]);
    setRowSelected({});
    setActorFilter(null);
    setPickQuery("");
  };

  const digestFilterPayload = (opts?: { eventIds?: string[]; actors?: string[] | null }) => {
    const actors = opts?.actors === undefined ? actorFilter : opts.actors;
    return {
      mineOnly: mineOnly || undefined,
      actors: !mineOnly && actors ? actors : undefined,
      origins,
      eventIds: opts?.eventIds
    };
  };

  const periodPayload = (opts?: { eventIds?: string[]; actors?: string[] | null }) => {
    if (periodMode === "custom" && (!isValidDateInput(fromDate) || !isValidDateInput(toDate))) {
      throw new Error("Укажите корректный период");
    }
    return {
      periodMode,
      customFrom: fromDate,
      customTo: toDate,
      columns,
      ...digestFilterPayload(opts)
    };
  };

  const composePayload = () => {
    const scheduled = scheduleMode !== "manual";
    const title = name.trim() || "Изменения плана ТО";
    return {
      name: title,
      subjectTemplate: title,
      description: description.trim() || null,
      recipients,
      periodMode: scheduled && periodMode === "custom" ? "last7" : periodMode,
      periodCustomFrom: fromDate || null,
      periodCustomTo: toDate || null,
      scheduleMode,
      source,
      scheduleTime,
      scheduleWeekdays: weekdays,
      scheduleMonthDay: monthDay,
      isActive,
      columns
    };
  };

  const saveComposeM = useMutation({
    mutationFn: () => {
      if (!selectedVariantId) throw new Error("Сначала создайте вариант рассылки");
      return apiPut<MailVariant>(`/api/mail-digest/${selectedVariantId}`, composePayload());
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["mail-digest", "list"] });
    }
  });

  const createM = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiPost<MailVariant>("/api/mail-digest", body),
    onSuccess: async (row) => {
      setSelectedId(row.id);
      setHydratedId(null);
      writeLs(LS_VARIANT, row.id);
      setPageTab("variants");
      writeLs(LS_TAB, "variants");
      qc.setQueryData<MailList>(["mail-digest", "list"], (prev) => {
        if (!prev) return prev;
        const next: MailVariant = {
          ...row,
          lastSendAt: null,
          lastSendStatus: null,
          lastSendTarget: null
        };
        return { ...prev, variants: [next, ...prev.variants.filter((v) => v.id !== row.id)] };
      });
      await qc.invalidateQueries({ queryKey: ["mail-digest", "list"] });
    }
  });

  const deleteM = useMutation({
    mutationFn: (id: string) => apiDelete(`/api/mail-digest/${id}`),
    onSuccess: async (_d, id) => {
      if (selectedId === id) {
        setSelectedId(null);
        setHydratedId(null);
      }
      await qc.invalidateQueries({ queryKey: ["mail-digest"] });
    }
  });

  const applyPreviewLetter = (res: MailPreview) => {
    setPreviewText(res.text);
    setPreviewHtml(res.html);
    setDraftText(res.text);
    setTextDirty(false);
    setPreviewReady(true);
    setPreviewStats(res.stats);
  };

  const previewM = useMutation({
    mutationFn: (opts?: { eventIds?: string[]; actors?: string[] | null; keepCatalog?: boolean; keepActors?: boolean }) => {
      if (!selectedVariantId) throw new Error("Сначала создайте вариант рассылки");
      return apiPost<MailPreview>(`/api/mail-digest/${selectedVariantId}/preview`, periodPayload(opts)).then((res) => ({
        res,
        keepCatalog: Boolean(opts?.keepCatalog),
        keepActors: Boolean(opts?.keepActors)
      }));
    },
    onSuccess: ({ res, keepCatalog, keepActors }) => {
      applyPreviewLetter(res);
      if (!keepActors) setPreviewActors(res.actors ?? []);
      if (keepCatalog) return;
      const rows = res.rows ?? [];
      setPreviewRows(rows);
      setRowSelected(defaultDigestSelection(rows));
    }
  });

  const refreshLetterForSelection = (nextSelected: Record<string, boolean>, rows = previewRows) => {
    setRowSelected(nextSelected);
    const selectedRows = rows.filter((row) => nextSelected[row.eventId]);
    const rendered = renderDigestLetter(selectedRows, columns);
    setPreviewText(rendered.text);
    setPreviewHtml(rendered.html);
    setDraftText(rendered.text);
    setTextDirty(false);
    setPreviewReady(true);
  };

  const sendM = useMutation({
    mutationFn: async (target: "self" | "all") => {
      if (!selectedVariantId) throw new Error("Сначала создайте вариант рассылки");
      let generatedText = previewText;
      let generatedHtml = previewHtml;
      let nextDraft = draftText;
      let dirty = textDirty;
      const selectedIds = previewReady && source === "plan" ? selectedDigestEventIds(previewRows, rowSelected) : undefined;
      if (!generatedText.trim() && !generatedHtml.trim() && !dirty) {
        const res = await apiPost<MailPreview>(
          `/api/mail-digest/${selectedVariantId}/preview`,
          periodPayload(selectedIds ? { eventIds: selectedIds } : undefined)
        );
        generatedText = res.text;
        generatedHtml = res.html;
        nextDraft = res.text;
        dirty = false;
        applyPreviewLetter(res);
        if (!previewRows.length && res.rows?.length) {
          setPreviewRows(res.rows);
          setPreviewActors(res.actors ?? []);
          setRowSelected(defaultDigestSelection(res.rows));
        }
      }
      const letter = composeOutgoingLetter({
        note: letterNote,
        draftText: nextDraft,
        generatedText,
        generatedHtml,
        textDirty: dirty
      });
      return apiPost<{ ok: true; messageId: string; recipients: string[]; subject: string }>(
        `/api/mail-digest/${selectedVariantId}/send`,
        {
          ...periodPayload(selectedIds ? { eventIds: selectedIds } : undefined),
          recipients,
          subject: name.trim() || "Изменения плана ТО",
          text: letter.explicit ? letter.text ?? "" : undefined,
          html: letter.explicit ? letter.html ?? "" : undefined,
          target
        }
      );
    },
    onSuccess: async () => {
      setSendMenu(false);
      await qc.invalidateQueries({ queryKey: ["mail-digest"] });
    }
  });

  const toggleActiveM = useMutation({
    mutationFn: (next: boolean) => {
      if (!selectedVariantId) throw new Error("Сначала создайте вариант рассылки");
      return apiPut<MailVariant>(`/api/mail-digest/${selectedVariantId}`, { isActive: next });
    },
    onSuccess: async (s) => {
      setIsActive(s.isActive);
      await qc.invalidateQueries({ queryKey: ["mail-digest", "list"] });
    }
  });

  const smtpReady = listQ.data?.smtpReady ?? false;
  const effectivePeriod = scheduleMode !== "manual" && periodMode === "custom" ? "last7" : periodMode;
  const columnCatalog = listQ.data?.columnCatalog?.length ? listQ.data.columnCatalog : FALLBACK_CATALOG;
  const remainingColumns = columnCatalog.filter((c) => !columns.includes(c.key));
  const columnSuggestions = useMemo(
    () =>
      suggestFieldPick(
        columnDraft,
        columnCatalog.map((c) => ({ key: c.key, label: c.label })),
        columns
      ),
    [columnDraft, columnCatalog, columns]
  );
  const activeCount = variants.filter((v) => v.isActive).length;
  const scheduledCount = variants.filter((v) => v.isActive && v.scheduleMode !== "manual").length;
  const selectedPreviewCount = selectedDigestEventIds(previewRows, rowSelected).length;
  const visiblePreviewRows = previewRows.filter((row) =>
    digestRowMatchesQuery(
      { ...row, originLabel: DIGEST_ORIGINS.find((item) => item.id === row.origin)?.title ?? "Ручные" },
      pickQuery
    )
  );
  const visibleSelectedCount = selectedDigestEventIds(visiblePreviewRows, rowSelected).length;
  const allVisibleSelected = visiblePreviewRows.length > 0 && visibleSelectedCount === visiblePreviewRows.length;

  const addDigestColumns = (keys: string[]) => {
    const known = new Set(columnCatalog.map((c) => c.key));
    setColumns((prev) => {
      const add = keys.filter((key) => known.has(key) && !prev.includes(key));
      return add.length ? [...prev, ...add] : prev;
    });
    setColumnDraft("");
    setColumnPickOpen(false);
  };

  const submitColumnPick = (fromSuggestion = false) => {
    if (fromSuggestion && columnSuggestions[columnPickIndex]) {
      addDigestColumns([columnSuggestions[columnPickIndex]!.key]);
      return;
    }
    const { keys } = resolveFieldPick(
      columnDraft,
      columnCatalog.map((c) => ({ key: c.key, label: c.label }))
    );
    if (keys.length) {
      addDigestColumns(keys);
      return;
    }
    if (columnSuggestions[0]) addDigestColumns([columnSuggestions[0].key]);
  };

  const moveColumn = (idx: number, dir: -1 | 1) => {
    const next = idx + dir;
    if (next < 0 || next >= columns.length) return;
    setColumns((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(next, 0, item!);
      return copy;
    });
  };

  const addRecipient = () => {
    const email = emailDraft.trim().toLowerCase();
    if (!isEmail(email)) return;
    if (recipients.includes(email)) {
      setEmailDraft("");
      return;
    }
    setRecipients((prev) => [...prev, email]);
    setEmailDraft("");
  };

  const selectVariant = (id: string) => {
    setSelectedId(id);
    setHydratedId(null);
    writeLs(LS_VARIANT, id);
    setWizardTab("what");
  };

  const createBlank = () => {
    createM.mutate({ name: variants.length ? `Рассылка ${variants.length + 1}` : "Изменения плана ТО" });
  };

  const duplicateSelected = () => {
    if (!selected) {
      createBlank();
      return;
    }
    createM.mutate({
      ...composePayload(),
      name: copyName(name || selected.name),
      isActive: false
    });
  };

  const steps: { id: WizardTab; n: number; label: string }[] = [
    { id: "what", n: 1, label: "Что" },
    { id: "when", n: 2, label: "Когда" },
    { id: "who", n: 3, label: "Кому" }
  ];

  const switchPageTab = (tab: PageTab) => {
    setPageTab(tab);
    writeLs(LS_TAB, tab);
  };

  const outgoing = composeOutgoingLetter({
    note: letterNote,
    draftText,
    generatedText: previewText,
    generatedHtml: previewHtml,
    textDirty
  });

  return (
    <div className="mailDigestPage">
      <section className="massHero">
        <div className="massHeroText">
          <div className="massEyebrow">Письма об изменениях плана</div>
          <h1>Рассылка</h1>
        </div>
        <div className="massHeroStats" aria-label="Сводка рассылки">
          <span>
            <b>{variants.length}</b> вариантов
          </span>
          <span>
            <b>{activeCount}</b> активных
          </span>
          <span>
            <b>{listQ.data?.sentCount ?? 0}</b> отправок
          </span>
          {scheduledCount ? (
            <span>
              <b>{scheduledCount}</b> по расписанию
            </span>
          ) : null}
          <button type="button" className="btn btnPrimary" disabled={createM.isPending} onClick={createBlank}>
            + Новый вариант
          </button>
        </div>
      </section>

      <div className="sandboxesTabs" role="tablist" aria-label="Разделы рассылки">
        <button
          type="button"
          role="tab"
          aria-selected={pageTab === "variants"}
          className={pageTab === "variants" ? "sandboxesTab active" : "sandboxesTab"}
          onClick={() => switchPageTab("variants")}
        >
          Варианты
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={pageTab === "history"}
          className={pageTab === "history" ? "sandboxesTab active" : "sandboxesTab"}
          onClick={() => switchPageTab("history")}
        >
          История отправок
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={pageTab === "registry"}
          className={pageTab === "registry" ? "sandboxesTab active" : "sandboxesTab"}
          onClick={() => switchPageTab("registry")}
        >
          Реестр буксировок
        </button>
      </div>

      {!smtpReady && listQ.data ? (
        <div className="error">Почта ещё не настроена. Попросите администратора указать SMTP в админке.</div>
      ) : null}
      {listQ.error ? <div className="error">{String((listQ.error as Error).message || listQ.error)}</div> : null}
      {createM.error ? <div className="error">{String(createM.error.message || createM.error)}</div> : null}

      {pageTab === "registry" ? (
        <TowRegistryMailPanel />
      ) : pageTab === "history" ? (
        <section className="card mailWizardCard">
          <div className="mailWizardBody">
            <div>
              <strong>Отправленные рассылки</strong>
              <div className="muted adminHint">
                В журнале и ручные письма, и автоотправка по расписанию. Пустое письмо (нет изменений) тоже фиксируется.
              </div>
            </div>
            <div className="mailHistoryFilters">
              <div className="mailSeg" role="tablist" aria-label="Статус">
                {(
                  [
                    ["all", "Все"],
                    ["SENT", "Отправлено"],
                    ["EMPTY", "Пусто"],
                    ["FAILED", "Ошибка"]
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={`mailSegBtn ${histStatus === id ? "mailSegBtnOn" : ""}`}
                    onClick={() => setHistStatus(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="mailSeg" role="tablist" aria-label="Способ">
                {(
                  [
                    ["all", "Все способы"],
                    ["manual", "Вручную"],
                    ["schedule", "Расписание"],
                    ["trigger", "Триггер"]
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={`mailSegBtn ${histChannel === id ? "mailSegBtnOn" : ""}`}
                    onClick={() => setHistChannel(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {variants.length ? (
                <select
                  className="evInput"
                  value={histVariantId}
                  onChange={(e) => setHistVariantId(e.target.value)}
                  aria-label="Вариант рассылки"
                >
                  <option value="all">Все варианты</option>
                  {variants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
            <div className="muted adminHint">
              «Вручную» — отправка себе или всем. «Расписание» — по времени. «Триггер» — сразу после фиксации плана буксировок. Отправленный реестр тоже попадает в этот список.
            </div>
            {historyQ.isLoading ? <div className="muted">Загрузка…</div> : null}
            {historyQ.error ? <div className="error">{String((historyQ.error as Error).message || historyQ.error)}</div> : null}
            {historyQ.data?.items.length ? (
              <div className="mailHistoryWrap">
                <table className="mailHistoryTable">
                  <thead>
                    <tr>
                      <th>Когда (МСК)</th>
                      <th>Вариант</th>
                      <th>Статус</th>
                      <th>Как</th>
                      <th>Кто</th>
                      <th>Кому</th>
                      <th>Тема</th>
                    </tr>
                  </thead>
                  <tbody>
                    {historyQ.data.items.map((row) => (
                        <tr key={row.id}>
                          <td>{formatMsk(row.createdAt)}</td>
                          <td>{row.variantName || "—"}</td>
                          <td>
                            <span className={`mailHistStatus mailHistStatus_${row.status}`}>{statusLabel(row.status)}</span>
                            {row.error ? <div className="muted">{row.error}</div> : null}
                            {row.stats && "audits" in row.stats && row.stats.audits != null ? (
                              <div className="muted">
                                аудит {row.stats.audits}; +{row.stats.added} / переносов {row.stats.prolonged} / отмен{" "}
                                {row.stats.cancelled}
                              </div>
                            ) : null}
                            {row.stats && "rows" in row.stats && row.stats.rows != null ? (
                              <div className="muted">строк реестра {row.stats.rows}</div>
                            ) : null}
                            {row.periodFrom && row.periodTo ? (
                              <div className="muted">
                                период {formatMskDay(row.periodFrom)} — {formatMskDay(row.periodTo)}
                              </div>
                            ) : null}
                          </td>
                          <td>{targetLabel(row.target)}</td>
                          <td>{row.target === "schedule" || row.target === "trigger" ? "Система" : row.actorEmail || "—"}</td>
                          <td>
                            {row.recipients.length ? (
                              <div className="muted">{row.recipients.join(", ")}</div>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td>{row.subject}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            ) : historyQ.data ? (
              <div className="muted">Пока не было отправок по выбранным фильтрам.</div>
            ) : null}
          </div>
        </section>
      ) : (
        <>
          {listQ.isLoading ? <div className="muted">Загрузка…</div> : null}
          {!listQ.isLoading && !variants.length ? (
            <div className="sandboxesEmpty">
              Вариантов пока нет. Создайте первый — задайте период, колонки и получателей, затем сохраните или отправьте.
            </div>
          ) : null}

          {variants.length ? (
            <div className="mailVariantGrid">
              {variants.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  className={`mailVariantCard ${v.id === selectedVariantId ? "mailVariantCardOn" : ""}`}
                  onClick={() => selectVariant(v.id)}
                >
                  <div className="mailVariantCardHead">
                    <div className="mailVariantCardTitle">{v.name}</div>
                    <span className={`mailStatusChip ${v.isActive ? "mailStatusChipOn" : "mailStatusChipOff"}`}>
                      {v.isActive ? "Активна" : "Пауза"}
                    </span>
                  </div>
                  {v.description ? <div className="mailVariantCardDesc">{v.description}</div> : null}
                  <div className="mailVariantCardMeta">
                    <span>{v.source === "tows" ? "Буксировки" : "План ТО"}</span>
                    <span>{scheduleLabel(v)}</span>
                    <span>{v.recipients.length ? `${v.recipients.length} получ.` : "без получателей"}</span>
                    <span>
                      {v.lastSendAt
                        ? `${statusLabel(v.lastSendStatus || "")} ${formatMsk(v.lastSendAt)}`
                        : "ещё не отправлялась"}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          ) : null}

          {selected ? (
            <>
              <nav className="mailWizardSteps" aria-label="Шаги рассылки">
                {steps.map((s, i) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`mailWizardStep ${wizardTab === s.id ? "mailWizardStepActive" : ""}`}
                    onClick={() => setWizardTab(s.id)}
                  >
                    <span className="mailWizardNum">{s.n}</span>
                    <span>{s.label}</span>
                    {i < steps.length - 1 ? <span className="mailWizardLine" aria-hidden="true" /> : null}
                  </button>
                ))}
              </nav>

              <section className="card mailWizardCard">
                {wizardTab === "what" ? (
                  <div className="mailWizardBody">
                    <div>
                      <strong>Содержание письма</strong>
                      <div className="muted adminHint">
                        В рассылку попадают изменения рабочего контура. Тема письма совпадает с названием варианта.
                      </div>
                    </div>

                    <label className="adminField">
                      <span className="muted">Название / тема письма</span>
                      <input
                        className="evInput"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        aria-label="Название рассылки"
                        placeholder="Название рассылки"
                      />
                    </label>
                    <label className="adminField adminFieldGrow">
                      <span className="muted">Описание (необязательно)</span>
                      <textarea
                        className="mailDigestDesc"
                        rows={2}
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="Для чего этот вариант, кому уходит"
                      />
                    </label>

                    <div>
                      <strong>Источник</strong>
                      <div className="muted adminHint">От него зависит, что попадает в письмо. Позже сюда можно добавить другие источники.</div>
                    </div>
                    <div className="mailPeriodGrid">
                      <button
                        type="button"
                        className={`mailChoiceCard ${source === "plan" ? "mailChoiceCardOn" : ""}`}
                        onClick={() => {
                          setSource("plan");
                          resetPreview();
                        }}
                      >
                        <span className="mailChoiceTitle">Изменения плана ТО</span>
                        <span className="muted">События, переносы и отмены</span>
                      </button>
                      <button
                        type="button"
                        className={`mailChoiceCard ${source === "tows" ? "mailChoiceCardOn" : ""}`}
                        onClick={() => {
                          setSource("tows");
                          resetPreview();
                        }}
                      >
                        <span className="mailChoiceTitle">Буксировки</span>
                        <span className="muted">Зафиксированный реестр и Excel</span>
                      </button>
                    </div>

                    <div className="mailPeriodGrid">
                      {PERIODS.map((p) => {
                        const disabled = scheduleMode !== "manual" && p.id === "custom";
                        const checked = effectivePeriod === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            className={`mailChoiceCard ${checked ? "mailChoiceCardOn" : ""}`}
                            disabled={disabled}
                            onClick={() => {
                              setPeriodMode(p.id);
                              resetPreview();
                            }}
                          >
                            <span className="mailChoiceTitle">{p.title}</span>
                            <span className="muted">{p.hint}</span>
                          </button>
                        );
                      })}
                    </div>

                    {effectivePeriod === "custom" ? (
                      <div className="adminFormRow adminFormRowWrap">
                        <label className="adminField">
                          <span className="muted">с</span>
                          <input
                            type="date"
                            value={fromDate}
                            onChange={(e) => {
                              setFromDate(e.target.value);
                              resetPreview();
                            }}
                          />
                        </label>
                        <label className="adminField">
                          <span className="muted">по</span>
                          <input
                            type="date"
                            value={toDate}
                            onChange={(e) => {
                              setToDate(e.target.value);
                              resetPreview();
                            }}
                          />
                        </label>
                      </div>
                    ) : null}

                    {scheduleMode !== "manual" && periodMode === "custom" ? (
                      <div className="muted adminHint">Для расписания произвольный период недоступен — берём последние 7 дней.</div>
                    ) : null}

                    {source === "tows" ? (
                      <div className="muted adminHint">Письмо строится из зафиксированного реестра: группы по ангарам и вложение Excel. Поля изменений плана для этого источника не используются.</div>
                    ) : null}
                    {source === "plan" ? (
                    <>
                    <div>
                      <strong>Какие правки</strong>
                      <div className="muted adminHint">
                        Системные переводы статусов по умолчанию не входят. «Только ручные» убирает импорт, массовое планирование и перенос из песочницы.
                      </div>
                    </div>
                    <div className="mailSeg" role="group" aria-label="Набор правок">
                      <button
                        type="button"
                        className={`mailSegBtn ${sameOrigins(origins, ["manual"]) ? "mailSegBtnOn" : ""}`}
                        onClick={() => {
                          setOrigins(["manual"]);
                          resetPreview();
                        }}
                      >
                        Только ручные
                      </button>
                      <button
                        type="button"
                        className={`mailSegBtn ${sameOrigins(origins, DEFAULT_DIGEST_ORIGINS) ? "mailSegBtnOn" : ""}`}
                        onClick={() => {
                          setOrigins(DEFAULT_DIGEST_ORIGINS);
                          resetPreview();
                        }}
                      >
                        Без системы
                      </button>
                      <button
                        type="button"
                        className={`mailSegBtn ${sameOrigins(origins, ALL_DIGEST_ORIGINS) ? "mailSegBtnOn" : ""}`}
                        onClick={() => {
                          setOrigins(ALL_DIGEST_ORIGINS);
                          resetPreview();
                        }}
                      >
                        Все источники
                      </button>
                    </div>
                    <div className="mailPeriodGrid" role="group" aria-label="Источник правки">
                      {DIGEST_ORIGINS.map((item) => {
                        const on = origins.includes(item.id);
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className={`mailChoiceCard ${on ? "mailChoiceCardOn" : ""}`}
                            aria-pressed={on}
                            onClick={() => {
                              const next = on ? origins.filter((id) => id !== item.id) : [...origins, item.id];
                              setOrigins(next);
                              resetPreview();
                            }}
                          >
                            <span className="mailChoiceTitle">{item.title}</span>
                            <span className="muted">{item.hint}</span>
                          </button>
                        );
                      })}
                    </div>
                    {origins.length === 0 ? (
                      <div className="muted adminHint">Выберите хотя бы один источник правок.</div>
                    ) : null}
                    <div>
                      <strong>Автор</strong>
                      <div className="muted adminHint">Можно оставить только события, которые меняли вы.</div>
                    </div>
                    <div className="mailSeg" role="group" aria-label="Автор правок">
                      <button
                        type="button"
                        className={`mailSegBtn ${!mineOnly ? "mailSegBtnOn" : ""}`}
                        onClick={() => {
                          setMineOnly(false);
                          resetPreview();
                        }}
                      >
                        Все авторы
                      </button>
                      <button
                        type="button"
                        className={`mailSegBtn ${mineOnly ? "mailSegBtnOn" : ""}`}
                        onClick={() => {
                          setMineOnly(true);
                          resetPreview();
                        }}
                      >
                        Только мои правки
                      </button>
                    </div>
                    </>
                    ) : null}
                    {source === "plan" ? (
                    <>
                    <div>
                      <strong>Поля письма</strong>
                      <div className="muted adminHint">
                        «Борт» — бортовой номер (название), не серийный код. Код борта и код типа ВС (ICAO) можно добавить отдельно.
                      </div>
                    </div>
                    <div className="mailChipRow">
                      {columns.map((key, idx) => {
                        const def = columnCatalog.find((c) => c.key === key);
                        return (
                          <span key={key} className="mailChip mailFieldChip" title={def?.hint}>
                            {def?.label ?? key}
                            <button type="button" className="mailChipRemove" disabled={idx === 0} onClick={() => moveColumn(idx, -1)} aria-label="Выше">
                              ↑
                            </button>
                            <button
                              type="button"
                              className="mailChipRemove"
                              disabled={idx === columns.length - 1}
                              onClick={() => moveColumn(idx, 1)}
                              aria-label="Ниже"
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              className="mailChipRemove"
                              disabled={columns.length <= 1}
                              aria-label={`Убрать ${def?.label ?? key}`}
                              onClick={() => setColumns((prev) => prev.filter((x) => x !== key))}
                            >
                              ×
                            </button>
                          </span>
                        );
                      })}
                    </div>
                    <div className="reportFieldPick mailColumnPick">
                      <input
                        className="evInput"
                        value={columnDraft}
                        placeholder="Набрать поле: борт, тип ВС, код борта…"
                        onFocus={() => setColumnPickOpen(true)}
                        onChange={(e) => {
                          setColumnDraft(e.target.value);
                          setColumnPickOpen(true);
                          setColumnPickIndex(0);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "ArrowDown" && columnSuggestions.length) {
                            e.preventDefault();
                            setColumnPickIndex((i) => (i + 1) % columnSuggestions.length);
                            return;
                          }
                          if (e.key === "ArrowUp" && columnSuggestions.length) {
                            e.preventDefault();
                            setColumnPickIndex((i) => (i - 1 + columnSuggestions.length) % columnSuggestions.length);
                            return;
                          }
                          if (e.key === "Enter") {
                            e.preventDefault();
                            submitColumnPick(columnPickOpen && columnSuggestions.length > 0);
                          }
                        }}
                      />
                      <button type="button" className="btn" disabled={!columnDraft.trim()} onClick={() => submitColumnPick(false)}>
                        Добавить
                      </button>
                      {remainingColumns.length ? (
                        <select
                          className="evInput"
                          value=""
                          onChange={(e) => {
                            if (e.target.value) addDigestColumns([e.target.value]);
                          }}
                          aria-label="Добавить поле из списка"
                        >
                          <option value="">Ещё поле…</option>
                          {remainingColumns.map((c) => (
                            <option key={c.key} value={c.key}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                      ) : null}
                      {columnPickOpen && columnSuggestions.length > 0 ? (
                        <div className="reportFieldPickMenu" role="listbox">
                          {columnSuggestions.map((f, idx) => (
                            <button
                              key={f.key}
                              type="button"
                              role="option"
                              className={`reportFieldPickOption${idx === columnPickIndex ? " reportFieldPickOptionOn" : ""}`}
                              onMouseEnter={() => setColumnPickIndex(idx)}
                              onClick={() => addDigestColumns([f.key])}
                            >
                              <span>{f.label}</span>
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    </>
                    ) : null}

                    {source === "plan" ? (
                    <label className="adminField adminFieldGrow">
                      <span className="muted">Комментарий в начале письма</span>
                      <textarea
                        rows={3}
                        value={letterNote}
                        onChange={(e) => setLetterNote(e.target.value)}
                        placeholder="Необязательный текст перед таблицей изменений"
                        style={{ width: "100%", resize: "vertical" }}
                      />
                    </label>
                    ) : null}

                    <div className="adminFormRow">
                      <button
                        className="btn"
                        disabled={previewM.isPending || (source === "plan" && origins.length === 0)}
                        onClick={() => previewM.mutate({})}
                      >
                        Предпросмотр
                      </button>
                    </div>

                    {previewM.error ? <div className="error">{String(previewM.error.message || previewM.error)}</div> : null}
                    {previewStats ? (
                      <div className="muted">
                        Аудит: {previewStats.audits}; операторов: {previewStats.operators}; продлений: {previewStats.prolonged};
                        отмен: {previewStats.cancelled}; добавлено: {previewStats.added}; прочих сдвигов: {previewStats.otherChanges}
                        {source === "plan" && previewRows.length
                          ? `; в письме ${selectedPreviewCount} из ${previewRows.length}`
                          : ""}
                      </div>
                    ) : null}

                    {source === "plan" && previewReady && previewRows.length ? (
                      <div className="mailDigestPick">
                        <div>
                          <strong>Что войдёт в письмо</strong>
                          <div className="muted adminHint">
                            Снимите галочки у событий, которые не нужно рассылать. Письмо ниже пересоберётся по отмеченным строкам.
                          </div>
                        </div>
                        {!mineOnly && previewActors.length > 1 ? (
                          <div className="mailSeg mailDigestActorSeg" role="group" aria-label="Кто изменил">
                            <button
                              type="button"
                              className={`mailSegBtn ${actorFilter == null ? "mailSegBtnOn" : ""}`}
                              onClick={() => {
                                setActorFilter(null);
                                previewM.mutate({ actors: null, keepActors: true });
                              }}
                            >
                              Все авторы
                            </button>
                            {previewActors.map((actor) => {
                              const on =
                                actorFilter == null ||
                                actorFilter.some((item) => item.toLowerCase() === actor.toLowerCase());
                              return (
                                <button
                                  key={actor}
                                  type="button"
                                  className={`mailSegBtn ${on ? "mailSegBtnOn" : ""}`}
                                  onClick={() => {
                                    const current = actorFilter ?? previewActors;
                                    const next = current.some((item) => item.toLowerCase() === actor.toLowerCase())
                                      ? current.filter((item) => item.toLowerCase() !== actor.toLowerCase())
                                      : [...current, actor];
                                    const normalized = next.length === previewActors.length ? null : next;
                                    setActorFilter(normalized);
                                    previewM.mutate({ actors: normalized, keepActors: true });
                                  }}
                                >
                                  {actor}
                                </button>
                              );
                            })}
                          </div>
                        ) : null}
                        <div className="mailDigestPickToolbar">
                          <label className="mailDigestPickAll">
                            <input
                              type="checkbox"
                              checked={allVisibleSelected}
                              onChange={(e) =>
                                refreshLetterForSelection(
                                  setDigestSelectionAll(visiblePreviewRows, e.target.checked, rowSelected)
                                )
                              }
                            />
                            <span>{pickQuery.trim() ? "Выделить найденные" : "Выделить все"}</span>
                          </label>
                          <input
                            className="evInput mailDigestPickSearch"
                            value={pickQuery}
                            onChange={(e) => setPickQuery(e.target.value)}
                            placeholder="Найти борт, работы или автора"
                            aria-label="Найти событие в предпросмотре"
                          />
                          <div className="mailSeg" role="group" aria-label="Тип изменения">
                            {KIND_PICK.map((kind) => {
                              const on = digestKindFullySelected(previewRows, rowSelected, kind.id);
                              const count = previewRows.filter((row) => row.kind === kind.id).length;
                              if (!count) return null;
                              return (
                                <button
                                  key={kind.id}
                                  type="button"
                                  className={`mailSegBtn ${on ? "mailSegBtnOn" : ""}`}
                                  onClick={() =>
                                    refreshLetterForSelection(setDigestSelectionByKind(previewRows, rowSelected, kind.id, !on))
                                  }
                                >
                                  {kind.label} · {count}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                        <div className="mailDigestPickWrap">
                          <table className="mailDigestPickTable">
                            <thead>
                              <tr>
                                <th></th>
                                <th>Тип</th>
                                <th>Источник</th>
                                <th>Борт</th>
                                <th>Работы</th>
                                <th>Изменение</th>
                                <th>Когда</th>
                                <th>Кто</th>
                              </tr>
                            </thead>
                            <tbody>
                              {visiblePreviewRows.length === 0 ? (
                                <tr>
                                  <td colSpan={8} className="muted">
                                    По этому запросу событий нет.
                                  </td>
                                </tr>
                              ) : null}
                              {visiblePreviewRows.map((row) => (
                                <tr key={row.eventId} className={rowSelected[row.eventId] ? "" : "mailDigestPickOff"}>
                                  <td>
                                    <input
                                      type="checkbox"
                                      checked={Boolean(rowSelected[row.eventId])}
                                      aria-label={`Включить ${row.aircraftName} ${row.title}`}
                                      onChange={(e) =>
                                        refreshLetterForSelection({ ...rowSelected, [row.eventId]: e.target.checked })
                                      }
                                    />
                                  </td>
                                  <td>
                                    <span className={`mailDigestKind mailDigestKind_${row.kind}`}>
                                      {KIND_PICK.find((k) => k.id === row.kind)?.label ?? row.kind}
                                    </span>
                                  </td>
                                  <td>
                                    <span className="mailDigestOrigin">
                                      {DIGEST_ORIGINS.find((item) => item.id === row.origin)?.title ?? "Ручные"}
                                    </span>
                                  </td>
                                  <td>
                                    <b>{row.aircraftName}</b>
                                    {row.aircraftTypeName ? <div className="muted">{row.aircraftTypeName}</div> : null}
                                  </td>
                                  <td>{row.title || "—"}</td>
                                  <td>
                                    {row.detail}
                                    {row.previous ? <div className="muted">ранее {row.previous}</div> : null}
                                  </td>
                                  <td>{row.changedAt ? formatMsk(row.changedAt) : "—"}</td>
                                  <td className="muted">{row.actors.join(", ") || "—"}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ) : null}

                    {outgoing.html ? (
                      <div className="adminMailPreview">
                        <div className="muted" style={{ marginBottom: 8 }}>
                          Превью письма — так его увидят получатели
                        </div>
                        <div className="adminMailPreviewFrame" dangerouslySetInnerHTML={{ __html: outgoing.html }} />
                      </div>
                    ) : previewReady ? (
                      <div className="muted">
                        {source === "tows"
                          ? previewText || "Нет зафиксированного реестра за выбранный период."
                          : "За период нет строк для таблицы. Напишите текст ниже — уйдёт он."}
                      </div>
                    ) : (
                      <div className="muted">
                        {source === "tows"
                          ? "Нажмите «Предпросмотр», чтобы проверить, есть ли зафиксированный реестр за период."
                          : "Нажмите «Предпросмотр», чтобы собрать изменения за период. Затем отметьте, какие события войдут в письмо."}
                      </div>
                    )}

                    {source === "plan" && (previewReady || textDirty) ? (
                      <label className="adminField adminFieldGrow">
                        <span className="muted">Текст письма — можно изменить перед отправкой</span>
                        <textarea
                          rows={10}
                          value={draftText}
                          onChange={(e) => {
                            const next = e.target.value;
                            setDraftText(next);
                            setTextDirty(next !== previewText);
                          }}
                          style={{ width: "100%", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", resize: "vertical" }}
                        />
                        {textDirty ? (
                          <span className="mailLetterEditNote">
                            Текст изменён: уйдёт эта версия, без таблицы.{" "}
                            <button
                              type="button"
                              className="profileTextLink"
                              onClick={() => {
                                setDraftText(previewText);
                                setTextDirty(false);
                              }}
                            >
                              Вернуть автоматический текст
                            </button>
                          </span>
                        ) : previewText.trim() ? (
                          <span className="muted">Пока текст не трогали, в письме останется таблица изменений.</span>
                        ) : (
                          <span className="muted">Поле пустое: без комментария такое письмо не уйдёт.</span>
                        )}
                      </label>
                    ) : null}
                  </div>
                ) : null}

                {wizardTab === "when" ? (
                  <div className="mailWizardBody">
                    <div>
                      <strong>Отправка</strong>
                      <div className="muted adminHint">Время указывается по Москве (MSK). На паузе расписание этого варианта не срабатывает.</div>
                    </div>

                    <div className="mailPeriodGrid">
                      <button
                        type="button"
                        className={`mailChoiceCard ${scheduleMode === "manual" ? "mailChoiceCardOn" : ""}`}
                        onClick={() => setScheduleMode("manual")}
                      >
                        <span className="mailChoiceTitle">Только вручную</span>
                        <span className="muted">Кнопка «Отправить» внизу экрана</span>
                      </button>
                      <button
                        type="button"
                        className={`mailChoiceCard ${scheduleMode === "daily" || scheduleMode === "weekly" || scheduleMode === "monthly" ? "mailChoiceCardOn" : ""}`}
                        onClick={() => setScheduleMode(scheduleMode === "daily" || scheduleMode === "weekly" || scheduleMode === "monthly" ? scheduleMode : "daily")}
                      >
                        <span className="mailChoiceTitle">По расписанию</span>
                        <span className="muted">День, неделя или месяц</span>
                      </button>
                      <button
                        type="button"
                        className={`mailChoiceCard ${scheduleMode === "trigger" ? "mailChoiceCardOn" : ""}`}
                        onClick={() => setScheduleMode("trigger")}
                      >
                        <span className="mailChoiceTitle">По триггеру</span>
                        <span className="muted">Для буксировок — сразу после фиксации плана</span>
                      </button>
                    </div>

                    {scheduleMode === "trigger" ? (
                      <div className="muted adminHint">
                        {source === "tows"
                          ? "Письмо уйдёт само, когда в РМ «Буксировки» зафиксируют план. Получатели берутся из шага «Кому»."
                          : "Триггер для изменений плана ТО пока не подключён. Для этого источника используйте расписание."}
                      </div>
                    ) : null}

                    {scheduleMode === "daily" || scheduleMode === "weekly" || scheduleMode === "monthly" ? (
                      <>
                        <div className="mailSeg" role="tablist" aria-label="Периодичность">
                          {(
                            [
                              ["daily", "День"],
                              ["weekly", "Неделя"],
                              ["monthly", "Месяц"]
                            ] as const
                          ).map(([id, label]) => (
                            <button
                              key={id}
                              type="button"
                              className={`mailSegBtn ${scheduleMode === id ? "mailSegBtnOn" : ""}`}
                              onClick={() => setScheduleMode(id)}
                            >
                              {label}
                            </button>
                          ))}
                        </div>

                        {scheduleMode === "weekly" ? (
                          <div className="mailWeekdays">
                            {WEEKDAYS.map((d) => (
                              <button
                                key={d.id}
                                type="button"
                                className={`mailWeekday ${weekdays.includes(d.id) ? "mailWeekdayOn" : ""}`}
                                onClick={() =>
                                  setWeekdays((prev) =>
                                    prev.includes(d.id) ? prev.filter((x) => x !== d.id) : [...prev, d.id].sort((a, b) => a - b)
                                  )
                                }
                              >
                                {d.label}
                              </button>
                            ))}
                          </div>
                        ) : null}

                        {scheduleMode === "monthly" ? (
                          <label className="adminField">
                            <span className="muted">Число месяца</span>
                            <DraftNumberInput min={1} max={28} value={monthDay} onChange={setMonthDay} />
                          </label>
                        ) : null}

                        <label className="adminField">
                          <span className="muted">Время (МСК)</span>
                          <input type="time" value={scheduleTime} onChange={(e) => setScheduleTime(e.target.value || "09:00")} />
                        </label>
                      </>
                    ) : null}

                    <SwitchToggle
                      checked={isActive}
                      onChange={(next) => {
                        setIsActive(next);
                        toggleActiveM.mutate(next);
                      }}
                      label={isActive ? "Вариант активен" : "Вариант на паузе"}
                      hint="На паузе письма по расписанию этого варианта не уходят"
                    />
                  </div>
                ) : null}

                {wizardTab === "who" ? (
                  <div className="mailWizardBody">
                    <div>
                      <strong>Получатели</strong>
                      <div className="muted adminHint">Список только для этого варианта. Можно отправить письмо только себе.</div>
                    </div>

                    <div className="mailChipRow">
                      {recipients.length ? (
                        recipients.map((email) => (
                          <span key={email} className="mailChip">
                            {email}
                            <button
                              type="button"
                              className="mailChipRemove"
                              aria-label={`Удалить ${email}`}
                              onClick={() => setRecipients((prev) => prev.filter((x) => x !== email))}
                            >
                              ×
                            </button>
                          </span>
                        ))
                      ) : (
                        <span className="muted">Пока никого нет — добавьте адрес ниже.</span>
                      )}
                    </div>

                    <div className="adminFormRow adminFormRowWrap">
                      <label className="adminField adminFieldGrow">
                        <span className="muted">Email</span>
                        <input
                          value={emailDraft}
                          onChange={(e) => setEmailDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              addRecipient();
                            }
                          }}
                          placeholder="name@company.com"
                        />
                      </label>
                      <button className="btn" type="button" onClick={addRecipient} disabled={!isEmail(emailDraft)}>
                        Добавить
                      </button>
                    </div>
                  </div>
                ) : null}
              </section>

              <footer className="mailWizardFooter">
                <div className="mailWizardFooterLeft">
                  <button className="btn btnPrimary" disabled={saveComposeM.isPending} onClick={() => saveComposeM.mutate()}>
                    Сохранить
                  </button>
                  <button type="button" className="btn" disabled={createM.isPending} onClick={duplicateSelected}>
                    Дублировать
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={deleteM.isPending}
                    onClick={() => {
                      if (!selected) return;
                      if (!confirm(`Удалить вариант «${selected.name}»? История отправок сохранится.`)) return;
                      deleteM.mutate(selected.id);
                    }}
                  >
                    Удалить
                  </button>
                  {saveComposeM.isSuccess ? <span className="muted">Сохранено</span> : null}
                  {saveComposeM.error ? <span className="error">{String(saveComposeM.error.message || saveComposeM.error)}</span> : null}
                </div>
                <div className="mailSendWrap">
                  {sendM.data ? (
                    <span className="muted">
                      Отправлено ({sendM.data.recipients.length}): {sendM.data.recipients.join(", ")}
                    </span>
                  ) : null}
                  {sendM.error ? <span className="error">{String(sendM.error.message || sendM.error)}</span> : null}
                  <button
                    type="button"
                    className="btn"
                    disabled={sendM.isPending || !smtpReady}
                    onClick={() => setSendMenu((v) => !v)}
                  >
                    Отправить
                  </button>
                  {sendMenu ? (
                    <div className="mailSendMenu" role="menu">
                      <button
                        type="button"
                        role="menuitem"
                        disabled={sendM.isPending || !myEmail}
                        onClick={() => sendM.mutate("self")}
                      >
                        Только себе{myEmail ? ` (${myEmail})` : ""}
                      </button>
                      <button type="button" role="menuitem" disabled={sendM.isPending || !recipients.length} onClick={() => sendM.mutate("all")}>
                        Всем получателям
                      </button>
                    </div>
                  ) : null}
                </div>
              </footer>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}
