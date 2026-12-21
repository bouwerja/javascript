import { ValidationError } from "../errors.js";

/**
 * Small input helpers shared by controllers and models.
 */

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Parses a route id ("42") into a positive integer, or throws ValidationError. */
export function parseId(raw, label = "record") {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw new ValidationError(`Invalid ${label} id`);
  }
  return id;
}

export function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/** Converts a value to an integer within [min, max], or returns the fallback. */
export function toBoundedInt(value, { min, max, fallback }) {
  const n = Number(value);
  if (!Number.isInteger(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

/** Escapes the LIKE wildcards % and _ (and the escape character) in user input. */
export function escapeLike(value) {
  return value.replace(/[\\%_]/g, "\\$&");
}
