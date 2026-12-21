import { mysqlTable, int, varchar, timestamp } from "drizzle-orm/mysql-core";
import { DEFAULT_ROLE_ID } from "../../constants/roles.js";

/**
 * Users: the people (and service accounts) who sign in to the API.
 *   role_id        the user's main role: one of the ids in src/constants/roles.js
 *   password_hash  scrypt hash (src/utils/passwords.js); NULL until a password
 *                  is set, and such a user cannot sign in
 */
export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  email: varchar("email", { length: 255 }).notNull().unique(),
  roleId: int("role_id").notNull().default(DEFAULT_ROLE_ID),
  passwordHash: varchar("password_hash", { length: 255 }),
  createdAt: timestamp("created_at").defaultNow(),
});
