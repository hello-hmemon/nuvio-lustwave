import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../dist/db/database.js";
import { createLogger } from "../dist/utils/logger.js";
import { createIdMappingRepository } from "../dist/db/id-mapping-repository.js";
import { formatEpisodeId, formatSeriesId } from "../dist/utils/id-codec.js";
import { resolveCanonicalEpisodeIdentity } from "../dist/providers/m4-identity-resolver.js";

function stubRepo(mapping) {
  return { getById: () => mapping };
}

test("m4 2a: valid canonical episode identity", () => {
  const db = openDatabase({ dataDir: "./.tmp-m4a" });
  const logger = createLogger({ level: "error", version: "0.1.0" });
  const repo = createIdMappingRepository(db, logger);
  const saved = repo.saveOrGetSeriesMapping({ providerCode: "fixture", nativeKey: "series-1" });
  const episodeId = formatEpisodeId(saved.mapping.id, 1, 1);
  const resolved = resolveCanonicalEpisodeIdentity(episodeId, repo);
  assert.equal(resolved.providerCode, "fixture");
  assert.equal(resolved.season, 1);
  assert.equal(resolved.episode, 1);
  assert.equal(resolved.parentSeriesId, saved.mapping.id);
  assert.equal(resolved.nativeKey, "series-1");
  assert.equal(resolved.mapping, undefined);
  db.close();
});

test("m4 2a: malformed id fails closed", () => {
  const db = openDatabase({ dataDir: "./.tmp-m4a" });
  const logger = createLogger({ level: "error", version: "0.1.0" });
  const repo = createIdMappingRepository(db, logger);
  assert.throws(() => resolveCanonicalEpisodeIdentity("not-an-id", repo));
  db.close();
});

test("m4 2a: missing mapping fails closed", () => {
  const db = openDatabase({ dataDir: "./.tmp-m4a" });
  const logger = createLogger({ level: "error", version: "0.1.0" });
  const repo = createIdMappingRepository(db, logger);
  const fakeId = formatEpisodeId(formatSeriesId("fixture", "deadbeef"), 1, 1);
  assert.throws(() => resolveCanonicalEpisodeIdentity(fakeId, repo));
  db.close();
});

test("m4 2a: unknown id version fails closed", () => {
  assert.throws(
    () => resolveCanonicalEpisodeIdentity("lw:v2:fixture:series1:s1:e1", stubRepo({})),
    /Unsupported identifier version|UNKNOWN/,
  );
});

test("m4 2a: series id instead of episode id fails closed", () => {
  const repo = stubRepo({});
  assert.throws(
    () => resolveCanonicalEpisodeIdentity(formatSeriesId("fixture", "series1"), repo),
    /Canonical episode ID required/,
  );
});

test("m4 2a: invalid season/episode fails closed", () => {
  const repo = stubRepo({});
  assert.throws(() => resolveCanonicalEpisodeIdentity("lw:v1:fixture:series1:s10000:e1", repo));
  assert.throws(() => resolveCanonicalEpisodeIdentity("lw:v1:fixture:series1:s1:100000", repo));
});

test("m4 2a: provider mismatch fails closed", () => {
  const parsed = null;
  const seriesId = formatSeriesId("fixture", "series-1");
  const repo = stubRepo({ id: seriesId, providerCode: "other", nativeKey: "series-1" });
  const episodeId = formatEpisodeId(seriesId, 1, 1);
  assert.throws(() => resolveCanonicalEpisodeIdentity(episodeId, repo), /Provider mismatch/);
  assert.equal(parsed, null);
});

test("m4 2a: parent id mismatch fails closed", () => {
  const seriesId = formatSeriesId("fixture", "series-1");
  const repo = stubRepo({ id: formatSeriesId("fixture", "other"), providerCode: "fixture", nativeKey: "series-1" });
  const episodeId = formatEpisodeId(seriesId, 1, 1);
  assert.throws(() => resolveCanonicalEpisodeIdentity(episodeId, repo), /Canonical parent series ID mismatch/);
});

test("m4 2a: forged mapping nativeKey recomputes to different parent id fails closed", () => {
  const seriesId = formatSeriesId("fixture", "aaaa");
  const repo = stubRepo({ id: seriesId, providerCode: "fixture", nativeKey: "series-1" });
  const episodeId = formatEpisodeId(seriesId, 1, 1);
  assert.throws(() => resolveCanonicalEpisodeIdentity(episodeId, repo), /Canonical parent series ID mismatch/);
});

test("m4 2a: returned object frozen and exposes no mapping reference", () => {
  const db = openDatabase({ dataDir: "./.tmp-m4a" });
  const logger = createLogger({ level: "error", version: "0.1.0" });
  const repo = createIdMappingRepository(db, logger);
  const saved = repo.saveOrGetSeriesMapping({ providerCode: "fixture", nativeKey: "series-1" });
  const resolved = resolveCanonicalEpisodeIdentity(formatEpisodeId(saved.mapping.id, 1, 1), repo);
  assert.equal(Object.isFrozen(resolved), true);
  assert.equal(resolved.mapping, undefined);
  db.close();
});
