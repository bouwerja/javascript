---
title: How a request is handled
summary: The path every request takes, in order, and what each step can send back.
files: src/app.js, src/routes/index.js, src/middleware/
---

## The order

Every request passes through these steps. Any step can stop it by throwing an error; the error handler then sends the response.

1. **Security headers** are added (Helmet).
2. **CORS** checks the browser's `Origin` against `CORS_ORIGIN`.
3. **The JSON body** is read, up to 100 kB. Malformed JSON gets `400`, a larger body `413`.
4. **`/health`** (at the root, outside `{{apiPrefix}}`) answers here with its report: no rate limit and no token. See [Health checks](health-checks).
5. **The rate limit** counts the request. Over the limit: `429`.
6. **`/auth/*`** (sign-in, refresh, sign-out) is handled here, without a token.
7. **Authentication** checks the `Authorization: Bearer` header and sets `req.user`. No valid token: `401`.
8. **The controller's handler** (from `BaseController`) gives the request an id, starts its line in the controller log, and sets the audit context: the user, the controller function and the request id that every change will be recorded with.
9. **The role check** compares `req.user.roleId` with the handler's access list. Not on the list: `403`.
10. **The controller** reads the input (`400` if invalid) and calls the model.
11. **The model** reads or writes the database: `404` if a record is missing, `409` for a duplicate, `503` if the database is too busy or a query takes too long, `500` if the database fails. Every write also adds an `event_log` row with the user, action and request id from step 8.
12. **The response** is sent as `{ "success": true, "code": 200, "data": ... }`, with an `X-Request-Id` header. Once it has gone, the request's line is written to the controller log: method, path, status, time taken and user. See [Logging](logging#the-controller-log).

An unknown URL gets `404` with "Route GET /api/v1/nope not found".

## Example: GET /users/7

```text
GET {{apiPrefix}}/users/7      Authorization: Bearer eyJhbGciOi...

src/app.js                          headers, CORS, JSON body
src/routes/index.js                 rate limit, then authenticate: req.user = { id: 3, roleId: 2 }
src/routes/userRoutes.js            router.get("/:id", users.getById)
src/controllers/baseController.js   request id 3f2a6c1e-..., start timing, audit context (user 3, users.getById)
src/middleware/authorise.js         role 2 is on ACCESS.users.getById, so continue
src/controllers/userController.js   this.id(req, "user") is 7, then this.userModel.findById(7)
src/models/baseModel.js             SELECT ... WHERE id = 7, then toRecord(row)
src/controllers/userController.js   this.ok(res, user)

200 { "success": true, "code": 200, "data": { "id": 7, "name": "Alex", ... } }    X-Request-Id: 3f2a6c1e-...

controller-2026-12-21.log           GET /api/v1/users/7 -> 200 in 8.4 ms (users.getById, user 3)
```

If user 7 does not exist, `findById` throws `NotFoundError("User")`, nothing else runs, the controller log records a `404`, and the client gets:

```json
{ "success": false, "code": 404, "error": { "message": "User not found" } }
```

## Response shapes

Every response uses one of two shapes.

```json
{ "success": true, "code": 200, "data": { "id": 1, "name": "Example" } }
```

```json
{ "success": false, "code": 404, "error": { "message": "User not found" } }
```

- `code` is always the response's HTTP status, repeated in the body: `200` or `201` for success, the error's status (`400`, `401`, `403`, `404`, `409`, `429`, `500`, `503`) for a failure. It is never a database or internal error code.
- `BaseController` (`this.ok()`, `this.created()`) and the error handler build these shapes, so controllers never write them by hand.
- In development, error responses also include `error.stack`, to help you debug. It is never sent in production.
- Server errors (500) always say "Internal Server Error". The real reason is written to the log, never sent to the client.
- `/health` returns its own report (see [Health checks](health-checks)), and `204` responses have no body.

## Status codes

| Code | Meaning | Comes from |
|---|---|---|
| `200` | OK | A controller (`this.ok(res, data)`) |
| `201` | Created | A controller, after creating a record (`this.created(res, data)`) |
| `204` | Done, nothing to return; no body, so no `code` | A controller (`this.noContent(res)`) |
| `400` | Invalid input | `ValidationError`, or malformed JSON |
| `401` | No valid token | `UnauthorizedError` (authentication) |
| `403` | Signed in, but not allowed | `ForbiddenError` (role check) |
| `404` | Record or route not found | `NotFoundError` |
| `409` | Duplicate value | `ConflictError` |
| `429` | Too many requests | `TooManyRequestsError` (rate limit) |
| `500` | Something broke on the server | Any other error |
| `503` | The database is busy or a query took too long | `DatabaseBusyError`, `DatabaseTimeoutError` |
