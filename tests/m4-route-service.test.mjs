import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../dist/db/database.js";
import { createLogger } from "../dist/utils/logger.js";
import { createIdMappingRepository } from "../dist/db/id-mapping-repository.js";
import { formatEpisodeId, formatSeriesId } from "../dist/utils/id-codec.js";
import { createM4FixtureComposition } from "../dist/providers/m4-composition.js";
import { createM4RouteService } from "../dist/providers/m4-route-service.js";

function setup() {
  const db = openDatabase({ dataDir: "./.tmp-m4b" });
  const logger = createLogger({ level: "error", version: "0.1.0" });
  const repo = createIdMappingRepository(db, logger);
  const comp = createM4FixtureComposition(db, logger);
  const route = createM4RouteService();
  const saved = repo.saveOrGetSeriesMapping({ providerCode: "fixture", nativeKey: "series-1" });
  const episodeId = formatEpisodeId(saved.mapping.id, 1, 1);
  return { db, repo, comp, route, seriesId: saved.mapping.id, episodeId };
}

function countedGateway(gateway) {
  const calls = [];
  const releaseCalls = [];
  return {
    calls,
    releaseCalls,
    gateway: {
      getMetadata: (...args) => {
        calls.push("metadata");
        return gateway.getMetadata(...args);
      },
      getEpisodes: (...args) => {
        calls.push("episodes");
        return gateway.getEpisodes(...args);
      },
      releaseAuthorizedPayload: (handle) => {
        releaseCalls.push(handle);
        return gateway.releaseAuthorizedPayload(handle);
      },
    },
  };
}

function assertNoInternalKeys(value, path = "root") {
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) assertNoInternalKeys(value[i], `${path}[${i}]`);
    return;
  }
  const forbidden = [
    "canonicalId",
    "providerCode",
    "nativeKey",
    "parentSeriesId",
    "handle",
    "provenance",
    "consumed",
    "rawBatchDigest",
    "finalNormalizedDigest",
  ];
  for (const key of forbidden) {
    assert.equal(Object.hasOwn(value, key), false, `${path}.${key} must not be exposed`);
  }
  for (const key of Object.keys(value)) {
    assertNoInternalKeys(value[key], `${path}.${key}`);
  }
}

test("m4 2b-1: authorized metadata returns public DTO with no internal keys", async () => {
  const { repo, comp, route, seriesId } = setup();
  const counted = countedGateway(comp.gateway);
  const result = await route.getMetadata(seriesId, repo, counted.gateway, new AbortController().signal);
  assert.equal(result.status, "ok");
  const meta = result.payload;
  assert.equal(meta.type, "series");
  assert.equal(meta.name, "Fixture Series");
  assert.equal(meta.videos.length, 0);
  assertNoInternalKeys(meta);
  assert.equal(counted.releaseCalls.length, 1);
  
});

test("m4 2b-1: authorized episodes returns public DTO with no internal keys", async () => {
  const { repo, comp, route, episodeId } = setup();
  const counted = countedGateway(comp.gateway);
  const result = await route.getEpisodes(episodeId, repo, counted.gateway, new AbortController().signal);
  assert.equal(result.status, "ok");
  assert.equal(result.payload.length, 1);
  const entry = result.payload[0];
  assert.equal(entry.title, "Episode 1");
  assert.equal(entry.season, 1);
  assert.equal(entry.episode, 1);
  assertNoInternalKeys(entry);
  assert.equal(counted.releaseCalls.length, 1);
});

test("m4 2b-1: metadata releases exactly one handle, episodes one per item", async () => {
  const { repo, comp, route, seriesId, episodeId } = setup();
  const counted = countedGateway(comp.gateway);
  await route.getMetadata(seriesId, repo, counted.gateway, new AbortController().signal);
  assert.equal(counted.releaseCalls.length, 1);
  await route.getEpisodes(episodeId, repo, counted.gateway, new AbortController().signal);
  assert.equal(counted.releaseCalls.length, 2);
});

