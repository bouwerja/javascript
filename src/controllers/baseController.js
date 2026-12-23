import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  AbstractClassError,
  InvalidArgumentError,
  MissingDependencyError,
  UnauthorizedError,
  ValidationError,
} from "../errors.js";
import { identifyAuditUser, runWithAuditContext } from "../utils/auditContext.js";
import { logger } from "../utils/logger.js";
import { isNonEmptyString, parseId } from "../utils/validation.js";

/**
 * Base class for every controller.
 *
 *   export class InvoiceController extends BaseController {
 *     constructor({ invoiceModel } = {}) {
 *       super("invoices", { invoiceModel });   // name, then what it needs
 *     }
 *
 *     async getById(req, res) {
 *       const invoice = await this.invoiceModel.findById(this.id(req, "invoice"));
 *       this.ok(res, invoice);
 *     }
 *   }
 *
 * Every public method a controller class defines is a request handler, and
 * needs an access list in src/constants/access.js. Use #private methods for
 * helpers.
 *
 * Receiving requests:   body(), query(), id(), currentUser(), requireText()
 * Responding:           ok(), created(), noContent()
 * Who is acting:        identify() for public routes such as signing in
 *
 * Routes get the handlers from protect(controller, ACCESS.x) or, for public
 * routes, controller.handlers(). Each handler records its request in the
 * controller log (logger.request): method, path, status, time taken, user,
 * IP address, request id and the controller function. Every response also
 * carries the request id in an X-Request-Id header.
 *
 * Each handler also runs inside an audit context (src/utils/auditContext.js)
 * holding the signed-in user, the controller function ("invoices.create")
 * and the request id. Every change a model makes while handling the request
 * is recorded in event_log with those three values; models need no user
 * argument.
 */
export class BaseController {
  /**
   * @param name          the resource name, used in the request log and access
   *                      lists ("invoices" gives "invoices.getById")
   * @param dependencies  what the controller needs, such as { invoiceModel };
   *                      each one is required and becomes this.invoiceModel
   */
  constructor(name, dependencies = {}) {
    if (new.target === BaseController) {
      throw new AbstractClassError("BaseController");
    }
    if (!isNonEmptyString(name)) {
      throw new InvalidArgumentError(
        `[${new.target.name}] needs a name: call super("invoices", { ... }) in its constructor.`,
      );
    }

    this.name = name;
    for (const [key, value] of Object.entries(dependencies)) {
      if (value === undefined || value === null) {
        throw new MissingDependencyError(key, new.target.name);
      }
      this[key] = value;
    }
  }

  /* ---------- Receiving requests ---------- */

  /**
   * The named fields of the JSON body. Anything else the client sent is left
   * out, so it can never reach a model. Missing fields are undefined.
   *
   *   const { name, email } = this.body(req, ["name", "email"]);
   */
  body(req, fields) {
    return pick(req.body, fields);
  }

  /** The named fields of the query string (all strings, or undefined). */
  query(req, fields) {
    return pick(req.query, fields);
  }

  /**
   * A route parameter as a positive whole number. Throws ValidationError
   * ("Invalid invoice id") for anything else.
   *
   *   const id = this.id(req, "invoice");           // req.params.id
   *   const lineId = this.id(req, "line", "lineId"); // req.params.lineId
   */
  id(req, label = "record", param = "id") {
    return parseId(req.params?.[param], label);
  }

  /** The signed-in caller (req.user). Throws UnauthorizedError if there is none. */
  currentUser(req) {
    if (!req.user) {
      throw new UnauthorizedError();
    }
    return req.user;
  }

  /**
   * Throws ValidationError unless every named field is a non-empty string.
   * The default message names the fields ("name and email are required").
   *
   *   this.requireText(input, ["name", "email"], "Name and email are required");
   */
  requireText(values, fields, message = requiredMessage(fields)) {
    if (!fields.every((field) => isNonEmptyString(values?.[field]))) {
      throw new ValidationError(message);
    }
  }

  /* ---------- Responding ---------- */

  /** 200 with { success: true, code: 200, data }. */
  ok(res, data) {
    sendSuccess(res, 200, data);
  }

  /** 201 with { success: true, code: 201, data }, after creating something. */
  created(res, data) {
    sendSuccess(res, 201, data);
  }

  /** 204 with no body (HTTP does not allow a body with 204, so there is no `code` either). */
  noContent(res) {
    res.status(204).end();
  }

