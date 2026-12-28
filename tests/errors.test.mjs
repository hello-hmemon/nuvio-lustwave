import assert from "node:assert/strict";
import test from "node:test";
import {
  AppError,
  ConfigError,
  InternalError,
  MethodNotAllowedError,
  NotFoundError,
  TimeoutError,
  ValidationError,
  toSafeHttpError,
} from "../dist/utils/errors.js";

test("AppError subclasses carry expected status, code, and expose flags", () => {
  assert.equal(new ValidationError("bad").httpStatus, 400);
  assert.equal(new ValidationError("long", 414, "URI_TOO_LONG").httpStatus, 414);
  assert.equal(new NotFoundError().httpStatus, 404);
  assert.equal(new TimeoutError().httpStatus, 504);

  const methodErr = new MethodNotAllowedError(["GET", "HEAD", "OPTIONS"]);
  assert.equal(methodErr.httpStatus, 405);
  assert.deepEqual(methodErr.allowedMethods, ["GET", "HEAD", "OPTIONS"]);

  const internalErr = new InternalError("secret path C:\\private", new Error("root"));
  assert.equal(internalErr.expose, false);
  assert.equal(internalErr.httpStatus, 500);

  const cfgErr = new ConfigError([{ key: "PORT", message: "invalid" }]);
  assert.equal(cfgErr.expose, false);
  assert.ok(cfgErr instanceof AppError);
});

test("toSafeHttpError strips stack traces, causes, and internal details", () => {
  const exposed = toSafeHttpError(
    new MethodNotAllowedError(["GET", "HEAD", "OPTIONS"]),
    "req-1",
  );
  assert.equal(exposed.httpStatus, 405);
  assert.deepEqual(exposed.allowedMethods, ["GET", "HEAD", "OPTIONS"]);
  assert.deepEqual(exposed.envelope, {
    error: {
      code: "METHOD_NOT_ALLOWED",
      message: "Method not allowed.",
      requestId: "req-1",
    },
  });

  const nonExposed = toSafeHttpError(
    new InternalError("db secret /etc/passwd", new Error("cause details")),
    "req-2",
  );
  assert.equal(nonExposed.httpStatus, 500);
  assert.deepEqual(nonExposed.envelope, {
    error: {
      code: "INTERNAL_ERROR",
      message: "Internal server error.",
      requestId: "req-2",
    },
  });

  const unknown = toSafeHttpError(new Error("C:\\secret\\file.ts:42"), "req-3");
  assert.equal(unknown.httpStatus, 500);
  assert.equal(unknown.envelope.error.message, "Internal server error.");
  assert.equal(JSON.stringify(unknown.envelope).includes("secret"), false);
});
