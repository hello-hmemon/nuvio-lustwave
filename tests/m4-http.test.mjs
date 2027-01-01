import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { openDatabase } from "../dist/db/database.js";
import { createLogger } from "../dist/utils/logger.js";
import { createIdMappingRepository } from "../dist/db/id-mapping-repository.js";
import { buildSeriesId, formatEpisodeId } from "../dist/utils/id-codec.js";
import { createM4FixtureComposition } from "../dist/providers/m4-composition.js";
import { createM4RouteService } from "../dist/providers/m4-route-service.js";
import { createM4HttpRouteService } from "../dist/providers/m4-http-route-service.js";
import { createAddonServer } from "../dist/server.js";

function setup() {
  const db = openDatabase({ dataDir: "./.tmp-m4c" });
  const logger = createLogger({ level: "error", version: "0.1.0" });
  const repo = createIdMappingRepository(db, logger);
  const comp = createM4FixtureComposition(db, logger);
  const route = createM4RouteService();
  const httpRoute = createM4HttpRouteService(comp, route);
  const saved = repo.saveOrGetSeriesMapping({ providerCode: "fixture", nativeKey: "series-1" });
  const episodeId = formatEpisodeId(saved.mapping.id, 1, 1);
  return { db, comp, httpRoute, episodeId };
}

function request(server, path) {
  return new Promise((resolve) => {
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const req = http.get(`http://127.0.0.1:${port}${path}`, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        let body;
        try {
          body = JSON.parse(data);
        } catch {
          body = data;
        }
        resolve({ status: res.statusCode, body });
      });
    });
    req.on("error", (e) => resolve({ status: 0, error: e }));
  });
}

test("m4 http: no route service preserves fail-closed metadata", async () => {
  const db = openDatabase({ dataDir: "./.tmp-m4c" });
  const logger = createLogger({ level: "error", version: "0.1.0" });
  const instance = createAddonServer({
    manifest: {
      id: "fixture",
      version: "0.1.0",
      name: "Fixture",
      types: ["series"],
      resources: ["catalog", "meta", "stream"],
    },
    safetyGate: {
      evaluate: () => ({ decision: "UNKNOWN", reasons: [] }),
      evaluateForOperation: () => ({ decision: "UNKNOWN", reasons: [] }),
      forOperation: () => ({ evaluate: () => ({ decision: "UNKNOWN", reasons: [] }) }),
    },
    logger,
  });
  instance.server.listen(0);
  await new Promise((r) => instance.server.once("listening", r));
  const res = await request(instance.server, "/meta/series/lw:v1:fixture:s_x.json");
  assert.equal(res.status, 404);
  await instance.close();
  db.close();
});

test("m4 http: injected service serves catalog and metadata with videos", async () => {
  const { comp, httpRoute, episodeId } = setup();
  const instance = createAddonServer({
    manifest: {
      id: "fixture",
      version: "0.1.0",
      name: "Fixture",
      types: ["series"],
      resources: ["catalog", "meta", "stream"],
    },
    safetyGate: {
      evaluate: () => ({ decision: "UNKNOWN", reasons: [] }),
      evaluateForOperation: () => ({ decision: "UNKNOWN", reasons: [] }),
      forOperation: () => ({ evaluate: () => ({ decision: "UNKNOWN", reasons: [] }) }),
    },
    logger: createLogger({ level: "error", version: "0.1.0" }),
    routeService: httpRoute,
  });
  instance.server.listen(0);
  await new Promise((r) => instance.server.once("listening", r));

  const catRes = await request(instance.server, "/catalog/series/fixture-catalog.json");
  assert.equal(catRes.status, 200);
  assert.equal(catRes.body.metas.length, 1);
  assert.equal(catRes.body.metas[0].name, "Fixture Series");

  const metaRes = await request(instance.server, `/meta/series/${encodeURIComponent(episodeId)}.json`);
  assert.equal(metaRes.status, 200);
  assert.equal(metaRes.body.meta.name, "Fixture Series");
  assert.equal(metaRes.body.meta.videos.length, 1);
  assert.equal(metaRes.body.meta.videos[0].title, "Episode 1");

  await instance.close();
});

