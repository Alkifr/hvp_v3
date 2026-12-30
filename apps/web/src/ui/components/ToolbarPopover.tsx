import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function ToolbarPopover(props: {
  label: ReactNode;
  title?: string;
  active?: boolean;
  badge?: string | number | null;
  align?: "left" | "right";
  panelClassName?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const btn = btnRef.current;
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      const panel = panelRef.current;
      const width = panel?.offsetWidth ?? 340;
      const height = panel?.offsetHeight ?? 180;
      const gap = 6;
      let left = props.align === "right" ? r.right - width : r.left;
      left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
      let top = r.bottom + gap;
      if (top + height > window.innerHeight - 8 && r.top - gap - height > 8) top = r.top - gap - height;
      setPos({ top, left });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, props.align, props.children]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      // Список выбора рисуется отдельно от кнопки. Щелчок по нему не должен закрывать панель раньше выбора.
      if (target instanceof Element && target.closest(".ssdPanelPortal, .msdPanel")) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`tbPopover${open ? " tbPopoverOpen" : ""}`}>
      <button
        ref={btnRef}
        type="button"
        className={`btn tbPopoverBtn${props.active ? " tbPopoverBtnActive" : ""}${open ? " tbPopoverBtnOpen" : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={props.title}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="tbPopoverBtnLabel">{props.label}</span>
        {props.badge != null && props.badge !== "" && props.badge !== 0 ? (
          <span className="tbPopoverBadge">{props.badge}</span>
        ) : null}
        <span className="tbPopoverCaret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open
        ? createPortal(
            <div
              ref={panelRef}
              className={`tbPopoverPanel${props.align === "right" ? " tbPopoverPanelRight" : ""}${
                props.panelClassName ? ` ${props.panelClassName}` : ""
              }`}
              style={{ position: "fixed", top: pos?.top ?? -9999, left: pos?.left ?? 8, zIndex: 80 }}
              role="dialog"
            >
              {props.children}
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
