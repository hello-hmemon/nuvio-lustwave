import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { buildManifest } from "../dist/manifest.js";
import { createAddonServer } from "../dist/server.js";
import { NotFoundError, ValidationError } from "../dist/utils/errors.js";
import {
  DEFAULT_CONTENT_KEY_HEX_LENGTH,
  ID_SCHEMA_VERSION,
  assertValidV1AddonId,
  buildEpisodeId,
  buildSeriesId,
  deriveContentKey,
  formatEpisodeId,
  formatSeriesId,
  normalizeNativeKey,
  normalizeProviderCode,
  parseAddonId,
} from "../dist/utils/id-codec.js";
import { createLogger } from "../dist/utils/logger.js";
import { createFailClosedSafetyGate } from "../dist/utils/safety-boundary.js";

test("id-codec derives deterministic v1 series and episode IDs safely", () => {
  const key1 = deriveContentKey("HV", "  series-123/  ");
  const key2 = deriveContentKey("hv", "series-123");
  assert.equal(key1, key2);
  assert.match(key1, new RegExp(`^s_[0-9a-f]{${DEFAULT_CONTENT_KEY_HEX_LENGTH}}$`));

  const seriesId = buildSeriesId("HV", "series-123");
  assert.equal(seriesId, `lw:${ID_SCHEMA_VERSION}:hv:${key1}`);
  assert.equal(seriesId.includes("series-123"), false);

  const episodeId = buildEpisodeId("hv", "series-123", 1, 2);
  assert.equal(episodeId, `${seriesId}:s1:e2`);

  // Specials / OVA numbering (season 0)
  const specialId = formatEpisodeId(seriesId, 0, 1);
  assert.equal(specialId, `${seriesId}:s0:e1`);

  // Distinct native key casing remains distinct
  assert.notEqual(
    deriveContentKey("hv", "AbC"),
    deriveContentKey("hv", "abc"),
  );

  // Distinct providers with same native key produce distinct IDs
  assert.notEqual(
    buildSeriesId("hv", "123"),
    buildSeriesId("other", "123"),
  );

  // Nuvio encodeAddonPathSegment compatibility: only safe ASCII + ':' delimiter
  assert.match(seriesId, /^[a-zA-Z0-9._~:-]+$/);
  assert.match(episodeId, /^[a-zA-Z0-9._~:-]+$/);
});

test("id-codec parses valid v1 series and episode IDs", () => {
  const seriesId = buildSeriesId("hv", "item-42");
  const parsedSeries = parseAddonId(seriesId);
  assert.equal(parsedSeries.kind, "series");
  assert.equal(parsedSeries.id, seriesId);
  assert.equal(parsedSeries.version, "v1");
  assert.equal(parsedSeries.providerCode, "hv");

  const episodeId = formatEpisodeId(seriesId, 2, 10);
  const parsedEpisode = assertValidV1AddonId(episodeId);
  assert.equal(parsedEpisode.kind, "episode");
  assert.equal(parsedEpisode.id, episodeId);
  assert.equal(parsedEpisode.seriesId, seriesId);
  assert.equal(parsedEpisode.season, 2);
  assert.equal(parsedEpisode.episode, 10);

  // Also accepts safe literal content keys used in existing M1 tests
  const literal = assertValidV1AddonId("lw:v1:test:1:s1:e1");
  assert.equal(literal.kind, "episode");
  assert.equal(literal.providerCode, "test");
  assert.equal(literal.contentKey, "1");
});

