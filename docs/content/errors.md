---
title: Errors
summary: When something goes wrong, throw one of the error classes. The error handler turns it into the right status code and response.
files: src/errors.js, src/middleware/errorHandler.js
---

## Throwing an error

```js
import { NotFoundError, ValidationError } from "../errors.js";

if (!isNonEmptyString(name)) {
  throw new ValidationError("Name is required");
}

throw new NotFoundError("Invoice"); // message: "Invoice not found"
```

That is all. You never build an error response yourself, in controllers, models or anywhere else. The error handler in `src/middleware/errorHandler.js` catches every thrown error and sends:

```json
{ "success": false, "code": 400, "error": { "message": "Name is required" } }
```

## Errors the client is told about (4xx)

The message you pass **is sent to the client**, so write it for them and never include internal details.

| Class | Status | Use it when | Example |
|---|---|---|---|
| `ValidationError` | 400 | Input is missing or invalid | `new ValidationError("Email address is invalid")` |
| `UnauthorizedError` | 401 | There are no valid credentials | Thrown by authentication |
| `ForbiddenError` | 403 | Signed in, but not allowed | `new ForbiddenError("You do not have permission to do this.")` |
| `NotFoundError` | 404 | A record or route does not exist | `new NotFoundError("Invoice")` gives "Invoice not found" |
| `ConflictError` | 409 | A unique value already exists | Thrown by `insertRecord`; set the message with `conflictMessage` |
| `TooManyRequestsError` | 429 | A client is over the rate limit | Thrown by the rate limiter |

## Errors the client is not told about (5xx)

These mean something is wrong on the server. The client only ever receives "Internal Server Error"; the real message and stack are written to the [log](logging).

| Class | Status | Use it when |
|---|---|---|
| `ConfigurationError` | 500 | A setting is missing or invalid; the server refuses to start |
| `MissingDependencyError` | 500 | A factory or constructor is called without something it needs |
| `InvalidArgumentError` | 500 | A function is called with an argument it cannot use (a bug in the caller) |
| `AbstractClassError` | 500 | Someone creates a `BaseModel` directly instead of extending it |
| `DatabaseError` | 500 | A query fails for a reason other than a duplicate or a time limit; `code` holds the MySQL error code |
| `DatabaseBusyError` | 503 | Every database connection is in use and too many requests are already waiting |
| `DatabaseTimeoutError` | 503 | A query ran longer than `DB_QUERY_TIMEOUT_SECONDS` |
| `UnsupportedOperationError` | 500 | Something is not possible here, such as a custom query on an in-memory test model |
| `ResponseError` | 502 | An external service answered with something unexpected |

Any error that is not one of these classes (a `TypeError` from a bug, for example) is also treated as a 500.

The two 503 errors are the exception to "the client only receives Internal Server Error": their fixed messages ("The service is busy. Please try again in a moment." and "The request took too long. Please try again later.") tell the client to try again, and reveal nothing internal. They do this by setting `expose = true`; only use that for a message that is always safe to show.

**Which family?** If the caller can fix it by changing their request, it is a 4xx. If only a developer can fix it, it is a 5xx.

## What the client sees

| | Development | Production |
|---|---|---|
| 4xx | The message, plus `error.stack` | The message |
| 5xx | "Internal Server Error", plus `error.stack` | "Internal Server Error" |
| The two 503 database errors | Their own message, plus `error.stack` | Their own message |
| Written to the log | 5xx only | 5xx only |

## Keeping the cause

When you catch an error and throw a clearer one, pass the original as `cause`. It is kept in the log, which helps when debugging:

```js
try {
  return await partnerApi.fetchRates();
} catch (err) {
  throw new ResponseError("The rates service is unavailable", { cause: err });
}
```

## Adding a new error class

Add it to `src/errors.js`, extending `AppError` with its status code:

```js src/errors.js
/** The account must be verified before it can do this. */
export class AccountNotVerifiedError extends AppError {
  constructor(message = "Verify your account first", options) {
    super(message, 403, options);
  }
}
```

The error handler needs no changes: it reads the status code from the error.

## Do not

- `return null` to mean "not found": throw `NotFoundError`.
- `throw new Error("...")`: pick a class, or add one.
- `res.status(400).json(...)` in a controller: throw `ValidationError`.
- Put secrets, SQL or other internal details in a 4xx message: the client sees it.
