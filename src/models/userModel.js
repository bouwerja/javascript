import { eq, and, like, desc } from "drizzle-orm";
import { users } from "../db/schema/users.js";
import { BaseModel } from "./baseModel.js";
import { NotFoundError, UnauthorizedError, ValidationError } from "../errors.js";
import { hashPassword, verifyPassword } from "../utils/passwords.js";
import { DEFAULT_ROLE_ID, ROLE_IDS, ROLE_LIST_TEXT } from "../constants/roles.js";
import { escapeLike, toBoundedInt } from "../utils/validation.js";

/**
 * Users, including their sign-in credentials. The authentication code
 * depends on this model, so extend it rather than removing it.
 *
 * The password hash never leaves the model: toRecord() leaves it out, the
 * audit log hides it (sensitiveFields), and verifyCredentials() and
 * changePassword() check passwords here.
 *
 * It also shows the conventions every model follows:
 *   - extend BaseModel; default the table and name the resource in the constructor,
 *   - shape output in toRecord(),
 *   - keep data rules (normalisation, validation) in module-private helpers,
 *   - use BaseModel's storage methods for writes so they are audited,
 *   - write custom queries against this.db, wrapped in this.runQuery(),
 *   - throw an error from src/errors.js instead of returning null.
 */

const MAX_PAGE_SIZE = 100;

export class UserModel extends BaseModel {
  constructor(db, table = users) {
    super(db, table, { resourceName: "User", sensitiveFields: ["passwordHash"] });
  }

  toRecord(row) {
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      roleId: row.roleId,
      createdAt: row.createdAt,
    };
  }

  async findByEmail(email) {
    return this.findOneBy({ email: normaliseEmail(email) });
  }

  /**
   * Returns the user if the email and password match. Throws
   * UnauthorizedError("Invalid email or password") otherwise, with the same
   * message and the same amount of work whether the email exists, has no
   * password, or the password is wrong, so callers cannot tell which.
   */
  async verifyCredentials(email, password) {
    const [row] = await this.findRowsBy({ email: normaliseEmail(email) });
    const valid = await verifyPassword(password, row?.passwordHash);

    if (!row || !valid) {
      throw new UnauthorizedError("Invalid email or password");
    }

    return this.toRecord(row);
  }

  /**
   * Changes a user's password after checking their current one.
   * Throws ValidationError if the current password is wrong or the new one
   * does not meet the rules in src/utils/passwords.js.
   */
  async changePassword(id, currentPassword, newPassword) {
    const [row] = await this.findRowsBy({ id });
    if (!row) {
      throw new NotFoundError(this.resourceName);
    }

    if (!(await verifyPassword(currentPassword, row.passwordHash))) {
      throw new ValidationError("Current password is incorrect");
    }

    return this.updateRecord(id, { passwordHash: await hashPassword(newPassword) }, users);
  }

  async search({ searchTerm, roleId, limit = 10, offset = 0 } = {}) {
    const conditions = [];

    if (searchTerm) {
      conditions.push(like(users.email, `%${escapeLike(searchTerm.trim().toLowerCase())}%`));
    }
    if (roleId !== undefined) {
      conditions.push(eq(users.roleId, assertRoleId(roleId)));
    }

    const rows = await this.runQuery(() =>
      this.db
        .select()
        .from(users)
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(users.createdAt))
        .limit(toBoundedInt(limit, { min: 1, max: MAX_PAGE_SIZE, fallback: 10 }))
        .offset(toBoundedInt(offset, { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 })),
    );

    return rows.map((row) => this.toRecord(row));
  }

  /** Creates a user. Without a password, the user cannot sign in until one is set. */
  async create({ name, email, roleId = DEFAULT_ROLE_ID, password }) {
    return this.insertRecord(
      {
        name: normaliseName(name),
        email: normaliseEmail(email),
        roleId: assertRoleId(roleId),
        ...(password !== undefined && { passwordHash: await hashPassword(password) }),
      },
      users,
      { conflictMessage: "A user with this email already exists" },
    );
  }

  async update(id, { name, email, roleId } = {}) {
    const changes = {
      ...(name !== undefined && { name: normaliseName(name) }),
      ...(email !== undefined && { email: normaliseEmail(email) }),
      ...(roleId !== undefined && { roleId: assertRoleId(roleId) }),
    };

    if (Object.keys(changes).length === 0) {
      throw new ValidationError("No fields to update");
    }

    return this.updateRecord(id, changes, users, {
      conflictMessage: "A user with this email already exists",
    });
  }

  async delete(id) {
    return this.deleteRecord(id, users);
  }
}

/* ---------- Data rules (module-private helpers) ---------- */

function normaliseName(name) {
  if (typeof name !== "string" || name.trim() === "") {
    throw new ValidationError("Name must be a non-empty string");
  }
  return name.trim();
}

function normaliseEmail(email) {
  if (typeof email !== "string" || email.trim() === "") {
    throw new ValidationError("Email must be a non-empty string");
  }
  return email.trim().toLowerCase();
}

function assertRoleId(roleId) {
  if (!ROLE_IDS.includes(roleId)) {
    throw new ValidationError(`Role must be one of: ${ROLE_LIST_TEXT}`);
  }
  return roleId;
}
