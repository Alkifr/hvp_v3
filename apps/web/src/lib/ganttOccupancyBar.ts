/** Ярко-красный бар занятости: закрытие ангара или места должно быть видно сразу. */
export const OCCUPANCY_BAR_COLOR = "#ef4444";

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const LEGACY_OCCUPANCY_GRAYS = new Set(["#57534e", "#44403c", "#78716c"]);

export function isOccupancyEvent(ev: { eventType?: { kind?: string | null } | null } | null | undefined): boolean {
  return ev?.eventType?.kind === "OCCUPANCY";
}

/** Цвет из справочника типа. Старый серый запасной и пустое значение дают ярко-красный. */
export function occupancyTypeBarColor(color?: string | null): string {
  const hex = String(color ?? "").trim();
  if (!HEX_COLOR.test(hex) || LEGACY_OCCUPANCY_GRAYS.has(hex.toLowerCase())) return OCCUPANCY_BAR_COLOR;
  return hex;
}

export function occupancyEventBarColor(
  ev: { eventType?: { kind?: string | null; color?: string | null } | null } | null | undefined
): string | null {
  if (!isOccupancyEvent(ev)) return null;
  return occupancyTypeBarColor(ev?.eventType?.color);
}

function darkenHex(hex: string, amount = 0.16): string {
  const raw = hex.slice(1);
  const channel = (start: number) => {
    const value = parseInt(raw.slice(start, start + 2), 16);
    return Math.max(0, Math.round(value * (1 - amount)))
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(2)}${channel(4)}`;
}

/** Штриховка полосы «ангар целиком» и старых занятий без борта. */
export function occupancyHoldBackground(color?: string | null): string {
  const fill = occupancyTypeBarColor(color);
  const stripe = darkenHex(fill);
  return `repeating-linear-gradient(-45deg, ${fill}, ${fill} 8px, ${stripe} 8px, ${stripe} 16px)`;
}
