---
title: Introduction
summary: What this framework gives you, and the rules that keep every project built on it consistent.
files: package.json, README.md
---

## What it is

A starting point for Node.js APIs. You copy the repository to start a new project, then add your own tables, models and endpoints by following the patterns that are already in place. Everything shown in these docs works as soon as you run `npm run dev`.

| Part | Built with | What it does |
|---|---|---|
| HTTP server | Express 5 | Routes, middleware, JSON responses |
| Database | Drizzle ORM and MySQL 8 | Tables defined in code, queries, migrations |
| Sign-in | jose (JWT) | Access tokens and single-use refresh tokens |
| Scheduled jobs | Bree | Tasks on a timetable, each in its own worker thread |
| Tests | Node's built-in test runner | Real models with in-memory storage; no database needed |
| Running in production | PM2 | Keeps the process running and restarts it after a deploy |

## What you get out of the box

- **Sign-in** with email and password, short-lived access tokens and refresh tokens. See [Authentication](authentication).
- **Roles**: every endpoint has a list of the roles allowed to call it. See [Routes and roles](routes-and-roles).
- **Audited data**: every insert, update and delete is recorded in the `event_log` table, with the user and the controller function or job that made it. See [Models](models#the-audit-log).
- **One error format**: throw an error class and the client gets the right status code and message. See [Errors](errors).
- **Logging** to the console in development and to files in production, with every request recorded in its own controller log so you can trace what a user did and when. See [Logging](logging).
- **Rate limiting** on every endpoint, with a stricter limit on sign-in. See [Rate limiting](rate-limiting).
- **A health check** at `/health` that answers healthy only when every part works, and says exactly what is wrong when one does not. See [Health checks](health-checks).
- **A mock database**, so the API starts and prints its SQL without MySQL. See [Database](database#mock-mode).
- **Tests without a database**, an env file or the network. See [Testing](testing).

## The rules

These keep every project predictable. Each one links to the page that explains it.

- **Throw an error; never return `null`.** If a record is missing or input is wrong, throw a class from `src/errors.js`, for example `throw new NotFoundError("Invoice")`. See [Errors](errors).
- **Never throw a plain `Error`.** Pick the matching class, or add a new one. See [Errors](errors#adding-a-new-error-class).
- **Use `logger`, never `console`.** See [Logging](logging).
- **Write through `BaseModel`'s storage methods**, so every change is audited. See [Models](models#storage-methods).
- **Every endpoint needs an access list.** The server refuses to start if one is missing. See [Routes and roles](routes-and-roles).
- **Every controller extends `BaseController`,** and uses its methods to read requests and respond. Pick the request fields you accept with `this.body()`; never pass `req.body` straight to a model. See [Controllers](controllers).
- **Settings live in the env file**, are read in `src/config.js`, and are never committed. See [Configuration](configuration).
- **Tests never touch a real database.** See [Testing](testing#rules).

## How to use these docs

- **New to the project?** Read [Quick start](quick-start), then follow [Adding a resource](adding-a-resource) once from start to finish.
- **Looking for something?** Press `/` to search every page.
- **Examples use this server's address**: {{apiUrl}}. Copy them as they are.
- **Code blocks name their file** above the code, so you know where it goes. Hover over a block to copy it.
- These docs are part of the repository (`docs/`) and are only served when `NODE_ENV=development`. To change them, see [Editing these docs](editing-these-docs).
