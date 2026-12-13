import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

export type NavFlyoutBox = {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
};

/**
 * Панель справа от кнопки навбара, вне прокрутки.
 * align "start" — верх панели у верха кнопки, "end" — низ у низа кнопки.
 */
export function useNavSidePanel(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  widthCap: number,
  maxHeightCap: number,
  align: "start" | "end"
): NavFlyoutBox | null {
  const [box, setBox] = useState<NavFlyoutBox | null>(null);

  const sync = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const gap = 10;
    const width = Math.min(widthCap, Math.max(160, window.innerWidth - 80));
    let left = rect.right + gap;
    if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
    const cap = Math.min(maxHeightCap, Math.floor(window.innerHeight * 0.7));
    const spaceAbove = rect.bottom - 8;
    const spaceBelow = window.innerHeight - rect.top - 8;

    const openUp = align === "end" ? spaceAbove >= 120 || spaceAbove >= spaceBelow : spaceBelow < 120 && spaceAbove > spaceBelow;
    if (openUp) {
      setBox({
        left,
        width,
        bottom: Math.max(8, window.innerHeight - rect.bottom),
        maxHeight: Math.max(120, Math.min(cap, spaceAbove))
      });
      return;
    }
    setBox({
      left,
      width,
      top: Math.max(8, rect.top),
      maxHeight: Math.max(120, Math.min(cap, spaceBelow))
    });
  }, [align, anchorRef, maxHeightCap, widthCap]);

  useLayoutEffect(() => {
    if (!open) {
      setBox(null);
      return;
    }
    sync();
  }, [open, sync]);

  useEffect(() => {
    if (!open) return;
    const onScroll = (event: Event) => {
      const target = event.target;
      const anchor = anchorRef.current;
      if (target instanceof Element && anchor && !target.contains(anchor)) return;
      sync();
    };
    const onResize = () => sync();
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, sync]);

  return box;
}

/** Подсказка справа от иконки. Рисуется в body, чтобы её не обрезала прокрутка навбара. */
export function useNavTooltip(label: string) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const show = useCallback((el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    setPos({ top: rect.top + rect.height / 2, left: rect.right + 10 });
  }, []);

  const hide = useCallback(() => setPos(null), []);

  useEffect(() => {
    if (!pos) return;
    const onHide = () => setPos(null);
    window.addEventListener("scroll", onHide, true);
    window.addEventListener("resize", onHide);
    return () => {
      window.removeEventListener("scroll", onHide, true);
      window.removeEventListener("resize", onHide);
    };
  }, [pos]);

  const node =
    pos && typeof document !== "undefined"
      ? createPortal(
          <span className="navTooltip" style={{ top: pos.top, left: pos.left }} role="tooltip">
            {label}
          </span>,
          document.body
        )
      : null;

  return { show, hide, node };
}

export function navFlyoutStyle(box: NavFlyoutBox): {
  position: "fixed";
  left: number;
  top: number | "auto";
  bottom: number | "auto";
  width: number;
  maxHeight: number;
  zIndex: number;
} {
  return {
    position: "fixed",
    left: box.left,
    top: box.top ?? "auto",
    bottom: box.bottom ?? "auto",
    width: box.width,
    maxHeight: box.maxHeight,
    zIndex: 100
  };
}
