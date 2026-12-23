# Tests

No database, no `.env` file and no network are needed. Clone the repository, run `npm install`, then `npm test`.

## Running tests

| Command | Runs |
|---|---|
| `npm test` | Every test, for every developer |
| `npm run test:watch` | Every test, again on each file save |
| `npm run test:models` | All `models/` folders |
| `npm run test:controllers` | All `controllers/` folders |
| `npm run test:integration` | All `integration/` folders |
| `npm run test:framework` | The framework's own tests |
| `npm run test:coverage` | Every test, with a coverage report for `src/` |

To run only **your own** tests, or a single file:

```
node --test "tests/<your-name>/**/*.test.js"
node --test tests/example/models/userModel.test.js
```

To focus on one test while debugging, change `test(` to `test.only(` and run `npm run test:only`.

## Folder layout

```
tests/
  README.md            this file
  _template/           copy these files to start a new test
  helpers/             shared tools: import them all from helpers/index.js
  framework/           tests for the framework itself (configuration, sign-in, roles, rate limiting, errors, BaseModel)
  example/             complete, working examples for the example user resource
  scripts.js           scratch pad for one-off scripts (npm run scripting); not a test
  <developer-name>/
    controllers/       call a controller directly (no server)
    integration/       the real app over HTTP (routing + auth + controllers + models)
    models/            a real model with in-memory storage
```

**Getting started as a new developer:**

1. Create `tests/<your-name>/` with the three folders `controllers/`, `integration/` and `models/`.
2. Copy a file from `tests/_template/` into the matching folder.
3. Rename it to `<thing>.test.js`. Only files ending in `.test.js` are run.
4. Run `npm run test:watch` and start writing.

## Which kind of test should I write?

| I want to test... | Folder | Main helper |
|---|---|---|
| A model's rules (normalisation, validation, duplicates, auditing) | `models/` | `createInMemoryModel(Model)` |
| A controller's handling of input and its status codes | `controllers/` | `mockRequest()`, `mockResponse()` |
| A full HTTP request: routes, auth, role checks, error responses | `integration/` | `startTestServer()` |

## Helpers

Import everything from one place:

```js
import { createInMemoryModel, buildUser, mockRequest, mockResponse, startTestServer } from "../../helpers/index.js";
```

| Helper | What it does |
|---|---|
| `createInMemoryModel(Model)` | A **real** model whose storage is in memory. Returns `{ model, auditLog, rows, seed }`. Enforces the schema's NOT NULL, lengths, UNIQUE and defaults, hides `sensitiveFields` in the audit log, records `userId`, `action` and `requestId` from the audit context as `BaseModel` does, and throws the same errors as the real model (`NotFoundError`, `ConflictError`, `DatabaseError`). Works for every model, so you never write a fake model |
| `buildUser(overrides)` | Valid user input with a unique email. Override only what matters to your test, for example `buildUser({ password: TEST_PASSWORD })`. Add a builder like it for each new resource |
| `TEST_PASSWORD` | A password that meets the length rules |
| `nextSequence()` | The next number in a sequence shared by all builders, for unique values in your own builders |
| `mockRequest({ params, body, ... })` / `mockResponse()` | Minimal Express `req` / `res` for calling controllers directly |
| `startTestServer()` | Starts the real app on a random port, with an in-memory store for every model in `src/register.js`. Requests are signed in with **real JWT access tokens** checked by the real authentication. Returns `{ request, authHeaderFor, tokens, models, stores, close }` |
| `api.request(method, path, { role })` | Signed in as an Admin by default. Pass `{ role: ROLES.USER }` to sign in with another role (to test 403s), or `{ auth: false }` to send no token (to test 401s and the public `/auth` routes) |
| `TEST_USERS` / `testUserFor(roleId)` | The one user per role that every test server's user store starts with (ids 901 to 903). They have no password; to test signing in, create a user with `TEST_PASSWORD` |
| `TEST_JWT` | The JWT settings the test server uses, for building a token service in unit tests |

Because the user store starts with `TEST_USERS`, compare counts before and after an action (`api.stores.user.rows().length`) rather than expecting an exact number.

### Custom queries in models

`createInMemoryModel` emulates `findById`, `findAll`, `findRowsBy`, `insertRecord`, `updateRecord`, `deleteRecord` and `deleteRecords`, with the same arguments, return values and errors as `BaseModel`. `findOneBy` and `findAllBy` (for example `UserModel.findByEmail`) work too, because they use `findRowsBy`. Model methods that query `this.db` directly (for example `UserModel.search`) throw `UnsupportedOperationError`, with a message explaining what to do. In a test that needs one, stub it:

```js
test("...", async (t) => {
  const { model } = createInMemoryModel(UserModel);
  t.mock.method(model, "search", async () => [{ id: 1, email: "a@example.com" }]);
  // ...
});
```

`t.mock.method` is restored automatically when the test ends.

## Rules

1. **No real network and no real database.** Never import `src/db/index.js` in a test: it creates a MySQL connection pool. If `npm test` hangs after the results, that import is the most likely cause. `src/register.js` is safe to import.
2. **Every test asserts something.** A test that only uses `console.log` always passes and proves nothing.
3. **One behaviour per test.** The test name states the expected outcome, for example `"responds 404 for a missing user"`.
4. **Use the builders for data,** and override only the fields your test is about.
5. **Keep tests independent.** Create fresh models or servers in each test (or in `beforeEach`); never rely on another test having run first.
6. **Test errors by class.** Missing records throw `NotFoundError` rather than returning `null`, so use `await assert.rejects(model.findById(999), NotFoundError)`.
7. **Control time instead of waiting.** To test expiry, use `t.mock.timers.enable({ apis: ["Date"], now: Date.now() })` and `t.mock.timers.tick(ms)`.
8. **Silence expected log output** by mocking the logger, for example `t.mock.method(logger, "error", () => {})` (import `logger` from `src/utils/logger.js`), and assert on it if the logging matters. In tests the logger is not configured, so entries are only kept in memory and nothing is printed or written.
