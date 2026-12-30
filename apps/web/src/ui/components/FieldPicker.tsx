import { useMemo, useState, useRef, useEffect, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import type { PrimaryCatalogField } from "../../lib/ganttTableColumns";
import { matchesSmartSearch } from "../../lib/smartSearch";

type Props = {
  fields: PrimaryCatalogField[];
  pinnedKeys: Set<string>;
  extraKeys: string[];
  onToggle: (key: string, isPinned: boolean) => void;
  onClose: () => void;
  anchorEl: HTMLElement | null;
  containIn?: HTMLElement | null;
};

function fieldTitle(f: PrimaryCatalogField): string {
  const base = f.label || f.key;
  const col = f.excelColumn;
  return col && col !== "—" ? `${col} · ${base}` : base;
}

function fieldGroup(f: PrimaryCatalogField): string {
  return f.group || f.subgroup || f.key.split(".")[0] || f.key;
}

export function FieldPicker({ fields, pinnedKeys, extraKeys, onToggle, onClose, anchorEl }: Props) {
  const [q, setQ] = useState("");
  const [pos, setPos] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => { searchRef.current?.focus(); }, []);
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (panelRef.current?.contains(target) || anchorEl?.contains(target)) return;
      onClose();
    };
    // Тот же щелчок, который открыл список, не должен его сразу закрыть.
    const arm = window.setTimeout(() => {
      document.addEventListener("mousedown", handler, true);
    }, 0);
    return () => {
      window.clearTimeout(arm);
      document.removeEventListener("mousedown", handler, true);
    };
  }, [onClose, anchorEl]);

  const grouped = useMemo(() => {
    const query = q.trim().toLocaleLowerCase("ru");
    const groups = new Map<string, PrimaryCatalogField[]>();
    fields.forEach((f) => {
      if (query) {
        const hay = `${f.label} ${f.group ?? ""} ${f.subgroup ?? ""} ${f.excelColumn ?? ""} ${f.key}`.toLocaleLowerCase("ru");
        if (!matchesSmartSearch(hay, query)) return;
      }
      const g = fieldGroup(f);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push(f);
    });
    return groups;
  }, [fields, q]);

  const groupOrder = useMemo(() => Array.from(grouped.keys()).sort((a, b) => a.localeCompare(b, "ru")), [grouped]);

  useLayoutEffect(() => {
    if (!anchorEl) return;
    const place = () => {
      const r = anchorEl.getBoundingClientRect();
      const gap = 6;
      const width = 260;
      const maxH = 220;
      const below = window.innerHeight - r.bottom - gap - 8;
      const above = r.top - gap - 8;
      const up = below < 120 && above > below;
      const maxHeight = Math.max(120, Math.min(maxH, up ? above : below));
      let left = r.left;
      if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
      setPos({
        top: up ? Math.max(8, r.top - gap - maxHeight) : r.bottom + gap,
        left,
        width,
        maxHeight
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchorEl]);

  if (!anchorEl || !pos) return null;

  return createPortal(
    <div ref={panelRef} className="fpPicker" style={{ top: pos.top, left: pos.left, width: pos.width, maxHeight: pos.maxHeight }}>
      <div className="fpHead">
        <input ref={searchRef} className="fpSearch" placeholder="Поиск поля…" value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") onClose(); }} />
      </div>
      <div className="fpBody">
        {groupOrder.map((group) => (
          <div key={group}>
            <div className="fpGroupName">{group}</div>
            {grouped.get(group)!.map((f) => {
              const isPinned = pinnedKeys.has(f.key);
              const isAdded = extraKeys.includes(f.key);
              return (
                <button key={f.key} type="button"
                  className={`fpItem${(isPinned || isAdded) ? " fpItemOn" : ""}`}
                  onClick={() => onToggle(f.key, isPinned)}>
                  {fieldTitle(f)}
                </button>
              );
            })}
          </div>
        ))}
        {groupOrder.length === 0 && <div className="fpEmpty">Ничего не найдено</div>}
      </div>
    </div>,
    document.body
  );
}