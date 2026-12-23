import { BaseController } from "./baseController.js";
import { NotFoundError, TooManyRequestsError, UnauthorizedError } from "../errors.js";

/**
 * Sign-in sessions: POST /auth/login, /auth/refresh and /auth/logout.
 *
 * These routes are public (they are how a client gets a token), so they sit
 * above authentication in src/routes/index.js and are not role-checked.
 * There is no signed-in user, so:
 *   - login calls this.identify() as soon as the password is checked, so the
 *     refresh token it then stores is recorded in the audit log as that
 *     user's change, and the request log shows the user;
 *   - refresh and logout: RefreshTokenModel records the token's user as the
 *     one acting as soon as it matches the token, before it changes
 *     anything; this.identify() then adds the user to the request log.
 *
 * Password guessing is limited twice: LOGIN_RATE_LIMIT_* per IP address and
 * email (middleware, see src/app.js), and LOGIN_SLOWDOWN_* per account from
 * every address (this.loginSlowdown, see src/utils/loginSlowdown.js).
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
  /**
   * loginSlowdown: from src/utils/loginSlowdown.js; slows repeated failed
   * sign-ins to one account (LOGIN_SLOWDOWN_* in the env file).
   */
  constructor({ userModel, refreshTokenModel, tokens, refreshTokenSeconds, loginSlowdown } = {}) {
    super("auth", { userModel, refreshTokenModel, tokens, refreshTokenSeconds, loginSlowdown });
  }

  async login(req, res) {
    const { email, password } = this.body(req, ["email", "password"]);
    this.requireText({ email, password }, ["email", "password"], "Email and password are required");
    this.#waitIfSlowedDown(res, email, req.ip);

    const user = await this.userModel.verifyCredentials(email, password);
    this.loginSlowdown.succeeded(email, req.ip);
    this.identify(res, user); // before issue(), so the new token is audited as this user's
    const refresh = await this.refreshTokenModel.issue(user.id, this.refreshTokenSeconds);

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

  /**
   * 429 with Retry-After if this account has failed too often and must wait.
   * Otherwise the attempt counts as a failure until succeeded() is called.
   * The message is the same whether or not the account exists.
   */
  #waitIfSlowedDown(res, email, ip) {
    const seconds = this.loginSlowdown.startAttempt(email, ip);
    if (seconds > 0) {
      res.setHeader("Retry-After", String(seconds));
      throw new TooManyRequestsError(
        `Too many failed sign-ins. Please wait ${seconds} second${seconds === 1 ? "" : "s"} and try again.`,
      );
    }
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
