import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as XLSX from "xlsx";

import {
  importEventsInChunks,
  PartialEventImportError,
  previewEventsInChunks,
  rowHasProbableDuplicate,
  type EventImportPreviewRow,
  type EventImportProgress
} from "../../lib/eventImport";
import { convertLegacyWorkbooks, formatLegacySummary, type LegacyWorkbook } from "../../lib/legacyEventImport";
import { isLegacyWorkbook, readLegacyWorkbook, workbookSheetNames } from "../../lib/legacyEventWorkbook";
import { downloadEventImportTemplate } from "../../lib/importTemplates";
import { formatLineBase } from "../../lib/lineBase";
import { hasPermission } from "../../lib/permissionCatalog";
import { authMe } from "../auth/authApi";
import { useActiveSandbox } from "../components/SandboxSwitcher";

type PreviewStatusFilter = "" | "ok" | "warn" | "duplicate" | "error";

function rowStatus(row: EventImportPreviewRow): Exclude<PreviewStatusFilter, ""> {
  if (!row.ok) return "error";
  if ((row.warnings?.length ?? 0) > 0) return "warn";
  return "ok";
}

function normalizeHeaderKey(key: string) {
  return String(key ?? "").replace(/^\uFEFF/, "").trim();
}

function normalizeRows(rows: any[]) {
  return rows.map((row) => {
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row ?? {})) {
      next[normalizeHeaderKey(k)] = typeof v === "string" ? v.replace(/^\uFEFF/, "").trim() : v;
    }
    return next;
  });
}

function decodeCsv(buffer: ArrayBuffer) {
  const utf8 = new TextDecoder("utf-8").decode(buffer);
  const cp1251 = new TextDecoder("windows-1251").decode(buffer);
  const replacementCount = (utf8.match(/\uFFFD/g) ?? []).length;
  const mojibakeCount = (utf8.match(/[ÐÑ][\u0080-\u00BF]/g) ?? []).length;
  return replacementCount > 0 || mojibakeCount > 1 ? cp1251 : utf8;
}

function formatImportDay(value?: string) {
  if (!value) return "—";
  const d = new Date(value);
  if (!Number.isFinite(d.valueOf())) return value;
  return d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Moscow" });
}