test("id-codec rejects malformed IDs with 400 and unknown versions with 404", () => {
  const malformed = [
    "",
    "lw:",
    "tt123456",
    "lw:test:1",
    "lw:v1:HV:abc",
    "lw:v1:bad-provider:abc",
    "lw:v1:hv:../etc",
    "lw:v1:hv:a/b",
    "lw:v1:hv:a\\b",
    "lw:v1:hv:a%2fb",
    "lw:v1:hv:abc:s01:e1",
    "lw:v1:hv:abc:s1:e01",
    "lw:v1:hv:abc:s-1:e1",
    "lw:v1:hv:abc:s1:e999999",
    "lw:v1:hv:abc:s1",
    "lw:v1:hv:abc:s1:e1:extra",
    "lw:vX:hv:abc",
    "lw:v1:hv:bad\nid",
    `lw:v1:hv:${"a".repeat(160)}`,
  ];

  for (const id of malformed) {
    assert.throws(
      () => parseAddonId(id),
      (err) => err instanceof ValidationError && err.httpStatus === 400,
      `expected 400 ValidationError for ${id}`,
    );
  }

  for (const unsupported of [
    "lw:v2:hv:s_abc123",
    "lw:v99:test:1",
    "lw:v0:hv:abc:s1:e1",
  ]) {
    assert.throws(
      () => parseAddonId(unsupported),
      (err) =>
        err instanceof NotFoundError &&
        err.httpStatus === 404 &&
        err.code === "UNSUPPORTED_ID_VERSION",
      `expected 404 UNSUPPORTED_ID_VERSION for ${unsupported}`,
    );
  }
});

test("id-codec rejects URLs, query tokens, fragments, and control chars in native keys and provider codes", () => {
  for (const badProvider of ["", "  ", "bad-code", "bad_code", "a\0b", "x".repeat(33)]) {
    assert.throws(() => normalizeProviderCode(badProvider), ValidationError);
  }

  for (const badNative of [
    "",
    "   ",
    "///",
    "https://example.com/watch/123",
    "http://example.com/a",
    "//example.com/a",
    "item?token=secret",
    "item#fragment",
    "item\0null",
    "item\nline",
    "a".repeat(513),
  ]) {
    assert.throws(() => normalizeNativeKey(badNative), ValidationError);
  }

  assert.throws(() => formatSeriesId("hv", "a..b"), ValidationError);
  assert.throws(() => formatEpisodeId("lw:v1:hv:abc:s1:e1", 1, 2), ValidationError);
  assert.throws(() => formatEpisodeId("lw:v1:hv:abc", -1, 1), ValidationError);
  assert.throws(() => formatEpisodeId("lw:v1:hv:abc", 1, 1.5), ValidationError);
});

test("HTTP meta and stream endpoints enforce v1 ID validation and unknown-version 404", async () => {
  const sink = { write() {} };
  const logger = createLogger({
    level: "silent",
    version: "0.1.0",
    stdout: sink,
    stderr: sink,
  });
  const instance = createAddonServer({
    manifest: buildManifest(),
    safetyGate: createFailClosedSafetyGate(),
    logger,
  });
  await new Promise((resolve) => instance.server.listen(0, "127.0.0.1", resolve));
  const { port } = instance.server.address();

  const requestJson = (reqPath) =>
    new Promise((resolve, reject) => {
      const req = http.get({ hostname: "127.0.0.1", port, path: reqPath }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
      });
      req.on("error", reject);
    });

  try {
    const unknownMeta = await requestJson("/meta/series/lw:v2:test:1.json");
    assert.equal(unknownMeta.status, 404);
    assert.equal(unknownMeta.body.error.code, "UNSUPPORTED_ID_VERSION");

    const unknownStream = await requestJson("/stream/series/lw:v2:test:1:s1:e1.json");
    assert.equal(unknownStream.status, 404);
    assert.equal(unknownStream.body.error.code, "UNSUPPORTED_ID_VERSION");

    const badMeta = await requestJson("/meta/series/lw:bad:id.json");
    assert.equal(badMeta.status, 400);
    assert.equal(badMeta.body.error.code, "BAD_REQUEST");

    const validStream = await requestJson("/stream/series/lw:v1:test:1:s1:e1.json");
    assert.equal(validStream.status, 200);
    assert.deepEqual(validStream.body, { streams: [] });
  } finally {
    await instance.close();
  }
});
