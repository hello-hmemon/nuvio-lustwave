import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";
import { createFixtureServer } from "./fixture-server.mjs";

const FIXTURE_PATH = new URL("./fixtures/m4/fixture.mp4", import.meta.url).pathname.replace(/^\//, "");
const FIXTURE_BUF = fs.readFileSync(FIXTURE_PATH);
const FIXTURE_SIZE = FIXTURE_BUF.length;
const FIXTURE_SHA = "F858B741381ABA943AFD3BCEDE7848089D4528A2FE43583B34D1F3EBF673EA54";

function req(serverUrl, path, headers = {}) {
  return new Promise((resolve) => {
    const u = new URL(path, serverUrl);
    const r = http.request(u, { method: headers.method ?? "GET", headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
      });
    });
    r.on("error", (e) => resolve({ status: 0, error: e, body: Buffer.alloc(0) }));
    r.end();
  });
}

test("fixture server: full GET byte integrity", async () => {
  const fx = await createFixtureServer(FIXTURE_PATH);
  const res = await req(fx.url, "/fixture.mp4");
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-type"], "video/mp4");
  assert.equal(res.headers["content-length"], String(FIXTURE_SIZE));
  assert.equal(res.headers["accept-ranges"], "bytes");
  assert.deepEqual(res.body, FIXTURE_BUF);
  const hash = crypto.createHash("sha256").update(res.body).digest("hex").toUpperCase();
  assert.equal(hash, FIXTURE_SHA);
  await fx.close();
});

test("fixture server: HEAD correct headers no body", async () => {
  const fx = await createFixtureServer(FIXTURE_PATH);
  const res = await req(fx.url, "/fixture.mp4", { method: "HEAD" });
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-type"], "video/mp4");
  assert.equal(res.headers["content-length"], String(FIXTURE_SIZE));
  assert.equal(res.headers["accept-ranges"], "bytes");
  assert.equal(res.body.length, 0);
  await fx.close();
});

test("fixture server: bytes=start-end 206", async () => {
  const fx = await createFixtureServer(FIXTURE_PATH);
  const start = 10;
  const end = 49;
  const res = await req(fx.url, "/fixture.mp4", { Range: `bytes=${start}-${end}` });
  assert.equal(res.status, 206);
  assert.equal(res.headers["content-range"], `bytes ${start}-${end}/${FIXTURE_SIZE}`);
  assert.equal(res.headers["content-length"], String(end - start + 1));
  assert.deepEqual(res.body, FIXTURE_BUF.subarray(start, end + 1));
  await fx.close();
});

test("fixture server: bytes=start- 206", async () => {
  const fx = await createFixtureServer(FIXTURE_PATH);
  const start = FIXTURE_SIZE - 20;
  const res = await req(fx.url, "/fixture.mp4", { Range: `bytes=${start}-` });
  assert.equal(res.status, 206);
  assert.equal(res.headers["content-range"], `bytes ${start}-${FIXTURE_SIZE - 1}/${FIXTURE_SIZE}`);
  assert.equal(res.headers["content-length"], String(FIXTURE_SIZE - start));
  assert.deepEqual(res.body, FIXTURE_BUF.subarray(start));
  await fx.close();
});

test("fixture server: bytes=-suffix 206", async () => {
  const fx = await createFixtureServer(FIXTURE_PATH);
  const suffix = 30;
  const start = FIXTURE_SIZE - suffix;
  const res = await req(fx.url, "/fixture.mp4", { Range: `bytes=-${suffix}` });
  assert.equal(res.status, 206);
  assert.equal(res.headers["content-range"], `bytes ${start}-${FIXTURE_SIZE - 1}/${FIXTURE_SIZE}`);
  assert.equal(res.headers["content-length"], String(suffix));
  assert.deepEqual(res.body, FIXTURE_BUF.subarray(start));
  await fx.close();
});

test("fixture server: unsatisfiable range 416", async () => {
  const fx = await createFixtureServer(FIXTURE_PATH);
  const res = await req(fx.url, "/fixture.mp4", { Range: "bytes=999999-1000000" });
  assert.equal(res.status, 416);
  assert.equal(res.headers["content-range"], `bytes */${FIXTURE_SIZE}`);
  assert.equal(res.body.length, 0);
  await fx.close();
});

