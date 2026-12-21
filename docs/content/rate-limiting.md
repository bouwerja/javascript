---
title: Rate limiting
summary: Every client may make a set number of requests per time window. Sign-in has its own, stricter limit.
files: src/middleware/rateLimit.js, src/app.js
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

{"success":false,"error":{"message":"Too many requests, please try again later."}}
```

Clients should wait `Retry-After` seconds before trying again.

## The sign-in limit

`POST /auth/login` is counted per IP address **and** email address. Guessing passwords for one account is stopped after 10 attempts, while colleagues who share an office IP address do not use up each other's attempts.

## Behind a load balancer or nginx

Behind a proxy, every request seems to come from the proxy's IP address, so all clients would share one limit. Tell the app how many proxies sit in front of it:

```env .env
TRUST_PROXY=1
```

> [!WARNING]
> Only set `TRUST_PROXY` when a proxy really is in front of the app. Otherwise clients can fake their IP address with an `X-Forwarded-For` header and get around the limit.

## Limits of this design

- Counts are kept in memory, so they start again from zero whenever the server restarts.
- Each process counts on its own. This suits the single PM2 process the framework runs. With several processes or servers, the counts need a shared store such as Redis.
