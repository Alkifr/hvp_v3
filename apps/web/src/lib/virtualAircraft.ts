export const VIRTUAL_AIRCRAFT_LABEL = "VIRT";
export const VIRTUAL_AIRCRAFT_OPTION_ID = "__virt__";

export const VIRTUAL_AIRCRAFT_NEEDS_REAL_MESSAGE =
  "Событие создано массовым планированием с виртуальным бортом. Выберите реальный борт из справочника, затем повторите смену статуса.";

const VIRTUAL_AIRCRAFT_ALLOWED_STATUSES = new Set([
  "PENDING_EXECUTOR_APPROVAL",
  "PENDING_CUSTOMER_APPROVAL",
  "CANCELLED",
  "DELETED"
]);

export function isVirtualAircraftPlaceholder(event: {
  aircraftId?: string | null;
  aircraft?: { id?: string | null } | null;
  virtualAircraft?: unknown;
}): boolean {
  const realId = String(event.aircraft?.id ?? event.aircraftId ?? "").trim();
  return !realId && event.virtualAircraft != null;
}

/** Идентификатор борта для фильтра Гантта: реальный id или VIRT. Занятость без борта даёт пустую строку. */
export function aircraftFilterId(event: {
  aircraftId?: string | null;
  aircraft?: { id?: string | null } | null;
  virtualAircraft?: unknown;
}): string {
  const realId = String(event.aircraft?.id ?? event.aircraftId ?? "").trim();
  if (realId) return realId;
  if (event.virtualAircraft != null) return VIRTUAL_AIRCRAFT_OPTION_ID;
  return "";
}

export function statusAllowsVirtualAircraft(status: string | null | undefined): boolean {
  if (!status) return false;
  return VIRTUAL_AIRCRAFT_ALLOWED_STATUSES.has(status);
}

export function virtualAircraftDisplayLabel(_raw?: string | null): string {
  return VIRTUAL_AIRCRAFT_LABEL;
}

export function virtualAircraftStatusError(params: {
  status: string | null | undefined;
  aircraftId?: string | null;
  hasVirtualAircraft: boolean;
}): string | null {
  if (params.aircraftId && params.aircraftId !== VIRTUAL_AIRCRAFT_OPTION_ID) return null;
  if (!params.hasVirtualAircraft && params.aircraftId !== VIRTUAL_AIRCRAFT_OPTION_ID) return null;
  if (statusAllowsVirtualAircraft(params.status)) return null;
  return VIRTUAL_AIRCRAFT_NEEDS_REAL_MESSAGE;
}
