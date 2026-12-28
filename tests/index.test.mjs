import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import test from "node:test";
import { bindServer } from "../dist/index.js";
import { createLogger } from "../dist/utils/logger.js";
import { createShutdownController } from "../dist/utils/shutdown.js";

const LIFECYCLE_EVENTS = [
  "SIGINT",
  "SIGTERM",
  "unhandledRejection",
  "uncaughtException",
];

function createLogSink() {
  const lines = [];
  return {
    lines,
    write(chunk) {
      lines.push(chunk);
    },
  };
}

test("bindServer unregisters all four signal/fatal listeners after EADDRINUSE bind failure", async () => {
  const occupied = http.createServer();
  await new Promise((resolve) => occupied.listen(0, "127.0.0.1", resolve));
  const { port } = occupied.address();

  const sink = createLogSink();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout: sink,
    stderr: sink,
  });
  const server = http.createServer();
  const fakeProcess = new EventEmitter();
  const shutdownController = createShutdownController({
    server,
    logger,
    exitFn: () => {},
    processTarget: fakeProcess,
  });

  try {
    const bound = await bindServer({
      server,
      port,
      host: "127.0.0.1",
      shutdownController,
      logger,
    });
    assert.equal(bound, false);
    for (const eventName of LIFECYCLE_EVENTS) {
      assert.equal(
        fakeProcess.listenerCount(eventName),
        0,
        `expected 0 listeners for ${eventName}`,
      );
    }
    const errLog = JSON.parse(sink.lines[0]);
    assert.equal(errLog.msg, "server_bind_failed");
    assert.equal(errLog.code, "EADDRINUSE");
    assert.equal(errLog.port, port);
  } finally {
    await new Promise((resolve) => occupied.close(resolve));
  }
});

test("bindServer keeps all four signal/fatal listeners registered after successful bind", async () => {
  const sink = createLogSink();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout: sink,
    stderr: sink,
  });
  const server = http.createServer();
  const fakeProcess = new EventEmitter();
  const shutdownController = createShutdownController({
    server,
    logger,
    exitFn: () => {},
    processTarget: fakeProcess,
  });

  try {
    const bound = await bindServer({
      server,
      port: 0,
      host: "127.0.0.1",
      shutdownController,
      logger,
    });
    assert.equal(bound, true);
    assert.equal(server.listening, true);
    for (const eventName of LIFECYCLE_EVENTS) {
      assert.equal(
        fakeProcess.listenerCount(eventName),
        1,
        `expected 1 listener for ${eventName}`,
      );
    }
  } finally {
    await shutdownController.shutdown("test_cleanup", 0);
  }
});

test("bindServer unregisters all four listeners when server.listen throws synchronously", async () => {
  const sink = createLogSink();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout: sink,
    stderr: sink,
  });
  const fakeServer = Object.assign(new EventEmitter(), {
    listening: false,
    listen() {
      throw Object.assign(new Error("invalid bind address"), { code: "EINVAL" });
    },
    close(cb) {
      cb?.();
    },
    closeIdleConnections() {},
    closeAllConnections() {},
  });
  const fakeProcess = new EventEmitter();
  const shutdownController = createShutdownController({
    server: fakeServer,
    logger,
    exitFn: () => {},
    processTarget: fakeProcess,
  });

  const bound = await bindServer({
    server: fakeServer,
    port: 3000,
    host: "127.0.0.1",
    shutdownController,
    logger,
  });
  assert.equal(bound, false);
  for (const eventName of LIFECYCLE_EVENTS) {
    assert.equal(
      fakeProcess.listenerCount(eventName),
      0,
      `expected 0 listeners for ${eventName}`,
    );
  }
  assert.ok(sink.lines.some((line) => line.includes("server_bind_failed")));
});
