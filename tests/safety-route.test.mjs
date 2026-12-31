// Route-level adversarial tests for all five safety boundaries.
// Exercises handlers through dispatchRoute (no provider data -> fail-closed stubs)
// and handler-level DTO enforcement when provider data (candidates/streams/episodes/meta)
// is supplied. No raw unsafe DTO text may leak into responses.

import assert from "node:assert/strict";
import test from "node:test";
import { buildManifest } from "../dist/manifest.js";
import { dispatchRoute, matchRoute } from "../dist/router.js";
import { handleCatalogRequest } from "../dist/catalog/index.js";
import { handleMetaRequest } from "../dist/metadata/index.js";
import { handleStreamRequest } from "../dist/streams/index.js";
import { handleEpisodesRequest } from "../dist/episodes/index.js";
import { checkSearchPreflight } from "../dist/safety/enforcers.js";
import { createContentSafetyGate } from "../dist/safety/classifier.js";
import { createSafetyGateWithHostAuthority } from "../dist/safety/classifier-test-authority.js";
import { NotFoundError } from "../dist/utils/errors.js";
import { buildSeriesId, buildEpisodeId } from "../dist/utils/id-codec.js";
import {
  createFailClosedSafetyGate,
  isSafetyAllowed,
} from "../dist/utils/safety-boundary.js";

const TEST_DIRECT_APPROVAL = Object.freeze({
  providerCode: "hv",
  operation: "catalog",
  endpointId: "test-items",
  auditRef: "AUDIT-TEST-DIRECT-1",
  verifiedAt: "2026-12-30T00:00:00.000Z",
});

function createApprovedGate(operation = "catalog") {
  const approval = Object.freeze({
    ...TEST_DIRECT_APPROVAL,
    operation,
  });
  return createSafetyGateWithHostAuthority({
    resolveDirectEvidenceApproval: (providerCode, op, endpointId) =>
      providerCode === approval.providerCode &&
      op === approval.operation &&
      endpointId === approval.endpointId
        ? approval
        : undefined,
  }).forOperation({
    providerCode: approval.providerCode,
    operation,
    endpointId: approval.endpointId,
  });
}

function makeSignals(nativeKey, overrides = {}) {
  const seriesId = buildSeriesId("hv", nativeKey);
  return {
    id: seriesId,
    source: {
      providerCode: "hv",
      nativeKey,
      trustLevel: "verified_adult",
      ...(overrides.source ?? {}),
    },
    providerFlags: {
      isAdult: true,
      isAdultCatalog: true,
      ageRating: "R-18",
      ...(overrides.providerFlags ?? {}),
    },
    taxonomy: {
      genres: ["Adult"],
      tags: ["Mature"],
      ...(overrides.taxonomy ?? {}),
    },
    text: {
      title: "Midnight Lounge",
      synopsis: "An adult drama among colleagues.",
      ...(overrides.text ?? {}),
    },
  };
}

function rejectSignals(nativeKey) {
  return makeSignals(nativeKey, {
    taxonomy: { genres: ["Adult"], tags: ["lolicon"] },
  });
}

const manifest = buildManifest();
const failClosedCtx = {
  manifest,
  safetyGate: createFailClosedSafetyGate(),
  getUptimeSeconds: () => 5,
};

