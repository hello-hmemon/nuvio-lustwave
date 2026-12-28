import assert from "node:assert/strict";
import test from "node:test";
import { parseCatalogExtraArgs } from "../dist/catalog/index.js";
import { buildManifest } from "../dist/manifest.js";
import {
  dispatchRoute,
  extractValidatedPathname,
  matchRoute,
} from "../dist/router.js";
import { ValidationError } from "../dist/utils/errors.js";
import { createFailClosedSafetyGate } from "../dist/utils/safety-boundary.js";

test("matchRoute matches approved routes and leaves /proxy unregistered", () => {
  assert.equal(matchRoute("/manifest.json")?.kind, "manifest");
  assert.equal(matchRoute("/health")?.kind, "health");
  assert.equal(matchRoute("/catalog/series/lw-catalog.json")?.kind, "catalog");
  assert.equal(
    matchRoute("/catalog/series/lw-catalog/skip=100.json")?.kind,
    "catalog-extras",
  );
  assert.equal(matchRoute("/meta/series/lw:v1:test:1.json")?.kind, "meta");
  assert.equal(
    matchRoute("/stream/series/lw:v1:test:1:s1:e1.json")?.kind,
    "stream",
  );
  assert.equal(matchRoute("/proxy"), undefined);
  assert.equal(matchRoute("/proxy/stream"), undefined);
});

test("extractValidatedPathname blocks traversal, encoded slashes, control chars, and long URLs", () => {
  for (const bad of [
    "/meta/series/..%2fetc.json",
    "/meta/series/a%2Fb.json",
    "/meta/series/a%5cb.json",
    "/meta/series/a%00b.json",
    "/meta/series/../secret.json",
    "/meta/series/a\\b.json",
    "http://evil.example/manifest.json",
  ]) {
    assert.throws(() => extractValidatedPathname(bad), ValidationError);
  }

  assert.throws(
    () => extractValidatedPathname(`/${"a".repeat(2050)}`),
    (err) => err instanceof ValidationError && err.httpStatus === 414,
  );
});

test("parseCatalogExtraArgs parses search, genre, and skip from extraArgs path segment", () => {
  assert.deepEqual(
    parseCatalogExtraArgs("search=hello%20world&genre=Action&skip=100"),
    {
      search: "hello world",
      genre: "Action",
      skip: 100,
    },
  );
  assert.deepEqual(parseCatalogExtraArgs("search=rock%26roll"), {
    search: "rock&roll",
  });
});

test("parseCatalogExtraArgs rejects invalid, duplicate, unknown, or malformed extras", () => {
  for (const bad of [
    "",
    "unknown=1",
    "skip=10&skip=20",
    "skip=-1",
    "skip=abc",
    "skip=10001",
    "noequals",
    "genre=",
    `genre=${"a".repeat(65)}`,
    "search=%20",
    `search=${"a".repeat(201)}`,
    "search=%ZZ",
    "search=bad%0Aline",
    "skip=1&",
  ]) {
    assert.throws(() => parseCatalogExtraArgs(bad), ValidationError);
  }
});

test("ordinary query parameters are NOT parsed as catalog extras and do not override extraArgs", () => {
  const pathnameBase = extractValidatedPathname(
    "/catalog/series/lw-catalog.json?search=foo&genre=Bar&skip=100",
  );
  const baseMatch = matchRoute(pathnameBase);
  assert.equal(baseMatch?.kind, "catalog");

  // Query param with invalid skip must NOT cause 400 on base catalog route
  const pathnameInvalidQuery = extractValidatedPathname(
    "/catalog/series/lw-catalog.json?skip=notanumber&unknown=1",
  );
  const invalidQueryMatch = matchRoute(pathnameInvalidQuery);
  assert.equal(invalidQueryMatch?.kind, "catalog");
  const baseResult = dispatchRoute(invalidQueryMatch, "GET", {
    manifest: buildManifest(),
    safetyGate: createFailClosedSafetyGate(),
    getUptimeSeconds: () => 5,
  });
  assert.equal(baseResult.status, 200);
  assert.deepEqual(baseResult.body, { metas: [] });

  // Query param appended to extraArgs route must NOT override extraArgs segment
  const pathnameOverride = extractValidatedPathname(
    "/catalog/series/lw-catalog/skip=100.json?skip=invalid&search=override",
  );
  const overrideMatch = matchRoute(pathnameOverride);
  assert.equal(overrideMatch?.kind, "catalog-extras");
  assert.equal(overrideMatch.rawExtraArgs, "skip=100");
  const overrideResult = dispatchRoute(overrideMatch, "GET", {
    manifest: buildManifest(),
    safetyGate: createFailClosedSafetyGate(),
    getUptimeSeconds: () => 5,
  });
  assert.equal(overrideResult.status, 200);
  assert.deepEqual(overrideResult.body, { metas: [] });
});
