---
title: Commands
summary: Every npm command, and when to use it.
files: package.json
---

## Everyday

| Command | What it does |
|---|---|
| `npm run dev` | Starts the server with `.env.development`, and restarts it when you save a file |
| `npm test` | Runs every test |
| `npm run test:watch` | Runs every test again each time you save |
| `npm run scripting` | Runs `tests/scripts.js` once. See [Scripts](scripts) |

## Tests

| Command | What it does |
|---|---|
| `npm run test:models` | Every `models/` test folder |
| `npm run test:controllers` | Every `controllers/` test folder |
| `npm run test:integration` | Every `integration/` test folder |
| `npm run test:framework` | The framework's own tests |
| `npm run test:only` | Only tests marked `test.only(...)` |
| `npm run test:coverage` | Every test, with a report of which lines of `src/` they run |

## Database

Add `ENV_FILE=.env.development` in front of these to use your development settings. See [Database](database#migrations).

| Command | What it does |
|---|---|
| `npm run db:generate` | Writes a migration from your schema changes into `drizzle/` |
| `npm run db:migrate` | Applies migrations the database has not had yet |
| `npm run db:push` | Makes the database match the schema without a migration (development only) |
| `npm run db:studio` | Opens a browser view of the database |

## Servers

| Command | What it does |
|---|---|
| `npm start` | Starts the server with `.env`, without restarting on changes |
| `bash setup/post_script.sh` | Deploys a build on the server. See [Deployment](deployment) |
| `pm2 status` | Shows whether the app is running (on the server) |
| `pm2 reload {{projectName}}` | Restarts the app without dropping requests (on the server) |
