/**
 * Application errors.
 *
 * Throw one of these instead of returning null or throwing a plain Error.
 * The error handler (src/middleware/errorHandler.js) turns them into JSON
 * responses with the matching HTTP status:
 *
 *   4xx  client errors: the message is sent to the client.
 *   5xx  server errors: the error is logged, and the client only receives
 *        "Internal Server Error", unless the error sets `expose = true`
 *        (DatabaseBusyError and DatabaseTimeoutError, whose fixed messages
 *        tell the client to try again and reveal nothing internal).
 *
 * Any error that is not an AppError is also treated as a 500.
 */

export class AppError extends Error {
  constructor(message, statusCode = 500, options = {}) {
    super(message, options);
    this.name = new.target.name;
    this.statusCode = statusCode;
  }
}

/* ---------- Client errors (4xx): the message is sent to the client ---------- */

/** Input is missing or invalid. */
export class ValidationError extends AppError {
  constructor(message = "Invalid request", options) {
    super(message, 400, options);
  }
}

/** No valid credentials were supplied. */
export class UnauthorizedError extends AppError {
  constructor(message = "Unauthorized", options) {
    super(message, 401, options);
  }
}

/** The caller is authenticated but not allowed to do this. */
export class ForbiddenError extends AppError {
  constructor(message = "Forbidden", options) {
    super(message, 403, options);
  }
}

/** The record or route does not exist: new NotFoundError("User") -> "User not found". */
export class NotFoundError extends AppError {
  constructor(resource = "Resource", options) {
    super(`${resource} not found`, 404, options);
  }
}

/** A unique value already exists. */
export class ConflictError extends AppError {
  constructor(message = "Resource already exists", options) {
    super(message, 409, options);
  }
}

/** The client is over the rate limit. */
export class TooManyRequestsError extends AppError {
  constructor(message = "Too many requests, please try again later.", options) {
    super(message, 429, options);
  }
}

/* ---------- Server errors (5xx): logged; the client only sees "Internal Server Error" ---------- */

/** An environment setting is missing or invalid. */
export class ConfigurationError extends AppError {
  constructor(message = "Invalid configuration", options) {
    super(message, 500, options);
  }
}

/**
 * A factory or constructor was called without something it needs:
 * new MissingDependencyError("db", "createModels") -> "[createModels] db is required."
 */
export class MissingDependencyError extends AppError {
  constructor(dependency = "A dependency", owner, options) {
    super(owner ? `[${owner}] ${dependency} is required.` : `${dependency} is required.`, 500, options);
    this.dependency = dependency;
  }
}

/** A function was called with an argument it cannot use. */
export class InvalidArgumentError extends AppError {
  constructor(message = "Invalid argument", options) {
    super(message, 500, options);
  }
}

/** An abstract class was instantiated directly instead of being extended. */
export class AbstractClassError extends AppError {
  constructor(className = "This class", options) {
    super(`${className} is abstract; extend it instead.`, 500, options);
  }
}

/**
 * A database operation failed for a reason other than a duplicate key
 * (which is a ConflictError). `code` holds the database error code,
 * for example "ER_BAD_NULL_ERROR".
 */
export class DatabaseError extends AppError {
  constructor(message = "Database operation failed", { code, ...options } = {}) {
    super(message, 500, options);
    this.code = code;
  }
}

/**
 * Every database connection is in use and the queue of requests waiting for
 * one is full (DB_QUEUE_LIMIT). Responds 503 with a message the client may see.
 */
export class DatabaseBusyError extends AppError {
  constructor(message = "The service is busy. Please try again in a moment.", options) {
    super(message, 503, options);
    this.expose = true;
  }
}

/**
 * A query ran longer than DB_QUERY_TIMEOUT_SECONDS. Responds 503 with a
 * message the client may see.
 */
export class DatabaseTimeoutError extends AppError {
  constructor(message = "The request took too long. Please try again later.", options) {
    super(message, 503, options);
    this.expose = true;
  }
}

/** The operation is not supported here, for example by the in-memory test models. */
export class UnsupportedOperationError extends AppError {
  constructor(message = "Operation not supported", options) {
    super(message, 500, options);
  }
}

/** An external service returned an unexpected response. */
export class ResponseError extends AppError {
  constructor(message = "Invalid response from an upstream server.", upstreamStatus, options) {
    super(message, 502, options);
    this.upstreamStatus = upstreamStatus;
  }
}
