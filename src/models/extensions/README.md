# Model extensions

Models in this folder are not tied to a single table of their own. Typical examples:

- a model that wraps an external service (an HTTP API, a mail provider, a messaging platform);
- a model that combines several other models for one use case;
- strategy or calculation modules used by another model.

Guidelines:

- Extend `BaseModel` when the extension also stores data, so that its writes are audited.
- Read API keys and other secrets from environment variables **inside the constructor or method**, not at import time. Tests can then import the file without those variables being set.
- Throw `ResponseError` (HTTP 502) when an upstream service returns an unexpected response.
- Register an extension in `src/register.js` only if a route needs it. Jobs and scripts can create it directly: `new SomeModel(db)`.