test("m4 2b-1: conflicting provider mapping does not call gateway", async () => {
  const { comp, route } = setup();
  const seriesId = formatSeriesId("fixture", "series-1");
  const badRepo = {
    getById: () => ({ id: seriesId, providerCode: "other", nativeKey: "series-1" }),
  };
  const counted = countedGateway(comp.gateway);
  const result = await route.getMetadata(seriesId, badRepo, counted.gateway, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(counted.calls.length, 0);
});

test("m4 2b-1: conflicting parent mapping does not call gateway", async () => {
  const { comp, route } = setup();
  const seriesId = formatSeriesId("fixture", "series-1");
  const badRepo = {
    getById: () => ({ id: formatSeriesId("fixture", "other"), providerCode: "fixture", nativeKey: "series-1" }),
  };
  const counted = countedGateway(comp.gateway);
  const result = await route.getMetadata(seriesId, badRepo, counted.gateway, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(counted.calls.length, 0);
});

test("m4 2b-1: malformed identity denied without gateway call", async () => {
  const { repo, comp, route } = setup();
  const counted = countedGateway(comp.gateway);
  const result = await route.getMetadata("not-an-id", repo, counted.gateway, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(counted.calls.length, 0);
});

function envelope(payload) {
  return { handle: { __payload: payload, __id: Math.random() }, provenance: {} };
}

function fakeGateway(opts) {
  opts = opts ?? {};
  const releases = [];
  const meta = opts.meta ?? {
    status: "completed",
    item: envelope({ canonicalId: "lw:v1:fixture:s_1", name: "N", poster: "p", description: "d", genres: ["g"], releaseInfo: "r" }),
    batchSummary: {},
  };
  const eps = opts.eps ?? {
    status: "completed",
    items: [
      envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e1", season: 1, episode: 1, title: "E1" }),
      envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e2", season: 1, episode: 2, title: "E2" }),
    ],
    batchSummary: {},
  };
  const reject = opts.reject ?? new Set();
  return {
    releases,
    getMetadata: async () => meta,
    getEpisodes: async () => eps,
    releaseAuthorizedPayload(handle) {
      releases.push(handle);
      if (reject.has(handle)) return { status: "rejected", reason: "already_consumed" };
      return { status: "released", payload: handle.__payload, provenance: {} };
    },
  };
}

function fixtureEnv() {
  const db = openDatabase({ dataDir: "./.tmp-m4b" });
  const logger = createLogger({ level: "error", version: "0.1.0" });
  const repo = createIdMappingRepository(db, logger);
  const saved = repo.saveOrGetSeriesMapping({ providerCode: "fixture", nativeKey: "series-1" });
  return { repo, seriesId: saved.mapping.id, episodeId: formatEpisodeId(saved.mapping.id, 1, 1) };
}

test("m4 lifecycle: multi-item episode batch releases every handle exactly once", async () => {
  const { repo, episodeId } = fixtureEnv();
  const route = createM4RouteService();
  const gw = fakeGateway();
  const result = await route.getEpisodes(episodeId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "ok");
  assert.equal(result.payload.length, 2);
  assert.equal(gw.releases.length, 2);
  assert.equal(new Set(gw.releases).size, 2);
});

test("m4 lifecycle: intermediate release rejection still drains later handles, then denies", async () => {
  const { repo, episodeId } = fixtureEnv();
  const route = createM4RouteService();
  const items = [
    envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e1", season: 1, episode: 1, title: "E1" }),
    envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e2", season: 1, episode: 2, title: "E2" }),
    envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e3", season: 1, episode: 3, title: "E3" }),
  ];
  const gw = fakeGateway({
    eps: { status: "completed", items, batchSummary: {} },
    reject: new Set([items[1].handle]),
  });
  const result = await route.getEpisodes(episodeId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 3);
  assert.equal(new Set(gw.releases).size, 3);
});

test("m4 lifecycle: genuine abort immediately before gateway completion denies and drains", async () => {
  const { repo, seriesId } = fixtureEnv();
  const route = createM4RouteService();
  const ac = new AbortController();
  const releases = [];
  const gw = {
    getMetadata: async (_req, signal) => {
      assert.equal(signal.aborted, false, "gateway must be called while not aborted");
      const completed = {
        status: "completed",
        item: envelope({ canonicalId: "lw:v1:fixture:s_1", name: "N" }),
        batchSummary: {},
      };
      ac.abort();
      return completed;
    },
    getEpisodes: async () => ({ status: "denied", reason: "unused" }),
    releaseAuthorizedPayload(handle) {
      releases.push(handle);
      return { status: "released", payload: handle.__payload, provenance: {} };
    },
  };
  const result = await route.getMetadata(seriesId, repo, gw, ac.signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(releases.length, 1);
});

test("m4 lifecycle: duplicate handle reference releases once, drains others, denies", async () => {
  const { repo, episodeId } = fixtureEnv();
  const route = createM4RouteService();
  const shared = envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e1", season: 1, episode: 1, title: "E1" });
  const gw = fakeGateway({
    eps: {
      status: "completed",
      items: [shared, shared, envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e2", season: 1, episode: 2, title: "E2" })],
      batchSummary: {},
    },
  });
  const result = await route.getEpisodes(episodeId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 2);
  assert.equal(new Set(gw.releases).size, 2);
});

test("m4 lifecycle: throwing own handle getter denies without invoking getter", async () => {
  const { repo, episodeId } = fixtureEnv();
  const route = createM4RouteService();
  let getterInvocations = 0;
  const badEnvelope = {
    get handle() {
      getterInvocations += 1;
      throw new Error("boom");
    },
  };
  const gw = fakeGateway({
    eps: {
      status: "completed",
      items: [badEnvelope, envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e2", season: 1, episode: 2, title: "E2" })],
      batchSummary: {},
    },
  });
  const result = await route.getEpisodes(episodeId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(getterInvocations, 0);
  assert.equal(gw.releases.length, 1);
});

test("m4 lifecycle: throwing proxy trap during inspection denies and drains valid handles", async () => {
  const { repo, episodeId } = fixtureEnv();
  const route = createM4RouteService();
  const trapEnvelope = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error("trap boom");
      },
      getOwnPropertyDescriptor() {
        throw new Error("trap boom");
      },
    },
  );
  const gw = fakeGateway({
    eps: {
      status: "completed",
      items: [trapEnvelope, envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e2", season: 1, episode: 2, title: "E2" })],
      batchSummary: {},
    },
  });
  const result = await route.getEpisodes(episodeId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 1);
});

test("m4 lifecycle: synchronous release throw still drains later handles and denies", async () => {
  const { repo, episodeId } = fixtureEnv();
  const route = createM4RouteService();
  const gw = fakeGateway();
  gw.eps = {
    status: "completed",
    items: [
      envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e1", season: 1, episode: 1, title: "E1" }),
      envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e2", season: 1, episode: 2, title: "E2" }),
    ],
    batchSummary: {},
  };
  gw.releaseAuthorizedPayload = (handle) => {
    gw.releases.push(handle);
    if (gw.releases.length === 1) throw new Error("sync boom");
    return { status: "released", payload: handle.__payload, provenance: {} };
  };
  const result = await route.getEpisodes(episodeId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 2);
});

test("m4 lifecycle: rejected release promise still drains later handles and denies", async () => {
  const { repo, episodeId } = fixtureEnv();
  const route = createM4RouteService();
  const gw = fakeGateway();
  gw.eps = {
    status: "completed",
    items: [
      envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e1", season: 1, episode: 1, title: "E1" }),
      envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e2", season: 1, episode: 2, title: "E2" }),
    ],
    batchSummary: {},
  };
  gw.releaseAuthorizedPayload = (handle) => {
    gw.releases.push(handle);
    if (gw.releases.length === 1) return Promise.reject(new Error("async boom"));
    return Promise.resolve({ status: "released", payload: handle.__payload, provenance: {} });
  };
  const result = await route.getEpisodes(episodeId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 2);
});

test("m4 lifecycle: throwing own result.item accessor denies without promise rejection", async () => {
  const { repo, seriesId } = fixtureEnv();
  const route = createM4RouteService();
  const gw = {
    releases: [],
    getMetadata: async () => ({
      status: "completed",
      get item() {
        throw new Error("item boom");
      },
      batchSummary: {},
    }),
    getEpisodes: async () => ({ status: "denied", reason: "unused" }),
    releaseAuthorizedPayload(handle) {
      gw.releases.push(handle);
      return { status: "released", payload: handle.__payload, provenance: {} };
    },
  };
  const result = await route.getMetadata(seriesId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 0);
});

test("m4 lifecycle: revoked proxy as result.items denies and drains no handles", async () => {
  const { repo, episodeId } = fixtureEnv();
  const route = createM4RouteService();
  const { proxy, revoke } = Proxy.revocable([envelope({ canonicalId: "a", season: 1, episode: 1 })], {});
  revoke();
  const gw = {
    releases: [],
    getMetadata: async () => ({ status: "denied", reason: "unused" }),
    getEpisodes: async () => ({ status: "completed", items: proxy, batchSummary: {} }),
    releaseAuthorizedPayload(handle) {
      gw.releases.push(handle);
      return { status: "released", payload: handle.__payload, provenance: {} };
    },
  };
  const result = await route.getEpisodes(episodeId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 0);
});

test("m4 lifecycle: throwing array iterator while entries reachable drains valid handles and succeeds", async () => {
  const { repo, episodeId } = fixtureEnv();
  const route = createM4RouteService();
  const items = [
    envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e1", season: 1, episode: 1, title: "E1" }),
    envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e2", season: 1, episode: 2, title: "E2" }),
  ];
  const proxyItems = new Proxy(items, {
    get(target, prop, receiver) {
      if (prop === Symbol.iterator) throw new Error("iterator boom");
      return Reflect.get(target, prop, receiver);
    },
  });
  const gw = {
    releases: [],
    getMetadata: async () => ({ status: "denied", reason: "unused" }),
    getEpisodes: async () => ({ status: "completed", items: proxyItems, batchSummary: {} }),
    releaseAuthorizedPayload(handle) {
      gw.releases.push(handle);
      return { status: "released", payload: handle.__payload, provenance: {} };
    },
  };
  const result = await route.getEpisodes(episodeId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "ok");
  assert.equal(result.payload.length, 2);
  assert.equal(gw.releases.length, 2);
  assert.equal(new Set(gw.releases).size, 2);
});

test("m4 lifecycle: missing-handle envelope denies but drains valid handle once", async () => {
  const { repo, episodeId } = fixtureEnv();
  const route = createM4RouteService();
  const gw = fakeGateway({
    eps: {
      status: "completed",
      items: [
        envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e1", season: 1, episode: 1, title: "E1" }),
        { noHandle: true },
        envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e3", season: 1, episode: 3, title: "E3" }),
      ],
      batchSummary: {},
    },
  });
  const result = await route.getEpisodes(episodeId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 2);
  assert.equal(new Set(gw.releases).size, 2);
});

test("m4 lifecycle: stateful item proxy inspected once, only captured handle released", async () => {
  const { repo, seriesId } = fixtureEnv();
  const route = createM4RouteService();
  const primary = { __payload: { canonicalId: "lw:v1:fixture:s_1", name: "N" } };
  const alternate = { __payload: { canonicalId: "lw:v1:fixture:s_X", name: "ALT" } };
  let handleReads = 0;
  const statefulEnvelope = new Proxy(
    {},
    {
      getOwnPropertyDescriptor(target, key) {
        if (key === "handle") {
          handleReads += 1;
          return {
            value: handleReads === 1 ? primary : alternate,
            enumerable: true,
            configurable: true,
            writable: true,
          };
        }
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    },
  );
  const gw = {
    releases: [],
    getMetadata: async () => ({ status: "completed", item: statefulEnvelope, batchSummary: {} }),
    getEpisodes: async () => ({ status: "denied", reason: "unused" }),
    releaseAuthorizedPayload(handle) {
      gw.releases.push(handle);
      return { status: "released", payload: handle.__payload, provenance: {} };
    },
  };
  const result = await route.getMetadata(seriesId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "ok");
  assert.equal(result.payload.name, "N");
  assert.equal(handleReads, 1);
  assert.equal(gw.releases.length, 1);
  assert.equal(gw.releases[0], primary);
  assert.equal(gw.releases.includes(alternate), false);
});

test("m4 lifecycle: hole before valid handle denies but releases valid once", async () => {
  const { repo, episodeId } = fixtureEnv();
  const route = createM4RouteService();
  const valid = envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e2", season: 1, episode: 2, title: "E2" });
  const arr = new Array(2);
  arr[1] = valid;
  const gw = {
    releases: [],
    getMetadata: async () => ({ status: "denied", reason: "unused" }),
    getEpisodes: async () => ({ status: "completed", items: arr, batchSummary: {} }),
    releaseAuthorizedPayload(handle) {
      gw.releases.push(handle);
      return { status: "released", payload: handle.__payload, provenance: {} };
    },
  };
  const result = await route.getEpisodes(episodeId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 1);
  assert.equal(gw.releases[0], valid.handle);
});

test("m4 lifecycle: accessor slot before valid handle never invokes getter, denies, releases valid once", async () => {
  const { repo, episodeId } = fixtureEnv();
  const route = createM4RouteService();
  let getterInvocations = 0;
  const valid = envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e2", season: 1, episode: 2, title: "E2" });
  const arr = new Array(2);
  arr[1] = valid;
  Object.defineProperty(arr, "0", {
    get() {
      getterInvocations += 1;
      return envelope({ canonicalId: "bad" });
    },
    enumerable: true,
    configurable: true,
  });
  const gw = {
    releases: [],
    getMetadata: async () => ({ status: "denied", reason: "unused" }),
    getEpisodes: async () => ({ status: "completed", items: arr, batchSummary: {} }),
    releaseAuthorizedPayload(handle) {
      gw.releases.push(handle);
      return { status: "released", payload: handle.__payload, provenance: {} };
    },
  };
  const result = await route.getEpisodes(episodeId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(getterInvocations, 0);
  assert.equal(gw.releases.length, 1);
  assert.equal(gw.releases[0], valid.handle);
});

test("m4 lifecycle: proxy descriptor trap throws on one index but later valid index drains and denies", async () => {
  const { repo, episodeId } = fixtureEnv();
  const route = createM4RouteService();
  const valid = envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e2", season: 1, episode: 2, title: "E2" });
  const backing = [envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e1", season: 1, episode: 1, title: "E1" }), valid];
  const trapProxy = new Proxy(backing, {
    getOwnPropertyDescriptor(target, key) {
      if (key === "0") throw new Error("trap boom");
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
  const gw = {
    releases: [],
    getMetadata: async () => ({ status: "denied", reason: "unused" }),
    getEpisodes: async () => ({ status: "completed", items: trapProxy, batchSummary: {} }),
    releaseAuthorizedPayload(handle) {
      gw.releases.push(handle);
      return { status: "released", payload: handle.__payload, provenance: {} };
    },
  };
  const result = await route.getEpisodes(episodeId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 1);
  assert.equal(gw.releases[0], valid.handle);
});

test("m4 lifecycle: gateway denied/failed releases no handles and no payload", async () => {
  const { repo, seriesId } = fixtureEnv();
  const route = createM4RouteService();
  const gwDenied = fakeGateway({ meta: { status: "denied", reason: "missing_trust_policy" } });
  const r1 = await route.getMetadata(seriesId, repo, gwDenied, new AbortController().signal);
  assert.equal(r1.status, "denied");
  assert.equal(r1.payload, undefined);
  assert.equal(gwDenied.releases.length, 0);

  const gwFailed = fakeGateway({ meta: { status: "failed", reason: "operation_error" } });
  const r2 = await route.getMetadata(seriesId, repo, gwFailed, new AbortController().signal);
  assert.equal(r2.status, "denied");
  assert.equal(r2.payload, undefined);
  assert.equal(gwFailed.releases.length, 0);
});

test("m4 lifecycle: malformed completed metadata result denies without release", async () => {
  const { repo, seriesId } = fixtureEnv();
  const route = createM4RouteService();
  const gw = fakeGateway({ meta: { status: "completed", item: null, batchSummary: {} } });
  const result = await route.getMetadata(seriesId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 0);
});

test("m4 lifecycle: malformed completed episode result denies without release", async () => {
  const { repo, episodeId } = fixtureEnv();
  const route = createM4RouteService();
  const gw = fakeGateway({ eps: { status: "completed", items: "not-an-array", batchSummary: {} } });
  const result = await route.getEpisodes(episodeId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 0);
});

test("m4 lifecycle: malformed envelope inside batch still releases valid handles exactly once and denies", async () => {
  const { repo, episodeId } = fixtureEnv();
  const route = createM4RouteService();
  const gw = fakeGateway({
    eps: {
      status: "completed",
      items: [
        envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e1", season: 1, episode: 1, title: "E1" }),
        null,
        envelope({ canonicalId: "lw:v1:fixture:s_1:s1:e3", season: 1, episode: 3, title: "E3" }),
      ],
      batchSummary: {},
    },
  });
  const result = await route.getEpisodes(episodeId, repo, gw, new AbortController().signal);
  assert.equal(result.status, "denied");
  assert.equal(result.payload, undefined);
  assert.equal(gw.releases.length, 2);
  assert.equal(new Set(gw.releases).size, 2);
});