function formatImportDate(value?: string) {
  if (!value) return "—";
  const d = new Date(value);
  if (!Number.isFinite(d.valueOf())) return value;
  return d.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function formatImportPeriod(start?: string | null, end?: string | null) {
  if (!start && !end) return "—";
  return (
    <>
      {formatImportDate(start ?? undefined)}
      <br />
      <span className="muted">до {formatImportDate(end ?? undefined)}</span>
    </>
  );
}

function EventImportGuideReference() {
  const columns: Array<{ group: string; rows: Array<[string, string]> }> = [
    {
      group: "Обязательные",
      rows: [
        ["Aircraft", "борт, VIRT или пусто"],
        ["Event_name", "тип события"],
        ["startAt, endAt", "оперативный период; у C-check дата без времени — 08:00–23:59"]
      ]
    },
    {
      group: "Событие",
      rows: [
        ["Event_Title", "название, пусто = Event_name"],
        ["Operator", "для VIRT обязателен"],
        ["AircraftType", "для VIRT обязателен"],
        ["Status", "пусто = на согласовании с исполнителем"],
        ["Reason", "причина продления"],
        ["Comment", "комментарий"]
      ]
    },
    {
      group: "Периоды",
      rows: [
        ["budget*", "бюджет, обе даты"],
        ["actual*", "факт, обе даты"],
        ["tow*", "буксировка внутри периода"],
        ["DeadLine", "дата; начало слота позже — предупреждение"]
      ]
    },
    {
      group: "Место и цех",
      rows: [
        ["Hangar", "активный ангар"],
        ["HangarStand", "место, нужен ангар"],
        ["Workshop", "цех: код или название"],
        ["LineBase", "L/B, пусто берётся из цеха"]
      ]
    }
  ];

  return (
    <section className="eventImportGuide eventImportColumnsCard" aria-label="Колонки и правила импорта">
      <div className="eventImportGuideLead">
        <h2>Колонки и правила</h2>
        <p>xlsx, xls или csv, первый лист. Дата без пояса — местное время (MSK). Пустая ячейка не заполняет поле. У C-check дата без времени ставит начало слота 08:00 и окончание 23:59; указанное время сохраняется.</p>
      </div>
      <div className="eventImportColumns">
        {columns.map((section) => (
          <div key={section.group} className="eventImportColumnGroup">
            <h3>{section.group}</h3>
            <dl>
              {section.rows.map(([name, text]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{text}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
      <p className="eventImportColumnsNote">
        Трудоёмкость: <code>laborBudget_*</code>, <code>laborMps_*</code>, <code>laborActual_*</code> и ADD/NRC, ч/ч ≥ 0.
        Квалификации ME, AV, INT, NDT, SHOP, CabRep.
      </p>
      <div className="eventImportColumnRules">
        <p><strong>Предупреждение</strong> Дубль того же борта и типа, нахлёст внутри файла, чужой оператор или тип ВС, у C-check начало слота позже DeadLine. Нахлёст внутри файла записывается только после подтверждения и при праве разрешать нахлёст.</p>
        <p><strong>Ошибка</strong> Нет борта, а для VIRT — оператора или типа ВС; нет типа события, ангара или цеха; неверные даты; неактивный справочник; статус «Удалено»; место, схема или занятие ангара уже стоят в плане.</p>
      </div>
    </section>
  );
}

const REQUIRED_IMPORT_COLUMNS = ["Event_name", "startAt", "endAt"] as const;

function validateImportRowsShape(rows: any[]): string | null {
  if (!rows.length) return "В файле нет строк данных.";
  const keys = new Set(Object.keys(rows[0] ?? {}));
  const missing: string[] = REQUIRED_IMPORT_COLUMNS.filter((col) => !keys.has(col));
  const canVirtual = keys.has("Operator") && keys.has("AircraftType");
  if (!keys.has("Aircraft") && !canVirtual) missing.push("Aircraft");
  if (missing.length === 0) return null;

  const looksLikeMassPlan =
    keys.has("operator") ||
    keys.has("Operator") ||
    keys.has("tatHours") ||
    keys.has("aircraftType") ||
    (keys.has("AircraftType") && keys.has("count"));

  const parts = [
    "Файл не подходит для импорта событий.",
    `В шапке нет колонок: ${missing.join(", ")}.`
  ];
  if (looksLikeMassPlan) {
    parts.push("Похоже, это файл массового планирования — перейдите на вкладку «Массовое планирование».");
  } else {
    parts.push(
      "Нужны колонки: Aircraft, Event_name, startAt, endAt (также можно Operator, AircraftType, Event_Title, Hangar, HangarStand, Workshop, LineBase, DeadLine, laborBudget_*/laborAddBudget_*/laborNrcBudget_*/laborMps_*/laborActual_*/laborAddPlan_*/laborNrcPlan_*/laborAddActual_*/laborNrcActual_*)."
    );
  }
  return parts.join(" ");
}

async function loadImportFiles(files: File[]): Promise<{ rows: any[]; note: string | null; error: string | null }> {
  const legacy: LegacyWorkbook[] = [];
  const plain: any[] = [];
  for (const file of files) {
    const buf = await file.arrayBuffer();
    if (file.name.toLowerCase().endsWith(".csv")) {
      const text = decodeCsv(buf);
      const wb = XLSX.read(text, { type: "string" });
      const ws = wb.Sheets[wb.SheetNames[0] ?? ""];
      plain.push(...((XLSX.utils.sheet_to_json(ws, { defval: "" }) as any[]) ?? []));
      continue;
    }
    if (isLegacyWorkbook(workbookSheetNames(buf))) {
      legacy.push(readLegacyWorkbook(buf, file.name));
      continue;
    }
    const wb = XLSX.read(buf, { type: "array", cellDates: false });
    const ws = wb.Sheets[wb.SheetNames[0] ?? ""];
    plain.push(...((XLSX.utils.sheet_to_json(ws, { defval: "", raw: true }) as any[]) ?? []));
  }
  if (legacy.length && plain.length) {
    return {
      rows: [],
      note: null,
      error: "Книги проработки слотов и Hangar visit загружайте отдельно от шаблона импорта."
    };
  }
  if (legacy.length) {
    const conversion = convertLegacyWorkbooks(legacy);
    const rows = normalizeRows(conversion.rows);
    return {
      rows,
      note: formatLegacySummary(conversion),
      error: rows.length ? validateImportRowsShape(rows) : "В выбранных книгах не нашлось событий."
    };
  }
  const rows = normalizeRows(plain);
  return { rows, note: null, error: validateImportRowsShape(rows) };
}

export function EventImportView(props: { hideHero?: boolean; onOpenMassPlan?: () => void }) {
  const qc = useQueryClient();
  const { active: activeSandbox } = useActiveSandbox();

  const [pickedFiles, setPickedFiles] = useState<File[]>([]);
  const pickGen = useRef(0);
  const [importRows, setImportRows] = useState<any[] | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [conversionNote, setConversionNote] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<any | null>(null);
  const [statusFilter, setStatusFilter] = useState<PreviewStatusFilter>("");
  const [jobProgress, setJobProgress] = useState<EventImportProgress | null>(null);
  const [confirmFileOverlap, setConfirmFileOverlap] = useState(false);
  const meQ = useQuery({ queryKey: ["auth", "me"], queryFn: () => authMe(), retry: 0, staleTime: 60_000 });
  const me = meQ.data && meQ.data.ok ? meQ.data.user : null;
  const canOverlap = hasPermission(me?.permissions, "gantt:overlap");

  const previewRows = ((importResult as any)?.rows ?? []) as EventImportPreviewRow[];
  const fileOverlap = previewRows.some(
    (row) => row.allowOverlap || (row.warnings ?? []).some((warning) => warning.includes("Нахлёст внутри файла"))
  );
  const resultErrors = (((importResult as any)?.errors ?? []) as Array<{ rowIndex: number; message: string }>);

  const statusCounts = useMemo(() => {
    let ok = 0;
    let warn = 0;
    let duplicate = 0;
    let error = 0;
    for (const row of previewRows) {
      const status = rowStatus(row);
      if (status === "ok") ok += 1;
      else if (status === "warn") warn += 1;
      else error += 1;
      if (rowHasProbableDuplicate(row)) duplicate += 1;
    }
    return { all: previewRows.length, ok, warn, duplicate, error };
  }, [previewRows]);

  const filteredPreviewRows = useMemo(() => {
    if (!statusFilter) return previewRows;
    if (statusFilter === "duplicate") return previewRows.filter((row) => rowHasProbableDuplicate(row));
    return previewRows.filter((row) => rowStatus(row) === statusFilter);
  }, [previewRows, statusFilter]);

  const previewM = useMutation({
    mutationFn: (rows: any[]) => previewEventsInChunks(rows, setJobProgress),
    onMutate: () => {
      setJobProgress(null);
      setImportError(null);
    },
    onSuccess: (res) => {
      setStatusFilter("");
      setConfirmFileOverlap(false);
      setImportResult(res);
    },
    onSettled: () => setJobProgress(null)
  });

  const importM = useMutation({
    mutationFn: (rows: any[]) => importEventsInChunks(rows, setJobProgress, { allowFileOverlap: confirmFileOverlap }),
    onMutate: () => {
      setJobProgress(null);
      setImportError(null);
    },
    onSuccess: async (res) => {
      setStatusFilter("");
      setImportResult(res);
      await qc.invalidateQueries({ queryKey: ["events"] });
      await qc.invalidateQueries({ queryKey: ["reservations"] });
      await qc.invalidateQueries({ queryKey: ["sandboxes"] });
    },
    onError: async (err) => {
      if (err instanceof PartialEventImportError) {
        setStatusFilter("");
        setImportResult(err.partial);
        await qc.invalidateQueries({ queryKey: ["events"] });
        await qc.invalidateQueries({ queryKey: ["reservations"] });
        await qc.invalidateQueries({ queryKey: ["sandboxes"] });
      }
    },
    onSettled: () => setJobProgress(null)
  });

  function fileKey(file: File) {
    return `${file.name}\0${file.size}\0${file.lastModified}`;
  }

  async function applyPickedFiles(next: File[]) {
    const gen = ++pickGen.current;
    setPickedFiles(next);
    setImportRows(null);
    setImportResult(null);
    setImportError(null);
    setConversionNote(null);
    setStatusFilter("");
    if (!next.length) return;
    try {
      const loaded = await loadImportFiles(next);
      if (gen !== pickGen.current) return;
      setImportRows(loaded.rows);
      setConversionNote(loaded.note);
      if (loaded.error) setImportError(loaded.error);
    } catch (err: any) {
      if (gen !== pickGen.current) return;
      setImportError(String(err?.message ?? err));
    }
  }

  const isBusy = previewM.isPending || importM.isPending;
  const busyMode = importM.isPending ? "import" : previewM.isPending ? "preview" : null;
  const busyTitle = busyMode === "import" ? "Импорт событий" : "Проверка файла";
  const progressPct =
    jobProgress && jobProgress.total > 0 ? Math.min(100, Math.round((jobProgress.done / jobProgress.total) * 100)) : null;
  const busyText =
    busyMode === "import"
      ? jobProgress
        ? `Пакет ${jobProgress.chunk} из ${jobProgress.chunks}: создаём события (${jobProgress.done} из ${jobProgress.total} строк${jobProgress.createdEvents ? `, уже создано ${jobProgress.createdEvents}` : ""})…`
        : `Создаём события по ${importRows?.length ?? 0} строкам пакетами…`
      : jobProgress
        ? `Пакет ${jobProgress.chunk} из ${jobProgress.chunks}: сверяем справочники (${jobProgress.done} из ${jobProgress.total} строк)…`
        : `Сверяем справочники и конфликты мест по ${importRows?.length ?? 0} строкам…`;
  const errorTitle = importError
    ? "Не удалось проверить файл"
    : importM.error
      ? "Не удалось завершить импорт"
      : "Не удалось проверить файл";
  const errorText =
    importError ||
    String(((previewM.error ?? importM.error) as { message?: unknown } | null)?.message ?? previewM.error ?? importM.error);

  const looksLikeMassPlanError = Boolean(importError && /массового планирования/i.test(importError));

  return (
    <div className="eventImportPage">
      {props.hideHero ? null : (
        <section className="massHero">
          <div className="massHeroText">
            <div className="massEyebrow">Загрузка данных</div>
            <h1>Импорт событий</h1>
          </div>
          <div className="massHeroStats" aria-label="Параметры импорта">
            <span><b>{importRows?.length ?? 0}</b> строк</span>
            <span><b>{activeSandbox ? "Песочница" : "Рабочий контур"}</b></span>
            <span><b>{importResult ? "Есть предпросмотр" : "Ожидает файл"}</b></span>
          </div>
        </section>
      )}

      <div className="card" style={{ display: "grid", gap: 10 }}>
        <section className="eventImportGuide" aria-label="Как устроен импорт событий">
          <div className="eventImportGuideLead">
            <h2>Как загрузить события</h2>
            <p>
              Одна строка файла — одно событие с конкретным бортом, типом работ и оперативным периодом.
              Запись идёт в текущий контур: рабочий план или активную песочницу.
              Серии с виртуальными бортами загружаются на вкладке «Массовое планирование».
            </p>
          </div>

          <ol className="eventImportSteps">
            <li>
              <strong>Подготовьте файл</strong>
              <span>
                Скачайте шаблон или добавьте книги по одной: сначала проработку слотов, затем Hangar visit.
                Они соберутся в строки импорта: часы попадут в MPS, ОТО станет типом события, KJA и REN — ангарами.
              </span>
            </li>
            <li>
              <strong>Проверьте без записи</strong>
              <span>«Предпросмотр» сверяет справочники, даты и места. События при этом не создаются.</span>
            </li>
            <li>
              <strong>Разберите строки</strong>
              <span>«Готово» и «Предупреждение» можно импортировать. «Ошибка» пропускается — её правят в файле и проверяют снова.</span>
            </li>
            <li>
              <strong>Запишите в план</strong>
              <span>«Импортировать» создаёт строки без ошибок. Крупный файл уходит пакетами. На «Плане» события видны в диапазоне текущего контура.</span>
            </li>
          </ol>
        </section>
        <div className="row" style={{ alignItems: "flex-end" }}>
          <label style={{ display: "grid", gap: 6 }}>
            <span className="muted">Файлы (.xlsx/.csv). Каждый выбор добавляется к списку</span>
            <input
              type="file"
              multiple
              accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv"
              disabled={isBusy}
              onChange={(e) => {
                const incoming = [...(e.target.files ?? [])];
                e.target.value = "";
                if (!incoming.length) return;
                const seen = new Set(pickedFiles.map(fileKey));
                const next = [...pickedFiles];
                for (const file of incoming) {
                  const key = fileKey(file);
                  if (seen.has(key)) continue;
                  seen.add(key);
                  next.push(file);
                }
                void applyPickedFiles(next);
              }}
              style={{ width: 620 }}
            />
          </label>

          <button
            type="button"
            className="btn btnGhost"
            disabled={isBusy}
            title="Скачать Excel-шаблон с колонками, примером и инструкцией"
            onClick={() => downloadEventImportTemplate()}
          >
            Скачать шаблон
          </button>

          <button
            className="btn btnPrimary"
            disabled={!importRows?.length || isBusy || Boolean(importError)}
            onClick={() => {
              if (!importRows?.length) return;
              const shapeError = validateImportRowsShape(importRows);
              if (shapeError) {
                setImportError(shapeError);
                return;
              }
              previewM.mutate(importRows);
            }}
          >
            {previewM.isPending ? "Проверяем…" : "Предпросмотр"}
          </button>

          {fileOverlap ? (
            <label className="eventImportOverlapConfirm">
              <input
                type="checkbox"
                checked={confirmFileOverlap}
                disabled={!canOverlap || isBusy}
                onChange={(e) => setConfirmFileOverlap(e.target.checked)}
              />
              Разрешить нахлёст внутри файла
              {canOverlap ? "" : " (нет права)"}
            </label>
          ) : null}

          <button
            className="btn btnPrimary"
            disabled={
              !importRows?.length ||
              isBusy ||
              Boolean(importError) ||
              !(importResult as any)?.summary?.dryRun ||
              (fileOverlap && (!confirmFileOverlap || !canOverlap))
            }
            onClick={() => {
              if (!importRows?.length) return;
              importM.mutate(importRows);
            }}
          >
            {importM.isPending
              ? "Импортируем…"
              : activeSandbox
                ? "Импортировать в песочницу"
                : "Импортировать"}
          </button>
        </div>

        {(previewM.error || importM.error || importError) && (
          <div className="eventImportErrorBanner" role="alert">
            <strong>{errorTitle}</strong>
            <div>{errorText}</div>
            {looksLikeMassPlanError && props.onOpenMassPlan ? (
              <div>
                <button type="button" className="btn btnGhost" onClick={props.onOpenMassPlan}>
                  Открыть массовое планирование
                </button>
              </div>
            ) : null}
          </div>
        )}

        {isBusy ? (
          <div className="massCalculationPanel eventImportProgress" role="status" aria-live="polite">
            <div className="massCalculationIcon" aria-hidden="true" />
            <div className="massCalculationText">
              <strong>{busyTitle}</strong>
              <span>{busyText}</span>
            </div>
            <div className="massCalculationMeta">
              <span>
                {jobProgress
                  ? `${jobProgress.done} / ${jobProgress.total} строк`
                  : `${importRows?.length ?? 0} строк`}
              </span>
              <span>
                {busyMode === "import"
                  ? jobProgress
                    ? `пакет ${jobProgress.chunk}/${jobProgress.chunks}`
                    : "запись в план"
                  : jobProgress
                    ? `пакет ${jobProgress.chunk}/${jobProgress.chunks}`
                    : "dry-run"}
              </span>
              {progressPct != null ? <span>{progressPct}%</span> : null}
            </div>
            <div className="massProgressTrack" aria-hidden="true">
              <div
                className={`massProgressBar${progressPct != null ? " isDeterminate" : ""}`}
                style={progressPct != null ? { width: `${progressPct}%` } : undefined}
              />
            </div>
          </div>
        ) : null}

        {pickedFiles.length ? (
          <div className="muted">
            <div>Выбрано {pickedFiles.length}. Следующий файл добавится к этому списку.</div>
            <ul>
              {pickedFiles.map((file) => (
                <li key={fileKey(file)}>
                  <strong>{file.name}</strong>{" "}
                  <button
                    type="button"
                    className="btn btnGhost"
                    disabled={isBusy}
                    onClick={() => void applyPickedFiles(pickedFiles.filter((item) => fileKey(item) !== fileKey(file)))}
                  >
                    Убрать
                  </button>
                </li>
              ))}
            </ul>
            {importRows ? <div>Строк к импорту: {importRows.length}</div> : null}
            {conversionNote ? <div>{conversionNote}</div> : null}
          </div>
        ) : null}

        {importResult ? (
          <div className="eventImportResult">
            <div className="eventImportResultHead">
              <strong>Результат проверки</strong>
              {"summary" in (importResult as any) ? (
                <>
                  <span className="eventImportStat">режим: {(importResult as any).summary?.dryRun ? "предпросмотр" : "импорт"}</span>
                  <span className="eventImportStat eventImportStatOk">без ошибок: {(importResult as any).summary?.okRows ?? 0}</span>
                  {statusCounts.warn > 0 ? <span className="eventImportStat eventImportStatWarn">предупреждений: {statusCounts.warn}</span> : null}
                  <span className="eventImportStat eventImportStatError">с ошибками: {(importResult as any).summary?.errorRows ?? 0}</span>
                  <span className="eventImportStat">событий: {(importResult as any).summary?.wouldCreateEvents ?? 0}</span>
                  <span className="eventImportStat">с местом: {(importResult as any).summary?.wouldCreateReservations ?? 0}</span>
                  <span className="eventImportStat">буксировок: {(importResult as any).summary?.wouldCreateTows ?? 0}</span>
                </>
              ) : (
                <>
                  <span className="eventImportStat eventImportStatOk">создано событий: {(importResult as any).createdEvents ?? 0}</span>
                  <span className="eventImportStat">с местом: {(importResult as any).createdReservations ?? 0}</span>
                  <span className="eventImportStat">создано буксировок: {(importResult as any).createdTows ?? 0}</span>
                  <span className="eventImportStat eventImportStatError">ошибок: {resultErrors.length}</span>
                </>
              )}
            </div>

            {previewRows.length ? (
              <>
                <div className="eventImportStatusToolbar">
                  <div className="profileActivityTabs" role="tablist" aria-label="Фильтр по статусу строк">
                    {(
                      [
                        { id: "" as PreviewStatusFilter, label: "Все", count: statusCounts.all },
                        { id: "ok" as PreviewStatusFilter, label: "Готово", count: statusCounts.ok },
                        { id: "warn" as PreviewStatusFilter, label: "Предупреждение", count: statusCounts.warn },
                        { id: "duplicate" as PreviewStatusFilter, label: "Дубли", count: statusCounts.duplicate },
                        { id: "error" as PreviewStatusFilter, label: "Ошибка", count: statusCounts.error }
                      ]
                    ).map((tab) => (
                      <button
                        key={tab.id || "ALL"}
                        type="button"
                        role="tab"
                        aria-selected={statusFilter === tab.id}
                        className={`profileActivityTab${statusFilter === tab.id ? " profileActivityTabActive" : ""}`}
                        onClick={() => setStatusFilter(tab.id)}
                      >
                        {tab.label}
                        <span className="profileActivityTabCount">{tab.count}</span>
                      </button>
                    ))}
                  </div>
                  {statusFilter ? (
                    <button type="button" className="btn btnGhost" onClick={() => setStatusFilter("")}>
                      Сбросить фильтр
                    </button>
                  ) : null}
                </div>

                {filteredPreviewRows.length ? (
                  <div className="eventImportTableWrap">
                    <table className="table eventImportTable">
                      <thead>
                        <tr>
                          <th>Строка</th>
                          <th>Статус</th>
                          <th>Событие</th>
                          <th>Тип события</th>
                          <th>Борт</th>
                          <th>Период</th>
                          <th>Бюджетный период</th>
                          <th>Фактический период</th>
                          <th>Буксировка</th>
                          <th>Ангар / место</th>
                          <th>Вариант</th>
                          <th>Цех</th>
                          <th>L/B</th>
                          <th>DeadLine</th>
                          <th>Комментарий</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredPreviewRows.map((row) => {
                          const status = rowStatus(row);
                          return (
                            <tr
                              key={row.rowIndex}
                              className={
                                status === "error"
                                  ? "eventImportRowError"
                                  : status === "warn"
                                    ? "eventImportRowWarn"
                                    : "eventImportRowOk"
                              }
                            >
                              <td>{row.rowIndex}</td>
                              <td>
                                <span
                                  className={
                                    status === "error"
                                      ? "eventImportBadge eventImportBadgeError"
                                      : status === "warn"
                                        ? "eventImportBadge eventImportBadgeWarn"
                                        : "eventImportBadge eventImportBadgeOk"
                                  }
                                >
                                  {status === "error" ? "Ошибка" : status === "warn" ? "Предупреждение" : "Готово"}
                                </span>
                              </td>
                              <td>
                                {row.title || "—"}
                                {row.eventStatusName ? <div className="muted">{row.eventStatusName}</div> : null}
                              </td>
                              <td>{row.eventTypeKey || "—"}</td>
                              <td>{row.aircraftTail || "—"}</td>
                              <td>{formatImportPeriod(row.startAt, row.endAt)}</td>
                              <td>{formatImportPeriod(row.budgetStartAt, row.budgetEndAt)}</td>
                              <td>{formatImportPeriod(row.actualStartAt, row.actualEndAt)}</td>
                              <td>{formatImportPeriod(row.towStartAt, row.towEndAt)}</td>
                              <td>
                                {row.hangar || "—"}
                                {row.stand ? <span className="muted"> / {row.stand}</span> : null}
                              </td>
                              <td>{row.layout || "—"}</td>
                              <td>{row.workshop || "—"}</td>
                              <td>{formatLineBase(row.lineBase)}</td>
                              <td>{formatImportDay(row.deadlineAt ?? undefined)}</td>
                              <td className="eventImportMessageCell">
                                {row.error ? <div className="eventImportErrorText">{row.error}</div> : null}
                                {row.warnings?.length ? (
                                  <div className="eventImportWarnings">
                                    {row.warnings.map((w, idx) => (
                                      <div key={idx}>{w}</div>
                                    ))}
                                  </div>
                                ) : row.ok ? (
                                  <span className="muted">Можно импортировать</span>
                                ) : null}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="eventImportEmptyFilter">
                    <strong>По выбранному статусу строк нет</strong>
                    <span className="muted">Сбросьте фильтр или выберите другой статус.</span>
                  </div>
                )}
              </>
            ) : resultErrors.length ? (
              <div className="eventImportErrorsList">
                {resultErrors.map((err) => (
                  <div key={`${err.rowIndex}:${err.message}`} className="eventImportErrorText">
                    Строка {err.rowIndex}: {err.message}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <EventImportGuideReference />
    </div>
  );
}
