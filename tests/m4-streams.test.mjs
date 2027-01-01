import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../dist/db/database.js";
import { createLogger } from "../dist/utils/logger.js";
import { createIdMappingRepository } from "../dist/db/id-mapping-repository.js";
import { formatEpisodeId } from "../dist/utils/id-codec.js";
import { createM4FixtureComposition } from "../dist/providers/m4-composition.js";
import { createM4RouteService } from "../dist/providers/m4-route-service.js";

function streamsEnv() {
  const db = openDatabase({ dataDir: "./.tmp-m4b" });
  const logger = createLogger({ level: "error", version: "0.1.0" });
  const repo = createIdMappingRepository(db, logger);
  const comp = createM4FixtureComposition(db, logger);
  const route = createM4RouteService();
  const saved = repo.saveOrGetSeriesMapping({ providerCode: "fixture", nativeKey: "series-1" });
  const episodeId = formatEpisodeId(saved.mapping.id, 1, 1);
  activeCtx = { episodeId, seriesId: saved.mapping.id };
  return { db, repo, comp, route, episodeId, seriesId: saved.mapping.id };
}

let activeCtx = null;

function envelope(payload) {
  return { handle: { __payload: payload, __id: Math.random() }, provenance: {} };
}

function streamPayload(overrides) {
  return {
    canonicalId: activeCtx?.episodeId ?? "lw:v1:fixture:s_1:s1:e1",
    parentSeriesId: activeCtx?.seriesId ?? "lw:v1:fixture:s_1",
    providerCode: "fixture",
    nativeKey: "series-1",
    season: 1,
    episode: 1,
    name: "Fixture Stream",
    url: "https://example.invalid/fixture.mp4",
    ...overrides,
  };
}

function streamsGateway(items, opts) {
  opts = opts ?? {};
  const releases = [];
  const reject = opts.reject ?? new Set();
  return {
    releases,
    getMetadata: async () => ({ status: "denied", reason: "unused" }),
    getEpisodes: async () => ({ status: "denied", reason: "unused" }),
    getStreams: async () => ({ status: "completed", items, batchSummary: {} }),
    releaseAuthorizedPayload(handle) {
      releases.push(handle);
      if (reject.has(handle)) return { status: "rejected", reason: "already_consumed" };
      return { status: "released", payload: handle.__payload, provenance: {} };
    },
  };
}

const okStream = (overrides) => envelope(streamPayload(overrides));

test("m4 2b-2: authorized stream success and public DTO projection", async () => {
  const { repo, comp, route, episodeId } = streamsEnv();
  const result = await route.getStreams(episodeId, repo, comp.gateway, new AbortController().signal, comp.streamUrlPolicy);
  assert.equal(result.status, "ok");
  assert.equal(result.payload.length, 1);
  const stream = result.payload[0];
  assert.equal(stream.url, "https://example.invalid/fixture.mp4");
  assert.equal(stream.name, "Fixture Stream");
  assert.equal(stream.canonicalId, undefined);
  assert.equal(stream.parentSeriesId, undefined);
  assert.equal(stream.providerCode, undefined);
  assert.equal(stream.nativeKey, undefined);
  assert.equal(stream.handle, undefined);
  assert.equal(stream.provenance, undefined);
});

test("m4 2b-2: identity mismatch on season denies and releases", async () => {
  const { repo, comp, route, episodeId } = streamsEnv();
  const gw = streamsGateway([okStream({ season: 2 })]);
  const result = await route.getStreams(episodeId, repo, gw, new AbortController().signal, comp.streamUrlPolicy);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 1);
});

test("m4 2b-2: identity mismatch on episode/parent/provider denies", async () => {
  const { repo, comp, route, episodeId } = streamsEnv();
  const gw1 = streamsGateway([okStream({ episode: 2 })]);
  assert.equal((await route.getStreams(episodeId, repo, gw1, new AbortController().signal, comp.streamUrlPolicy)).status, "denied");
  const gw2 = streamsGateway([okStream({ parentSeriesId: "lw:v1:fixture:s_other" })]);
  assert.equal((await route.getStreams(episodeId, repo, gw2, new AbortController().signal, comp.streamUrlPolicy)).status, "denied");
  const gw3 = streamsGateway([okStream({ providerCode: "other" })]);
  assert.equal((await route.getStreams(episodeId, repo, gw3, new AbortController().signal, comp.streamUrlPolicy)).status, "denied");
});

test("m4 2b-2: denied/failed gateway releases no handles", async () => {
  const { repo, comp, route, episodeId } = streamsEnv();
  const gwDenied = streamsGateway([]);
  gwDenied.getStreams = async () => ({ status: "denied", reason: "missing_trust_policy" });
  const r1 = await route.getStreams(episodeId, repo, gwDenied, new AbortController().signal, comp.streamUrlPolicy);
  assert.equal(r1.status, "denied");
  assert.equal(r1.payload, undefined);
  assert.equal(gwDenied.releases.length, 0);

  const gwFailed = streamsGateway([]);
  gwFailed.getStreams = async () => ({ status: "failed", reason: "operation_error" });
  const r2 = await route.getStreams(episodeId, repo, gwFailed, new AbortController().signal, comp.streamUrlPolicy);
  assert.equal(r2.status, "denied");
  assert.equal(r2.payload, undefined);
  assert.equal(gwFailed.releases.length, 0);
});

