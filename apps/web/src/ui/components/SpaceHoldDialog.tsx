import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPatch, apiPost } from "../../lib/api";
import { fromInputMskOptional, toInputMsk } from "../../lib/localDate";
import { hangarAllowsStandPlacement } from "../../lib/hangarPlacement";

export type SpaceHoldRecord = {
  id: string;
  hangarId: string;
  hangarName: string;
  layoutId: string | null;
  layoutName: string | null;
  standId: string | null;
  standCode: string | null;
  scope: "hangar" | "stand";
  startAt: string;
  endAt: string;
  title: string;
  notes: string | null;
};

type HangarOption = { id: string; name: string; code?: string | null; isActive?: boolean; isPhysical?: boolean };
type LayoutOption = { id: string; name: string; code?: string | null; hangarId: string };
type StandOption = { id: string; code: string; name?: string | null; layoutId: string };

function formatHoldWhen(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf())) return value;
  return date.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Moscow"
  });
}

export function SpaceHoldDialog(props: {
  canEdit: boolean;
  from: string;
  to: string;
  holdId?: string | null;
  presetHangarId?: string;
  presetLayoutId?: string;
  presetStandId?: string;
  defaultStart: string;
  defaultEnd: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const holdsQ = useQuery({
    queryKey: ["space-holds", props.from, props.to],
    queryFn: () => apiGet<{ holds: SpaceHoldRecord[] }>(`/api/space-holds?from=${encodeURIComponent(props.from)}&to=${encodeURIComponent(props.to)}`)
  });
  const hangarsQ = useQuery({
    queryKey: ["ref", "hangars"],
    queryFn: () => apiGet<HangarOption[]>("/api/ref/hangars")
  });
  const [editingId, setEditingId] = useState<string | null>(props.holdId ?? null);
  const hydratedId = useRef<string | null>(null);
  const [scope, setScope] = useState<"hangar" | "stand">(props.presetStandId ? "stand" : "hangar");
  const [hangarId, setHangarId] = useState(props.presetHangarId ?? "");
  const [layoutId, setLayoutId] = useState(props.presetLayoutId ?? "");
  const [standId, setStandId] = useState(props.presetStandId ?? "");
  const [title, setTitle] = useState("Ремонт");
  const [notes, setNotes] = useState("");
  const [startAt, setStartAt] = useState(props.defaultStart);
  const [endAt, setEndAt] = useState(props.defaultEnd);
  const [formError, setFormError] = useState("");
  const editing = (holdsQ.data?.holds ?? []).find((hold) => hold.id === editingId) ?? null;

  const fillHold = (hold: SpaceHoldRecord) => {
    setEditingId(hold.id);
    hydratedId.current = hold.id;
    setScope(hold.scope);
    setHangarId(hold.hangarId);
    setLayoutId(hold.layoutId ?? "");
    setStandId(hold.standId ?? "");
    setTitle(hold.title);
    setNotes(hold.notes ?? "");
    setStartAt(toInputMsk(hold.startAt));
    setEndAt(toInputMsk(hold.endAt));
    setFormError("");
  };

  useEffect(() => {
    if (!editingId || hydratedId.current === editingId) return;
    const hold = (holdsQ.data?.holds ?? []).find((item) => item.id === editingId);
    if (!hold) return;
    fillHold(hold);
  }, [editingId, holdsQ.data]);

  const layoutsQ = useQuery({
    queryKey: ["ref", "layouts", "space-hold", hangarId],
    enabled: Boolean(hangarId),
    queryFn: () => apiGet<LayoutOption[]>(`/api/ref/layouts?hangarId=${encodeURIComponent(hangarId)}&activeOnly=1`)
  });
  const standsQ = useQuery({
    queryKey: ["ref", "stands", "space-hold", layoutId],
    enabled: scope === "stand" && Boolean(layoutId),
    queryFn: () => apiGet<StandOption[]>(`/api/ref/stands?layoutId=${encodeURIComponent(layoutId)}&activeOnly=1`)
  });
  const hangars = useMemo(
    () => (hangarsQ.data ?? []).filter((hangar) => hangar.isActive !== false && hangarAllowsStandPlacement(hangar)),
    [hangarsQ.data]
  );

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ["space-holds"] });
    await qc.invalidateQueries({ queryKey: ["hangar-planning"] });
  };

  const saveM = useMutation({
    mutationFn: async () => {
      const start = fromInputMskOptional(startAt);
      const end = fromInputMskOptional(endAt);
      if (!hangarId) throw new Error("Выберите ангар");
      if (!title.trim()) throw new Error("Укажите, зачем занято место");
      if (!start || !end) throw new Error("Укажите начало и окончание");
      if (scope === "stand" && !standId) throw new Error("Выберите место");
      const body = {
        hangarId,
        standId: scope === "stand" ? standId : null,
        startAt: start,
        endAt: end,
        title: title.trim(),
        notes: notes.trim() || null
      };
      if (editing) return apiPatch<SpaceHoldRecord>(`/api/space-holds/${editing.id}`, body);
      return apiPost<SpaceHoldRecord>("/api/space-holds", body);
    },
    onSuccess: async () => {
      setFormError("");
      await refresh();
      props.onClose();
    },
    onError: (error: Error) => setFormError(error.message)
  });

  const deleteM = useMutation({
    mutationFn: (id: string) => apiDelete(`/api/space-holds/${id}`),
    onSuccess: async () => {
      await refresh();
      props.onClose();
    },
    onError: (error: Error) => setFormError(error.message)
  });

  const holds = holdsQ.data?.holds ?? [];

  return (
    <div className="modalBackdrop" role="presentation" onMouseDown={props.onClose}>
      <div
        className="modalWindow spaceHoldDialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="spaceHoldTitle"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modalHeader">
          <div className="modalTitle" id="spaceHoldTitle">{editing ? "Занятие места" : "Занять ангар или место"}</div>
          <button type="button" className="modalClose" onClick={props.onClose} aria-label="Закрыть">
            ×
          </button>
        </header>
        <div className="modalBody">
          <p className="muted">
            Без борта и типа ВС. Ангар целиком или одно место закрывается на период ремонта или другой занятости.
          </p>
          <div className="spaceHoldScope">
            <label>
              <input type="radio" name="spaceHoldScope" checked={scope === "hangar"} disabled={!props.canEdit} onChange={() => setScope("hangar")} />
              Весь ангар
            </label>
            <label>
              <input type="radio" name="spaceHoldScope" checked={scope === "stand"} disabled={!props.canEdit} onChange={() => setScope("stand")} />
              Конкретное место
            </label>
          </div>
          <label className="refLabel">
            <span>Ангар</span>
            <select className="refInput" value={hangarId} disabled={!props.canEdit} onChange={(event) => { setHangarId(event.target.value); setLayoutId(""); setStandId(""); }}>
              <option value="">— выберите —</option>
              {hangars.map((hangar) => (
                <option key={hangar.id} value={hangar.id}>{hangar.name}</option>
              ))}
            </select>
          </label>
          {scope === "stand" ? (
            <>
              <label className="refLabel">
                <span>Схема</span>
                <select className="refInput" value={layoutId} disabled={!props.canEdit || !hangarId} onChange={(event) => { setLayoutId(event.target.value); setStandId(""); }}>
                  <option value="">— выберите —</option>
                  {(layoutsQ.data ?? []).map((layout) => (
                    <option key={layout.id} value={layout.id}>{layout.name}</option>
                  ))}
                </select>
              </label>
              <label className="refLabel">
                <span>Место</span>
                <select className="refInput" value={standId} disabled={!props.canEdit || !layoutId} onChange={(event) => setStandId(event.target.value)}>
                  <option value="">— выберите —</option>
                  {(standsQ.data ?? []).map((stand) => (
                    <option key={stand.id} value={stand.id}>{stand.code}{stand.name && stand.name !== stand.code ? ` · ${stand.name}` : ""}</option>
                  ))}
                </select>
              </label>
            </>
          ) : null}
          <label className="refLabel">
            <span>Зачем занято</span>
            <input className="refInput" value={title} maxLength={200} disabled={!props.canEdit} onChange={(event) => setTitle(event.target.value)} />
          </label>
          <div className="spaceHoldDates">
            <label className="refLabel">
              <span>Начало</span>
              <input className="refInput" type="datetime-local" value={startAt} disabled={!props.canEdit} onChange={(event) => setStartAt(event.target.value)} />
            </label>
            <label className="refLabel">
              <span>Окончание</span>
              <input className="refInput" type="datetime-local" value={endAt} disabled={!props.canEdit} onChange={(event) => setEndAt(event.target.value)} />
            </label>
          </div>
          <label className="refLabel">
            <span>Комментарий</span>
            <textarea className="refInput" rows={2} maxLength={2000} value={notes} disabled={!props.canEdit} onChange={(event) => setNotes(event.target.value)} />
          </label>
          {formError ? <div className="errorMsg">{formError}</div> : null}
          {holds.length > 0 ? (
            <div className="spaceHoldList">
              <div className="muted">Занятия в открытом периоде</div>
              <ul>
                {holds.map((hold) => (
                  <li key={hold.id}>
                    <button type="button" className={hold.id === editing?.id ? "spaceHoldListActive" : ""} onClick={() => fillHold(hold)}>
                      <b>{hold.title}</b>
                      <span>{hold.scope === "hangar" ? `${hold.hangarName} целиком` : `${hold.hangarName} / ${hold.standCode ?? "место"}`}</span>
                      <small>{formatHoldWhen(hold.startAt)} — {formatHoldWhen(hold.endAt)}</small>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        <footer className="modalFooter">
          {editing && props.canEdit ? (
            <button type="button" className="btn btnGhost" disabled={deleteM.isPending} onClick={() => deleteM.mutate(editing.id)}>
              Снять занятие
            </button>
          ) : <span />}
          <div className="spaceHoldFooterActions">
            <button type="button" className="btn btnGhost" onClick={props.onClose}>Закрыть</button>
            {props.canEdit ? (
              <button type="button" className="btn btnPrimary" disabled={saveM.isPending} onClick={() => saveM.mutate()}>
                {editing ? "Сохранить" : "Занять"}
              </button>
            ) : null}
          </div>
        </footer>
      </div>
    </div>
  );
}
