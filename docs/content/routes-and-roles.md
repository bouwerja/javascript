---
title: Routes and roles
summary: Routes connect URLs to controller handlers. Every handler has a list of the roles allowed to call it, checked on every request.
files: src/routes/, src/constants/roles.js, src/constants/access.js, src/middleware/authorise.js
---

## Routes files

Each resource has one routes file that returns an Express `Router`:

```js src/routes/invoiceRoutes.js
export function createInvoiceRoutes({ models }) {
  const invoices = protect(new InvoiceController({ invoiceModel: models.invoice }), ACCESS.invoices);

  const router = Router();
  router.get("/", invoices.list);
  router.get("/:id", invoices.getById);
  router.post("/", invoices.create);
  return router;
}
```

`protect()` returns the controller's **handlers**: each one records the request in the controller log, checks the caller's role, then runs the controller method. Pass them to the router; never pass `controller.list` itself, which would skip both.

A public routes file (one mounted above `authenticate`, like `/auth`) uses `controller.handlers()` instead: the same handlers with the request log, but no role check.

```js src/routes/authRoutes.js
const auth = new AuthController({ ... }).handlers();
router.post("/login", auth.login);
```

It is mounted in `src/routes/index.js`, which puts every URL under `{{apiPrefix}}`:

```js src/routes/index.js
router.use("/invoices", createInvoiceRoutes({ models }));   // {{apiPrefix}}/invoices
```

## Public or signed in

`src/routes/index.js` is read from top to bottom. Everything mounted **after** `router.use(authenticate)` needs a token.

```js src/routes/index.js
router.use(rateLimit);                               // everything below is rate limited
router.use("/auth", createAuthRoutes(...));          // public: sign-in
router.use(authenticate);                            // everything below needs a token
router.use("/account", createAccountRoutes({ models }));
router.use("/users", createUserRoutes({ models }));
```

Put new resources at the bottom. A public endpoint is rare; think twice before putting one above `authenticate`. (`/health` is not in this file: `src/app.js` serves it at the root.)

## Roles

Every user has one role, stored as a number in `users.role_id`. The numbers are defined once:

```js src/constants/roles.js
export const ROLES = Object.freeze({
  ADMIN: 1,
  USER: 2,
  SERVICE: 3, // API tokens and other system callers
});
```

## Access lists

For every controller function, `src/constants/access.js` lists the roles allowed to call it:

```js src/constants/access.js
export const ACCESS = Object.freeze({
  users: Object.freeze({
    list: Object.freeze([ROLES.ADMIN]),
    getById: Object.freeze([ROLES.ADMIN, ROLES.USER]),
    create: Object.freeze([ROLES.ADMIN, ROLES.SERVICE]),
  }),
});
```

`protect(controller, ACCESS.users)` in the routes file puts a check in front of every handler, using the list named like the controller (`super("users", ...)`). On each request:

- the role is on the list: the handler runs;
- it is not: `403` with "You do not have permission to do this." (the message never reveals which roles are allowed);
- nobody is signed in: `401`.

Refused requests (`403`) are recorded in the controller log too, with the user who tried.

## Startup checks

The access lists are checked when the server starts, so a mistake can never leave an endpoint open. Every public method of a controller counts as a handler (use `#private` methods for helpers). The server refuses to start, with a message like these, if:

| Mistake | Message |
|---|---|
| A handler has no list | `[access] "invoices.create" has no roles. Add an array of role ids for it to src/constants/access.js.` |
| A list holds an unknown role | `[access] "invoices.list" lists unknown role id(s): 7. Use the ids in src/constants/roles.js.` |
| A list names a handler that does not exist | `[access] "invoices.remove" is listed in src/constants/access.js, but the controller has no function with that name.` |
| The resource has no entry at all | `[access] There is no access list for "invoices". Add one to src/constants/access.js.` |

## One route on its own

For a single route that is not part of a controller, use `requireRole` as middleware (such a route is not in the controller log):

```js
import { requireRole } from "../middleware/authorise.js";
import { ROLES } from "../constants/roles.js";

router.get("/reports/summary", requireRole([ROLES.ADMIN], "reports.summary"), handler);
```

## Adding a role

1. Give it the next unused number in `src/constants/roles.js`, for example `AUDITOR: 4`.
2. Add it to the lists of the handlers it may call in `src/constants/access.js`.
3. Add a test that it gets `403` from a handler it may not call.

The test server creates one test user per role automatically, so `api.request("GET", "/users", { role: ROLES.AUDITOR })` works straight away.

## Rules

- **Never change or reuse a role number.** It is stored in the database; changing it changes what existing users can do.
- **Role checks happen at the API only.** Models do not check roles, so jobs and scripts can still use them.
- **Roles decide handlers, not records.** "A user may only see their own invoices" needs a check in the controller or model. See [Controllers](controllers#checking-which-record-a-user-may-see).
