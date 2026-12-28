import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import test from "node:test";
import { createLogger } from "../dist/utils/logger.js";
import { createShutdownController } from "../dist/utils/shutdown.js";

function createLogSink() {
  const lines = [];
  return {
    lines,
    write(chunk) {
      lines.push(chunk);
    },
  };
}

test("shutdown drains cleanly, exits 0, and is idempotent across duplicate signals", async () => {
  const sink = createLogSink();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout: sink,
    stderr: sink,
  });
  const server = http.createServer((_req, res) => {
    res.end("ok");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  const exitCodes = [];
  const fakeProcess = new EventEmitter();
  const controller = createShutdownController({
    server,
    logger,
    drainTimeoutMs: 1000,
    exitFn: (code) => exitCodes.push(code),
    processTarget: fakeProcess,
  });

  const unregister = controller.registerSignalHandlers();
  const p1 = controller.shutdown("SIGINT", 0);
  const p2 = controller.shutdown("SIGTERM", 0);
  assert.equal(p1, p2);
  await Promise.all([p1, p2]);
  unregister();

  assert.equal(controller.isShuttingDown(), true);
  assert.deepEqual(exitCodes, [0]);
  assert.equal(server.listening, false);
});

test("shutdown forces closeAllConnections and exits 1 when drain times out", async () => {
  const sink = createLogSink();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout: sink,
    stderr: sink,
  });

  const server = http.createServer((_req, _res) => {
    // Intentionally hang response to test drain timeout.
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  const hangingReq = http.get({ hostname: "127.0.0.1", port, path: "/" });
  hangingReq.on("error", () => {
    // Expected when server forcibly closes active socket.
  });

  await new Promise((resolve) => setTimeout(resolve, 40));

  const exitCodes = [];
  const controller = createShutdownController({
    server,
    logger,
    drainTimeoutMs: 80,
    exitFn: (code) => exitCodes.push(code),
  });

  await controller.shutdown("SIGTERM", 0);
  assert.deepEqual(exitCodes, [1]);
  assert.ok(sink.lines.some((line) => line.includes("shutdown_drain_timeout_forcing_close")));
});

test("fatal handlers log sanitized errors and trigger exit code 1", async () => {
  const sink = createLogSink();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout: sink,
    stderr: sink,
  });
  const server = http.createServer();
  const exitCodes = [];
  const fakeProcess = new EventEmitter();
  const controller = createShutdownController({
    server,
    logger,
    drainTimeoutMs: 200,
    exitFn: (code) => exitCodes.push(code),
    processTarget: fakeProcess,
  });

  const unregister = controller.registerFatalHandlers();
  fakeProcess.emit(
    "unhandledRejection",
    new Error("boom https://example.com/?token=topsecret"),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  unregister();

  assert.deepEqual(exitCodes, [1]);
  const joined = sink.lines.join("");
  assert.equal(joined.includes("topsecret"), false);
  assert.ok(joined.includes("fatal_unhandled_rejection"));
});

test("shutdown escalates exit code to highest severity during active drain and preserves idempotency", async () => {
  const sink = createLogSink();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout: sink,
    stderr: sink,
  });

  let releaseResponse;
  const server = http.createServer((_req, res) => {
    releaseResponse = () => res.end("done");
  });
  const requestListenersBefore = server.listenerCount("request");
  const exitCodes = [];
  const fakeProcess = new EventEmitter();
  const controller = createShutdownController({
    server,
    logger,
    drainTimeoutMs: 1000,
    exitFn: (code) => exitCodes.push(code),
    processTarget: fakeProcess,
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  let responseStatus;
  let responseConnectionHeader;
  let responseBody = "";
  let resolveResponseEnd;
  const responseEnded = new Promise((resolve) => {
    resolveResponseEnd = resolve;
  });
  let resolveSocketClose;
  const socketClosed = new Promise((resolve) => {
    resolveSocketClose = resolve;
  });

  const req = http.get({ hostname: "127.0.0.1", port, path: "/" }, (res) => {
    responseStatus = res.statusCode;
    responseConnectionHeader = res.headers.connection;
    res.setEncoding("utf8");
    res.on("data", (chunk) => {
      responseBody += chunk;
    });
    res.on("end", () => resolveResponseEnd());
  });
  req.on("socket", (socket) => {
    if (socket.closed) {
      resolveSocketClose();
      return;
    }
    socket.once("close", () => resolveSocketClose());
  });
  req.on("error", () => {});
  await new Promise((resolve) => setTimeout(resolve, 40));

  const p1 = controller.shutdown("SIGINT", 0);
  const p2 = controller.shutdown("unhandledRejection", 1);
  const p3 = controller.shutdown("criticalFatal", 2);
  const p4 = controller.shutdown("SIGTERM", 0);
  assert.equal(p1, p2);
  assert.equal(p2, p3);
  assert.equal(p3, p4);

  releaseResponse();
  await Promise.all([p1, p2, p3, p4, responseEnded, socketClosed]);

  assert.equal(responseStatus, 200);
  assert.equal(responseConnectionHeader, "keep-alive");
  assert.equal(responseBody, "done");
  assert.equal(server.listenerCount("request"), requestListenersBefore);
  assert.deepEqual(exitCodes, [2]);
  assert.ok(sink.lines.some((line) => line.includes("shutdown_exit_code_escalated")));
  assert.equal(
    sink.lines.some((line) => line.includes("shutdown_drain_timeout_forcing_close")),
    false,
  );

  // Post-completion calls must not call exitFn again or emit escalation warning.
  const warningsBefore = sink.lines.filter((line) =>
    line.includes("shutdown_exit_code_escalated"),
  ).length;
  await controller.shutdown("lateFatal", 3);
  assert.deepEqual(exitCodes, [2]);
  const warningsAfter = sink.lines.filter((line) =>
    line.includes("shutdown_exit_code_escalated"),
  ).length;
  assert.equal(warningsAfter, warningsBefore);
});

