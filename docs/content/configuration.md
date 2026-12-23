---
title: Configuration
summary: Every setting is an environment variable, kept in an env file that is never committed.
files: .env.example, src/config.js
---

## Which file is used

| You run | Settings come from |
|---|---|
| `npm run dev` | `.env.development` |
| `npm run scripting` | `.env.development` |
| `npm start` | `.env` |
| PM2 on a server | The file in `ENV_FILE`, otherwise `.env` |
| `npm test` | No file: tests set what they need themselves |

`.env.example` lists every setting with a safe placeholder. Copy it to start your own file. Env files other than `.env.example` are never committed.

When the server starts, `src/config.js` checks every setting. If one is missing or invalid, the server refuses to start and says which one.

## Settings

**Required** means the server will not start without it.

### Server

| Setting | Default | What it does |
|---|---|---|
| `NODE_ENV` | **Required** | `development`, `test` or `production`. Only `development` prints logs to the console and serves these docs |
| `PORT` | `3000` | The port the server listens on |
| `API_PREFIX` | `/api/v1` | The path in front of every endpoint |
| `CORS_ORIGIN` | Empty | Websites allowed to call the API from a browser: comma-separated addresses, `*` for any, or empty for none |
| `LOG_DIR` | **Required** | Full path of the log folder, outside the project. See [Logging](logging#log-dir) |
| `APP_TIMEZONE` | `Africa/Johannesburg` | Time zone for log times, log file names and the job schedule |
| `APP_LOCALE` | `en-ZA` | Date format in logs |

### Sign-in

| Setting | Default | What it does |
|---|---|---|
| `JWT_SECRET` | **Required** | At least 32 random characters. Different in every environment. Changing it signs everyone out |
| `JWT_ISSUER` | `api` | Written into and checked on every access token |
| `JWT_AUDIENCE` | `api-clients` | Written into and checked on every access token |
| `JWT_ACCESS_TOKEN_MINUTES` | `15` | How long an access token works (1 to 1440) |
| `JWT_REFRESH_TOKEN_DAYS` | `7` | How long a refresh token works (1 to 365) |
| `API_TOKENS` | Empty | Comma-separated tokens for other systems (Service role) |
| `AUTH_DEV_BYPASS` | `false` | Development only: requests without a token act as an admin |

### Limits and jobs

| Setting | Default | What it does |
|---|---|---|
| `RATE_LIMIT_MAX` | `100` | Requests per client per window; `0` turns the limit off |
| `RATE_LIMIT_WINDOW_SECONDS` | `60` | Length of the window |
| `LOGIN_RATE_LIMIT_MAX` | `10` | Sign-in attempts per IP address and email per window; `0` turns it off |
| `LOGIN_RATE_LIMIT_WINDOW_SECONDS` | `900` | Length of the sign-in window |
| `LOGIN_SLOWDOWN_AFTER_FAILURES` | `5` | Failed sign-ins in a row an account may have before its attempts are slowed (1 to 1000) |
| `LOGIN_SLOWDOWN_MAX_SECONDS` | `300` | The longest an account waits between attempts; `0` turns the slowdown off. See [Rate limiting](rate-limiting#the-per-account-slowdown) |
| `TRUST_PROXY` | `0` | Number of proxies in front of the app; `1` behind a load balancer or nginx |
| `SCHEDULER_ENABLED` | `false` | Run scheduled jobs. Set to `true` in production |

### Database

| Setting | Default | What it does |
|---|---|---|
| `DB_MODE` | `mock` in development, otherwise `mysql` | `mock` prints SQL instead of running it |
| `DB_HOST` | `127.0.0.1` | MySQL server |
| `DB_PORT` | `3306` | MySQL port |
| `DB_NAME` | `app_db` | Database name |
| `DB_USER` | `root` | Database user |
| `DB_PASSWORD` | Empty | Database password |
| `DB_CONNECTION_LIMIT` | `10` | Most connections the pool opens (1 to 1000) |
| `DB_QUEUE_LIMIT` | `100` | Most requests that may wait for a free connection; `0` removes the limit |
| `DB_QUERY_TIMEOUT_SECONDS` | `30` | Longest a query may run, in seconds (1 to 3600) |

See [Database](database#connection-limits-and-query-timeouts) for how to choose these.

Two more are read by tools rather than the app: `ENV_FILE` (which env file drizzle-kit and PM2 load) and `APP_NAME` (the PM2 process name and deployment folder; defaults to the name in `package.json`).

## Secrets

`JWT_SECRET`, `DB_PASSWORD` and `API_TOKENS` are secrets.

- Never commit them, paste them into chat or tickets, or log them.
- Use different values in every environment.
- Generate random values with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

## Adding a setting

1. Add it to `.env.example`, with a comment that says what it does and a safe example value.
2. Read and check it in `loadConfig()` in `src/config.js`, so a bad value stops the server at startup instead of failing later:

```js src/config.js
  return Object.freeze({
    // ...the existing settings...
    invoiceDueDays: parseInteger("INVOICE_DUE_DAYS", env.INVOICE_DUE_DAYS, 30, { min: 1, max: 365 }),
  });
```

3. Pass `config.invoiceDueDays` to the code that needs it, as an argument, the way `createApp` passes the JWT settings to the token service. Avoid reading `process.env` deep inside your code: tests can then set the value directly.
4. Add it to the table on this page.
