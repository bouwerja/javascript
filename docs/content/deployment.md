---
title: Deployment
summary: The included setup runs the API on a Linux server with PM2. Set these things before the first production start.
files: setup/post_script.sh, ecosystem.config.cjs
---

## Before the first deployment

Create the production env file on the server, outside the folder the app is deployed to, for example `/home/ec2-user/env_files/{{projectName}}/.env`.

| Setting | Value | Why |
|---|---|---|
| `NODE_ENV` | `production` | Turns off console logging, these docs and the stack traces in error responses |
| `JWT_SECRET` | A new random value | Never reuse the development value. Changing it later signs everyone out |
| `LOG_DIR` | For example `/home/ec2-user/logs/{{projectName}}` | Outside the deployment folder, so logs survive each deployment |
| `SCHEDULER_ENABLED` | `true` | Runs the nightly deletion of expired refresh tokens and your own jobs |
| `DB_MODE` and `DB_` settings | `mysql` and the production database | |
| `CORS_ORIGIN` | The web app's address, if a browser calls the API | Empty blocks all browser calls from other sites |
| `TRUST_PROXY` | `1` behind a load balancer or nginx | So rate limiting sees each client's real IP address |
| `AUTH_DEV_BYPASS` | Leave it out | The server refuses to start with it on in production |

Then create the tables, from a copy of the build on the server:

```bash
ENV_FILE=/home/ec2-user/env_files/{{projectName}}/.env npm run db:migrate
```

## Deploying

Copy the new build to a temporary folder on the server, and run from that folder:

```bash
ENV_FILE=/home/ec2-user/env_files/{{projectName}}/.env bash setup/post_script.sh
```

The script:

1. Loads Node.js through nvm (`NODE_VERSION` picks a version).
2. Archives the running version to `~/archive/{{projectName}}`.
3. Copies the new version to `~/{{projectName}}`.
4. Restores `.env` from the archive if the build has none.
5. Installs the dependencies (`npm ci`).
6. Starts the app with PM2, or reloads it if it is already running.

Override `APP_NAME`, `DEPLOY_USER`, `DEST_DIR`, `ARCHIVE_DIR` or `NODE_VERSION` by setting them in front of the command.

## After a deployment

```bash
curl -s http://127.0.0.1:{{port}}/health | jq '.healthy, .failed'   # does every part work?
pm2 status                               # is it running?
pm2 logs {{projectName}} --lines 20      # startup problems only; everything else is in LOG_DIR
tail -f /home/ec2-user/logs/{{projectName}}/$(date +%F).log
```

In production the app writes nothing to PM2's own logs, apart from one line if it cannot start without a usable `LOG_DIR`. Look in `LOG_DIR` for everything else. See [Logging](logging#reading-the-log-files).

To put nginx in front of the API, and let only your monitoring call `/health`, follow [nginx and health checks](nginx).

## Stopping and restarting

On a reload or stop, `/health` starts answering `503` (so load balancers stop sending traffic), and the server finishes the requests it is handling, stops the scheduler and closes the database connections, within 10 seconds. PM2 waits 12 seconds before forcing it, so requests are not cut off.

## These docs in production

They are not served. The server only loads `docs/` when `NODE_ENV=development`, so the folder is deployed but never used.
