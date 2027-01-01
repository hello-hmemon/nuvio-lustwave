import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../dist/db/database.js";
import { createLogger } from "../dist/utils/logger.js";
import { createIdMappingRepository } from "../dist/db/id-mapping-repository.js";
import { buildSeriesId, formatEpisodeId } from "../dist/utils/id-codec.js";
import { createM4FixtureComposition } from "../dist/providers/m4-composition.js";
import { createM4RouteService } from "../dist/providers/m4-route-service.js";

function env() {
  const db = openDatabase({ dataDir: "./.tmp-m4d" });
  const logger = createLogger({ level: "error", version: "0.1.0" });
  const repo = createIdMappingRepository(db, logger);
  const comp = createM4FixtureComposition(db, logger);
  const route = createM4RouteService();
  const saved = repo.saveOrGetSeriesMapping({ providerCode: "fixture", nativeKey: "series-1" });
  const seriesId = saved.mapping.id;
  const episodeId = formatEpisodeId(seriesId, 1, 1);
  return { db, repo, comp, route, seriesId, episodeId };
}

function episodePayload(seriesId, overrides = {}) {
  return {
    canonicalId: `${seriesId}:s1:e1`,
    parentSeriesId: seriesId,
    providerCode: "fixture",
    nativeKey: "series-1",
    season: 1,
    episode: 1,
    title: "Episode 1",
    ...overrides,
  };
}

function episodeEnvelope(payload) {
  return { handle: { __payload: payload, __id: Math.random() }, provenance: {} };
}

function episodesGateway(items, opts = {}) {
  const releases = [];
  const reject = opts.reject ?? new Set();
  let called = false;
  return {
    releases,
    get called() {
      return called;
    },
    getMetadata: async () => ({ status: "denied", reason: "unused" }),
    getStreams: async () => ({ status: "denied", reason: "unused" }),
    getEpisodes: async () => {
      called = true;
      return { status: "completed", items, batchSummary: {} };
    },
    releaseAuthorizedPayload(handle) {
      releases.push(handle);
      if (reject.has(handle)) return { status: "rejected", reason: "already_consumed" };
      return { status: "released", payload: handle.__payload, provenance: {} };
    },
  };
}

test("m4 series episodes: authorized success projects one VideoEntry and releases handle", async () => {
  const { repo, route, seriesId } = env();
  const gw = episodesGateway([episodeEnvelope(episodePayload(seriesId))]);
  const result = await route.getEpisodesForSeries(seriesId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "ok");
  assert.equal(result.payload.length, 1);
  assert.equal(result.payload[0].id, `${seriesId}:s1:e1`);
  assert.equal(result.payload[0].title, "Episode 1");
  assert.equal(result.payload[0].season, 1);
  assert.equal(result.payload[0].episode, 1);
  assert.equal(result.payload[0].canonicalId, undefined);
  assert.equal(result.payload[0].parentSeriesId, undefined);
  assert.equal(gw.releases.length, 1);
});

test("m4 series episodes: unknown/unmapped series denies before gateway", async () => {
  const { repo, route, seriesId } = env();
  const missing = buildSeriesId("fixture", "missing-series");
  const gw = episodesGateway([]);
  const result = await route.getEpisodesForSeries(missing, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.called, false);
  assert.equal(gw.releases.length, 0);
});

test("m4 series episodes: episode ID is rejected as a series ID", async () => {
  const { repo, route, seriesId, episodeId } = env();
  const gw = episodesGateway([]);
  const result = await route.getEpisodesForSeries(episodeId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(gw.called, false);
});

test("m4 series episodes: denied/failed gateway denies with no releases", async () => {
  const { repo, route, seriesId } = env();
  for (const status of ["denied", "failed"]) {
    const gw = episodesGateway([]);
    gw.getEpisodes = async () => ({ status, reason: "missing_trust_policy" });
    const result = await route.getEpisodesForSeries(seriesId, repo, gw, new AbortController().signal);
    assert.equal(result.status, "denied");
    assert.equal(result.payload, undefined);
    assert.equal(gw.releases.length, 0);
  }
});

test("m4 series episodes: malformed batch denies with no releases", async () => {
  const { repo, route, seriesId } = env();
  const gw = episodesGateway({ status: "completed" });
  const result = await route.getEpisodesForSeries(seriesId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 0);
});

test("m4 series episodes: malformed array drains valid handles then denies", async () => {
  const { repo, route, seriesId } = env();
  const valid = episodeEnvelope(episodePayload(seriesId));
  const hole = new Array(2);
  hole[1] = valid;
  const gw = episodesGateway(hole);
  const result = await route.getEpisodesForSeries(seriesId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 1);
});

test("m4 series episodes: duplicate handles release unique once then deny", async () => {
  const { repo, route, seriesId } = env();
  const shared = episodeEnvelope(episodePayload(seriesId));
  const gw = episodesGateway([
    shared,
    shared,
    episodeEnvelope(episodePayload(seriesId, { canonicalId: `${seriesId}:s1:e2`, title: "Episode 2" })),
  ]);
  const result = await route.getEpisodesForSeries(seriesId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 2);
  assert.equal(new Set(gw.releases).size, 2);
});

test("m4 series episodes: release failure denies after draining", async () => {
  const { repo, route, seriesId } = env();
  const a = episodeEnvelope(episodePayload(seriesId));
  const b = episodeEnvelope(episodePayload(seriesId, { canonicalId: `${seriesId}:s1:e2`, title: "Episode 2" }));
  const gw = episodesGateway([a, b], { reject: new Set([b.handle]) });
  const result = await route.getEpisodesForSeries(seriesId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 2);
});

test("m4 series episodes: abort after completion denies and drains", async () => {
  const { repo, route, seriesId } = env();
  const a = episodeEnvelope(episodePayload(seriesId));
  const b = episodeEnvelope(episodePayload(seriesId, { canonicalId: `${seriesId}:s1:e2`, title: "Episode 2" }));
  const after = new AbortController();
  const gw = episodesGateway([a, b]);
  gw.getEpisodes = async (_req, signal) => {
    assert.equal(signal.aborted, false);
    after.abort();
    return { status: "completed", items: [a, b], batchSummary: {} };
  };
  const result = await route.getEpisodesForSeries(seriesId, repo, gw, after.signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 2);
});
