/**
 * FRAMEWORK TEST: roles (src/constants/roles.js), access lists
 * (src/constants/access.js) and the role checks in src/middleware/authorise.js.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { ROLES, ROLE_IDS, DEFAULT_ROLE_ID } from "../../src/constants/roles.js";
import { ACCESS } from "../../src/constants/access.js";
import { protect, requireRole } from "../../src/middleware/authorise.js";
import { BaseController } from "../../src/controllers/baseController.js";
import { UserController } from "../../src/controllers/userController.js";
import { AccountController } from "../../src/controllers/accountController.js";
import {
  ConfigurationError,
  ForbiddenError,
  InvalidArgumentError,
  MissingDependencyError,
  UnauthorizedError,
} from "../../src/errors.js";
import { mockRequest, mockResponse } from "../helpers/httpMocks.js";

/** A controller whose handlers record that they ran. */
class SampleController extends BaseController {
  constructor() {
    super("sample");
    this.ran = [];
  }

  async read(req, res) {
    this.ran.push("read");
    this.ok(res, {});
  }

  async write(req, res) {
    this.ran.push("write");
    this.created(res, {});
  }
}

function sampleController() {
  const controller = new SampleController();
  return { controller, ran: controller.ran };
}

const SAMPLE_ACCESS = {
  read: [ROLES.ADMIN, ROLES.USER],
  write: [ROLES.ADMIN],
};

const as = (roleId) => mockRequest({ user: { id: 1, name: "Someone", roleId } });

describe("roles", () => {
  test("every role id is a unique positive integer", () => {
    assert.ok(ROLE_IDS.every((id) => Number.isInteger(id) && id > 0));
    assert.equal(new Set(ROLE_IDS).size, ROLE_IDS.length);
  });

  test("the default role is one of the roles", () => {
    assert.ok(ROLE_IDS.includes(DEFAULT_ROLE_ID));
  });
});

describe("access lists", () => {
  test("ACCESS.users matches the user controller exactly", () => {
    const controller = new UserController({ userModel: {} });

    assert.doesNotThrow(() => protect(controller, ACCESS.users));
  });

  test("ACCESS.account matches the account controller exactly", () => {
    const controller = new AccountController({ userModel: {}, refreshTokenModel: {} });

    assert.doesNotThrow(() => protect(controller, ACCESS.account));
  });
});

describe("protect", () => {
  test("runs the function for a role on its list", async () => {
    const { controller, ran } = sampleController();
    const checked = protect(controller, SAMPLE_ACCESS);
    const res = mockResponse();

    await checked.write(as(ROLES.ADMIN), res);

    assert.deepEqual(ran, ["write"]);
    assert.equal(res.statusCode, 201);
  });

  test("throws ForbiddenError for a role not on the list, without running the function", async () => {
    const { controller, ran } = sampleController();
    const checked = protect(controller, SAMPLE_ACCESS);

    await assert.rejects(checked.write(as(ROLES.USER), mockResponse()), {
      name: ForbiddenError.name,
      message: "You do not have permission to do this.",
    });
    assert.deepEqual(ran, []);
  });

  test("checks each function against its own list", async () => {
    const { controller, ran } = sampleController();
    const checked = protect(controller, SAMPLE_ACCESS);

    await checked.read(as(ROLES.USER), mockResponse());
    await assert.rejects(checked.write(as(ROLES.USER), mockResponse()), ForbiddenError);

    assert.deepEqual(ran, ["read"]);
  });

  test("throws UnauthorizedError when there is no authenticated user", async () => {
    const { controller } = sampleController();
    const checked = protect(controller, SAMPLE_ACCESS);

    await assert.rejects(checked.read(mockRequest(), mockResponse()), UnauthorizedError);
  });

  test("denies a user without a role", async () => {
    const { controller } = sampleController();
    const checked = protect(controller, SAMPLE_ACCESS);

    await assert.rejects(checked.read(as(undefined), mockResponse()), ForbiddenError);
  });

  describe("refuses to start with a broken access list", () => {
    test("a function with no list", () => {
      const { controller } = sampleController();

      assert.throws(() => protect(controller, { read: [ROLES.ADMIN] }), {
        name: ConfigurationError.name,
        message: /"sample\.write" has no roles/,
      });
    });

    test("an empty list", () => {
      const { controller } = sampleController();

      assert.throws(
        () => protect(controller, { ...SAMPLE_ACCESS, write: [] }),
        /"sample\.write" has no roles/,
      );
    });

    test("an unknown role id", () => {
      const { controller } = sampleController();

      assert.throws(
        () => protect(controller, { ...SAMPLE_ACCESS, write: [ROLES.ADMIN, 99] }),
        /"sample\.write" lists unknown role id\(s\): 99/,
      );
    });

    test("a list for a function the controller does not have", () => {
      const { controller } = sampleController();

      assert.throws(
        () => protect(controller, { ...SAMPLE_ACCESS, remove: [ROLES.ADMIN] }),
        /"sample\.remove" is listed in src\/constants\/access\.js, but the controller has no function/,
      );
    });

    test("no access list at all", () => {
      const { controller } = sampleController();

      assert.throws(() => protect(controller, undefined), ConfigurationError);
    });

    test("no controller", () => {
      assert.throws(() => protect(undefined, SAMPLE_ACCESS), MissingDependencyError);
    });

    test("a controller that does not extend BaseController", () => {
      const plain = { async read() {}, async write() {} };

      assert.throws(() => protect(plain, SAMPLE_ACCESS), InvalidArgumentError);
    });
  });
});

describe("requireRole", () => {
  test("calls next() for a role on the list", () => {
    let nextCalled = false;

    requireRole([ROLES.ADMIN], "reports")(as(ROLES.ADMIN), mockResponse(), () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, true);
  });

  test("throws ForbiddenError for a role not on the list", () => {
    assert.throws(
      () => requireRole([ROLES.ADMIN], "reports")(as(ROLES.USER), mockResponse(), () => {}),
      ForbiddenError,
    );
  });

  test("refuses an empty or unknown list", () => {
    assert.throws(() => requireRole([], "reports"), ConfigurationError);
    assert.throws(() => requireRole([42], "reports"), ConfigurationError);
  });
});