  /**
   * Records who a request acts for when there is no signed-in user: for
   * example signing in. The user goes into the request log and, for every
   * change made after this call, into the audit log (event_log.user_id).
   * Call it as soon as the user is known, before the changes. Requests with
   * a token are recorded with their user automatically.
   */
  identify(res, user) {
    res.locals ??= {};
    res.locals.requestLogUser = user ? { id: user.id ?? null, roleId: user.roleId ?? null } : null;
    identifyAuditUser(user?.id ?? null);
  }

  /* ---------- Wiring (used by routes and protect()) ---------- */

  /** The names of this controller's request handlers: every public method its classes define. */
  handlerNames() {
    const names = [];
    for (
      let prototype = Object.getPrototypeOf(this);
      prototype && prototype !== BaseController.prototype;
      prototype = Object.getPrototypeOf(prototype)
    ) {
      for (const name of Object.getOwnPropertyNames(prototype)) {
        const { value } = Object.getOwnPropertyDescriptor(prototype, name);
        if (name !== "constructor" && typeof value === "function" && !names.includes(name)) {
          names.push(name);
        }
      }
    }
    return names;
  }

  /**
   * The Express handlers, one per handler name: each is bound to this
   * controller, records its request in the controller log and runs inside
   * the request's audit context. An optional guard(req, handlerName) runs
   * first; protect() uses it for the role check, so refused requests are
   * recorded too.
   */
  handlers({ guard } = {}) {
    return Object.freeze(
      Object.fromEntries(this.handlerNames().map((name) => [name, this.#handler(name, guard)])),
    );
  }

  #handler(name, guard) {
    const method = this[name].bind(this);
    const action = `${this.name}.${name}`;

    return async (req, res, next) => {
      recordRequest(req, res, action);
      const context = { userId: req.user?.id ?? null, action, requestId: req.id };

      return runWithAuditContext(context, async () => {
        try {
          await guard?.(req, name);
          return await method(req, res, next);
        } catch (err) {
          res.locals.requestError = err;
          throw err;
        }
      });
    };
  }
}

/* ---------- Request log (module-private) ---------- */

/**
 * Gives the request an id (req.id, res.locals.requestId and the X-Request-Id
 * header) and writes one record to the controller log once the response has
 * been sent, or the client has gone away.
 */
function recordRequest(req, res, action) {
  const started = performance.now();
  const requestId = randomUUID();

  req.id = requestId;
  res.locals ??= {};
  res.locals.requestId = requestId;
  res.setHeader?.("X-Request-Id", requestId);

  if (typeof res.once !== "function") return; // a test double without events

  res.once("close", () => {
    const aborted = !res.writableFinished;
    const status = res.headersSent ? res.statusCode : null;
    const error = res.locals.requestError;

    logger.request({
      requestId,
      method: req.method,
      path: String(req.originalUrl ?? req.url ?? "").split("?")[0],
      status,
      durationMs: Math.round((performance.now() - started) * 10) / 10,
      action,
      user: loggedUser(req, res),
      ip: req.ip ?? null,
      ...(aborted && { aborted: true }),
      ...(error && { error: describeError(error, status) }),
    });
  });
}

function loggedUser(req, res) {
  if (res.locals.requestLogUser !== undefined) return res.locals.requestLogUser;
  if (!req.user) return null;
  return { id: req.user.id ?? null, roleId: req.user.roleId ?? null };
}

/**
 * Client errors keep their message (it was sent to the client anyway).
 * Server errors keep only their name: the full error is in the main log,
 * with the same request id.
 */
function describeError(error, status) {
  return {
    name: error?.name ?? "Error",
    ...(status !== null && status < 500 && error?.message && { message: error.message }),
  };
}

/* ---------- Helpers (module-private) ---------- */

/**
 * The success shape. `code` repeats the HTTP status, as in error responses
 * (src/middleware/errorHandler.js), so clients can read it from the body.
 */
function sendSuccess(res, code, data) {
  res.status(code).json({ success: true, code, data });
}

function requiredMessage(fields) {
  const list =
    fields.length > 1 ? `${fields.slice(0, -1).join(", ")} and ${fields.at(-1)}` : `${fields[0]}`;
  return `${list} ${fields.length > 1 ? "are" : "is"} required`;
}

function pick(source, fields) {
  const values = source && typeof source === "object" && !Array.isArray(source) ? source : {};
  return Object.fromEntries(fields.map((field) => [field, values[field]]));
}
