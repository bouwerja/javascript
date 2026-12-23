---
title: Rate limiting
summary: Every client may make a set number of requests per time window. Sign-in has its own, stricter limit, and repeated failed sign-ins to one account are slowed down.
files: src/middleware/rateLimit.js, src/utils/loginSlowdown.js, src/app.js
---

## The settings

Both limits are set in the env file:

```env .env
# Every endpoint under API_PREFIX: 100 requests per 60 seconds per IP address
RATE_LIMIT_MAX=100
RATE_LIMIT_WINDOW_SECONDS=60

# POST /auth/login: 10 attempts per 15 minutes per IP address and email
LOGIN_RATE_LIMIT_MAX=10
LOGIN_RATE_LIMIT_WINDOW_SECONDS=900

# POST /auth/login, per account from every IP address: after 5 failures in a row,
# wait 1, 2, 4 ... seconds between attempts, up to 300 (0 turns it off)
LOGIN_SLOWDOWN_AFTER_FAILURES=5
LOGIN_SLOWDOWN_MAX_SECONDS=300
```

Set a `_MAX` to `0` to turn that limit off, for example for a local load test.

The general limit runs **before** authentication, so failed token guesses count towards it too. `/health` is never limited; it reuses its report for 2 seconds instead (see [Health checks](health-checks#speed-and-load)).

## What the client sees

Every limited response carries three headers:

```http
RateLimit-Limit: 100
RateLimit-Remaining: 37
RateLimit-Reset: 42
```

`RateLimit-Reset` is the number of seconds until the window starts again. Over the limit, the response is:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 42

{"success":false,"code":429,"error":{"message":"Too many requests, please try again later."}}
```

Clients should wait `Retry-After` seconds before trying again.

## The sign-in limit

`POST /auth/login` is counted per IP address **and** email address. Guessing passwords for one account is stopped after 10 attempts, while colleagues who share an office IP address do not use up each other's attempts.

## The per-account slowdown

The sign-in limit counts per IP address, so someone with many addresses could keep guessing one account's password. The slowdown counts **per account, from every address**:

1. The first 5 failed sign-ins in a row (`LOGIN_SLOWDOWN_AFTER_FAILURES`) are not slowed.
2. After that, the account must wait before its next attempt: 1 second, then 2, 4, 8 ... doubling with each failure, up to 5 minutes (`LOGIN_SLOWDOWN_MAX_SECONDS`).
3. An attempt during the wait gets `429` with `Retry-After`, without its password being checked, so it cannot be used to guess:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 4

{"success":false,"code":429,"error":{"message":"Too many failed sign-ins. Please wait 4 seconds and try again."}}
```

4. A successful sign-in clears the count. Failures are also forgotten an hour after the last one.

**It never locks the account.** The wait has a maximum, and an IP address the account has signed in from successfully in the last 30 days is not slowed at all. Someone attacking the account from elsewhere therefore cannot keep its owner out. Those addresses are still covered by the sign-in limit above.

**It reveals nothing.** Emails without an account are counted and slowed in exactly the same way, so the answer never shows whether an account exists. Attempts sent at the same moment cannot all get through either: each one counts as a failure from the moment it starts until it succeeds.

## Behind a load balancer or nginx

Behind a proxy, every request seems to come from the proxy's IP address, so all clients would share one limit. Tell the app how many proxies sit in front of it:

```env .env
TRUST_PROXY=1
```

> [!WARNING]
> Only set `TRUST_PROXY` when a proxy really is in front of the app. Otherwise clients can fake their IP address with an `X-Forwarded-For` header and get around the limit.

## Limits of this design

- Counts are kept in memory, so they start again from zero whenever the server restarts. This includes the slowdown's failures and the addresses each account has signed in from.
- Each process counts on its own. This suits the single PM2 process the framework runs. With several processes or servers, the counts need a shared store such as Redis.
