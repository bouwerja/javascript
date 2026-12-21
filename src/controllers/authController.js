import { BaseController } from "./baseController.js";
import { NotFoundError, UnauthorizedError } from "../errors.js";

/**
 * Sign-in sessions: POST /auth/login, /auth/refresh and /auth/logout.
 *
 * These routes are public (they are how a client gets a token), so they sit
 * above authentication in src/routes/index.js and are not role-checked.
 * There is no signed-in user, so each function calls this.identify() to
 * record in the request log which user the request acted for.
 *
 * A successful login or refresh responds with:
 *   {
 *     tokenType: "Bearer",
 *     accessToken,            send as "Authorization: Bearer <accessToken>"
 *     expiresIn,              access token lifetime in seconds
 *     refreshToken,           single use; exchange it at /auth/refresh
 *     refreshTokenExpiresAt,
 *     user
 *   }
 */
export class AuthController extends BaseController {
  constructor({ userModel, refreshTokenModel, tokens, refreshTokenSeconds } = {}) {
    super("auth", { userModel, refreshTokenModel, tokens, refreshTokenSeconds });
  }

  async login(req, res) {
    const { email, password } = this.body(req, ["email", "password"]);
    this.requireText({ email, password }, ["email", "password"], "Email and password are required");

    const user = await this.userModel.verifyCredentials(email, password);
    const refresh = await this.refreshTokenModel.issue(user.id, this.refreshTokenSeconds);

    this.identify(res, user);
    this.ok(res, await this.#session(user, refresh));
  }

  async refresh(req, res) {
    const { refreshToken } = this.body(req, ["refreshToken"]);
    this.requireText({ refreshToken }, ["refreshToken"]);

    const next = await this.refreshTokenModel.rotate(refreshToken, this.refreshTokenSeconds);
    const user = await this.#sessionUser(next.userId);

    this.identify(res, user);
    this.ok(res, await this.#session(user, next));
  }

  async logout(req, res) {
    const { refreshToken } = this.body(req, ["refreshToken"]);
    this.requireText({ refreshToken }, ["refreshToken"]);

    const { userId } = await this.refreshTokenModel.revoke(refreshToken);

    this.identify(res, { id: userId });
    this.noContent(res);
  }

  async #session(user, refresh) {
    return {
      tokenType: "Bearer",
      accessToken: await this.tokens.signAccessToken(user),
      expiresIn: this.tokens.accessTokenSeconds,
      refreshToken: refresh.token,
      refreshTokenExpiresAt: refresh.expiresAt,
      user,
    };
  }

  /** The user a refresh token belongs to; a user that no longer exists cannot refresh. */
  async #sessionUser(userId) {
    try {
      return await this.userModel.findById(userId);
    } catch (err) {
      if (err instanceof NotFoundError) {
        throw new UnauthorizedError("Invalid refresh token", { cause: err });
      }
      throw err;
    }
  }
}
