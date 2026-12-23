---
title: Authentication
summary: Users sign in with email and password and receive a short-lived access token and a single-use refresh token.
files: src/middleware/auth.js, src/controllers/authController.js, src/models/refreshTokenModel.js, src/utils/tokens.js, src/utils/passwords.js
---

## How it works

1. The client signs in with an email and password, and gets an **access token** and a **refresh token**.
2. It sends the access token with every request: `Authorization: Bearer <accessToken>`.
3. After 15 minutes the access token expires and requests get `401` "Token has expired". The client then exchanges the refresh token for a new pair.
4. To sign out, the client sends its refresh token to `/auth/logout`.

| Token | What it is | Lasts | Setting |
|---|---|---|---|
| Access token | A signed JWT holding only the user's id | 15 minutes | `JWT_ACCESS_TOKEN_MINUTES` |
| Refresh token | A random value; only its hash is stored | 7 days | `JWT_REFRESH_TOKEN_DAYS` |

## Sign in

```bash
curl -X POST {{apiUrl}}/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"alex@example.com","password":"correct-horse-battery-staple"}'
```

```json
{
  "success": true,
  "code": 200,
  "data": {
    "tokenType": "Bearer",
    "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "expiresIn": 900,
    "refreshToken": "42.Wk3sQ0n...",
    "refreshTokenExpiresAt": "2026-12-28T08:00:00.000Z",
    "user": { "id": 7, "name": "Alex", "email": "alex@example.com", "roleId": 2, "createdAt": "..." }
  }
}
```

A wrong email and a wrong password get the same answer, `401` "Invalid email or password", so nobody can find out which emails have accounts. Sign-in attempts are also [rate limited](rate-limiting#the-sign-in-limit).

## Call the API

```bash
curl {{apiUrl}}/account -H "Authorization: Bearer eyJhbGciOiJIUzI1NiIs..."
```

The user is loaded from the database on every request, so a changed role or a deleted user takes effect straight away.

## Refresh

```bash
curl -X POST {{apiUrl}}/auth/refresh \
  -H "Content-Type: application/json" \
  -d '{"refreshToken":"42.Wk3sQ0n..."}'
```

The response looks exactly like the sign-in response. The old refresh token stops working; keep the new one.

A refresh token works **once**. If one comes back after it has been used, someone may have copied it, so every session of that user is ended and the user must sign in again. This also happens when two requests send the same token at the same moment: one gets new tokens, the other is refused, and then both sessions end. A client should therefore send each refresh token once, and never refresh from two places at the same time (for example, two browser tabs sharing one token).

## Sign out

```bash
curl -X POST {{apiUrl}}/auth/logout \
  -H "Content-Type: application/json" \
  -d '{"refreshToken":"42.Wk3sQ0n..."}'
```

The response is `204` with no body. The refresh token stops working. The access token still works until it expires (at most 15 minutes), so the client should delete it too.

## Change a password

```bash
curl -X PUT {{apiUrl}}/account/password \
  -H "Authorization: Bearer eyJhbGciOiJIUzI1NiIs..." \
  -H "Content-Type: application/json" \
  -d '{"currentPassword":"old-password-here","newPassword":"a-new-password-of-12-or-more"}'
```

Passwords must be 12 to 128 characters. Changing one signs the user out of every session (every refresh token stops working).

## For client developers

- Keep the refresh token somewhere safe, never in a URL or a log.
- When a request gets `401` "Token has expired", call `/auth/refresh` once, then retry the request with the new access token.
- **Use each refresh token only once.** Presenting a refresh token that was already exchanged looks like theft, so every session of that user is ended and they must sign in again.
- If `/auth/refresh` fails, send the user to the sign-in screen.

## Creating the first admin

`POST /users` needs an admin, so the first admin is created with a script. Set `DB_MODE=mysql` in `.env.development`, then change the bottom of `tests/scripts.js` (below `SCRIPTS GO DOWN HERE`) to this. The new lines are the `ROLES` import and the `model.create(...)` call:

```js tests/scripts.js
import { db, pool } from "../src/db/index.js";
import { ValidationError } from "../src/errors.js";
import { UserModel } from "../src/models/userModel.js";
import { ROLES } from "../src/constants/roles.js";

const model = new UserModel(db);

try {
  await model.create({
    name: "First Admin",
    email: "admin@example.com",
    password: "a-long-password-only-you-know",
    roleId: ROLES.ADMIN,
  });
} finally {
  // Closes the database connection so the script can exit.
  await pool.end();
}
```

Run it once with `npm run scripting`, then remove the `model.create(...)` call again, so it is not run twice. Admins can then create other users through `POST /users`. See [Scripts](scripts).

## Static API tokens

For another system calling this API (not a person), set one or more long random tokens in `API_TOKENS`, separated by commas:

```env .env
API_TOKENS=first-generated-token,second-generated-token
```

Generate each token the same way as `JWT_SECRET`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

A request with `Authorization: Bearer <one of those tokens>` is accepted as "API Client", with the **Service** role and no user id. Give each caller its own token, so you can remove one without affecting the others.

## The development bypass

With `AUTH_DEV_BYPASS=true`, requests with no `Authorization` header, or with `Bearer dev-token`, act as an admin called "Dev User" (id 1). Requests with a real token are still checked normally.

> [!WARNING]
> The server refuses to start with the bypass on and `NODE_ENV=production`. Never set it on a shared or test server either.

## How users are protected

- Passwords are hashed with scrypt, with settings from the OWASP Password Storage Cheat Sheet. The hash never leaves `UserModel` and is hidden in the audit log.
- Access tokens are checked for their signature, algorithm, type, issuer (`JWT_ISSUER`), audience (`JWT_AUDIENCE`) and expiry.
- Refresh tokens work once, and only a hash of each is stored, so a copy of the database cannot be used to sign in. A token is marked used with a conditional update (`WHERE used_at IS NULL`), so of two requests using it at the same moment, exactly one succeeds and the user's sessions are then ended, the new one included.
- Signing out everywhere (after a password change, or when a used token comes back) revokes all the user's refresh tokens with one `UPDATE` in one transaction: either every session ends or none does.
- Password guessing is limited per IP address and email (`LOGIN_RATE_LIMIT_*`), and slowed per account from every address (`LOGIN_SLOWDOWN_*`), without ever locking the account. See [Rate limiting](rate-limiting#the-per-account-slowdown).
- Expired refresh tokens are deleted every night by a [scheduled job](scheduled-jobs#the-built-in-job).
- Every sign-in, refresh and sign-out is recorded in the [controller log](logging#the-controller-log) with the user it was for. Failed sign-ins are recorded as well, without the email address that was tried.
- The refresh tokens each one creates, uses or revokes are recorded in `event_log` as that user's changes (`auth.login`, `auth.refresh`, `auth.logout`). A failed sign-in changes nothing, so it adds no audit row.

## Adding another kind of token

To accept tokens from somewhere else (for example a company identity provider), write a verifier: a function that receives the token and returns the user, including `roleId`, or throws `UnauthorizedError`. Add it to the `verifiers` list in `src/app.js`; the first verifier that accepts a token decides the user.

```js
import { UnauthorizedError } from "../errors.js";
import { ROLES } from "../constants/roles.js";

async function verifyPartnerToken(token) {
  const partner = await partnerDirectory.lookup(token);
  if (!partner) {
    throw new UnauthorizedError("Invalid token");
  }
  return { id: null, name: partner.name, roleId: ROLES.SERVICE };
}
```
