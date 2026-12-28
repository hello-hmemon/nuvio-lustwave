import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { buildManifest } from "../dist/manifest.js";
import { createAddonServer } from "../dist/server.js";
import { createLogger } from "../dist/utils/logger.js";
import { createFailClosedSafetyGate } from "../dist/utils/safety-boundary.js";

function createLogBuffer() {
  const entries = [];
  const sink = {
    write(chunk) {
      entries.push(chunk);
    },
  };
  return { entries, sink };
}

function assertWildcardCors(headers) {
  assert.equal(headers["access-control-allow-origin"], "*");
  assert.equal(headers["access-control-allow-methods"], "GET, HEAD, OPTIONS");
  assert.equal(headers["access-control-allow-headers"], "Content-Type");
  assert.equal(headers["access-control-allow-credentials"], undefined);
}

function assertSecurityHeaders(headers) {
  assert.equal(headers["cache-control"], "no-store");
  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["referrer-policy"], "no-referrer");
  assert.ok(typeof headers["x-request-id"] === "string");
  assert.ok(headers["x-request-id"].length > 0);
}

function requestRaw(port, path, method = "GET", extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method,
        headers: extraHeaders,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function withServer(fn) {
  const logs = createLogBuffer();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout: logs.sink,
    stderr: logs.sink,
  });
  const instance = createAddonServer({
    manifest: buildManifest(),
    safetyGate: createFailClosedSafetyGate(),
    logger,
    startedAtMs: Date.now() - 3000,
  });

  await new Promise((resolve) => instance.server.listen(0, "127.0.0.1", resolve));
  const address = instance.server.address();
  const port = address.port;

  try {
    await fn({ port, logs });
  } finally {
    await instance.close();
  }
}

test("server serves approved manifest, health, catalog, meta, stream contracts", async () => {
  await withServer(async ({ port, logs }) => {
    const manifestRes = await requestRaw(port, "/manifest.json");
    assert.equal(manifestRes.status, 200);
    assertWildcardCors(manifestRes.headers);
    assertSecurityHeaders(manifestRes.headers);
    const manifest = JSON.parse(manifestRes.body);
    assert.equal(manifest.id, "org.nuvio.lustwave");
    assert.equal(manifest.version, "0.1.0");
    assert.deepEqual(manifest.types, ["series"]);
    assert.deepEqual(manifest.idPrefixes, ["lw:"]);
    assert.equal(manifest.behaviorHints.adult, true);
    assert.equal(manifest.catalogs[0].id, "lw-catalog");

    const healthRes = await requestRaw(port, "/health");
    assert.equal(healthRes.status, 200);
    assertWildcardCors(healthRes.headers);
    assertSecurityHeaders(healthRes.headers);
    const health = JSON.parse(healthRes.body);
    assert.deepEqual(Object.keys(health).sort(), [
      "status",
      "uptimeSeconds",
      "version",
    ]);
    assert.equal(health.status, "ok");
    assert.equal(health.version, "0.1.0");
    assert.ok(health.uptimeSeconds >= 2);

    const catRes = await requestRaw(port, "/catalog/series/lw-catalog.json");
    assert.equal(catRes.status, 200);
    assertWildcardCors(catRes.headers);
    assert.deepEqual(JSON.parse(catRes.body), { metas: [] });

    const catExtrasRes = await requestRaw(
      port,
      "/catalog/series/lw-catalog/search=secretterm&genre=Action&skip=100.json?skip=bad",
    );
    assert.equal(catExtrasRes.status, 200);
    assertWildcardCors(catExtrasRes.headers);
    assert.deepEqual(JSON.parse(catExtrasRes.body), { metas: [] });

    const metaRes = await requestRaw(port, "/meta/series/lw:v1:test:1.json");
    assert.equal(metaRes.status, 404);
    assertWildcardCors(metaRes.headers);
    assertSecurityHeaders(metaRes.headers);
    assert.equal(JSON.parse(metaRes.body).error.code, "NOT_FOUND");

    const metaEncodedRes = await requestRaw(
      port,
      "/meta/series/lw%3Av1%3Atest%3A1.json",
    );
    assert.equal(metaEncodedRes.status, 404);
    assertWildcardCors(metaEncodedRes.headers);

    const streamRes = await requestRaw(
      port,
      "/stream/series/lw:v1:test:1:s1:e1.json",
    );
    assert.equal(streamRes.status, 200);
    assertWildcardCors(streamRes.headers);
    assert.deepEqual(JSON.parse(streamRes.body), { streams: [] });

    // Search terms / query strings must never leak into logs
    const joinedLogs = logs.entries.join("");
    assert.equal(joinedLogs.includes("secretterm"), false);
    assert.equal(joinedLogs.includes("skip=bad"), false);
  });
});

