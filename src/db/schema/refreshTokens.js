import { mysqlTable, int, varchar, timestamp, index } from "drizzle-orm/mysql-core";
import { users } from "./users.js";

/**
 * Refresh tokens. One row per sign-in session; see src/models/refreshTokenModel.js.
 *   token_hash  SHA-256 of the token's secret part; the token itself is never stored
 *   used_at     set when the token is exchanged for a new one at /auth/refresh
 *   revoked_at  set when the token can no longer be used (exchanged, signed
 *               out, or revoked when the password changes)
 *
 * Rows are deleted with their user, and every night once they have expired
 * (src/jobs/tasks/deleteExpiredRefreshTokens.js).
 */
export const refreshTokens = mysqlTable(
  "refresh_tokens",
  {
    id: int("id").autoincrement().primaryKey(),
    userId: int("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: varchar("token_hash", { length: 64 }).notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    usedAt: timestamp("used_at"),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    index("refresh_tokens_user_id_idx").on(table.userId),
    // Lets the nightly deletion find expired tokens without reading the whole table.
    index("refresh_tokens_expires_at_idx").on(table.expiresAt),
  ],
);
