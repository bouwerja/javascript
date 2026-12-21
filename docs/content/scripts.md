---
title: Scripts
summary: tests/scripts.js is a scratch pad for running code against the models once, outside the server.
files: tests/scripts.js
---

## Running it

```bash
npm run scripting
```

It loads `.env.development`, runs `tests/scripts.js` once, and stops. It is not a test: `npm test` never runs it.

## Writing a script

Write your code below `SCRIPTS GO DOWN HERE`, inside the `try` block. Imports go next to the others, at the top level of that section, never inside `try`.

```js tests/scripts.js
import { db, pool } from "../src/db/index.js";
import { ValidationError } from "../src/errors.js";
import { UserModel } from "../src/models/userModel.js";

const model = new UserModel(db);

try {
  const admins = await model.findAllBy({ roleId: 1 });
  console.log(admins);
} finally {
  // Closes the database connection so the script can exit.
  await pool.end();
}
```

Keep the `finally` block: without `pool.end()`, the script never exits.

## Mock or real database

| `DB_MODE` in `.env.development` | What happens |
|---|---|
| `mock` (the default) | The SQL is printed and not run; results are placeholders |
| `mysql` | The script runs against the database in your `DB_` settings |

> [!WARNING]
> With `DB_MODE=mysql`, a script changes real data. Check which database your `DB_` settings point at before you run anything that writes.

## Good uses

- [Creating the first admin](authentication#creating-the-first-admin).
- Trying out a new model method before you write its tests.
- Checking what a query returns.

Remove a script once it has done its job, and leave the two functions under `DON'T DELETE THESE FUNCTIONS` in place.