test("server enforces CORS on OPTIONS 204 and ALL error responses, HEAD, 405, and /proxy 404", async () => {
  await withServer(async ({ port }) => {
    const preflightRes = await requestRaw(
      port,
      "/catalog/series/lw-catalog/skip=100.json",
      "OPTIONS",
    );
    assert.equal(preflightRes.status, 204);
    assert.equal(preflightRes.body, "");
    assert.equal(preflightRes.headers.allow, "GET, HEAD, OPTIONS");
    assertWildcardCors(preflightRes.headers);
    assertSecurityHeaders(preflightRes.headers);

    const headRes = await requestRaw(port, "/manifest.json", "HEAD");
    assert.equal(headRes.status, 200);
    assert.equal(headRes.body, "");
    assert.ok(Number(headRes.headers["content-length"]) > 0);
    assertWildcardCors(headRes.headers);

    // 400 BAD_REQUEST with CORS
    const badIdRes = await requestRaw(port, "/meta/series/tt12345.json");
    assert.equal(badIdRes.status, 400);
    assertWildcardCors(badIdRes.headers);
    assertSecurityHeaders(badIdRes.headers);
    assert.equal(JSON.parse(badIdRes.body).error.code, "BAD_REQUEST");

    // 400 traversal with CORS
    const traversalRes = await requestRaw(port, "/meta/series/..%2fetc.json");
    assert.equal(traversalRes.status, 400);
    assertWildcardCors(traversalRes.headers);

    // 404 /proxy unregistered (GET + OPTIONS) with CORS
    const proxyRes = await requestRaw(port, "/proxy?url=http://127.0.0.1:3000");
    assert.equal(proxyRes.status, 404);
    assertWildcardCors(proxyRes.headers);

    const proxyOptionsRes = await requestRaw(port, "/proxy", "OPTIONS");
    assert.equal(proxyOptionsRes.status, 404);
    assertWildcardCors(proxyOptionsRes.headers);

    // 405 METHOD_NOT_ALLOWED with Allow + CORS
    const postRes = await requestRaw(port, "/manifest.json", "POST");
    assert.equal(postRes.status, 405);
    assert.equal(postRes.headers.allow, "GET, HEAD, OPTIONS");
    assertWildcardCors(postRes.headers);
    assertSecurityHeaders(postRes.headers);

    // 414 URI_TOO_LONG with CORS
    const tooLongRes = await requestRaw(port, `/${"a".repeat(2050)}`);
    assert.equal(tooLongRes.status, 414);
    assertWildcardCors(tooLongRes.headers);
    assert.equal(JSON.parse(tooLongRes.body).error.code, "URI_TOO_LONG");

    // Invalid X-Request-Id is replaced (no header reflection)
    const badReqIdRes = await requestRaw(port, "/health", "GET", {
      "X-Request-Id": "bad id with spaces!",
    });
    assert.equal(badReqIdRes.status, 200);
    assert.notEqual(badReqIdRes.headers["x-request-id"], "bad id with spaces!");
    assert.match(badReqIdRes.headers["x-request-id"], /^[0-9a-f-]{36}$/);
  });
});