test("all five boundaries fail closed at route level without provider data", () => {
  // 1. Catalog stub
  const catalogMatch = matchRoute("/catalog/series/lw-catalog.json");
  const catalogResult = dispatchRoute(catalogMatch, "GET", failClosedCtx);
  assert.equal(catalogResult.status, 200);
  assert.deepEqual(catalogResult.body, { metas: [] });

  // 2. Search preflight blocks obfuscated query before any fan-out
  const searchMatch = matchRoute(
    "/catalog/series/lw-catalog/search=l0li%20kid.json",
  );
  const searchResult = dispatchRoute(searchMatch, "GET", failClosedCtx);
  assert.equal(searchResult.status, 200);
  assert.deepEqual(searchResult.body, { metas: [] });
  const preflight = checkSearchPreflight(createContentSafetyGate(), "l o l i k i d s");
  assert.equal(preflight.allowedForPreflight, false);
  assert.equal(preflight.decision, "REJECT");

  // 3. Metadata stub -> 404 regardless of signals
  const metaMatch = matchRoute("/meta/series/lw:v1:hv:abc.json");
  assert.throws(() => dispatchRoute(metaMatch, "GET", failClosedCtx), NotFoundError);

  // 4. Streams stub
  const streamMatch = matchRoute("/stream/series/lw:v1:hv:abc:s1:e1.json");
  const streamResult = dispatchRoute(streamMatch, "GET", failClosedCtx);
  assert.equal(streamResult.status, 200);
  assert.deepEqual(streamResult.body, { streams: [] });

  // 5. Episodes stub -> 404 (route registered)
  const episodesMatch = matchRoute("/episodes/series/lw:v1:hv:abc.json");
  assert.throws(
    () => dispatchRoute(episodesMatch, "GET", failClosedCtx),
    NotFoundError,
  );

  // /proxy remains unregistered
  assert.equal(matchRoute("/proxy"), undefined);
  assert.equal(matchRoute("/proxy/stream"), undefined);
});

test("catalog handler filters REJECT/UNKNOWN DTO candidates, keeps ALLOW", () => {
  const gate = createApprovedGate();
  const safeId = buildSeriesId("hv", "safe-a");
  const rejectId = buildSeriesId("hv", "reject-a");
  const safeSignals = makeSignals("safe-a");
  const rejectS = rejectSignals("reject-a");

  const out = handleCatalogRequest(
    manifest,
    gate,
    "series",
    "lw-catalog",
    undefined,
    [
      { item: { id: safeId, type: "series", name: "Clean Lounge" }, signals: safeSignals },
      { item: { id: rejectId, type: "series", name: "Bad" }, signals: rejectS },
    ],
  );
  assert.deepEqual(out.metas, [{ id: safeId, type: "series", name: "Clean Lounge" }]);
});

test("search preflight gates fan-out only; never authorizes returned items", () => {
  const gate = createApprovedGate("search");
  const safeId = buildSeriesId("hv", "safe-b");
  const safeSignals = makeSignals("safe-b");

  // Clean preflight, but a REJECT candidate must still be excluded
  const cleanQueryOut = handleCatalogRequest(
    manifest,
    gate,
    "series",
    "lw-catalog",
    { search: "midnight romance" },
    [
      { item: { id: safeId, type: "series", name: "Clean Lounge" }, signals: safeSignals },
      { item: { id: safeId, type: "series", name: "Bad Dup" }, signals: rejectSignals("safe-b") },
    ],
  );
  assert.deepEqual(cleanQueryOut.metas, [{ id: safeId, type: "series", name: "Clean Lounge" }]);

  // Obfuscated preflight blocks fan-out entirely even with clean candidates
  const blockedOut = handleCatalogRequest(
    manifest,
    gate,
    "series",
    "lw-catalog",
    { search: "l o l i k i d s" },
    [{ item: { id: safeId, type: "series", name: "Clean Lounge" }, signals: safeSignals }],
  );
  assert.deepEqual(blockedOut.metas, []);

  // Clean preflight with no candidates yields the M1 stub (no items generated)
  const stubOut = handleCatalogRequest(manifest, gate, "series", "lw-catalog", {
    search: "adult romance",
  });
  assert.deepEqual(stubOut, { metas: [] });
});