test("shutdown preserves non-zero exit code when fatal event fires during SIGINT drain", async () => {
  const sink = createLogSink();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout: sink,
    stderr: sink,
  });

  let releaseResponse;
  const server = http.createServer((_req, res) => {
    releaseResponse = () => res.end("done");
  });
  const requestListenersBefore = server.listenerCount("request");
  const exitCodes = [];
  const fakeProcess = new EventEmitter();
  const controller = createShutdownController({
    server,
    logger,
    drainTimeoutMs: 1000,
    exitFn: (code) => exitCodes.push(code),
    processTarget: fakeProcess,
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  let responseStatus;
  let responseConnectionHeader;
  let responseBody = "";
  let resolveResponseEnd;
  const responseEnded = new Promise((resolve) => {
    resolveResponseEnd = resolve;
  });
  let resolveSocketClose;
  const socketClosed = new Promise((resolve) => {
    resolveSocketClose = resolve;
  });

  const req = http.get({ hostname: "127.0.0.1", port, path: "/" }, (res) => {
    responseStatus = res.statusCode;
    responseConnectionHeader = res.headers.connection;
    res.setEncoding("utf8");
    res.on("data", (chunk) => {
      responseBody += chunk;
    });
    res.on("end", () => resolveResponseEnd());
  });
  req.on("socket", (socket) => {
    if (socket.closed) {
      resolveSocketClose();
      return;
    }
    socket.once("close", () => resolveSocketClose());
  });
  req.on("error", () => {});
  await new Promise((resolve) => setTimeout(resolve, 40));

  const unregister = controller.registerFatalHandlers();
  const p = controller.shutdown("SIGINT", 0);
  fakeProcess.emit("unhandledRejection", new Error("fatal-during-drain"));
  releaseResponse();
  await Promise.all([p, responseEnded, socketClosed]);
  unregister();

  assert.equal(responseStatus, 200);
  assert.equal(responseConnectionHeader, "keep-alive");
  assert.equal(responseBody, "done");
  assert.equal(server.listenerCount("request"), requestListenersBefore);
  assert.deepEqual(exitCodes, [1]);
  assert.ok(sink.lines.some((line) => line.includes("fatal_unhandled_rejection")));
  assert.equal(
    sink.lines.some((line) => line.includes("shutdown_drain_timeout_forcing_close")),
    false,
  );
});

test("shutdown preserves higher non-zero exit code on drain timeout", async () => {
  const sink = createLogSink();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout: sink,
    stderr: sink,
  });

  const server = http.createServer((_req, _res) => {
    // Keep open to force drain timeout.
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  const req = http.get({ hostname: "127.0.0.1", port, path: "/" });
  req.on("error", () => {});
  await new Promise((resolve) => setTimeout(resolve, 40));

  const exitCodes = [];
  const controller = createShutdownController({
    server,
    logger,
    drainTimeoutMs: 80,
    exitFn: (code) => exitCodes.push(code),
  });

  await controller.shutdown("fatal", 2);
  assert.deepEqual(exitCodes, [2]);
});
