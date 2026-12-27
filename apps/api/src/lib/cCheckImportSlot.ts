import { isCCheckType } from "./cCheck.js";
import { isMskMidnight, withMskWallTime } from "./localDate.js";

/** Начало слота C-check при импорте, если время не указано (00:00:00 MSK). */
export const C_CHECK_IMPORT_SLOT_START_HOUR = 8;
export const C_CHECK_IMPORT_SLOT_START_MINUTE = 0;
/** Окончание слота C-check при импорте, если время не указано (00:00:00 MSK). */
export const C_CHECK_IMPORT_SLOT_END_HOUR = 23;
export const C_CHECK_IMPORT_SLOT_END_MINUTE = 59;

/**
 * Для C-check дата без времени (00:00:00 MSK) становится 08:00 начала и 23:59 окончания.
 * Явно указанное время, отличное от полуночи, сохраняется. Остальные типы не меняются.
 */
export function applyCCheckImportSlotTimes(
  eventType: { code?: string | null; name?: string | null } | null | undefined,
  startAt: Date,
  endAt: Date
): { startAt: Date; endAt: Date } {
  if (!isCCheckType(eventType)) return { startAt, endAt };
  return {
    startAt: isMskMidnight(startAt)
      ? withMskWallTime(startAt, C_CHECK_IMPORT_SLOT_START_HOUR, C_CHECK_IMPORT_SLOT_START_MINUTE)
      : startAt,
    endAt: isMskMidnight(endAt)
      ? withMskWallTime(endAt, C_CHECK_IMPORT_SLOT_END_HOUR, C_CHECK_IMPORT_SLOT_END_MINUTE)
      : endAt
  };
}