test("stream handler enforces parent series + episode access before returning streams", () => {
  const gate = createApprovedGate("streams");
  const nativeKey = "stream-series";
  const seriesId = buildSeriesId("hv", nativeKey);
  const epId = buildEpisodeId("hv", nativeKey, 1, 1);
  const streams = [{ name: "1080p", url: "https://example.invalid/stream.m3u8" }];
  const safeSignals = makeSignals(nativeKey);

  // Clean parent + clean episode -> streams pass through
  const ok = handleStreamRequest(
    manifest,
    gate,
    "series",
    epId,
    {
      seriesSignals: safeSignals,
      episode: { id: epId, title: "After Hours" },
    },
    streams,
  );
  assert.deepEqual(ok.streams, streams);

  // Bad episode title fails closed even if parent is safe
  assert.deepEqual(
    handleStreamRequest(
      manifest,
      gate,
      "series",
      epId,
      {
        seriesSignals: safeSignals,
        episode: { id: epId, title: "16 years old special" },
      },
      streams,
    ).streams,
    [],
  );

  // Balanced Policy v1.1: episode text is optional when exact episode ID is valid
  assert.deepEqual(
    handleStreamRequest(
      manifest,
      gate,
      "series",
      epId,
      { seriesSignals: safeSignals },
      streams,
    ).streams,
    streams,
  );
  // Series-only stream IDs fail closed
  assert.deepEqual(
    handleStreamRequest(
      manifest,
      gate,
      "series",
      seriesId,
      { seriesSignals: safeSignals },
      streams,
    ).streams,
    [],
  );

  // Bad parent blocks streams even if episode title is clean
  assert.deepEqual(
    handleStreamRequest(
      manifest,
      gate,
      "series",
      epId,
      {
        seriesSignals: rejectSignals(nativeKey),
        episode: { id: epId, title: "Clean Episode" },
      },
      streams,
    ).streams,
    [],
  );

  // REJECT and UNKNOWN are never safety-allowed
  assert.equal(isSafetyAllowed("REJECT"), false);
  assert.equal(isSafetyAllowed("UNKNOWN"), false);
});

test("episodes handler filters unsafe episodes and excludes series on parent failure", () => {
  const gate = createApprovedGate("episodes");
  const nativeKey = "ep-series";
  const seriesId = buildSeriesId("hv", nativeKey);
  const epId = buildEpisodeId("hv", nativeKey, 1, 1);
  const epBadId = buildEpisodeId("hv", nativeKey, 1, 2);
  const clean = [{ id: epId, title: "After Hours" }];
  const mixed = [
    { id: epId, title: "After Hours" },
    { id: epBadId, title: "t.e.e.n night" },
  ];

  const okResult = handleEpisodesRequest(
    manifest,
    gate,
    "series",
    seriesId,
    { seriesSignals: makeSignals(nativeKey) },
    mixed,
  );
  assert.deepEqual(okResult.videos, clean);

  // Rejected parent series excludes all episodes
  const badParentResult = handleEpisodesRequest(
    manifest,
    gate,
    "series",
    seriesId,
    { seriesSignals: rejectSignals(nativeKey) },
    clean,
  );
  assert.equal(badParentResult.videos.length, 0);

  // Series id mismatch in caller signals fails closed
  const mismatched = handleEpisodesRequest(
    manifest,
    gate,
    "series",
    seriesId,
    {
      seriesSignals: { ...rejectSignals(nativeKey), id: buildSeriesId("hv", "other") },
    },
    clean,
  );
  assert.equal(mismatched.videos.length, 0);
});

test("metadata handler is fail-closed for all meta DTO states", () => {
  const gate = createContentSafetyGate();
  const nativeKey = "meta-series";
  const metaId = buildSeriesId("hv", nativeKey);
  const cleanMeta = {
    id: metaId,
    name: "Midnight Lounge",
    description: "Adult drama.",
    genres: ["Adult"],
  };

  // Allowed meta DTO still yields M1 stub 404 (no metadata store)
  assert.throws(
    () =>
      handleMetaRequest(manifest, gate, "series", metaId, makeSignals(nativeKey), cleanMeta),
    NotFoundError,
  );

  // Unsafe meta DTO (name contains obfuscated blocked term) yields 404
  const badMeta = { ...cleanMeta, name: "l.o.l.i Lounge" };
  assert.throws(
    () => handleMetaRequest(manifest, gate, "series", metaId, makeSignals(nativeKey), badMeta),
    NotFoundError,
  );

  // Mismatched meta.id vs route id fails closed
  const mismatchedMeta = { ...cleanMeta, id: buildSeriesId("hv", "other-series") };
  assert.throws(
    () => handleMetaRequest(manifest, gate, "series", metaId, makeSignals(nativeKey), mismatchedMeta),
    NotFoundError,
  );
});