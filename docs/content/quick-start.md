---
title: Quick start
summary: From a fresh copy of the repository to a signed-in request.
files: .env.example, package.json
---

> [!TIP]
> The command examples use bash. On Windows, run them in **Git Bash**, or send the requests with a REST client such as Postman or the VS Code REST Client extension.

## 1. Install

You need Node.js 22.9 or later (24 is recommended; the version is in `.nvmrc`).

```bash
npm install
```

## 2. Create your env file

```bash
cp .env.example .env.development
```

Open `.env.development` and set the two values the server cannot start without:

```env .env.development
JWT_SECRET=paste-a-generated-value-here
LOG_DIR=C:\logs\my-api
```

Generate the `JWT_SECRET` value with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

> [!WARNING]
> `LOG_DIR` must be a full path **outside** the project folder, for example `C:\logs\my-api` or `/home/you/logs/my-api`. The server refuses to start if it is missing, relative, or inside the project. In development nothing is written there, but it must still be set.

## 3. Start the server

```bash
npm run dev
```

You should see:

```text
INFO  [Logger] Development mode: logs are printed to the console only.
INFO  [Database] Mock mode: SQL is logged, not executed (set DB_MODE=mysql to connect).
INFO  [Server] API running on http://localhost:3000/api/v1
INFO  [Docs] Developer documentation: http://localhost:3000/documentation
```

The server restarts by itself when you save a file in `src/`. If it refuses to start, the last line tells you which setting is wrong.

Check that it answers: open {{baseUrl}}/health. With the mock database the report says `"healthy": false` (status `503`), because its database check fails: nothing can be stored without a real database. Every other check should say `pass` or `skip`. See [Health checks](health-checks).

## 4. Call a protected endpoint

Every endpoint except `/health` and `/auth/*` needs a token. Before you have a database and a user, use the **development bypass**. Add this line to `.env.development` and save:

```env .env.development
AUTH_DEV_BYPASS=true
```

Now every request without a token acts as an admin called "Dev User":

```bash
curl {{apiUrl}}/users
```

Without a database (`DB_MODE=mock`, the development default), the SQL is printed in the server's console instead of being run, and the response contains placeholder data. That is enough to check routes, role checks and validation.

> [!NOTE]
> The bypass is refused in production: the server will not start with `AUTH_DEV_BYPASS=true` and `NODE_ENV=production`.

## 5. Connect a real database

When you need real data, point the server at a MySQL 8 database in `.env.development`:

```env .env.development
DB_MODE=mysql
DB_HOST=127.0.0.1
DB_PORT=3306
DB_NAME=my_api_dev
DB_USER=my_api
DB_PASSWORD=your-local-password
```

Create the tables. drizzle-kit reads `.env` unless you name another file in `ENV_FILE`:

```bash
ENV_FILE=.env.development npm run db:generate
ENV_FILE=.env.development npm run db:migrate
```

See [Database](database#migrations) for what these commands do.

## 6. Create your first admin and sign in

Follow [Creating the first admin](authentication#creating-the-first-admin). Then remove `AUTH_DEV_BYPASS` from `.env.development` and sign in:

```bash
curl -X POST {{apiUrl}}/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@example.com","password":"a-long-password-only-you-know"}'
```

Copy `accessToken` from the response and send it with every request:

```bash
curl {{apiUrl}}/account -H "Authorization: Bearer <accessToken>"
```

## Next

- [Project structure](project-structure): where everything lives.
- [Adding a resource](adding-a-resource): build your first endpoint, step by step.
- [Commands](commands): every `npm run` command.
