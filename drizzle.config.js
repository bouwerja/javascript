import { existsSync } from "node:fs";
import { defineConfig } from "drizzle-kit";

/*
 * drizzle-kit does not read env files by itself. It loads ENV_FILE if that is
 * set (for example on a server: ENV_FILE=/home/ec2-user/env_files/my-app/.env),
 * otherwise .env in the project root, if it exists.
 *
 *   npm run db:generate   create a migration from changes in src/db/schema/
 *   npm run db:migrate    apply pending migrations
 *   npm run db:push       push the schema directly (development only)
 */
const envFile = process.env.ENV_FILE || ".env";
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

export default defineConfig({
  schema: "./src/db/schema/*.js",
  out: "./drizzle",
  dialect: "mysql",
  dbCredentials: {
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "app_db",
  },
});
