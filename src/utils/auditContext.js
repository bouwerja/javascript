import { AsyncLocalStorage } from "node:async_hooks";
import { InvalidArgumentError } from "../errors.js";

/**
 * Who is making the current change, for the audit log (event_log).
 *
 * BaseController runs every request handler inside an audit context, and
 * runJob() runs every scheduled task inside one. BaseModel reads the context
 * when it writes an audit row, so no model method takes a user argument.
 *
 *   userId     the signed-in user's id; JOBS_USER_ID for scheduled jobs;
 *              null when no user is known (a static API token, a script)
 *   action     what made the change: the controller function ("users.create")
 *              or the job ("job:delete-expired-refresh-tokens")
 *   requestId  the request's id (the X-Request-Id header), which links the
 *              change to its line in the controller log; null for jobs
 *
 * The context follows the code through every await, so each request keeps
 * its own even when many run at the same time. Code that runs outside a
 * request handler or a job (for example npm run scripting) has no context,
 * and its changes are recorded with all three as null.
 */

const storage = new AsyncLocalStorage();

/**
 * Runs fn inside an audit context and returns what fn returns. Everything fn
 * calls, directly or after an await, sees this context.
 */
export function runWithAuditContext({ userId = null, action = null, requestId = null } = {}, fn) {
  if (typeof fn !== "function") {
    throw new InvalidArgumentError("[runWithAuditContext] needs a function to run.");
  }
  return storage.run(
    {
      userId: toUserId(userId),
      action: toText(action, "action"),
      requestId: toText(requestId, "requestId"),
    },
    fn,
  );
}

/** The current { userId, action, requestId }; all null outside a context. */
export function getAuditContext() {
  const context = storage.getStore();
  return {
    userId: context?.userId ?? null,
    action: context?.action ?? null,
    requestId: context?.requestId ?? null,
  };
}

/**
 * Records which user is acting when the request started without a signed-in
 * user: for example, once a sign-in has checked the password. Does nothing
 * if the context already has a user, or outside a context.
 */
export function identifyAuditUser(userId) {
  const context = storage.getStore();
  if (context && context.userId === null) {
    context.userId = toUserId(userId);
  }
}

/* ---------- Helpers (module-private) ---------- */

function toUserId(value) {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || value < 0) {
    throw new InvalidArgumentError("[auditContext] userId must be a whole number of 0 or more, or null.");
  }
  return value;
}

function toText(value, field) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new InvalidArgumentError(`[auditContext] ${field} must be a string or null.`);
  }
  return value;
}
