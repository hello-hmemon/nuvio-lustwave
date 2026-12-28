import assert from "node:assert/strict";
import test from "node:test";
import { createLogger } from "../dist/utils/logger.js";

function createMemorySink() {
  const lines = [];
  return {
    lines,
    write(chunk) {
      lines.push(chunk);
    },
  };
}

test("logger emits valid NDJSON and respects level filtering including silent", () => {
  const stdout = createMemorySink();
  const stderr = createMemorySink();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout,
    stderr,
  });

  logger.debug("hidden");
  logger.info("started", { port: 3000 });
  logger.warn("caution");
  logger.error("boom");

  assert.equal(stdout.lines.length, 1);
  assert.equal(stderr.lines.length, 2);

  const infoObj = JSON.parse(stdout.lines[0]);
  assert.equal(infoObj.level, "info");
  assert.equal(infoObj.service, "nuvio-lustwave");
  assert.equal(infoObj.version, "0.1.0");
  assert.equal(infoObj.msg, "started");
  assert.equal(infoObj.port, 3000);

  const silentOut = createMemorySink();
  const silentErr = createMemorySink();
  const silentLogger = createLogger({
    level: "silent",
    version: "0.1.0",
    stdout: silentOut,
    stderr: silentErr,
  });
  silentLogger.error("never written");
  assert.equal(silentOut.lines.length, 0);
  assert.equal(silentErr.lines.length, 0);
});

test("logger recursively redacts sensitive keys regardless of case or separators", () => {
  const stdout = createMemorySink();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout,
  });

  logger.info("req", {
    Authorization: "Bearer abc.def",
    "Set-Cookie": "hstream_session=xyz",
    "X-XSRF-TOKEN": "csrf123",
    PROXY_SIGNING_SECRET: "secret123",
    nested: {
      api_key: "key123",
      password: "pw",
      safeField: "ok",
    },
  });

  const parsed = JSON.parse(stdout.lines[0]);
  assert.equal(parsed.Authorization, "[REDACTED]");
  assert.equal(parsed["Set-Cookie"], "[REDACTED]");
  assert.equal(parsed["X-XSRF-TOKEN"], "[REDACTED]");
  assert.equal(parsed.PROXY_SIGNING_SECRET, "[REDACTED]");
  assert.equal(parsed.nested.api_key, "[REDACTED]");
  assert.equal(parsed.nested.password, "[REDACTED]");
  assert.equal(parsed.nested.safeField, "ok");
});

test("logger scrubs URL userinfo, query, fragments, tokens, and CRLF", () => {
  const stderr = createMemorySink();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stderr,
  });

  logger.error(
    "fail https://alice:pw@example.com/path?token=s3cr3t#frag\r\nINJECTED Bearer tok123 Basic b64tok",
    {
      error: new Error("bad https://example.com/a?key=val"),
    },
  );

  const raw = stderr.lines[0];
  assert.ok(!raw.includes("alice"));
  assert.ok(!raw.includes("pw@"));
  assert.ok(!raw.includes("s3cr3t"));
  assert.ok(!raw.includes("frag"));
  assert.ok(!raw.includes("tok123"));
  assert.ok(!raw.includes("b64tok"));
  assert.ok(!raw.includes("key=val"));
  assert.ok(!raw.includes("\r"));
  assert.equal(raw.trim().split("\n").length, 1);

  const parsed = JSON.parse(raw);
  assert.equal(parsed.error.stack, undefined);
});

test("logger handles circular refs, deep nesting, oversized strings, and child isolation", () => {
  const stdout = createMemorySink();
  const parent = createLogger({
    level: "info",
    version: "0.1.0",
    stdout,
  });
  const child = parent.child({ reqId: "req-123" });

  const cyclic = { name: "root" };
  cyclic.self = cyclic;

  const deep = { a: { b: { c: { d: { e: { f: { g: "too-deep" } } } } } } };

  child.info("payload", {
    cyclic,
    deep,
    huge: "x".repeat(3000),
  });
  parent.info("parent-msg");

  const childObj = JSON.parse(stdout.lines[0]);
  const parentObj = JSON.parse(stdout.lines[1]);

  assert.equal(childObj.reqId, "req-123");
  assert.equal(childObj.cyclic.self, "[Circular]");
  assert.equal(childObj.deep.a.b.c.d.e, "[Truncated]");
  assert.ok(childObj.huge.length <= 2051);
  assert.ok(childObj.huge.endsWith("..."));
  assert.equal(parentObj.reqId, undefined);
});

test("logger redacts semicolon and comma-separated sensitive header values without swallowing next lines", () => {
  const stderr = createMemorySink();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stderr,
  });

  logger.error(
    'Cookie: a=1; cf_clearance=hidden1; sid=hidden2\r\nsafe=ok\nSet-Cookie: s=val1; Expires=Wed, 21 Oct 2015 07:28:00 GMT; HttpOnly, alt=val2\nAuthorization: Digest username="alice", nonce="n1", response="resp1"\nnext=visible',
  );

  const raw = stderr.lines[0];
  assert.equal(raw.trim().split("\n").length, 1);
  assert.ok(!raw.includes("\r"));

  const parsed = JSON.parse(raw);
  for (const leaked of [
    "a=1",
    "cf_clearance",
    "hidden1",
    "hidden2",
    "val1",
    "Expires",
    "val2",
    "alice",
    "nonce",
    "resp1",
  ]) {
    assert.ok(!parsed.msg.includes(leaked), `leaked ${leaked}`);
  }
  assert.ok(parsed.msg.includes("Cookie: [REDACTED]"));
  assert.ok(parsed.msg.includes("Set-Cookie: [REDACTED]"));
  assert.ok(parsed.msg.includes("Authorization: [REDACTED]"));
  assert.ok(parsed.msg.includes("safe=ok"));
  assert.ok(parsed.msg.includes("next=visible"));
});

test("logger redacts Bearer/Basic tokens containing commas or semicolons and preserves empty-header boundaries", () => {
  const stdout = createMemorySink();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout,
  });

  logger.info("Bearer tok1,tok2;part3 Basic raw1,raw2;part4");
  logger.info("Cookie: \r\nafter=kept");
  logger.info("Cookie: a=1\x00; opaque=secret\nline2=ok");

  const first = JSON.parse(stdout.lines[0]);
  assert.equal(first.msg, "Bearer [REDACTED] Basic [REDACTED]");

  const second = JSON.parse(stdout.lines[1]);
  assert.ok(second.msg.includes("after=kept"));

  const third = JSON.parse(stdout.lines[2]);
  assert.ok(third.msg.includes("Cookie: [REDACTED]"));
  assert.ok(!third.msg.includes("opaque"));
  assert.ok(!third.msg.includes("secret"));
  assert.ok(third.msg.includes("line2=ok"));
});