test("m4 2b-2: malformed array and envelope deny while draining valid handles", async () => {
  const { repo, comp, route, episodeId } = streamsEnv();
  const valid = okStream();
  const holeArr = new Array(2);
  holeArr[1] = valid;
  const gw1 = streamsGateway(holeArr);
  const r1 = await route.getStreams(episodeId, repo, gw1, new AbortController().signal, comp.streamUrlPolicy);
  assert.equal(r1.status, "denied");
  assert.equal(r1.payload, undefined);
  assert.equal(gw1.releases.length, 1);

  const gw2 = streamsGateway({ status: "completed" });
  const r2 = await route.getStreams(episodeId, repo, gw2, new AbortController().signal, comp.streamUrlPolicy);
  assert.equal(r2.status, "denied");
  assert.equal(r2.payload, undefined);
});

test("m4 2b-2: duplicate handles release once and deny", async () => {
  const { repo, comp, route, episodeId } = streamsEnv();
  const shared = okStream();
  const gw = streamsGateway([shared, shared, okStream({ url: "https://example.invalid/other.mp4" })]);
  const result = await route.getStreams(episodeId, repo, gw, new AbortController().signal, comp.streamUrlPolicy);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 2);
  assert.equal(new Set(gw.releases).size, 2);
});

test("m4 2b-2: release failure denies with no payload after draining", async () => {
  const { repo, comp, route, episodeId } = streamsEnv();
  const a = okStream();
  const b = okStream({ url: "https://example.invalid/other.mp4" });
  const gw = streamsGateway([a, b], { reject: new Set([b.handle]) });
  const result = await route.getStreams(episodeId, repo, gw, new AbortController().signal, comp.streamUrlPolicy);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 2);
});

test("m4 2b-2: abort before and after completion denies and drains", async () => {
  const { repo, comp, route, episodeId } = streamsEnv();
  const a = okStream();
  const b = okStream({ url: "https://example.invalid/other.mp4" });

  const before = new AbortController();
  before.abort();
  const gw1 = streamsGateway([a, b]);
  const r1 = await route.getStreams(episodeId, repo, gw1, before.signal, comp.streamUrlPolicy);
  assert.equal(r1.status, "denied");
  assert.equal(r1.payload, undefined);
  assert.equal(gw1.releases.length, 2);

  const after = new AbortController();
  const gw2 = streamsGateway([a, b]);
  gw2.getStreams = async (_req, signal) => {
    assert.equal(signal.aborted, false);
    after.abort();
    return { status: "completed", items: [a, b], batchSummary: {} };
  };
  const r2 = await route.getStreams(episodeId, repo, gw2, after.signal, comp.streamUrlPolicy);
  assert.equal(r2.status, "denied");
  assert.equal(r2.payload, undefined);
  assert.equal(gw2.releases.length, 2);
});

test("m4 2b-2: hostname allowlist rejects non-allowed http and accepts allowed http", async () => {
  const { repo, comp, route, episodeId } = streamsEnv();
  const bad = okStream({ url: "http://evil.invalid/x.mp4" });
  const gw1 = streamsGateway([bad]);
  const r1 = await route.getStreams(episodeId, repo, gw1, new AbortController().signal, comp.streamUrlPolicy);
  assert.equal(r1.status, "denied");
  assert.equal(r1.payload, undefined);
  assert.equal(gw1.releases.length, 1);

  const good = okStream({ url: "http://fixture-http.invalid/x.mp4" });
  const gw2 = streamsGateway([good]);
  const r2 = await route.getStreams(episodeId, repo, gw2, new AbortController().signal, comp.streamUrlPolicy);
  assert.equal(r2.status, "ok");
  assert.equal(r2.payload[0].url, "http://fixture-http.invalid/x.mp4");
});

test("m4 2b-2: non-iterable batch denies with no payload", async () => {
  const { repo, comp, route, episodeId } = streamsEnv();
  const gw = streamsGateway({ status: "completed", items: { not: "an array" }, batchSummary: {} });
  const result = await route.getStreams(episodeId, repo, gw, new AbortController().signal, comp.streamUrlPolicy);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
});

test("m4 2b-2: missing mapping denies before gateway", async () => {
  const { comp, route } = streamsEnv();
  const badRepo = { getById: () => undefined };
  const gw = streamsGateway([]);
  let called = false;
  gw.getStreams = async () => { called = true; return { status: "completed", items: [], batchSummary: {} }; };
  const result = await route.getStreams(formatEpisodeId("lw:v1:fixture:s_missing", 1, 1), badRepo, gw, new AbortController().signal, comp.streamUrlPolicy);
  assert.equal(result.status, "denied");
  assert.equal(called, false);
});
