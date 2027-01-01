import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";
import {
  startM4SmokeSetup,
  FIXTURE_SHA256,
  FIXTURE_PROVIDER_CODE,
  FIXTURE_SERIES_NATIVE_KEY,
  SMOKE_CATALOG_ID,
} from "../scripts/m4-smoke-setup.mjs";
import { formatEpisodeId, buildSeriesId } from "../dist/utils/id-codec.js";

const FIXTURE_PATH = new URL("../tests/fixtures/m4/fixture.mp4", import.meta.url);
const FIXTURE_BUF = fs.readFileSync(FIXTURE_PATH);

function requestJson(url, headers = {}) {
  return new Promise((resolve) => {
    const req = http.get(url, { headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks);
        let body;
        try {
          body = JSON.parse(raw.toString("utf8"));
        } catch {
          body = raw.toString("utf8");
        }
        resolve({ status: res.statusCode, headers: res.headers, body });
      });
    });
    req.on("error", (error) => resolve({ status: 0, headers: {}, body: error }));
  });
}

function requestBytes(url, headers = {}) {
  return new Promise((resolve) => {
    const req = http.get(url, { headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
      });
    });
    req.on("error", (error) => resolve({ status: 0, headers: {}, body: error }));
  });
}

function assertNoPlayableUrl(body) {
  const serialized = typeof body === "string" ? body : JSON.stringify(body ?? "");
  assert.equal(serialized.includes("http://127.0.0.1"), false);
  assert.equal(serialized.includes("streams"), false);
}

let ctx;

before(async () => {
  ctx = await startM4SmokeSetup({ loggerLevel: "error" });
});

after(async () => {
  await ctx.shutdown();
});

test("m4 smoke: manifest returns expected addon identity and routes", async () => {
  const res = await requestJson(ctx.manifestUrl);
  assert.equal(res.status, 200);
  assert.equal(res.body.id, "org.nuvio.lustwave");
  assert.equal(res.body.version, "0.1.0");
  assert.equal(res.body.name, "Nuvio LustWave");
  assert.deepEqual(res.body.types, ["series"]);
  for (const resource of ["catalog", "meta", "stream"]) {
    assert.equal(res.body.resources.includes(resource), true);
  }
  assert.equal(res.body.catalogs.length, 1);
  assert.equal(res.body.catalogs[0].id, SMOKE_CATALOG_ID);
  assert.equal(res.body.catalogs[0].type, "series");
});

test("m4 smoke: catalog contains the fixture series canonical ID", async () => {
  const res = await requestJson(ctx.catalogUrl);
  assert.equal(res.status, 200);
  assert.equal(res.body.metas.length, 1);
  assert.equal(res.body.metas[0].id, buildSeriesId(FIXTURE_PROVIDER_CODE, FIXTURE_SERIES_NATIVE_KEY));
  assert.equal(res.body.metas[0].name, "Fixture Series");
});

test("m4 smoke: metadata for catalog series ID contains the authorized episode", async () => {
  const cat = await requestJson(ctx.catalogUrl);
  assert.equal(cat.status, 200);
  const seriesId = cat.body.metas[0].id;

  const res = await requestJson(`${ctx.baseUrl}/meta/series/${encodeURIComponent(seriesId)}.json`);
  assert.equal(res.status, 200);
  assert.equal(res.body.meta.id, seriesId);
  assert.equal(res.body.meta.name, "Fixture Series");
  assert.equal(res.body.meta.videos.length, 1);
  assert.equal(res.body.meta.videos[0].id, `${seriesId}:s1:e1`);
  assert.equal(res.body.meta.videos[0].season, 1);
  assert.equal(res.body.meta.videos[0].episode, 1);
  assert.equal(res.body.meta.videos[0].title, "Episode 1");
});

test("m4 smoke: metadata for episode ID remains authorized", async () => {
  const res = await requestJson(`${ctx.baseUrl}/meta/series/${encodeURIComponent(ctx.episodeId)}.json`);
  assert.equal(res.status, 200);
  assert.equal(res.body.meta.videos.length, 1);
  assert.equal(res.body.meta.videos[0].id, ctx.episodeId);
  assert.equal(res.body.meta.videos[0].season, 1);
  assert.equal(res.body.meta.videos[0].episode, 1);
});

test("m4 smoke: stream returns the actual local fixture URL on the allowlisted host", async () => {
  const res = await requestJson(ctx.streamUrl);
  assert.equal(res.status, 200);
  const stream = res.body.streams[0];
  assert.equal(stream.url, ctx.fixtureUrl);
  const parsed = new URL(stream.url);
  assert.equal(parsed.protocol, "http:");
  assert.equal(parsed.hostname, "127.0.0.1");
  assert.equal(parsed.port, new URL(ctx.fixtureUrl).port);
  assert.deepEqual(ctx.streamUrlPolicy.allowedHttpHosts, ["127.0.0.1"]);
  assert.equal(ctx.streamUrlPolicy.allowedHttpHosts.includes("*"), false);
  assert.equal(stream.canonicalId, undefined);
  assert.equal(stream.handle, undefined);
});

test("m4 smoke: fetching the stream URL returns fixture bytes with expected SHA-256", async () => {
  const res = await requestBytes(ctx.fixtureUrl);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, FIXTURE_BUF);
  const digest = crypto.createHash("sha256").update(res.body).digest("hex").toUpperCase();
  assert.equal(digest, FIXTURE_SHA256);
});

test("m4 smoke: valid byte-range request returns 206 with byte-correct content", async () => {
  const start = 100;
  const end = 199;
  const res = await requestBytes(ctx.fixtureUrl, { Range: `bytes=${start}-${end}` });
  assert.equal(res.status, 206);
  assert.equal(res.headers["content-range"], `bytes ${start}-${end}/${FIXTURE_BUF.length}`);
  assert.deepEqual(res.body, FIXTURE_BUF.subarray(start, end + 1));
});

test("m4 smoke: denied/unknown authorization never returns a playable URL", async () => {
  const missingSeriesId = buildSeriesId(FIXTURE_PROVIDER_CODE, "missing-series");
  const missingEpisodeId = formatEpisodeId(missingSeriesId, 1, 1);

  const unknownCatalog = await requestJson(
    `${ctx.baseUrl}/catalog/series/lw-catalog.json`,
  );
  assert.equal(unknownCatalog.status, 404);
  assertNoPlayableUrl(unknownCatalog.body);

  const unknownEpisode = await requestJson(
    `${ctx.baseUrl}/stream/series/${encodeURIComponent(missingEpisodeId)}.json`,
  );
  assert.equal(unknownEpisode.status, 404);
  assertNoPlayableUrl(unknownEpisode.body);

  const seriesAsStream = await requestJson(
    `${ctx.baseUrl}/stream/series/${encodeURIComponent(
      buildSeriesId(FIXTURE_PROVIDER_CODE, FIXTURE_SERIES_NATIVE_KEY),
    )}.json`,
  );
  assert.equal(seriesAsStream.status, 404);
  assertNoPlayableUrl(seriesAsStream.body);
});

test("m4 smoke: shutdown closes both servers and leaves no listeners", async () => {
  const isolated = await startM4SmokeSetup({ loggerLevel: "error" });
  const manifestUrl = isolated.manifestUrl;

  const before = await requestJson(manifestUrl);
  assert.equal(before.status, 200);

  await isolated.shutdown();

  assert.equal(isolated.fixture.server.listening, false);
  assert.equal(isolated.addon.server.listening, false);

  const after = await requestJson(manifestUrl);
  assert.equal(after.status, 0);
});