test("m4 http: series metadata includes authorized episodes", async () => {
  const { comp, httpRoute } = setup();
  const seriesId = buildSeriesId("fixture", "series-1");
  const instance = createAddonServer({
    manifest: {
      id: "fixture",
      version: "0.1.0",
      name: "Fixture",
      types: ["series"],
      resources: ["catalog", "meta", "stream"],
    },
    safetyGate: {
      evaluate: () => ({ decision: "UNKNOWN", reasons: [] }),
      evaluateForOperation: () => ({ decision: "UNKNOWN", reasons: [] }),
      forOperation: () => ({ evaluate: () => ({ decision: "UNKNOWN", reasons: [] }) }),
    },
    logger: createLogger({ level: "error", version: "0.1.0" }),
    routeService: httpRoute,
  });
  instance.server.listen(0);
  await new Promise((r) => instance.server.once("listening", r));

  const res = await request(instance.server, `/meta/series/${encodeURIComponent(seriesId)}.json`);
  assert.equal(res.status, 200);
  assert.equal(res.body.meta.id, seriesId);
  assert.equal(res.body.meta.name, "Fixture Series");
  assert.equal(res.body.meta.videos.length, 1);
  assert.equal(res.body.meta.videos[0].id, `${seriesId}:s1:e1`);
  assert.equal(res.body.meta.videos[0].title, "Episode 1");
  assert.equal(res.body.meta.videos[0].season, 1);
  assert.equal(res.body.meta.videos[0].episode, 1);

  await instance.close();
});

test("m4 http: unknown/unmapped series metadata fails closed", async () => {
  const { httpRoute } = setup();
  const unknown = buildSeriesId("fixture", "missing-series");
  const instance = createAddonServer({
    manifest: {
      id: "fixture",
      version: "0.1.0",
      name: "Fixture",
      types: ["series"],
      resources: ["meta"],
    },
    safetyGate: {
      evaluate: () => ({ decision: "UNKNOWN", reasons: [] }),
      evaluateForOperation: () => ({ decision: "UNKNOWN", reasons: [] }),
      forOperation: () => ({ evaluate: () => ({ decision: "UNKNOWN", reasons: [] }) }),
    },
    logger: createLogger({ level: "error", version: "0.1.0" }),
    routeService: httpRoute,
  });
  instance.server.listen(0);
  await new Promise((r) => instance.server.once("listening", r));

  const res = await request(instance.server, `/meta/series/${encodeURIComponent(unknown)}.json`);
  assert.equal(res.status, 404);
  assert.equal(JSON.stringify(res.body).includes("http://"), false);

  await instance.close();
});

test("m4 http: stream resolves canonical episode id and returns public DTO", async () => {
  const { comp, httpRoute, episodeId } = setup();
  const instance = createAddonServer({
    manifest: {
      id: "fixture",
      version: "0.1.0",
      name: "Fixture",
      types: ["series"],
      resources: ["catalog", "meta", "stream"],
    },
    safetyGate: {
      evaluate: () => ({ decision: "UNKNOWN", reasons: [] }),
      evaluateForOperation: () => ({ decision: "UNKNOWN", reasons: [] }),
      forOperation: () => ({ evaluate: () => ({ decision: "UNKNOWN", reasons: [] }) }),
    },
    logger: createLogger({ level: "error", version: "0.1.0" }),
    routeService: httpRoute,
  });
  instance.server.listen(0);
  await new Promise((r) => instance.server.once("listening", r));

  const streamRes = await request(instance.server, `/stream/series/${encodeURIComponent(episodeId)}.json`);
  assert.equal(streamRes.status, 200);
  assert.equal(streamRes.body.streams.length, 1);
  assert.equal(streamRes.body.streams[0].url, "https://example.invalid/fixture.mp4");
  assert.equal(streamRes.body.streams[0].canonicalId, undefined);
  assert.equal(streamRes.body.streams[0].handle, undefined);

  const bad = await request(instance.server, "/stream/series/not-an-id.json");
  assert.equal(bad.status, 404);

  await instance.close();
});

