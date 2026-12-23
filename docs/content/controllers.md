---
title: Controllers
summary: Controllers turn a request into a model call and a JSON response. Every controller extends BaseController, which reads requests, sends responses, records each request in the controller log and tells the audit log who made each change.
files: src/controllers/baseController.js, src/controllers/userController.js, src/utils/validation.js, src/utils/auditContext.js
---

## The shape of a controller

```js src/controllers/invoiceController.js
import { BaseController } from "./baseController.js";

export class InvoiceController extends BaseController {
  constructor({ invoiceModel } = {}) {
    super("invoices", { invoiceModel });
  }

  async getById(req, res) {
    const invoice = await this.invoiceModel.findById(this.id(req, "invoice"));
    this.ok(res, invoice);
  }
}
```

- **`super("invoices", { invoiceModel })`**: the first argument names the controller. It must match the controller's entry in `src/constants/access.js`, and it appears in the request log as `invoices.getById`. The second lists what the controller needs: each one is required (a missing one stops the server with "[InvoiceController] invoiceModel is required.") and becomes `this.invoiceModel`.
- **Every public method is a request handler**, and needs an access list. Put helpers in `#private` methods, which are not handlers:

```js
async create(req, res) {
  this.created(res, await this.#save(this.body(req, ["number"])));
}

async #save(input) {
  // a helper: not a route, no access list needed
}
```

## Receiving requests

| Method | Gives you | Example |
|---|---|---|
| `this.body(req, fields)` | Only the named fields of the JSON body. Anything else the client sent is dropped, so it can never reach a model | `const { number, customerName } = this.body(req, ["number", "customerName"])` |
| `this.query(req, fields)` | Only the named fields of the query string (always strings) | `const { limit } = this.query(req, ["limit"])` |
| `this.id(req, label, param?)` | A route parameter as a positive whole number, or `400` "Invalid invoice id" | `this.id(req, "invoice")` reads `req.params.id` |
| `this.currentUser(req)` | The signed-in caller: `{ id, name, email, roleId }`, or `401` | `this.currentUser(req).id` |
| `this.requireText(values, fields, message?)` | Nothing, or `400` if any field is not a non-empty string | `this.requireText(input, ["name"], "Name is required")` |

Without a message, `requireText` names the fields: "name and email are required".

For a static API token, `currentUser(req).id` is `null` (the Service role has no user record). With the development bypass it is the "Dev User", id 1.

## Responding

| Method | Sends |
|---|---|
| `this.ok(res, data)` | `200` with `{ "success": true, "code": 200, "data": ... }` |
| `this.created(res, data)` | `201` with `{ "success": true, "code": 201, "data": ... }` |
| `this.noContent(res)` | `204`, no body (HTTP allows none, so there is no `code` either) |

For a failure, **throw** an error from `src/errors.js` instead of responding; see [Errors](errors). There is no `this.fail()` on purpose.

## The request log

Every request a controller handles is written to the controller log, with no code in the controller: method, path, status, time taken, user, IP address and the controller function. See [Logging](logging#the-controller-log) for the file and how to search it.

Every response from a controller also carries an `X-Request-Id` header: the id of its line in the controller log.

## Who made a change

Each handler runs inside an audit context holding the signed-in user, the controller function (`invoices.create`) and the request id. Every change a model makes while handling the request is recorded in `event_log` with those three values. You pass no user to the model:

```js
async create(req, res) {
  // event_log gets user_id = the signed-in user, action = "invoices.create"
  this.created(res, await this.invoiceModel.create(this.body(req, ["number"])));
}
```

Requests to the sign-in routes have no signed-in user. Call `this.identify(res, user)` **as soon as you know who it is, before any change**. It records the user in the request log and, for every change after it, in the audit log. `AuthController` does this straight after checking the password:

```js src/controllers/authController.js
const user = await this.userModel.verifyCredentials(email, password);
this.identify(res, user); // before issue(), so the new refresh token is recorded as this user's
const refresh = await this.refreshTokenModel.issue(user.id, this.refreshTokenSeconds);
```

`identify()` never replaces a signed-in user in the audit log. See [Models](models#who-made-the-change) for what each kind of caller is recorded as.

## Connecting a controller to routes

Routes never call controller methods directly. They take the **handlers**, which add the request log, and for protected routes the role check:

```js src/routes/invoiceRoutes.js
const invoices = protect(new InvoiceController({ invoiceModel: models.invoice }), ACCESS.invoices);
router.get("/:id", invoices.getById);
```

For public routes, such as signing in, use `controller.handlers()` instead of `protect(...)`. See [Routes and roles](routes-and-roles).

## Rules

- **Extend `BaseController`.** `protect()` refuses anything else.
- **Pick the fields you accept** with `this.body()`. Never pass `req.body` to a model: a client could set any column, such as its own role.
- **Throw; do not send error responses yourself.**
- **Do not check for `null`.** Models throw `NotFoundError` when something is missing.
- **Do not check roles here.** `protect()` does that before the handler runs. Checking **which record** a user may see is different; see below.

## Validation helpers

For checks beyond the BaseController methods, `src/utils/validation.js` has:

| Helper | What it does | Example |
|---|---|---|
| `isNonEmptyString(value)` | `true` for a string with something other than spaces | `isNonEmptyString(input.name)` |
| `EMAIL_PATTERN` | A simple email format check | `EMAIL_PATTERN.test(email.trim())` |
| `toBoundedInt(value, { min, max, fallback })` | A whole number kept between `min` and `max`, or the fallback | Page sizes from the query string |
| `escapeLike(value)` | Escapes `%` and `_` before a `LIKE` search | Search boxes |

Paging from the query string:

```js
async list(req, res) {
  const query = this.query(req, ["limit", "offset"]);
  const limit = toBoundedInt(query.limit, { min: 1, max: 100, fallback: 20 });
  const offset = toBoundedInt(query.offset, { min: 0, max: 1_000_000, fallback: 0 });

  this.ok(res, await this.invoiceModel.findPage({ limit, offset }));
}
```

## Checking which record a user may see

Roles decide which **handlers** someone may call, not which **records**. If a normal user may only see their own record, check that in the handler:

```js
import { ROLES } from "../constants/roles.js";
import { ForbiddenError } from "../errors.js";

async getById(req, res) {
  const id = this.id(req, "user");
  const caller = this.currentUser(req);

  if (caller.roleId !== ROLES.ADMIN && caller.id !== id) {
    throw new ForbiddenError("You do not have permission to do this.");
  }

  this.ok(res, await this.userModel.findById(id));
}
```

> [!NOTE]
> The example `GET /users/:id` does not do this yet: any signed-in user can read any user. Add a check like this one if your project needs it.

## Testing a controller

Create the controller with an in-memory model and call its methods directly. See [Testing](testing#a-controller-test).

```js
const controller = new InvoiceController({ invoiceModel: model });
await controller.create(mockRequest({ body: buildInvoice(), user: { id: 7, roleId: 1 } }), res);
```
