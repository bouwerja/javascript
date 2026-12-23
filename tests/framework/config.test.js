/**
 * FRAMEWORK TEST: configuration rules in src/config.js.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import os from "node:os";
import path from "node:path";

import {
  loadConfig,
  loadDatabaseConfig,
  DEFAULT_DATABASE_LIMITS,
  resolveLogDir,
  DEFAULT_TIMEZONE,
  DEFAULT_RATE_LIMIT,
  PROJECT_ROOT,
} from "../../src/config.js";
import { ConfigurationError } from "../../src/errors.js";

const SECRET = "a-test-secret-that-is-long-enough-0123";
const LOG_DIR = path.join(os.tmpdir(), "framework-config-test-logs");

/** An environment with the required settings, plus the given ones. */
const env = (values) => ({ JWT_SECRET: SECRET, LOG_DIR, ...values });

describe("loadConfig", () => {
  test("requires a known NODE_ENV", () => {
    assert.throws(() => loadConfig(env({})), ConfigurationError);
    assert.throws(() => loadConfig(env({})), /NODE_ENV must be one of/);
    assert.throws(() => loadConfig(env({ NODE_ENV: "staging" })), /NODE_ENV must be one of/);
  });

  test("refuses AUTH_DEV_BYPASS in production", () => {
    assert.throws(
      () => loadConfig(env({ NODE_ENV: "production", AUTH_DEV_BYPASS: "true" })),
      /AUTH_DEV_BYPASS must not be enabled in production/,
    );
  });

  test("applies defaults", () => {
    const config = loadConfig(env({ NODE_ENV: "test" }));

    assert.equal(config.port, 3000);
    assert.equal(config.apiPrefix, "/api/v1");
    assert.equal(config.corsOrigin, false);
    assert.equal(config.authDevBypass, false);
    assert.deepEqual(config.apiTokens, []);
    assert.equal(config.schedulerEnabled, false);
    assert.equal(config.timezone, DEFAULT_TIMEZONE);
  });

  test("parses lists and flags", () => {
    const config = loadConfig(env({
      NODE_ENV: "production",
      PORT: "8080",
      CORS_ORIGIN: "https://a.example.com, https://b.example.com",
      API_TOKENS: "one, two,,",
      SCHEDULER_ENABLED: "true",
    }));

    assert.equal(config.port, 8080);
    assert.deepEqual(config.corsOrigin, ["https://a.example.com", "https://b.example.com"]);
    assert.deepEqual(config.apiTokens, ["one", "two"]);
    assert.equal(config.schedulerEnabled, true);
  });

  test('treats CORS_ORIGIN="*" as any origin', () => {
    assert.equal(loadConfig(env({ NODE_ENV: "development", CORS_ORIGIN: "*" })).corsOrigin, "*");
  });

  test("rejects an invalid PORT", () => {
    assert.throws(() => loadConfig(env({ NODE_ENV: "test", PORT: "http" })), /PORT must be an integer/);
  });

  test("returns a frozen object", () => {
    assert.ok(Object.isFrozen(loadConfig(env({ NODE_ENV: "test" }))));
  });

  describe("LOG_DIR", () => {
    test("is required in every environment", () => {
      for (const NODE_ENV of ["development", "test", "production"]) {
        assert.throws(() => loadConfig(env({ NODE_ENV, LOG_DIR: undefined })), {
          name: ConfigurationError.name,
          message: /LOG_DIR must be set/,
        });
      }
    });

    test("is read as an absolute path", () => {
      assert.equal(loadConfig(env({ NODE_ENV: "test" })).logDir, LOG_DIR);
    });

    test("must be an absolute path", () => {
      assert.throws(() => resolveLogDir("logs"), /LOG_DIR must be an absolute path/);
    });

    test("must be outside the application folder", () => {
      assert.throws(() => resolveLogDir(PROJECT_ROOT), /LOG_DIR must be outside the application folder/);
      assert.throws(
        () => resolveLogDir(path.join(PROJECT_ROOT, "logs")),
        /LOG_DIR must be outside the application folder/,
      );
    });

    test("may be next to the application folder, even with a similar name", () => {
      const sibling = `${PROJECT_ROOT}-logs`;

      assert.equal(resolveLogDir(sibling), sibling);
    });
  });

  describe("JWT", () => {
    test("requires JWT_SECRET of at least 32 characters", () => {
      assert.throws(() => loadConfig({ NODE_ENV: "test" }), ConfigurationError);
      assert.throws(
        () => loadConfig({ NODE_ENV: "test", JWT_SECRET: "too-short" }),
        /JWT_SECRET must be set to a random value of at least 32 characters/,
      );
    });

    test("applies defaults for the other JWT settings", () => {
      const { jwt } = loadConfig(env({ NODE_ENV: "test" }));

      assert.equal(jwt.secret, SECRET);
      assert.equal(jwt.issuer, "api");
      assert.equal(jwt.audience, "api-clients");
      assert.equal(jwt.accessTokenSeconds, 15 * 60);
      assert.equal(jwt.refreshTokenSeconds, 7 * 86_400);
    });

    test("reads the JWT settings", () => {
      const { jwt } = loadConfig(
        env({
          NODE_ENV: "production",
          JWT_ISSUER: "my-api",
          JWT_AUDIENCE: "my-clients",
          JWT_ACCESS_TOKEN_MINUTES: "5",
          JWT_REFRESH_TOKEN_DAYS: "30",
        }),
      );

      assert.deepEqual(
        { ...jwt, secret: undefined },
        {
          secret: undefined,
          issuer: "my-api",
          audience: "my-clients",
          accessTokenSeconds: 300,
          refreshTokenSeconds: 30 * 86_400,
        },
      );
    });

    test("reads the per-account sign-in slowdown, with defaults of 5 failures and 300 seconds", () => {
      const configured = loadConfig(
        env({ NODE_ENV: "test", LOGIN_SLOWDOWN_AFTER_FAILURES: "3", LOGIN_SLOWDOWN_MAX_SECONDS: "0" }),
      );
      const defaults = loadConfig(env({ NODE_ENV: "test" }));

      assert.deepEqual(configured.loginSlowdown, { afterFailures: 3, maxDelaySeconds: 0 });
      assert.deepEqual(defaults.loginSlowdown, { afterFailures: 5, maxDelaySeconds: 300 });
    });

    test("rejects a slowdown that starts before the first failure, or a negative wait", () => {
      assert.throws(
        () => loadConfig(env({ NODE_ENV: "test", LOGIN_SLOWDOWN_AFTER_FAILURES: "0" })),
        ConfigurationError,
      );
      assert.throws(
        () => loadConfig(env({ NODE_ENV: "test", LOGIN_SLOWDOWN_MAX_SECONDS: "-5" })),
        ConfigurationError,
      );
    });

    test("reads the login rate limit", () => {
      const config = loadConfig(
        env({ NODE_ENV: "test", LOGIN_RATE_LIMIT_MAX: "5", LOGIN_RATE_LIMIT_WINDOW_SECONDS: "60" }),
      );

      assert.deepEqual(config.loginRateLimit, { max: 5, windowMs: 60_000 });
    });
  });

  describe("rate limiting", () => {
    test("reads RATE_LIMIT_MAX and RATE_LIMIT_WINDOW_SECONDS", () => {
      const config = loadConfig(env({
        NODE_ENV: "production",
        RATE_LIMIT_MAX: "250",
        RATE_LIMIT_WINDOW_SECONDS: "900",
      }));

      assert.deepEqual(config.rateLimit, { max: 250, windowMs: 900_000 });
    });

    test("RATE_LIMIT_MAX=0 turns limiting off", () => {
      assert.equal(loadConfig(env({ NODE_ENV: "test", RATE_LIMIT_MAX: "0" })).rateLimit.max, 0);
    });

    test("falls back to the defaults when the settings are missing", () => {
      assert.deepEqual(loadConfig(env({ NODE_ENV: "test" })).rateLimit, DEFAULT_RATE_LIMIT);
    });

    test("rejects invalid values", () => {
      assert.throws(
        () => loadConfig(env({ NODE_ENV: "test", RATE_LIMIT_MAX: "-5" })),
        /RATE_LIMIT_MAX must be an integer of 0 or more/,
      );
      assert.throws(
        () => loadConfig(env({ NODE_ENV: "test", RATE_LIMIT_MAX: "lots" })),
        /RATE_LIMIT_MAX must be an integer/,
      );
      assert.throws(
        () => loadConfig(env({ NODE_ENV: "test", RATE_LIMIT_WINDOW_SECONDS: "0" })),
        /RATE_LIMIT_WINDOW_SECONDS must be an integer of 1 or more/,
      );
    });

    test("reads TRUST_PROXY as a number of proxy hops", () => {
      assert.equal(loadConfig(env({ NODE_ENV: "test" })).trustProxy, 0);
      assert.equal(loadConfig(env({ NODE_ENV: "test", TRUST_PROXY: "1" })).trustProxy, 1);
      assert.throws(
        () => loadConfig(env({ NODE_ENV: "test", TRUST_PROXY: "true" })),
        /TRUST_PROXY must be an integer/,
      );
    });
  });
});