test("fixture server: invalid range ignored -> 200 full", async () => {
  const fx = await createFixtureServer(FIXTURE_PATH);
  const res = await req(fx.url, "/fixture.mp4", { Range: "bytes=abc" });
  assert.equal(res.status, 200);
  assert.equal(res.body.length, FIXTURE_SIZE);
  await fx.close();
});

test("fixture server: shutdown closes cleanly", async () => {
  const fx = await createFixtureServer(FIXTURE_PATH);
  await fx.close();
  const res = await req(fx.url, "/fixture.mp4");
  assert.equal(res.status, 0);
});

test("fixture server: exponent notation treated as malformed -> 200 full", async () => {
  const fx = await createFixtureServer(FIXTURE_PATH);
  const res = await req(fx.url, "/fixture.mp4", { Range: "bytes=1e3-2e3" });
  assert.equal(res.status, 200);
  assert.equal(res.body.length, FIXTURE_SIZE);
  await fx.close();
});

test("fixture server: extra hyphen fields treated as malformed -> 200 full", async () => {
  const fx = await createFixtureServer(FIXTURE_PATH);
  const res = await req(fx.url, "/fixture.mp4", { Range: "bytes=1-2-3" });
  assert.equal(res.status, 200);
  assert.equal(res.body.length, FIXTURE_SIZE);
  await fx.close();
});

test("fixture server: oversized end clamps to size-1", async () => {
  const fx = await createFixtureServer(FIXTURE_PATH);
  const res = await req(fx.url, "/fixture.mp4", { Range: `bytes=5-${FIXTURE_SIZE + 100}` });
  assert.equal(res.status, 206);
  assert.equal(res.headers["content-range"], `bytes 5-${FIXTURE_SIZE - 1}/${FIXTURE_SIZE}`);
  assert.equal(res.body.length, FIXTURE_SIZE - 5);
  await fx.close();
});

test("fixture server: valid multiple ranges ignored -> full 200", async () => {
  const fx = await createFixtureServer(FIXTURE_PATH);
  const res = await req(fx.url, "/fixture.mp4", { Range: "bytes=0-9,20-29" });
  assert.equal(res.status, 200);
  assert.equal(res.body.length, FIXTURE_SIZE);
  await fx.close();
});

test("fixture server: HEAD with Range returns 200 no body", async () => {
  const fx = await createFixtureServer(FIXTURE_PATH);
  const res = await req(fx.url, "/fixture.mp4", { method: "HEAD", Range: "bytes=0-9" });
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-length"], String(FIXTURE_SIZE));
  assert.equal(res.body.length, 0);
  await fx.close();
});

test("fixture server: empty file behavior", async () => {
  const os = await import("node:os");
  const pathMod = await import("node:path");
  const path = pathMod.join(os.tmpdir(), "empty-fixture.mp4");
  fs.writeFileSync(path, Buffer.alloc(0));
  const fx = await createFixtureServer(path);
  const full = await req(fx.url, "/empty.mp4");
  assert.equal(full.status, 200);
  assert.equal(full.headers["content-length"], "0");
  assert.equal(full.body.length, 0);
  const range = await req(fx.url, "/empty.mp4", { Range: "bytes=0-0" });
  assert.equal(range.status, 416);
  assert.equal(range.headers["content-range"], "bytes */0");
  const suffix = await req(fx.url, "/empty.mp4", { Range: "bytes=-5" });
  assert.equal(suffix.status, 416);
  await fx.close();
  fs.unlinkSync(path);
});

test("fixture server: repeated close is safe", async () => {
  const fx = await createFixtureServer(FIXTURE_PATH);
  await fx.close();
  await fx.close();
  assert.ok(true);
});

test("fixture server: startup failure rejects cleanly", async () => {
  let threw = false;
  try {
    await createFixtureServer("/nonexistent/path/fixture.mp4");
  } catch (e) {
    threw = true;
  }
  assert.equal(threw, true);
});

test("fixture server: disconnect during active response is handled", async () => {
  const fx = await createFixtureServer(FIXTURE_PATH);
  const addr = fx.server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  await new Promise((resolve) => {
    const socket = http.get(`http://127.0.0.1:${port}/fixture.mp4`, (res) => {
      res.on("data", () => {
        socket.destroy();
      });
      res.on("close", () => resolve());
    });
    socket.on("error", () => resolve());
  });
  await fx.close();
  assert.ok(true);
});

