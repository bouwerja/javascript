import { logger } from "../utils/logger.js";

/**
 * Final Express error handler. Registered last in src/app.js.
 *
 * Every error response has the same shape, with the HTTP status repeated as
 * `code`:
 *
 *   { "success": false, "code": 404, "error": { "message": "User not found" } }
 *
 * - Errors with a 4xx status (AppError subclasses, malformed JSON bodies)
 *   respond with their own message.
 * - Everything else is logged and responds with its 5xx status (500 if it
 *   has none) and "Internal Server Error"; the original message never reaches
 *   the client, unless the error sets `expose = true` (see src/errors.js).
 * - In development, the stack trace is included in the response.
 */
export const errorHandler = (err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }

  const rawStatus = err.statusCode || err.status;
  const statusCode =
    Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 500;

  const isServerError = statusCode >= 500;

  if (isServerError) {
    // The request id links this entry to the request's line in the controller log.
    const requestId = res.locals?.requestId;
    logger.error(
      `[ErrorHandler] ${req.method} ${req.originalUrl} -> ${statusCode}${requestId ? ` (request ${requestId})` : ""}`,
      err,
    );
  }

  const message =
    isServerError && err.expose !== true ? "Internal Server Error" : err.message || "Request failed";

  const isDevelopment = process.env.NODE_ENV === "development";

  res.status(statusCode).json({
    success: false,
    code: statusCode,
    error: {
      message,
      ...(isDevelopment && { stack: err.stack }),
    },
  });
};