test("m4 http: async route-service rejection is contained", async () => {
  const db = openDatabase({ dataDir: "./.tmp-m4c" });
  const logger = createLogger({ level: "error", version: "0.1.0" });
  const SECRET = "SECRET_INTERNAL_BOOM_12345";
  const instance = createAddonServer({
    manifest: { id: "f", version: "0.1.0", name: "F", types: ["series"], resources: ["meta", "stream"] },
    safetyGate: { evaluate: () => ({ decision: "UNKNOWN", reasons: [] }), evaluateForOperation: () => ({ decision: "UNKNOWN", reasons: [] }), forOperation: () => ({ evaluate: () => ({ decision: "UNKNOWN", reasons: [] }) }) },
    logger,
    routeService: {
      catalog: async () => { throw new Error(SECRET); },
      metadata: async () => { throw new Error(SECRET); },
      streams: async () => { throw new Error(SECRET); },
    },
  });
  instance.server.listen(0);
  await new Promise((r) => instance.server.once("listening", r));
  const res = await request(instance.server, "/meta/series/lw:v1:fixture:s_1.json");
  assert.equal(res.status, 500);
  const serialized = JSON.stringify(res.body);
  assert.equal(serialized.includes(SECRET), false);
  assert.equal(typeof res.body, "object");
  assert.equal(res.body === null, false);
  await instance.close();
  db.close();
});

test("m4 http: client abort propagates to route-service signal", async () => {
  const db = openDatabase({ dataDir: "./.tmp-m4c" });
  const logger = createLogger({ level: "error", version: "0.1.0" });
  let resolveEntry;
  const entered = new Promise((resolve) => { resolveEntry = resolve; });
  let resolveRelease;
  const released = new Promise((resolve) => { resolveRelease = resolve; });
  const routeService = {
    catalog: async () => ({}),
    metadata: async (_t, _id, signal) => {
      resolveEntry();
      signal.addEventListener("abort", () => resolveRelease(), { once: true });
      await released;
      return { meta: { id: "x", type: "series", name: "x", videos: [] } };
    },
    streams: async () => ({ streams: [] }),
  };
  const instance = createAddonServer({
    manifest: { id: "f", version: "0.1.0", name: "F", types: ["series"], resources: ["meta", "stream"] },
    safetyGate: { evaluate: () => ({ decision: "UNKNOWN", reasons: [] }), evaluateForOperation: () => ({ decision: "UNKNOWN", reasons: [] }), forOperation: () => ({ evaluate: () => ({ decision: "UNKNOWN", reasons: [] }) }) },
    logger,
    routeService,
  });
  instance.server.listen(0);
  await new Promise((r) => instance.server.once("listening", r));
  const addr = instance.server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  let responseReceived = false;
  const req = http.get(`http://127.0.0.1:${port}/meta/series/lw:v1:fixture:s_1.json`, (res) => {
    responseReceived = true;
    res.resume();
  });
  req.on("error", () => {});

  await entered;
  req.destroy();
  await released;

  assert.equal(responseReceived, false);
  await new Promise((r) => setTimeout(r, 0));
  await instance.close();
  db.close();
});

