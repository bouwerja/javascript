import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { asc, lt } from "drizzle-orm";
import { refreshTokens } from "../db/schema/refreshTokens.js";
import { BaseModel } from "./baseModel.js";
import { InvalidArgumentError, UnauthorizedError } from "../errors.js";

/** How many expired tokens deleteExpired() removes per transaction. */
export const EXPIRED_TOKEN_BATCH_SIZE = 1000;

/**
 * Refresh tokens: long-lived, single-use tokens that renew short-lived
 * access tokens without asking the user to sign in again.
 *
 * A token looks like "<row id>.<secret>". Only a SHA-256 hash of the secret
 * is stored, so a copy of the database cannot be used to sign in.
 *
 * Rules:
 *   - Each token can be used once: rotate() marks it used and issues a new one.
 *   - If a token that was already used is presented again, someone may have
 *     stolen it, so every active token of that user is revoked.
 *   - A token that was signed out (revoke) or revoked for another reason is
 *     simply refused; the user's other sessions are not affected.
 *   - Expired, revoked, unknown or malformed tokens throw UnauthorizedError.
 *   - Expired tokens are deleted every night by deleteExpired(), run by the
 *     job in src/jobs/tasks/deleteExpiredRefreshTokens.js.
 */
export class RefreshTokenModel extends BaseModel {
  constructor(db, table = refreshTokens) {
    super(db, table, { resourceName: "Refresh token", sensitiveFields: ["tokenHash"] });
  }

  toRecord(row) {
    return {
      id: row.id,
      userId: row.userId,
      expiresAt: row.expiresAt,
      usedAt: row.usedAt,
      revokedAt: row.revokedAt,
      createdAt: row.createdAt,
    };
  }

  /** Issues a new refresh token. Returns { token, expiresAt }; the token is shown only once. */
  async issue(userId, lifetimeSeconds) {
    const secret = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + lifetimeSeconds * 1000);

    const record = await this.insertRecord({
      userId,
      tokenHash: hashSecret(secret),
      expiresAt,
    });

    return { token: `${record.id}.${secret}`, expiresAt };
  }

  /**
   * Exchanges a valid refresh token for a new one and revokes the old one.
   * Returns { userId, token, expiresAt }.
   */
  async rotate(token, lifetimeSeconds) {
    const row = await this.#findMatching(token);

    if (row.usedAt) {
      await this.revokeAllForUser(row.userId);
      throw new UnauthorizedError("Refresh token has already been used");
    }
    if (row.revokedAt) {
      throw new UnauthorizedError("Refresh token has been revoked");
    }
    if (row.expiresAt <= new Date()) {
      throw new UnauthorizedError("Refresh token has expired");
    }

    const now = new Date();
    await this.updateRecord(row.id, { usedAt: now, revokedAt: now });
    const next = await this.issue(row.userId, lifetimeSeconds);

    return { userId: row.userId, ...next };
  }

  /**
   * Revokes one refresh token (sign-out). Revoking an already revoked token
   * does nothing. Returns { userId } of the token's user.
   */
  async revoke(token) {
    const row = await this.#findMatching(token);

    if (!row.revokedAt) {
      await this.updateRecord(row.id, { revokedAt: new Date() });
    }
    return { userId: row.userId };
  }

  /** Revokes every active refresh token of a user (sign out everywhere). */
  async revokeAllForUser(userId) {
    const active = await this.findRowsBy({ userId, revokedAt: null });
    const now = new Date();

    for (const row of active) {
      await this.updateRecord(row.id, { revokedAt: now });
    }
  }

  /**
   * Deletes every token that expired before `before` (default: now), whether
   * it was used, revoked or neither. Works in batches of `batchSize`, each in
   * its own short transaction and audited like any other delete, and stops
   * between batches once `signal` is aborted. Returns the number deleted.
   */
  async deleteExpired({ before = new Date(), batchSize = EXPIRED_TOKEN_BATCH_SIZE, signal } = {}) {
    if (!(before instanceof Date) || Number.isNaN(before.getTime())) {
      throw new InvalidArgumentError(
        `[${this.constructor.name}] deleteExpired requires a valid "before" date.`,
      );
    }
    if (!Number.isInteger(batchSize) || batchSize < 1) {
      throw new InvalidArgumentError(
        `[${this.constructor.name}] deleteExpired requires a positive whole-number batchSize.`,
      );
    }

    let deleted = 0;

    while (!signal?.aborted) {
      const ids = await this.findExpiredIds(before, batchSize);
      if (ids.length === 0) break;

      deleted += await this.deleteRecords(ids);
      if (ids.length < batchSize) break;
    }

    return deleted;
  }

  /** Ids of up to `limit` tokens that expired before `before`, the oldest first. */
  async findExpiredIds(before, limit) {
    const rows = await this.runQuery(() =>
      this.db
        .select({ id: this.table.id })
        .from(this.table)
        .where(lt(this.table.expiresAt, before))
        .orderBy(asc(this.table.expiresAt))
        .limit(limit),
    );

    return rows.map((row) => row.id);
  }

  /** The stored row for a token, if the token's secret matches. */
  async #findMatching(token) {
    const { id, secret } = parseToken(token);
    const [row] = await this.findRowsBy({ id });

    if (!row || !hashesMatch(row.tokenHash, hashSecret(secret))) {
      throw new UnauthorizedError("Invalid refresh token");
    }

    return row;
  }
}

/* ---------- Helpers (module-private) ---------- */

function parseToken(token) {
  const match = typeof token === "string" ? /^(\d{1,15})\.([A-Za-z0-9_-]{43})$/.exec(token) : null;

  if (!match) {
    throw new UnauthorizedError("Invalid refresh token");
  }

  return { id: Number(match[1]), secret: match[2] };
}

function hashSecret(secret) {
  return createHash("sha256").update(secret).digest("hex");
}

function hashesMatch(storedHex, candidateHex) {
  const stored = Buffer.from(String(storedHex), "hex");
  const candidate = Buffer.from(candidateHex, "hex");
  return stored.length === candidate.length && timingSafeEqual(stored, candidate);
}
