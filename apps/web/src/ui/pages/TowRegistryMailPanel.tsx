import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiGet, apiPost, apiPut } from "../../lib/api";
import { MultiSelectDropdown } from "../components/MultiSelectDropdown";

type Template = { subjectTemplate: string; bodyTemplate: string };
type SendItem = {
  id: string;
  fromMsk: string;
  toMsk: string;
  actor: string;
  subject: string;
  recipients: string[];
  sentMsk: string;
  rowCount: number;
  messageId: string;
};
type LetterPreview = { subject: string; html: string; text: string; rows: number; periodLabel: string };

type FilterKey = "period" | "status" | "who" | "to";
type SortKey = "status" | "at" | "actor" | "rows" | "period" | "to";

function parseEmails(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[\s,;]+/)
        .map((item) => item.trim().toLowerCase())
        .filter((item) => item.includes("@"))
    )
  ];
}

function statusOf(item: SendItem): "SENT" | "FIXED" {
  return item.messageId ? "SENT" : "FIXED";
}

function statusLabel(status: "SENT" | "FIXED"): string {
  return status === "SENT" ? "Отправлен" : "Только фиксация";
}

function dayOf(value: string): string {
  return value.split(",")[0]?.trim() || value;
}

function stampOf(value: string): number {
  const match = value.match(/(\d{2})\.(\d{2})\.(\d{4})(?:,?\s*(\d{2}):(\d{2}))?/);
  return match ? Date.UTC(+match[3], +match[2] - 1, +match[1], +(match[4] ?? 0), +(match[5] ?? 0)) : 0;
}