test("m4 http: normal completion does not spuriously abort", async () => {
  const db = openDatabase({ dataDir: "./.tmp-m4c" });
  const logger = createLogger({ level: "error", version: "0.1.0" });
  let wasAborted = null;
  let abortCount = 0;
  let completionCount = 0;
  const routeService = {
    catalog: async () => ({ metas: [] }),
    metadata: async (_t, _id, signal) => {
      wasAborted = signal.aborted;
      signal.addEventListener("abort", () => { abortCount += 1; });
      return { meta: { id: "x", type: "series", name: "x", videos: [] } };
    },
    streams: async () => ({ streams: [] }),
  };
  const instance = createAddonServer({
    manifest: { id: "f", version: "0.1.0", name: "F", types: ["series"], resources: ["meta", "stream"] },
    safetyGate: { evaluate: () => ({ decision: "UNKNOWN", reasons: [] }), evaluateForOperation: () => ({ decision: "UNKNOWN", reasons: [] }), forOperation: () => ({ evaluate: () => ({ decision: "UNKNOWN", reasons: [] }) }) },
    logger,
    routeService,
  });
  instance.server.listen(0);
  await new Promise((r) => instance.server.once("listening", r));
  const addr = instance.server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const res = await new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/meta/series/lw:v1:fixture:s_1.json`, (r) => {
      let data = "";
      r.on("data", (c) => (data += c));
      r.on("end", () => {
        completionCount += 1;
        let body;
        try { body = JSON.parse(data); } catch { body = data; }
        resolve({ status: r.statusCode, body });
      });
    });
    req.on("error", () => {});
  });
  assert.equal(res.status, 200);
  assert.equal(wasAborted, false);
  assert.equal(abortCount, 0);
  assert.equal(completionCount, 1);
  await instance.close();
  db.close();
});

test("m4 http: unsupported type rejects without invoking route service", async () => {
  const db = openDatabase({ dataDir: "./.tmp-m4c" });
  const logger = createLogger({ level: "error", version: "0.1.0" });
  let called = false;
  const instance = createAddonServer({
    manifest: { id: "f", version: "0.1.0", name: "F", types: ["series"], resources: ["meta", "stream"] },
    safetyGate: { evaluate: () => ({ decision: "UNKNOWN", reasons: [] }), evaluateForOperation: () => ({ decision: "UNKNOWN", reasons: [] }), forOperation: () => ({ evaluate: () => ({ decision: "UNKNOWN", reasons: [] }) }) },
    logger,
    routeService: {
      catalog: async () => ({}),
      metadata: async () => { called = true; return { meta: { id: "x", type: "series", name: "x", videos: [] } }; },
      streams: async () => { called = true; return { streams: [] }; },
    },
  });
  instance.server.listen(0);
  await new Promise((r) => instance.server.once("listening", r));
  const metaRes = await request(instance.server, "/meta/movie/lw:v1:fixture:s_1.json");
  assert.equal(metaRes.status, 404);
  const streamRes = await request(instance.server, "/stream/movie/lw:v1:fixture:s_1.json");
  assert.equal(streamRes.status, 404);
  assert.equal(called, false);
  await instance.close();
  db.close();
});

test("m4 http: catalog unsupported type returns 404 without invoking route service", async () => {
  const db = openDatabase({ dataDir: "./.tmp-m4c" });
  const logger = createLogger({ level: "error", version: "0.1.0" });
  let called = false;
  const instance = createAddonServer({
    manifest: { id: "f", version: "0.1.0", name: "F", types: ["series"], resources: ["catalog", "meta", "stream"] },
    safetyGate: { evaluate: () => ({ decision: "UNKNOWN", reasons: [] }), evaluateForOperation: () => ({ decision: "UNKNOWN", reasons: [] }), forOperation: () => ({ evaluate: () => ({ decision: "UNKNOWN", reasons: [] }) }) },
    logger,
    routeService: {
      catalog: async () => { called = true; return { metas: [] }; },
      metadata: async () => ({ meta: { id: "x", type: "series", name: "x", videos: [] } }),
      streams: async () => ({ streams: [] }),
    },
  });
  instance.server.listen(0);
  await new Promise((r) => instance.server.once("listening", r));
  const res = await request(instance.server, "/catalog/movie/fixture-catalog.json");
  assert.equal(res.status, 404);
  assert.equal(called, false);
  await instance.close();
  db.close();
});