describe("loadDatabaseConfig", () => {
  test("uses the defaults when the limits are not set", () => {
    const config = loadDatabaseConfig({ NODE_ENV: "production" });

    assert.equal(config.connectionLimit, DEFAULT_DATABASE_LIMITS.connectionLimit);
    assert.equal(config.queueLimit, DEFAULT_DATABASE_LIMITS.queueLimit);
    assert.equal(config.queryTimeoutMs, DEFAULT_DATABASE_LIMITS.queryTimeoutSeconds * 1000);
  });

  test("reads the limits from the env file, with the timeout in seconds", () => {
    const config = loadDatabaseConfig({
      NODE_ENV: "production",
      DB_CONNECTION_LIMIT: "25",
      DB_QUEUE_LIMIT: "0",
      DB_QUERY_TIMEOUT_SECONDS: "15",
    });

    assert.equal(config.connectionLimit, 25);
    assert.equal(config.queueLimit, 0);
    assert.equal(config.queryTimeoutMs, 15_000);
  });

  const invalid = [
    ["DB_CONNECTION_LIMIT", "0", /DB_CONNECTION_LIMIT must be an integer between 1 and 1000/],
    ["DB_CONNECTION_LIMIT", "ten", /DB_CONNECTION_LIMIT must be an integer/],
    ["DB_QUEUE_LIMIT", "-1", /DB_QUEUE_LIMIT must be an integer between 0 and 100000/],
    ["DB_QUERY_TIMEOUT_SECONDS", "0", /DB_QUERY_TIMEOUT_SECONDS must be an integer between 1 and 3600/],
    ["DB_QUERY_TIMEOUT_SECONDS", "1.5", /DB_QUERY_TIMEOUT_SECONDS must be an integer/],
    ["DB_PORT", "70000", /DB_PORT must be an integer between 1 and 65535/],
  ];

  for (const [name, value, message] of invalid) {
    test(`refuses ${name}=${value}`, () => {
      assert.throws(() => loadDatabaseConfig({ NODE_ENV: "production", [name]: value }), {
        name: ConfigurationError.name,
        message,
      });
    });
  }

  test("DB_MODE defaults to mock in development and mysql elsewhere", () => {
    assert.equal(loadDatabaseConfig({ NODE_ENV: "development" }).mode, "mock");
    assert.equal(loadDatabaseConfig({ NODE_ENV: "production" }).mode, "mysql");
    assert.equal(loadDatabaseConfig({ NODE_ENV: "development", DB_MODE: " MySQL " }).mode, "mysql");
  });

  test("refuses an unknown DB_MODE", () => {
    assert.throws(() => loadDatabaseConfig({ DB_MODE: "postgres" }), {
      name: ConfigurationError.name,
      message: 'DB_MODE must be "mock" or "mysql" (received "postgres").',
    });
  });
});
