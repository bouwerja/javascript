---
title: Project structure
summary: Where everything lives, and where your new code goes.
files: src/, tests/, docs/
---

## The folders

```text
.
├── src/
│   ├── server.js            Starts everything: settings, logger, database, HTTP server, jobs
│   ├── app.js               Builds the Express app (used by the server and by tests)
│   ├── config.js            Reads and checks every setting from the env file
│   ├── register.js          The list of models that routes receive
│   ├── errors.js            The error classes
│   ├── constants/           Roles, access lists and other fixed values
│   ├── controllers/
│   │   ├── baseController.js  Reads requests, responds, records each request in the controller log
│   │   └── <name>Controller.js  One class per resource, extending BaseController
│   ├── db/
│   │   ├── index.js         Database connection and the list of tables
│   │   ├── limits.js        Query timeouts for the connection pool
│   │   ├── mockPool.js      DB_MODE=mock: prints SQL instead of running it
│   │   └── schema/          One file per table
│   ├── health/              GET /health: the checks and the report
│   ├── jobs/
│   │   ├── list.js          The schedule: which task runs when
│   │   ├── runJob.js        The wrapper every task uses
│   │   └── tasks/           One file per scheduled task
│   ├── middleware/          Authentication, role checks, rate limiting, error handler
│   ├── models/
│   │   ├── baseModel.js     The audited storage methods every model inherits
│   │   └── extensions/      Models that call external services
│   ├── routes/
│   │   ├── index.js         Mounts every resource; decides what is public
│   │   └── <name>Routes.js  One router per resource
│   └── utils/               Logger, audit context, passwords, tokens, time, input validation
├── tests/
│   ├── helpers/             In-memory models, test server, test data builders
│   ├── _template/           Starting points for new test files
│   ├── framework/           Tests for the framework itself
│   ├── example/             Example tests for the user resource
│   ├── <your-name>/         Your own tests
│   └── scripts.js           Scratch pad for one-off scripts
├── docs/                    These docs (served in development only)
├── setup/post_script.sh     Deployment script
├── drizzle.config.js        Migration settings
├── ecosystem.config.cjs     PM2 settings
└── .env.example             Every setting, with safe placeholder values
```

## Where does my code go?

| I want to… | Put it in | See |
|---|---|---|
| Add a database table | `src/db/schema/<names>.js`, then register it in `src/db/index.js` | [Database](database) |
| Read or write a table | `src/models/<name>Model.js` | [Models](models) |
| Handle requests | `src/controllers/<name>Controller.js` | [Controllers](controllers) |
| Add URLs | `src/routes/<name>Routes.js`, mounted in `src/routes/index.js` | [Routes and roles](routes-and-roles) |
| Decide who may call an endpoint | `src/constants/access.js` | [Routes and roles](routes-and-roles#access-lists) |
| Add a role | `src/constants/roles.js` | [Routes and roles](routes-and-roles#adding-a-role) |
| Add a setting | `.env.example` and `src/config.js` | [Configuration](configuration#adding-a-setting) |
| Add an error type | `src/errors.js` | [Errors](errors#adding-a-new-error-class) |
| Call an external service | `src/models/extensions/` | [Models](models#models-for-external-services) |
| Run something on a schedule | `src/jobs/tasks/` and `src/jobs/list.js` | [Scheduled jobs](scheduled-jobs) |
| Check another part in `/health` | `src/health/checks.js` | [Health checks](health-checks#adding-a-check) |
| Share a small helper | `src/utils/` | [Controllers](controllers#validation-helpers) |
| Test my code | `tests/<your-name>/` | [Testing](testing) |
| Try something once | `tests/scripts.js` | [Scripts](scripts) |
| Document a feature | `docs/content/` | [Editing these docs](editing-these-docs) |

## Files to leave alone

These are the framework itself. Change them only when you mean to change how every project works, and run `npm test` afterwards.

- `src/server.js`, `src/app.js` and `src/config.js`
- everything in `src/middleware/`
- `src/models/baseModel.js` and `src/controllers/baseController.js`
- `src/utils/logger.js` and `src/utils/holdStartupOutput.js`, which must stay the first import in `src/server.js`
- `src/utils/auditContext.js`, which tells the audit log who made each change
- `tests/helpers/` (adding a builder to `builders.js` is expected)