export function TowRegistryMailPanel() {
  const qc = useQueryClient();
  const templateQ = useQuery({
    queryKey: ["tow-mail-template"],
    queryFn: () => apiGet<Template>("/api/mail-digest/tow-template")
  });
  const sendsQ = useQuery({
    queryKey: ["tows-sends"],
    queryFn: () => apiGet<{ items: SendItem[] }>("/api/tows/sends")
  });
  const [subject, setSubject] = useState("Реестр буксировок {{period}}");
  const [body, setBody] = useState("");
  const [recipients, setRecipients] = useState<string[]>([]);
  const [emailDraft, setEmailDraft] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [message, setMessage] = useState("");
  const [filters, setFilters] = useState<Record<FilterKey, string[]>>({ period: [], status: [], who: [], to: [] });
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "at", dir: "desc" });
  const [sortClicks, setSortClicks] = useState(0);
  const [letterDirty, setLetterDirty] = useState(false);
  const [draftHtml, setDraftHtml] = useState("");
  const letterRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!templateQ.data) return;
    setSubject(templateQ.data.subjectTemplate);
    setBody(templateQ.data.bodyTemplate);
  }, [templateQ.data]);

  const items = sendsQ.data?.items ?? [];
  const selected = items.find((item) => item.id === selectedId) ?? null;

  useEffect(() => {
    if (selectedId && items.some((item) => item.id === selectedId)) return;
    setSelectedId(items[0]?.id ?? "");
  }, [items, selectedId]);

  const previewQ = useQuery({
    queryKey: ["tow-mail-preview", selectedId, subject, body],
    queryFn: () =>
      apiPost<LetterPreview>("/api/mail-digest/tow-preview", {
        sendId: selectedId,
        subjectTemplate: subject,
        bodyTemplate: body
      }),
    enabled: Boolean(selectedId)
  });

  useEffect(() => {
    setLetterDirty(false);
    setDraftHtml("");
  }, [selectedId, subject, body, previewQ.data?.html]);

  useEffect(() => {
    if (!letterRef.current || letterDirty) return;
    letterRef.current.innerHTML = previewQ.data?.html || "";
  }, [previewQ.data?.html, letterDirty]);

  const saveM = useMutation({
    mutationFn: () => apiPut<Template>("/api/mail-digest/tow-template", { subjectTemplate: subject, bodyTemplate: body }),
    onSuccess: async () => {
      setMessage("Шаблон сохранён.");
      await qc.invalidateQueries({ queryKey: ["tow-mail-template"] });
    }
  });
  const sendM = useMutation({
    mutationFn: () => {
      const list = [...new Set([...recipients, ...parseEmails(emailDraft)])];
      if (!selectedId) throw new Error("Выберите зафиксированную версию");
      if (!list.length) throw new Error("Укажите получателей");
      return apiPost<{ subject: string; recipients: string[]; rows: number }>("/api/tows/dispatch", {
        sendId: selectedId,
        recipients: list,
        target: "list",
        subjectTemplate: subject,
        bodyTemplate: body,
        subject: previewQ.data?.subject,
        html: letterDirty ? draftHtml || letterRef.current?.innerHTML : undefined,
        text: letterDirty ? letterRef.current?.innerText : undefined
      });
    },
    onSuccess: async (res) => {
      setMessage(`Письмо «${res.subject}» отправлено: ${res.recipients.join(", ")}. Вложений: Excel, строк ${res.rows}.`);
      await qc.invalidateQueries({ queryKey: ["tows-sends"] });
    }
  });

  const matches = (row: SendItem, skip?: FilterKey) => {
    if (skip !== "period" && filters.period.length && !filters.period.includes(dayOf(row.sentMsk))) return false;
    if (skip !== "status" && filters.status.length && !filters.status.includes(statusOf(row))) return false;
    if (skip !== "who" && filters.who.length && !filters.who.includes(row.actor)) return false;
    if (skip !== "to" && filters.to.length && !row.recipients.some((email) => filters.to.includes(email))) return false;
    return true;
  };

  const optionsFor = (key: FilterKey) => {
    const rows = items.filter((row) => matches(row, key));
    let ids: string[] = [];
    if (key === "period") ids = [...new Set(rows.map((row) => dayOf(row.sentMsk)))];
    else if (key === "status") ids = (["SENT", "FIXED"] as const).filter((id) => rows.some((row) => statusOf(row) === id));
    else if (key === "who") ids = [...new Set(rows.map((row) => row.actor))];
    else ids = [...new Set(rows.flatMap((row) => row.recipients))];
    filters[key].forEach((id) => {
      if (!ids.includes(id)) ids.push(id);
    });
    return ids.map((id) => ({ id, label: key === "status" ? statusLabel(id as "SENT" | "FIXED") : id }));
  };

  const visible = useMemo(() => {
    const rows = items.filter((row) => matches(row));
    const dir = sort.dir === "asc" ? 1 : -1;
    return rows.slice().sort((a, b) => {
      if (sort.key === "at") return (stampOf(a.sentMsk) - stampOf(b.sentMsk)) * dir;
      if (sort.key === "rows") return (a.rowCount - b.rowCount) * dir;
      const av = sort.key === "status" ? statusLabel(statusOf(a)) : sort.key === "period" ? `${a.fromMsk} – ${a.toMsk}` : sort.key === "to" ? a.recipients.join(", ") : a.actor;
      const bv = sort.key === "status" ? statusLabel(statusOf(b)) : sort.key === "period" ? `${b.fromMsk} – ${b.toMsk}` : sort.key === "to" ? b.recipients.join(", ") : b.actor;
      return String(av).localeCompare(String(bv), "ru") * dir;
    });
  }, [items, filters, sort]);

  const clickSort = (key: SortKey) => {
    if (sortClicks === 0) {
      setSortClicks(1);
      setSort({ key, dir: "asc" });
      return;
    }
    if (sort.key !== key) {
      setSortClicks(1);
      setSort({ key, dir: key === "at" ? "desc" : "asc" });
      return;
    }
    if (sortClicks === 1) {
      setSortClicks(2);
      setSort({ key, dir: sort.dir === "asc" ? "desc" : "asc" });
      return;
    }
    setSortClicks(0);
    setSort({ key: "at", dir: "desc" });
  };

  const addRecipients = () => {
    const next = parseEmails(emailDraft);
    if (!next.length) return;
    setRecipients((prev) => [...new Set([...prev, ...next])]);
    setEmailDraft("");
  };

  const filterDefs: { key: FilterKey; label: string; search: string }[] = [
    { key: "period", label: "Период фиксации", search: "Найти дату" },
    { key: "status", label: "Статус", search: "Найти статус" },
    { key: "who", label: "Кто", search: "Найти автора" },
    { key: "to", label: "Кому", search: "Найти адрес" }
  ];
  const cols: { key: SortKey; label: string }[] = [
    { key: "status", label: "Статус" },
    { key: "at", label: "Когда (МСК)" },
    { key: "actor", label: "Кто" },
    { key: "rows", label: "Строк" },
    { key: "period", label: "Период" },
    { key: "to", label: "Кому" }
  ];

  return (
    <div className="mailWorkspace">
      <section className="mailPanel">
        <div className="mailObjHead">
          <div>
            <h2>Шаблон реестра буксировок</h2>
            <div className="mailObjMeta">Снимок плана фиксируется в РМ «Буксировки». В письме таблица по ангарам и Excel.</div>
          </div>
          <div className="mailWizardFooterLeft">
            <button className="btn" type="button" disabled={saveM.isPending} onClick={() => saveM.mutate()}>
              Сохранить шаблон
            </button>
          </div>
        </div>
        <div className="mailFormRow">
          <div className="mailFormLab">
            Тема<span className="mailFormHint">{"{{period}}, {{contour}}, {{rows}}"}</span>
          </div>
          <div className="mailFormCtrl">
            <input className="evInput" value={subject} onChange={(event) => setSubject(event.target.value)} />
          </div>
        </div>
        <div className="mailFormRow">
          <div className="mailFormLab">Вступление</div>
          <div className="mailFormCtrl">
            <textarea className="mailDigestDesc" rows={3} value={body} onChange={(event) => setBody(event.target.value)} />
          </div>
        </div>
        {saveM.isError ? <div className="error">{String((saveM.error as Error).message ?? saveM.error)}</div> : null}
      </section>

      <section className="mailPanel mailHistPanel">
        <div>
          <h2>Журнал фиксаций и отправок</h2>
          <div className="muted adminHint">Версия без письма ещё не отправлена. Повторная отправка пишет новый идентификатор письма к той же версии.</div>
        </div>
        <div className="mailHistFilters">
          {filterDefs.map((def) => (
            <label key={def.key} className={`mailHistFilter ${filters[def.key].length ? "mailHistFilterOn" : ""}`}>
              <span>{def.label}</span>
              <MultiSelectDropdown
                compact
                smartSearch
                searchable
                portal
                placeholder="все"
                searchPlaceholder={def.search}
                options={optionsFor(def.key)}
                value={filters[def.key]}
                onChange={(next) => setFilters((prev) => ({ ...prev, [def.key]: next }))}
              />
            </label>
          ))}
          <button
            type="button"
            className="btn"
            onClick={() => setFilters({ period: [], status: [], who: [], to: [] })}
          >
            Сбросить
          </button>
        </div>
        {sendsQ.isFetching ? <div className="muted">обновление…</div> : null}
        {items.length === 0 && !sendsQ.isFetching ? <div className="muted">Зафиксированных версий пока нет</div> : null}
        <div className="mailHistoryWrap">
          <table className="mailHistoryTable mailHistTable">
            <thead>
              <tr>
                <th className="mailRegPick"></th>
                {cols.map((col) => (
                  <th key={col.key}>
                    <button type="button" onClick={() => clickSort(col.key)}>
                      {col.label}
                      {sort.key === col.key ? <span className="mailSortMark">{sort.dir === "asc" ? "↑" : "↓"}</span> : null}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((send) => {
                const status = statusOf(send);
                return (
                  <tr
                    key={send.id}
                    className={`mailRegRow ${selectedId === send.id ? "mailRegRowOn" : ""}`}
                    onClick={() => setSelectedId(send.id)}
                  >
                    <td className="mailRegPick">
                      <input type="radio" name="towSend" checked={selectedId === send.id} onChange={() => setSelectedId(send.id)} />
                    </td>
                    <td>
                      <span className="mailHistStatus" data-tip={statusLabel(status)} aria-label={statusLabel(status)}>
                        <span className={`mailHistDot mailHistDot_${status}`} />
                      </span>
                    </td>
                    <td>{send.sentMsk}</td>
                    <td>{send.actor}</td>
                    <td>{send.rowCount}</td>
                    <td className="muted">
                      {send.fromMsk} – {send.toMsk}
                    </td>
                    <td className="muted">{send.recipients.length ? send.recipients.join(", ") : "—"}</td>
                  </tr>
                );
              })}
              {!visible.length && items.length ? (
                <tr>
                  <td colSpan={7} className="muted">
                    Зафиксированных версий по выбранным фильтрам нет.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      {selected ? (
        <section className="mailPanel mailHistPanel">
          <h2>Превью письма</h2>
          <div className="muted">
            Тема: <b>{previewQ.data?.subject || selected.subject}</b>
          </div>
          <div className="mailWizardFooterLeft">
            <div className="muted">Так письмо увидят получатели. Можно править прямо здесь.</div>
            {letterDirty ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setLetterDirty(false);
                  setDraftHtml("");
                }}
              >
                Вернуть автоматическое письмо
              </button>
            ) : null}
          </div>
          {previewQ.isFetching ? <div className="muted">Собираю письмо…</div> : null}
          {previewQ.error ? <div className="error">{String((previewQ.error as Error).message || previewQ.error)}</div> : null}
          <div
            ref={letterRef}
            className="mailLetterEdit"
            contentEditable
            role="textbox"
            aria-multiline="true"
            aria-label="Превью письма реестра"
            suppressContentEditableWarning
            onInput={(event) => {
              setLetterDirty(true);
              setDraftHtml(event.currentTarget.innerHTML);
            }}
          />
          {letterDirty ? <div className="muted">Письмо изменено: получатели увидят эту версию.</div> : null}
          <div className="muted">К письму прикладывается Excel, строк {previewQ.data?.rows ?? selected.rowCount}.</div>
          <div className="mailRegSend">
            <div className="mailFormLab">
              Получатели<span className="mailFormHint">Через запятую или с новой строки</span>
            </div>
            <div className="mailFormCtrl">
              <div className="mailChipRow">
                {recipients.map((email) => (
                  <span key={email} className="mailChip">
                    {email}
                    <button type="button" className="mailChipRemove" onClick={() => setRecipients((prev) => prev.filter((item) => item !== email))}>
                      ×
                    </button>
                  </span>
                ))}
              </div>
              <div className="adminFormRow adminFormRowWrap">
                <input
                  className="evInput"
                  value={emailDraft}
                  placeholder="адреса через запятую или с новой строки"
                  onChange={(event) => setEmailDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      addRecipients();
                    }
                  }}
                />
                <button type="button" className="btn" onClick={addRecipients}>
                  Добавить
                </button>
              </div>
            </div>
            <button className="btn btnPrimary" type="button" disabled={sendM.isPending || !selectedId} onClick={() => sendM.mutate()}>
              Отправить с Excel
            </button>
          </div>
          {sendM.isError ? <div className="error">{String((sendM.error as Error).message ?? sendM.error)}</div> : null}
          {message ? <div className="muted">{message}</div> : null}
        </section>
      ) : null}
    </div>
  );
}
