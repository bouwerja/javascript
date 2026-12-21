import { DEFAULT_LOCALE, DEFAULT_TIMEZONE } from "../config.js";

/**
 * Formats a date in the application's time zone and locale
 * (APP_TIMEZONE and APP_LOCALE, defaulting to Africa/Johannesburg and en-ZA).
 *
 *   formatLocalTime()                    -> "2026/12/21, 08:30:00"
 *   formatLocalTime(Date.now())          -> accepts a Date, a timestamp or a date string
 *   formatLocalTime(date, { timeZone: "UTC" })
 */
export function formatLocalTime(date = new Date(), { timeZone, locale } = {}) {
  return new Date(date).toLocaleString(locale ?? (process.env.APP_LOCALE || DEFAULT_LOCALE), {
    timeZone: timeZone ?? (process.env.APP_TIMEZONE || DEFAULT_TIMEZONE),
  });
}

/** Whole seconds since the Unix epoch for a date (default: now). */
export function toUnixSeconds(date = new Date()) {
  return Math.floor(new Date(date).getTime() / 1000);
}
