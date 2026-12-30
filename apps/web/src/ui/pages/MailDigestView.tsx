import { useEffect, useMemo, useRef, useState } from "react";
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
import { matchesSmartSearch } from "../../lib/smartSearch";
import { authMe } from "../auth/authApi";
import { DraftNumberInput } from "../components/DraftNumberInput";
import { MultiSelectDropdown } from "../components/MultiSelectDropdown";
import { TowRegistryMailPanel } from "./TowRegistryMailPanel";
import { SwitchToggle } from "../components/SwitchToggle";

type PeriodMode = "today" | "last1" | "last7" | "last30" | "custom";
type ScheduleMode = "manual" | "daily" | "weekly" | "monthly" | "trigger";
type MailSource = "plan" | "tows";
type WizardTab = "what" | "when" | "who";
type PageTab = "variants" | "history" | "registry";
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
  cells?: Record<string, string>;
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

function histHow(target: string): string {
  if (target === "schedule") return "schedule";
  if (target === "trigger") return "trigger";
  return "manual";
}

function histWho(row: HistoryItem): string {
  return row.target === "schedule" || row.target === "trigger" ? "Система" : row.actorEmail || "—";
}

function histDay(iso: string): string {
  return formatMskDay(iso);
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
  const [variantQuery, setVariantQuery] = useState("");
  const [emailDraft, setEmailDraft] = useState("");
  const [previewText, setPreviewText] = useState("");
  const [previewHtml, setPreviewHtml] = useState("");
  const [draftText, setDraftText] = useState("");
  const [draftHtml, setDraftHtml] = useState("");
  const [textDirty, setTextDirty] = useState(false);
  const [htmlDirty, setHtmlDirty] = useState(false);
  const letterRef = useRef<HTMLDivElement | null>(null);
  const [letterNote, setLetterNote] = useState("");
  const [previewReady, setPreviewReady] = useState(false);
  const [previewRows, setPreviewRows] = useState<DigestPreviewRow[]>([]);
  const [previewActors, setPreviewActors] = useState<string[]>([]);
  const [rowSelected, setRowSelected] = useState<Record<string, boolean>>({});
  const [mineOnly, setMineOnly] = useState(false);
  const [origins, setOrigins] = useState<DigestOrigin[]>(DEFAULT_DIGEST_ORIGINS);
  const [actorFilter, setActorFilter] = useState<string[] | null>(null);
  const [pickQuery, setPickQuery] = useState("");
  const [sendMenu, setSendMenu] = useState(false);
  const [histFilters, setHistFilters] = useState({ period: [] as string[], status: [] as string[], how: [] as string[], who: [] as string[], to: [] as string[], variant: [] as string[] });
  const [histSort, setHistSort] = useState<{ key: string; dir: "asc" | "desc" }>({ key: "at", dir: "desc" });
  const [histSortClicks, setHistSortClicks] = useState(0);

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
    queryKey: ["mail-digest", "history"],
    queryFn: () => apiGet<{ items: HistoryItem[] }>("/api/mail-digest/history?limit=200"),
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
    setDraftHtml("");
    setTextDirty(false);
    setHtmlDirty(false);
    setLetterNote("");
    setPreviewReady(false);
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
    setDraftHtml("");
    setTextDirty(false);
    setHtmlDirty(false);
    setPreviewReady(false);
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
    setDraftHtml(res.html);
    setTextDirty(false);
    setHtmlDirty(false);
    setPreviewReady(true);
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
    const labels = Object.fromEntries(columnCatalog.map((item) => [item.key, item.label]));
    const rendered = renderDigestLetter(
      selectedRows.map((row) => ({ ...row, columnLabels: labels })),
      columns
    );
    setPreviewText(rendered.text);
    setPreviewHtml(rendered.html);
    setDraftText(rendered.text);
    setDraftHtml(rendered.html);
    setTextDirty(false);
    setHtmlDirty(false);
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
        textDirty: dirty,
        htmlDirty,
        draftHtml: draftHtml || letterRef.current?.innerHTML || generatedHtml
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
  const visibleColumns = columnCatalog.filter((item) => matchesSmartSearch(`${item.label} ${item.hint} ${item.key}`, columnDraft));
  const visibleVariants = variants.filter((item) =>
    matchesSmartSearch(
      [item.name, item.source === "tows" ? "Буксировки" : "План ТО", scheduleLabel(item), item.isActive ? "активна" : "пауза"].join(" "),
      variantQuery
    )
  );
  const activeCount = variants.filter((v) => v.isActive).length;
  const scheduledCount = variants.filter((v) => v.isActive && v.scheduleMode !== "manual").length;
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
  };

  const toggleDigestColumn = (key: string) => {
    setColumns((prev) => (prev.includes(key) ? (prev.length > 1 ? prev.filter((item) => item !== key) : prev) : [...prev, key]));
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
    textDirty,
    htmlDirty,
    draftHtml
  });

  useEffect(() => {
    if (!letterRef.current || htmlDirty) return;
    letterRef.current.innerHTML = outgoing.html || "";
  }, [outgoing.html, htmlDirty, previewReady]);

  const historyItems = historyQ.data?.items ?? [];
  const histMatch = (row: HistoryItem, skip?: string) => {
    if (skip !== "period" && histFilters.period.length && !histFilters.period.includes(histDay(row.createdAt))) return false;
    if (skip !== "status" && histFilters.status.length && !histFilters.status.includes(row.status)) return false;
    if (skip !== "how" && histFilters.how.length && !histFilters.how.includes(histHow(row.target))) return false;
    if (skip !== "who" && histFilters.who.length && !histFilters.who.includes(histWho(row))) return false;
    if (skip !== "variant" && histFilters.variant.length && !histFilters.variant.includes(row.variantName || "—")) return false;
    if (skip !== "to" && histFilters.to.length && !row.recipients.some((email) => histFilters.to.includes(email))) return false;
    return true;
  };
  const histOptions = (key: keyof typeof histFilters) => {
    const rows = historyItems.filter((row) => histMatch(row, key));
    let ids: string[] = [];
    if (key === "period") ids = [...new Set(rows.map((row) => histDay(row.createdAt)))];
    else if (key === "status") ids = ["SENT", "EMPTY", "FAILED"].filter((id) => rows.some((row) => row.status === id));
    else if (key === "how") ids = ["manual", "schedule", "trigger"].filter((id) => rows.some((row) => histHow(row.target) === id));
    else if (key === "who") ids = [...new Set(rows.map(histWho))];
    else if (key === "variant") ids = [...new Set(rows.map((row) => row.variantName || "—"))];
    else ids = [...new Set(rows.flatMap((row) => row.recipients))];
    histFilters[key].forEach((id) => {
      if (!ids.includes(id)) ids.push(id);
    });
    return ids.map((id) => ({
      id,
      label: key === "status" ? statusLabel(id) : key === "how" ? targetLabel(id === "manual" ? "all" : id) : id
    }));
  };
  const visibleHistory = historyItems
    .filter((row) => histMatch(row))
    .slice()
    .sort((a, b) => {
      const dir = histSort.dir === "asc" ? 1 : -1;
      if (histSort.key === "at") return (Date.parse(a.createdAt) - Date.parse(b.createdAt)) * dir;
      const av =
        histSort.key === "status"
          ? statusLabel(a.status)
          : histSort.key === "how"
            ? targetLabel(a.target)
            : histSort.key === "who"
              ? histWho(a)
              : histSort.key === "to"
                ? a.recipients.join(", ")
                : a.variantName || "";
      const bv =
        histSort.key === "status"
          ? statusLabel(b.status)
          : histSort.key === "how"
            ? targetLabel(b.target)
            : histSort.key === "who"
              ? histWho(b)
              : histSort.key === "to"
                ? b.recipients.join(", ")
                : b.variantName || "";
      return String(av).localeCompare(String(bv), "ru") * dir;
    });
  const clickHistSort = (key: string) => {
    if (histSortClicks === 0) {
      setHistSortClicks(1);
      setHistSort({ key, dir: "asc" });
      return;
    }
    if (histSort.key !== key) {
      setHistSortClicks(1);
      setHistSort({ key, dir: key === "at" ? "desc" : "asc" });
      return;
    }
    if (histSortClicks === 1) {
      setHistSortClicks(2);
      setHistSort({ key, dir: histSort.dir === "asc" ? "desc" : "asc" });
      return;
    }
    setHistSortClicks(0);
    setHistSort({ key: "at", dir: "desc" });
  };
  const histFilterDefs: { key: keyof typeof histFilters; label: string; search: string }[] = [
    { key: "period", label: "Период отправки", search: "Найти дату" },
    { key: "status", label: "Статус", search: "Найти статус" },
    { key: "how", label: "Как", search: "Найти способ" },
    { key: "who", label: "Кто", search: "Найти автора" },
    { key: "variant", label: "Вариант", search: "Найти вариант" },
    { key: "to", label: "Кому", search: "Найти адрес" }
  ];
  const histCols = [
    { key: "status", label: "Статус" },
    { key: "at", label: "Когда (МСК)" },
    { key: "variant", label: "Вариант" },
    { key: "how", label: "Как" },
    { key: "who", label: "Кто" },
    { key: "to", label: "Кому" }
  ];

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
        {(["variants", "history", "registry"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={pageTab === tab}
            className={pageTab === tab ? "sandboxesTab active" : "sandboxesTab"}
            onClick={() => switchPageTab(tab)}
          >
            {tab === "variants" ? "Варианты" : tab === "history" ? "История отправок" : "Реестр буксировок"}
          </button>
        ))}
      </div>

      {!smtpReady && listQ.data ? (
        <div className="error">Почта ещё не настроена. Попросите администратора указать SMTP в админке.</div>
      ) : null}
      {listQ.error ? <div className="error">{String((listQ.error as Error).message || listQ.error)}</div> : null}
      {createM.error ? <div className="error">{String(createM.error.message || createM.error)}</div> : null}

      {pageTab === "registry" ? (
        <TowRegistryMailPanel />
      ) : pageTab === "history" ? (
        <section className="mailPanel mailHistPanel">
          <div>
            <h2>Отправленные рассылки</h2>
            <div className="muted adminHint">В журнале ручные письма и автоотправка. Пустое письмо тоже фиксируется.</div>
          </div>
          <div className="mailHistFilters">
            {histFilterDefs.map((def) => (
              <label key={def.key} className={`mailHistFilter ${histFilters[def.key].length ? "mailHistFilterOn" : ""}`}>
                <span>{def.label}</span>
                <MultiSelectDropdown
                  compact
                  smartSearch
                  searchable
                  portal
                  placeholder="все"
                  searchPlaceholder={def.search}
                  options={histOptions(def.key)}
                  value={histFilters[def.key]}
                  onChange={(next) => setHistFilters((prev) => ({ ...prev, [def.key]: next }))}
                />
              </label>
            ))}
            <button
              type="button"
              className="btn"
              onClick={() => setHistFilters({ period: [], status: [], how: [], who: [], to: [], variant: [] })}
            >
              Сбросить
            </button>
          </div>
          {historyQ.isLoading ? <div className="muted">Загрузка…</div> : null}
          {historyQ.error ? <div className="error">{String((historyQ.error as Error).message || historyQ.error)}</div> : null}
          <div className="mailHistoryWrap">
            <table className="mailHistoryTable mailHistTable">
              <thead>
                <tr>
                  {histCols.map((col) => (
                    <th key={col.key}>
                      <button type="button" onClick={() => clickHistSort(col.key)}>
                        {col.label}
                        {histSort.key === col.key ? <span className="mailSortMark">{histSort.dir === "asc" ? "↑" : "↓"}</span> : null}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visibleHistory.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <span className="mailHistStatus" data-tip={statusLabel(row.status)} aria-label={statusLabel(row.status)}>
                        <span className={`mailHistDot mailHistDot_${row.status}`} />
                      </span>
                    </td>
                    <td>
                      {formatMsk(row.createdAt)}
                      {row.error ? <div className="muted">{row.error}</div> : null}
                      {row.stats && "audits" in row.stats && row.stats.audits != null ? (
                        <div className="muted">
                          аудит {row.stats.audits}; +{row.stats.added} / переносов {row.stats.prolonged} / отмен {row.stats.cancelled}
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
                    <td>{row.variantName || "—"}</td>
                    <td>{targetLabel(row.target)}</td>
                    <td>{histWho(row)}</td>
                    <td className="muted">{row.recipients.length ? row.recipients.join(", ") : "—"}</td>
                  </tr>
                ))}
                {historyQ.data && !visibleHistory.length ? (
                  <tr>
                    <td colSpan={6} className="muted">
                      Пока не было отправок по выбранным фильтрам.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <div className="mailWorkspace">
          {listQ.isLoading ? <div className="muted">Загрузка…</div> : null}
          {!listQ.isLoading && !variants.length ? (
            <div className="sandboxesEmpty">
              Вариантов пока нет. Создайте первый — задайте период, колонки и получателей, затем сохраните или отправьте.
            </div>
          ) : null}

          {variants.length ? (
            <section className="mailPanel">
              <div className="mailRailHead">
                <span>Варианты {variants.length}</span>
                <input
                  className="evInput"
                  value={variantQuery}
                  onChange={(e) => setVariantQuery(e.target.value)}
                  placeholder="Найти вариант"
                />
              </div>
              <div className="mailVariantStrip">
                {visibleVariants.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    className={`mailVariantChip ${v.id === selectedVariantId ? "mailVariantChipOn" : ""}`}
                    onClick={() => selectVariant(v.id)}
                  >
                    <span className={`mailVariantDot ${v.isActive ? "mailVariantDotOn" : ""}`} />
                    <span>
                      <span className="mailVariantChipName">{v.name}</span>
                      <span className="mailVariantChipMeta">
                        {v.source === "tows" ? "Буксировки" : "План ТО"} · {scheduleLabel(v)} ·{" "}
                        {v.recipients.length ? `${v.recipients.length} получ.` : "без получателей"}
                      </span>
                    </span>
                  </button>
                ))}
                {!visibleVariants.length ? <div className="mailVariantEmpty">По запросу вариантов нет.</div> : null}
              </div>
            </section>
          ) : null}

          {selected ? (
            <>
              <section className="mailPanel">
                <div className="mailObjHead">
                  <div>
                    <h2>{name || selected.name}</h2>
                    <div className="mailObjMeta">
                      {source === "tows" ? "Буксировки" : "План ТО"} · {scheduleLabel({ scheduleMode, scheduleTime, scheduleWeekdays: weekdays, scheduleMonthDay: monthDay })} ·{" "}
                      {recipients.length ? `${recipients.length} получ.` : "без получателей"} · {isActive ? "активна" : "пауза"}
                    </div>
                  </div>
                  <span className={`mailStatusChip ${isActive ? "mailStatusChipOn" : "mailStatusChipOff"}`}>
                    {isActive ? "Активна" : "Пауза"}
                  </span>
                </div>
                <div className="mailCompactSteps" role="tablist" aria-label="Шаги рассылки">
                  {steps.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className={`mailCompactStep ${wizardTab === s.id ? "mailCompactStepOn" : ""}`}
                      onClick={() => setWizardTab(s.id)}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>

                {wizardTab === "what" ? (
                  <>
                    <div className="mailFormRow">
                      <div className="mailFormLab">
                        Источник<span className="mailFormHint">От него зависит остальная форма</span>
                      </div>
                      <div className="mailFormCtrl">
                        <div className="mailSegCompact">
                          <button
                            type="button"
                            className={source === "plan" ? "mailSegCompactOn" : ""}
                            onClick={() => {
                              setSource("plan");
                              resetPreview();
                            }}
                          >
                            План ТО
                          </button>
                          <button
                            type="button"
                            className={source === "tows" ? "mailSegCompactOn" : ""}
                            onClick={() => {
                              setSource("tows");
                              resetPreview();
                            }}
                          >
                            Буксировки
                          </button>
                        </div>
                      </div>
                    </div>
                    <div className="mailFormRow">
                      <div className="mailFormLab">
                        Тема письма<span className="mailFormHint">Совпадает с названием варианта</span>
                      </div>
                      <div className="mailFormCtrl">
                        <input className="evInput" value={name} onChange={(e) => setName(e.target.value)} aria-label="Название рассылки" />
                      </div>
                    </div>
                    <div className="mailFormRow">
                      <div className="mailFormLab">
                        Описание<span className="mailFormHint">Необязательно</span>
                      </div>
                      <div className="mailFormCtrl">
                        <input className="evInput" value={description} onChange={(e) => setDescription(e.target.value)} />
                      </div>
                    </div>
                    <div className="mailFormRow">
                      <div className="mailFormLab">
                        Период<span className="mailFormHint">Календарь по Москве</span>
                      </div>
                      <div className="mailFormCtrl">
                        <div className="mailPeriodRow">
                          <div className="mailSegCompact">
                            {PERIODS.map((p) => {
                              const disabled = scheduleMode !== "manual" && p.id === "custom";
                              return (
                                <button
                                  key={p.id}
                                  type="button"
                                  disabled={disabled}
                                  className={effectivePeriod === p.id ? "mailSegCompactOn" : ""}
                                  onClick={() => {
                                    setPeriodMode(p.id);
                                    resetPreview();
                                  }}
                                >
                                  {p.id === "today" ? "Сегодня" : p.id === "last1" ? "Вчера" : p.id === "last7" ? "7 дней" : p.id === "last30" ? "30 дней" : "Свой"}
                                </button>
                              );
                            })}
                          </div>
                          {effectivePeriod === "custom" ? (
                            <div className="mailCustomDates">
                              <span className="muted">с</span>
                              <input
                                type="date"
                                value={fromDate}
                                onChange={(e) => {
                                  setFromDate(e.target.value);
                                  resetPreview();
                                }}
                              />
                              <span className="muted">по</span>
                              <input
                                type="date"
                                value={toDate}
                                onChange={(e) => {
                                  setToDate(e.target.value);
                                  resetPreview();
                                }}
                              />
                            </div>
                          ) : null}
                        </div>
                        {scheduleMode !== "manual" && periodMode === "custom" ? (
                          <div className="muted">Для расписания произвольный период недоступен — берём последние 7 дней.</div>
                        ) : null}
                      </div>
                    </div>
                    {source === "tows" ? (
                      <div className="mailFormRow">
                        <div className="mailFormLab">Реестр</div>
                        <div className="mailFormCtrl muted">Письмо строится из зафиксированного реестра: группы по ангарам и вложение Excel.</div>
                      </div>
                    ) : null}
                    {source === "plan" ? (
                      <>
                        <div className="mailFormRow">
                          <div className="mailFormLab">
                            Какие правки<span className="mailFormHint">Система по умолчанию выключена</span>
                          </div>
                          <div className="mailFormCtrl">
                            <div className="mailSegCompact">
                              <button
                                type="button"
                                className={sameOrigins(origins, ["manual"]) ? "mailSegCompactOn" : ""}
                                onClick={() => {
                                  setOrigins(["manual"]);
                                  resetPreview();
                                }}
                              >
                                Только ручные
                              </button>
                              <button
                                type="button"
                                className={sameOrigins(origins, DEFAULT_DIGEST_ORIGINS) ? "mailSegCompactOn" : ""}
                                onClick={() => {
                                  setOrigins(DEFAULT_DIGEST_ORIGINS);
                                  resetPreview();
                                }}
                              >
                                Без системы
                              </button>
                              <button
                                type="button"
                                className={sameOrigins(origins, ALL_DIGEST_ORIGINS) ? "mailSegCompactOn" : ""}
                                onClick={() => {
                                  setOrigins(ALL_DIGEST_ORIGINS);
                                  resetPreview();
                                }}
                              >
                                Все
                              </button>
                            </div>
                            <div className="mailCheckRow">
                              {DIGEST_ORIGINS.map((item) => {
                                const on = origins.includes(item.id);
                                return (
                                  <label key={item.id} className={`mailCheckChip ${on ? "mailCheckChipOn" : ""}`}>
                                    <input
                                      type="checkbox"
                                      checked={on}
                                      onChange={() => {
                                        const next = on ? origins.filter((id) => id !== item.id) : [...origins, item.id];
                                        setOrigins(next);
                                        resetPreview();
                                      }}
                                    />
                                    {item.title}
                                  </label>
                                );
                              })}
                            </div>
                            {origins.length === 0 ? <div className="muted">Выберите хотя бы один источник правок.</div> : null}
                          </div>
                        </div>
                        <div className="mailFormRow">
                          <div className="mailFormLab">Автор</div>
                          <div className="mailFormCtrl">
                            <div className="mailSegCompact">
                              <button
                                type="button"
                                className={!mineOnly ? "mailSegCompactOn" : ""}
                                onClick={() => {
                                  setMineOnly(false);
                                  resetPreview();
                                }}
                              >
                                Все авторы
                              </button>
                              <button
                                type="button"
                                className={mineOnly ? "mailSegCompactOn" : ""}
                                onClick={() => {
                                  setMineOnly(true);
                                  resetPreview();
                                }}
                              >
                                Только мои правки
                              </button>
                            </div>
                          </div>
                        </div>
                        <div className="mailFormRow">
                          <div className="mailFormLab">
                            Поля письма<span className="mailFormHint">Все столбцы таблицы Гантта и поля изменения</span>
                          </div>
                          <div className="mailFormCtrl">
                            <div className="mailChipRow">
                              {columns.map((key, idx) => {
                                const def = columnCatalog.find((c) => c.key === key);
                                return (
                                  <span key={key} className="mailChip mailFieldChip" title={def?.hint}>
                                    {def?.label ?? key}
                                    <button type="button" className="mailChipRemove" disabled={idx === 0} onClick={() => moveColumn(idx, -1)}>
                                      ↑
                                    </button>
                                    <button
                                      type="button"
                                      className="mailChipRemove"
                                      disabled={idx === columns.length - 1}
                                      onClick={() => moveColumn(idx, 1)}
                                    >
                                      ↓
                                    </button>
                                    <button
                                      type="button"
                                      className="mailChipRemove"
                                      disabled={columns.length <= 1}
                                      onClick={() => setColumns((prev) => prev.filter((x) => x !== key))}
                                    >
                                      ×
                                    </button>
                                  </span>
                                );
                              })}
                            </div>
                            <div className="mailFieldPick">
                              <input
                                className="evInput"
                                value={columnDraft}
                                placeholder="Умный поиск: борт, ангар, слот, столбец K…"
                                onChange={(e) => setColumnDraft(e.target.value)}
                              />
                              <div className="mailFieldPickBar">
                                <span className="muted">
                                  {columns.length} выбрано · {visibleColumns.length} в списке
                                </span>
                                <button type="button" className="btn" onClick={() => addDigestColumns(visibleColumns.map((item) => item.key))}>
                                  Отметить найденные
                                </button>
                                <button type="button" className="btn" onClick={() => setColumns(DEFAULT_COLUMNS)}>
                                  Снять все
                                </button>
                              </div>
                              <div className="mailFieldPickList" role="listbox" aria-multiselectable="true" aria-label="Поля письма">
                                {visibleColumns.map((item) => {
                                  const on = columns.includes(item.key);
                                  return (
                                    <label key={item.key} className={`mailFieldOpt ${on ? "mailFieldOptOn" : ""}`}>
                                      <input type="checkbox" checked={on} onChange={() => toggleDigestColumn(item.key)} />
                                      <span>{item.label}</span>
                                      <small>{item.hint}</small>
                                    </label>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        </div>
                        <div className="mailFormRow">
                          <div className="mailFormLab">
                            Комментарий<span className="mailFormHint">Текст перед таблицей</span>
                          </div>
                          <div className="mailFormCtrl">
                            <textarea
                              className="mailDigestDesc"
                              rows={2}
                              value={letterNote}
                              onChange={(e) => setLetterNote(e.target.value)}
                              placeholder="Необязательный текст перед таблицей изменений"
                            />
                          </div>
                        </div>
                      </>
                    ) : null}
                    <div className="mailFormRow">
                      <div className="mailFormLab">Предпросмотр</div>
                      <div className="mailFormCtrl">
                        <button
                          className="btn"
                          disabled={previewM.isPending || (source === "plan" && origins.length === 0)}
                          onClick={() => previewM.mutate({})}
                        >
                          Собрать письмо
                        </button>
                        {previewM.error ? <div className="error">{String(previewM.error.message || previewM.error)}</div> : null}
                      </div>
                    </div>
                  </>
                ) : null}

                {wizardTab === "when" ? (
                  <>
                    <div className="mailFormRow">
                      <div className="mailFormLab">
                        Отправка<span className="mailFormHint">Время по Москве</span>
                      </div>
                      <div className="mailFormCtrl">
                        <div className="mailSegCompact">
                          <button type="button" className={scheduleMode === "manual" ? "mailSegCompactOn" : ""} onClick={() => setScheduleMode("manual")}>
                            Вручную
                          </button>
                          <button
                            type="button"
                            className={scheduleMode === "daily" || scheduleMode === "weekly" || scheduleMode === "monthly" ? "mailSegCompactOn" : ""}
                            onClick={() => setScheduleMode(scheduleMode === "daily" || scheduleMode === "weekly" || scheduleMode === "monthly" ? scheduleMode : "daily")}
                          >
                            По расписанию
                          </button>
                          <button type="button" className={scheduleMode === "trigger" ? "mailSegCompactOn" : ""} onClick={() => setScheduleMode("trigger")}>
                            По триггеру
                          </button>
                        </div>
                        {scheduleMode === "trigger" ? (
                          <div className="muted">
                            {source === "tows"
                              ? "Письмо уйдёт само, когда в РМ «Буксировки» зафиксируют план."
                              : "Триггер для изменений плана ТО пока не подключён. Для этого источника используйте расписание."}
                          </div>
                        ) : null}
                      </div>
                    </div>
                    {scheduleMode === "daily" || scheduleMode === "weekly" || scheduleMode === "monthly" ? (
                      <div className="mailFormRow">
                        <div className="mailFormLab">Периодичность</div>
                        <div className="mailFormCtrl">
                          <div className="mailSegCompact">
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
                                className={scheduleMode === id ? "mailSegCompactOn" : ""}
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
                        </div>
                      </div>
                    ) : null}
                    <div className="mailFormRow">
                      <div className="mailFormLab">Состояние</div>
                      <div className="mailFormCtrl">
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
                    </div>
                  </>
                ) : null}

                {wizardTab === "who" ? (
                  <div className="mailFormRow">
                    <div className="mailFormLab">
                      Получатели<span className="mailFormHint">Только для этого варианта</span>
                    </div>
                    <div className="mailFormCtrl">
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
                        <input
                          className="evInput"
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
                        <button className="btn" type="button" onClick={addRecipient} disabled={!isEmail(emailDraft)}>
                          Добавить
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </section>

              {previewReady ? (
                <section className="mailPanel mailHistPanel">
                  <strong>Что войдёт в письмо</strong>
                  {source === "plan" && previewRows.length ? (
                    <>
                      <div className="mailPeriodRow">
                        <input
                          className="evInput"
                          value={pickQuery}
                          onChange={(e) => setPickQuery(e.target.value)}
                          placeholder="Найти борт, работы или автора"
                        />
                        <div className="mailSegCompact">
                          {KIND_PICK.map((kind) => {
                            const on = digestKindFullySelected(previewRows, rowSelected, kind.id);
                            const count = previewRows.filter((row) => row.kind === kind.id).length;
                            if (!count) return null;
                            return (
                              <button
                                key={kind.id}
                                type="button"
                                className={on ? "mailSegCompactOn" : ""}
                                onClick={() => refreshLetterForSelection(setDigestSelectionByKind(previewRows, rowSelected, kind.id, !on))}
                              >
                                {kind.label} · {count}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      {!mineOnly && previewActors.length > 1 ? (
                        <div className="mailSegCompact">
                          <button
                            type="button"
                            className={actorFilter == null ? "mailSegCompactOn" : ""}
                            onClick={() => {
                              setActorFilter(null);
                              previewM.mutate({ actors: null, keepActors: true });
                            }}
                          >
                            Все авторы
                          </button>
                          {previewActors.map((actor) => {
                            const on = actorFilter == null || actorFilter.some((item) => item.toLowerCase() === actor.toLowerCase());
                            return (
                              <button
                                key={actor}
                                type="button"
                                className={on ? "mailSegCompactOn" : ""}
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
                      <div className="mailDigestPickWrap">
                        <table className="mailDigestPickTable">
                          <thead>
                            <tr>
                              <th>
                                <input
                                  type="checkbox"
                                  checked={allVisibleSelected}
                                  aria-label="Выделить все"
                                  onChange={(e) =>
                                    refreshLetterForSelection(setDigestSelectionAll(visiblePreviewRows, e.target.checked, rowSelected))
                                  }
                                />
                              </th>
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
                                    onChange={(e) => refreshLetterForSelection({ ...rowSelected, [row.eventId]: e.target.checked })}
                                  />
                                </td>
                                <td>
                                  <span className={`mailDigestKind mailDigestKind_${row.kind}`}>
                                    {KIND_PICK.find((k) => k.id === row.kind)?.label ?? row.kind}
                                  </span>
                                </td>
                                <td>{DIGEST_ORIGINS.find((item) => item.id === row.origin)?.title ?? "Ручные"}</td>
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
                    </>
                  ) : null}
                  <div className="mailWizardFooterLeft">
                    <div className="muted">Превью письма — так его увидят получатели. Можно править прямо здесь.</div>
                    {htmlDirty ? (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          setHtmlDirty(false);
                          setDraftHtml(previewHtml);
                          setDraftText(previewText);
                          setTextDirty(false);
                        }}
                      >
                        Вернуть автоматическое письмо
                      </button>
                    ) : null}
                  </div>
                  {outgoing.html || previewHtml ? (
                    <div
                      ref={letterRef}
                      className="mailLetterEdit"
                      contentEditable
                      role="textbox"
                      aria-multiline="true"
                      aria-label="Превью письма"
                      suppressContentEditableWarning
                      onInput={(e) => {
                        setHtmlDirty(true);
                        setDraftHtml(e.currentTarget.innerHTML);
                        setDraftText(e.currentTarget.innerText);
                        setTextDirty(false);
                      }}
                    />
                  ) : (
                    <div className="muted">
                      {source === "tows" ? previewText || "Нет зафиксированного реестра за выбранный период." : "За период нет строк для таблицы."}
                    </div>
                  )}
                  {htmlDirty ? <div className="muted">Письмо изменено: получатели увидят эту версию.</div> : null}
                </section>
              ) : null}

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
                  <button type="button" className="btn" disabled={sendM.isPending || !smtpReady} onClick={() => setSendMenu((v) => !v)}>
                    Отправить
                  </button>
                  {sendMenu ? (
                    <div className="mailSendMenu" role="menu">
                      <button type="button" role="menuitem" disabled={sendM.isPending || !myEmail} onClick={() => sendM.mutate("self")}>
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
        </div>
      )}
    </div>
  );
}
