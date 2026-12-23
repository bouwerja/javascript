---
title: API endpoints
summary: The endpoints the framework provides, with example requests and responses.
files: src/routes/, src/controllers/
---

Every path below starts with `{{apiPrefix}}`, except `/health`, which is at the root. "Token" means `Authorization: Bearer <accessToken>`; see [Authentication](authentication).

| Method and path | Who may call it | Does |
|---|---|---|
| `GET /health` | Anyone your nginx allows | Tests every part of the application (at the root, not under `{{apiPrefix}}`) |
| `POST /auth/login` | Anyone | Signs in |
| `POST /auth/refresh` | Anyone with a refresh token | Exchanges a refresh token for new tokens |
| `POST /auth/logout` | Anyone with a refresh token | Signs out |
| `GET /account` | Admin, User | Returns the signed-in user |
| `PUT /account/password` | Admin, User | Changes the signed-in user's password |
| `GET /users` | Admin | Lists users |
| `GET /users/:id` | Admin, User | Returns one user |
| `POST /users` | Admin, Service | Creates a user |

## GET /health

```bash
curl {{baseUrl}}/health
```

`200` with `"healthy": true` only when every part of the application works; otherwise `503` with `"healthy": false` and the failed checks in `failed`. Not rate limited, and needs no token. The full report is described in [Health checks](health-checks); restrict who may call it as shown in [nginx and health checks](nginx).

## POST /auth/login

| Body field | Required | Notes |
|---|---|---|
| `email` | Yes | Not case-sensitive |
| `password` | Yes | |

`200` with a session (the tokens and the user); see [Sign in](authentication#sign-in). `401` "Invalid email or password" if either is wrong. `400` "Email and password are required" if either is missing. `429` with `Retry-After` when the [sign-in limit](rate-limiting#the-sign-in-limit) is reached, or when the account has failed too often and must wait ("Too many failed sign-ins. Please wait 4 seconds and try again.").

## POST /auth/refresh

| Body field | Required |
|---|---|
| `refreshToken` | Yes |

`200` with a new session; the old refresh token stops working. `401` if the token is unknown, expired, signed out or already used.

## POST /auth/logout

| Body field | Required |
|---|---|
| `refreshToken` | Yes |

`204`, no body. The refresh token stops working.

## GET /account

```bash
curl {{apiUrl}}/account -H "Authorization: Bearer <accessToken>"
```

```json
{
  "success": true,
  "code": 200,
  "data": { "id": 7, "name": "Alex", "email": "alex@example.com", "roleId": 2, "createdAt": "2026-12-01T08:00:00.000Z" }
}
```

## PUT /account/password

| Body field | Required | Notes |
|---|---|---|
| `currentPassword` | Yes | |
| `newPassword` | Yes | 12 to 128 characters |

`204`, no body; every refresh token of the user stops working. `400` "Current password is incorrect" or "Password must be between 12 and 128 characters".

## GET /users

```json
{
  "success": true,
  "code": 200,
  "data": [
    { "id": 7, "name": "Alex", "email": "alex@example.com", "roleId": 2, "createdAt": "2026-12-01T08:00:00.000Z" }
  ]
}
```

## GET /users/:id

`200` with one user, as in `GET /account`. `404` "User not found". `400` "Invalid user id" if the id is not a positive whole number.

## POST /users

| Body field | Required | Notes |
|---|---|---|
| `name` | Yes | |
| `email` | Yes | Stored in lower case; must be unique |
| `password` | No | 12 to 128 characters. Without one, the user cannot sign in |

```bash
curl -X POST {{apiUrl}}/users \
  -H "Authorization: Bearer <accessToken>" \
  -H "Content-Type: application/json" \
  -d '{"name":"Sam","email":"sam@example.com","password":"a-long-starting-password"}'
```

`201` with the new user. New users always get the User role; the request cannot choose one. `409` "A user with this email already exists". `400` "Name and email are required" or "Email address is invalid".

## The X-Request-Id header

Every response from an endpoint above (except `/health`) has an `X-Request-Id` header. It is the id of the request's line in the controller log. Ask users and client developers to quote it when they report a problem: it finds the request, and any server error, straight away. See [Logging](logging#tracing-a-user-or-a-request).

## Errors any endpoint can return

| Status | Message | Why |
|---|---|---|
| `401` | Missing or invalid Authorization header | No `Authorization: Bearer ...` header |
| `401` | Invalid token | The token is not one this server issued |
| `401` | Token has expired | Time to [refresh](authentication#refresh) |
| `403` | You do not have permission to do this. | The caller's role is not allowed |
| `404` | Route GET {{apiPrefix}}/nope not found | No such endpoint |
| `429` | Too many requests, please try again later. | Over the [rate limit](rate-limiting) |
| `500` | Internal Server Error | Something broke; the details are in the log |
| `503` | The service is busy. Please try again in a moment. | Every database connection is in use and too many requests are waiting |
| `503` | The request took too long. Please try again later. | A query ran longer than `DB_QUERY_TIMEOUT_SECONDS` |
