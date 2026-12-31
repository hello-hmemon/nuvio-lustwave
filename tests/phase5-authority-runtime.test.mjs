import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { openDatabase } from "../dist/db/database.js";
import { createIdMappingRepository } from "../dist/db/id-mapping-repository.js";
import { createSafetyDenylistRepository } from "../dist/db/safety-denylist-repository.js";
import { ValidationError } from "../dist/utils/errors.js";
import {
  DEFAULT_PROOF_TTL_MS,
  createAppAuthorityHost,
  invokeWithAbortRace,
  isAllowedEvidenceOriginTuple,
  isAllowedPhaseOperationBoundary,
  validateFinalStreamUrl,
  validateParentChildLinkage,
  validateRawStreamBindingMetadata,
} from "../dist/providers/authority-runtime.js";
import { createProviderTrustPolicy } from "../dist/providers/trust-policy.js";
import { createTrustedProviderRegistry } from "../dist/providers/trusted-registry.js";
import { BLOCKLIST_VERSION } from "../dist/safety/blocklists.js";
import { buildEpisodeId, buildSeriesId } from "../dist/utils/id-codec.js";

const ISO_TIME = "2027-01-01T00:00:00.000Z";

function makeRuntimeHarness(config = {}) {
  const db = openDatabase({ dbPath: ":memory:" });
  const idMappingRepository = createIdMappingRepository(db);
  const denylistRepository = createSafetyDenylistRepository(db);
  let nowMs = config.initialNowMs ?? Date.parse(ISO_TIME);
  const clock = config.clock ?? (() => new Date(nowMs));

  const trustPolicy = createProviderTrustPolicy(
    {
      policyVersion: config.policyVersion ?? "policy_v1",
      defaultTrustLevel: config.defaultTrustLevel ?? "unknown",
      auditedSourceScopes: config.auditedSourceScopes ?? [
        {
          providerCode: "hv",
          operation: "catalog",
          endpointId: "cat-ep",
          categoryId: "adult-cat",
          classification: "adult_only",
          auditRef: "audit_rt_cat_01",
          verifiedAt: ISO_TIME,
        },
        {
          providerCode: "hv",
          operation: "episodes",
          endpointId: "ep-ep",
          categoryId: null,
          classification: "adult_only",
          auditRef: "audit_rt_ep_01",
          verifiedAt: ISO_TIME,
        },
      ],
      directEvidenceApprovals: config.directEvidenceApprovals ?? [
        {
          providerCode: "hv",
          operation: "metadata",
          endpointId: "meta-ep",
          auditRef: "audit_rt_meta_01",
          verifiedAt: ISO_TIME,
        },
      ],
    },
    config.policyEntries ?? [
      { providerCode: "hv", capability: "catalog", enabled: true, trustTier: "standard" },
      { providerCode: "hv", capability: "metadata", enabled: true, trustTier: "standard" },
      { providerCode: "hv", capability: "episodes", enabled: true, trustTier: "standard" },
    ],
  );

  const registry = createTrustedProviderRegistry([
    {
      trustedCode: "hv",
      capabilities: ["catalog", "metadata", "episodes"],
      adapter: {
        code: "hv",
        displayName: "HV",
        catalogProvider: {
          async listCatalog() {
            return {
              items: config.catalogItems ?? [
                { nativeKey: "k1", name: "Item 1" },
                { nativeKey: "k2", name: "Item 2" },
              ],
            };
          },
        },
        metadataProvider: {
          async fetchMetadata(req) {
            return {
              envelope: { providerCode: "hv", nativeSeriesKey: req.nativeKey },
              media: {
                name: "Midnight Series",
                contentFlags: { isAdult: true, ageRating: "R-18" },
                genres: ["Adult"],
              },
            };
          },
        },
        episodesProvider: {
          async fetchEpisodes(req) {
            return {
              envelope: { providerCode: "hv", nativeSeriesKey: req.nativeKey },
              items: [
                { season: 1, episode: 1, title: "Ep 1" },
                { season: 1, episode: 2, title: "Ep 2" },
              ],
            };
          },
        },
      },
    },
  ]);

  const bindings = config.bindings ?? [
    { operation: "catalog", type: "series", catalogId: "main", providerCode: "hv", endpointId: "cat-ep", categoryId: "adult-cat" },
    { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
    { operation: "episodes", providerKey: "hv", providerCode: "hv", endpointId: "ep-ep", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: null },
  ];

  const host = createAppAuthorityHost({
    registry,
    trustPolicy,
    idMappingRepository,
    denylistRepository,
    bindings,
    clock,
  });

  return {
    db,
    idMappingRepository,
    denylistRepository,
    host,
    gateway: host.gateway,
    getNowMs: () => nowMs,
    setNowMs: (ms) => {
      nowMs = ms;
    },
    close: () => db.close(),
  };
}

function makeBaseLinkage() {
  const authorityIds = {
    runtimeInstanceId: "rt-1",
    gatewayInstanceId: "gw-1",
    policyInstanceId: "pol-1",
    registryInstanceId: "reg-1",
  };
  const expectedVersions = {
    policyVersion: "policy_v1",
    blocklistVersion: BLOCKLIST_VERSION,
  };
  const parentId = buildSeriesId("hv", "series-1");
  const childId = buildEpisodeId("hv", "series-1", 1, 2);

  const linkage = {
    ...authorityIds,
    ...expectedVersions,
    providerCode: "hv",
    operation: "episodes",
    endpointId: "ep-ep",
    categoryId: "adult-cat",
    subjectCanonicalId: parentId,
    nativeKey: "series-1",
    decision: "ALLOW",
    eligibilityBasis: "direct_item",
    sourceScopeRef: null,
    approvalRef: "audit_target_a",
    evidenceOrigin: "parent_series_evidence",
    freshPostflight: true,
    consumable: false,
  };

  const child = {
    ...authorityIds,
    ...expectedVersions,
    providerCode: "hv",
    operation: "episodes",
    phase: "episode_item",
    endpointId: "ep-ep",
    categoryId: "adult-cat",
    subjectCanonicalId: childId,
    parentCanonicalId: parentId,
    nativeKey: "series-1",
    season: 1,
    episode: 2,
    eligibilityBasis: "direct_item",
    sourceScopeRef: null,
    approvalRef: "audit_target_a",
    evidenceOrigin: "parent_series_evidence",
    freshPostflight: true,
  };

  return { authorityIds, expectedVersions, parentId, childId, linkage, child };
}

test("AT-18, AT-19: forged ALLOW object and handle from alternate runtime rejected", async () => {
  const h1 = makeRuntimeHarness();
  const h2 = makeRuntimeHarness();
  try {
    assert.deepEqual(h1.gateway.releaseAuthorizedPayload({ decision: "ALLOW" }), {
      status: "rejected",
      reason: "unknown_or_forged_handle",
    });

    const otherRes = await h2.gateway.getCatalog({ type: "series", catalogId: "main" }, new AbortController().signal);
    assert.equal(otherRes.status, "completed");
    assert.deepEqual(h1.gateway.releaseAuthorizedPayload(otherRes.items[0].handle), {
      status: "rejected",
      reason: "unknown_or_forged_handle",
    });
  } finally {
    h1.close();
    h2.close();
  }
});

test("AT-20: proof replay rejected with no eviction after 10k evaluations", async () => {
  const h = makeRuntimeHarness();
  try {
    const res = await h.gateway.getCatalog({ type: "series", catalogId: "main" }, new AbortController().signal);
    assert.equal(res.status, "completed");
    const [first, second] = res.items;

    assert.equal(h.gateway.releaseAuthorizedPayload(first.handle).status, "released");
    for (let i = 0; i < 10_000; i += 1) {
      h.gateway.releaseAuthorizedPayload({ fake: i });
    }
    assert.deepEqual(h.gateway.releaseAuthorizedPayload(first.handle), {
      status: "rejected",
      reason: "already_consumed",
    });
    assert.equal(h.gateway.releaseAuthorizedPayload(second.handle).status, "released");
    assert.deepEqual(h.gateway.releaseAuthorizedPayload(second.handle), {
      status: "rejected",
      reason: "already_consumed",
    });
  } finally {
    h.close();
  }
});

test("AT-21, AT-22, AT-23, AT-24, AT-25, AT-26, AT-27: hints, expiry, getters, concurrency, swapping, deep freeze, batch summary", async () => {
  const h = makeRuntimeHarness({
    catalogItems: [
      { nativeKey: "clean-1", name: "Clean One" },
      { nativeKey: "clean-2", name: "Clean Two" },
      { nativeKey: "unsafe-1", name: "Clean Name", tags: ["lolicon"] },
    ],
  });
  try {
    const res = await h.gateway.getCatalog({ type: "series", catalogId: "main" }, new AbortController().signal);
    assert.equal(res.status, "completed");
    assert.equal(res.items.length, 2);

    // AT-27: batch summary non-authorizing; unsafe item excluded
    assert.equal(res.batchSummary.authorizing, false);
    assert.deepEqual(h.gateway.releaseAuthorizedPayload(res.batchSummary), {
      status: "rejected",
      reason: "batch_summary_non_authorizing",
    });

    const [item1, item2] = res.items;

    // AT-21: wrong hint fails without consuming
    assert.deepEqual(h.gateway.releaseAuthorizedPayload(item1.handle, { endpointId: "wrong" }), {
      status: "rejected",
      reason: "hint_mismatch",
    });

    // AT-23: getter inside hint rejected in Phase A without invocation
    let getterCalls = 0;
    const getterHint = {};
    Object.defineProperty(getterHint, "providerCode", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "hv";
      },
    });
    assert.deepEqual(h.gateway.releaseAuthorizedPayload(item1.handle, getterHint), {
      status: "rejected",
      reason: "invalid_hint",
    });
    assert.equal(getterCalls, 0);

    // AT-24: concurrent duplicate release permits exactly one consumption
    const dual = await Promise.all([
      Promise.resolve().then(() => h.gateway.releaseAuthorizedPayload(item1.handle)),
      Promise.resolve().then(() => h.gateway.releaseAuthorizedPayload(item1.handle)),
    ]);
    assert.equal(dual.filter((r) => r.status === "released").length, 1);
    assert.equal(dual.filter((r) => r.status === "rejected" && r.reason === "already_consumed").length, 1);

    // AT-25: item1 released only item1
    const released1 = dual.find((r) => r.status === "released");
    assert.equal(released1.payload.nativeKey, "clean-1");

    // AT-26: released payload is deeply frozen
    assert.equal(Object.isFrozen(released1.payload), true);
    assert.throws(() => {
      released1.payload.name = "mutated";
    }, TypeError);

    // AT-22: expired handle rejected without consuming
    const origNow = h.getNowMs();
    h.setNowMs(origNow + DEFAULT_PROOF_TTL_MS + 1);
    assert.deepEqual(h.gateway.releaseAuthorizedPayload(item2.handle), {
      status: "rejected",
      reason: "expired",
    });
    h.setNowMs(origNow);
    const rel2 = h.gateway.releaseAuthorizedPayload(item2.handle);
    assert.equal(rel2.status, "released");
    assert.equal(rel2.payload.nativeKey, "clean-2");
  } finally {
    h.close();
  }
});

test("AT-28: validateRawStreamBindingMetadata rejects corrupted metadata without prod hook", () => {
  const validHex = "a".repeat(64);
  assert.equal(
    validateRawStreamBindingMetadata({
      rawItemDigest: validHex,
      rawBatchDigest: validHex,
      streamIndex: 0,
      rawStreamCount: 1,
    }),
    true,
  );
  assert.equal(
    validateRawStreamBindingMetadata({
      rawItemDigest: "bad-hex",
      rawBatchDigest: validHex,
      streamIndex: 0,
      rawStreamCount: 1,
    }),
    false,
  );
  assert.equal(
    validateRawStreamBindingMetadata({
      rawItemDigest: null,
      rawBatchDigest: validHex,
      streamIndex: 0,
      rawStreamCount: 1,
    }),
    false,
  );
  assert.equal(
    validateRawStreamBindingMetadata({
      rawItemDigest: validHex,
      rawBatchDigest: validHex,
      streamIndex: 2,
      rawStreamCount: 2,
    }),
    false,
  );
});

test("AT-39 & AT-47: static scans enforce zero src/safety->providers imports and isolate classifier-test-authority", () => {
  function listTsFiles(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...listTsFiles(full));
      else if (entry.name.endsWith(".ts")) out.push(full);
    }
    return out;
  }

  for (const file of listTsFiles("src/safety")) {
    const content = fs.readFileSync(file, "utf8");
    assert.equal(
      /from\s+["'][^"']*providers/.test(content),
      false,
      `AT-39 violation in ${file}`,
    );
  }

  for (const file of listTsFiles("src")) {
    if (file.endsWith("classifier-test-authority.ts")) continue;
    const content = fs.readFileSync(file, "utf8");
    assert.equal(
      /(?:from\s+["'][^"']*classifier-test-authority|import\s*\(\s*["'][^"']*classifier-test-authority|require\s*\(\s*["'][^"']*classifier-test-authority)/.test(content),
      false,
      `AT-47 violation in ${file}`,
    );
  }
});

test("AT-40, AT-59, AT-60: closed evidence-origin allowlist table enforced identically", () => {
  const valid = [
    ["catalog", "audited_source_scope", "host_audited_scope", "audit_1", null],
    ["catalog", "direct_item", "catalog_response", null, "audit_2"],
    ["search", "audited_source_scope", "host_audited_scope", "audit_3", null],
    ["search", "direct_item", "search_response", null, "audit_4"],
    ["metadata", "audited_source_scope", "host_audited_scope", "audit_5", null],
    ["metadata", "direct_item", "metadata_response", null, "audit_6"],
    ["episodes", "audited_source_scope", "host_audited_scope", "audit_7", null],
    ["episodes", "direct_item", "parent_series_evidence", null, "audit_8"],
    ["streams", "audited_source_scope", "host_audited_scope", "audit_9", null],
    ["streams", "direct_item", "parent_series_evidence", null, "audit_10"],
  ];
  for (const [operation, eligibilityBasis, evidenceOrigin, sourceScopeRef, approvalRef] of valid) {
    assert.deepEqual(
      isAllowedEvidenceOriginTuple({ operation, eligibilityBasis, evidenceOrigin, sourceScopeRef, approvalRef }),
      { ok: true },
    );
  }

  // AT-59: unknown/malformed origins
  for (const badOrigin of ["unknown", "", " HOST_AUDITED_SCOPE", 123, null]) {
    assert.deepEqual(
      isAllowedEvidenceOriginTuple({
        operation: "catalog",
        eligibilityBasis: "audited_source_scope",
        evidenceOrigin: badOrigin,
        sourceScopeRef: "audit_1",
        approvalRef: null,
      }),
      { ok: false, reason: "invalid_evidence_origin" },
    );
  }

  // AT-60: metadata transfer forbidden on target ops + cross-op + inconsistent tuples
  assert.deepEqual(
    isAllowedEvidenceOriginTuple({
      operation: "episodes",
      eligibilityBasis: "direct_item",
      evidenceOrigin: "metadata_response",
      sourceScopeRef: null,
      approvalRef: "audit_1",
    }),
    { ok: false, reason: "metadata_transfer_forbidden" },
  );
  assert.deepEqual(
    isAllowedEvidenceOriginTuple({
      operation: "streams",
      eligibilityBasis: "direct_item",
      evidenceOrigin: "metadata_response",
      sourceScopeRef: null,
      approvalRef: "audit_1",
    }),
    { ok: false, reason: "metadata_transfer_forbidden" },
  );
  assert.deepEqual(
    isAllowedEvidenceOriginTuple({
      operation: "catalog",
      eligibilityBasis: "direct_item",
      evidenceOrigin: "search_response",
      sourceScopeRef: null,
      approvalRef: "audit_1",
    }),
    { ok: false, reason: "invalid_evidence_origin" },
  );
  assert.deepEqual(
    isAllowedEvidenceOriginTuple({
      operation: "catalog",
      eligibilityBasis: "audited_source_scope",
      evidenceOrigin: "host_audited_scope",
      sourceScopeRef: "audit_1",
      approvalRef: "audit_2",
    }),
    { ok: false, reason: "invalid_evidence_origin" },
  );
  assert.deepEqual(
    isAllowedEvidenceOriginTuple({
      operation: "catalog",
      eligibilityBasis: "direct_item",
      evidenceOrigin: "catalog_response",
      sourceScopeRef: undefined,
      approvalRef: "audit_1",
    }),
    { ok: false, reason: "invalid_evidence_origin" },
  );
});

test("AT-43: Proxy trap attempting re-entrant release rejected in Phase A", async () => {
  const h = makeRuntimeHarness();
  try {
    const res = await h.gateway.getCatalog({ type: "series", catalogId: "main" }, new AbortController().signal);
    const handle = res.items[0].handle;
    let reentered = false;
    let innerResult;
    const proxyHint = new Proxy(
      { providerCode: "hv" },
      {
        ownKeys() {
          reentered = true;
          innerResult = h.gateway.releaseAuthorizedPayload(handle);
          throw new Error("trap");
        },
      },
    );
    const outerResult = h.gateway.releaseAuthorizedPayload(handle, proxyHint);
    const replayResult = h.gateway.releaseAuthorizedPayload(handle);
    assert.equal(reentered, true);
    assert.deepEqual(outerResult, {
      status: "rejected",
      reason: "invalid_hint",
    });
    const releasedCount = [innerResult, outerResult, replayResult].filter(
      (r) => r?.status === "released",
    ).length;
    assert.ok(releasedCount <= 1, `expected at most 1 release, got ${releasedCount}`);
    assert.deepEqual(replayResult, {
      status: "rejected",
      reason: "already_consumed",
    });
  } finally {
    h.close();
  }
});

test("AT-44: TTL boundary inclusive checks and distinct clock_skew", async () => {
  const h = makeRuntimeHarness();
  try {
    const t0 = h.getNowMs();
    const res = await h.gateway.getCatalog({ type: "series", catalogId: "main" }, new AbortController().signal);
    const handle = res.items[0].handle;

    h.setNowMs(t0 - 1);
    assert.deepEqual(h.gateway.releaseAuthorizedPayload(handle), { status: "rejected", reason: "clock_skew" });

    h.setNowMs(t0 + DEFAULT_PROOF_TTL_MS + 1);
    assert.deepEqual(h.gateway.releaseAuthorizedPayload(handle), { status: "rejected", reason: "expired" });

    // Inclusive boundary succeeds (previous failures did not consume)
    h.setNowMs(t0 + DEFAULT_PROOF_TTL_MS);
    assert.equal(h.gateway.releaseAuthorizedPayload(handle).status, "released");
  } finally {
    h.close();
  }
});

test("AT-45: non-consumable ParentLinkageHandle survives child releases after metaHandle consumed", async () => {
  const h = makeRuntimeHarness();
  try {
    h.idMappingRepository.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "s45", safetyStatus: "UNKNOWN" });
    const metaRes = await h.gateway.getMetadata({ providerCode: "hv", nativeKey: "s45" }, new AbortController().signal);
    assert.equal(metaRes.status, "completed");
    assert.equal(h.gateway.releaseAuthorizedPayload(metaRes.item.handle).status, "released");
    assert.deepEqual(h.gateway.releaseAuthorizedPayload(metaRes.item.handle), {
      status: "rejected",
      reason: "already_consumed",
    });

    const epRes = await h.gateway.getEpisodes({ providerCode: "hv", nativeKey: "s45" }, new AbortController().signal);
    assert.equal(epRes.status, "completed");
    assert.equal(epRes.items.length, 2);
    assert.equal(h.gateway.releaseAuthorizedPayload(epRes.items[0].handle).status, "released");
    assert.equal(h.gateway.releaseAuthorizedPayload(epRes.items[1].handle).status, "released");
  } finally {
    h.close();
  }
});

test("AT-51..AT-58 & AT-61: validateParentChildLinkage rejects every adversarial mismatch", () => {
  const { authorityIds, expectedVersions, linkage, child } = makeBaseLinkage();
  assert.deepEqual(validateParentChildLinkage(linkage, child, authorityIds, expectedVersions), { ok: true });

  // AT-51: approvalRef mismatch / missing / malformed
  assert.equal(validateParentChildLinkage(linkage, { ...child, approvalRef: "audit_target_b" }, authorityIds, expectedVersions).ok, false);
  assert.equal(validateParentChildLinkage(linkage, { ...child, approvalRef: null }, authorityIds, expectedVersions).ok, false);
  assert.equal(validateParentChildLinkage(linkage, { ...child, approvalRef: "secret123" }, authorityIds, expectedVersions).ok, false);

  // AT-52: different endpointId
  assert.deepEqual(validateParentChildLinkage(linkage, { ...child, endpointId: "other-ep" }, authorityIds, expectedVersions), {
    ok: false,
    reason: "parent_linkage_invalid",
  });

  // AT-53: different categoryId incl. null vs string
  assert.deepEqual(validateParentChildLinkage(linkage, { ...child, categoryId: null }, authorityIds, expectedVersions), {
    ok: false,
    reason: "parent_linkage_invalid",
  });

  // AT-54: mismatched providerCode
  assert.deepEqual(validateParentChildLinkage(linkage, { ...child, providerCode: "other" }, authorityIds, expectedVersions), {
    ok: false,
    reason: "parent_linkage_invalid",
  });

  // AT-55: mismatched eligibilityBasis
  assert.equal(validateParentChildLinkage(linkage, { ...child, eligibilityBasis: "audited_source_scope" }, authorityIds, expectedVersions).ok, false);

  // AT-56: mismatched/missing/malformed sourceScopeRef on audited_source_scope
  const scopeLinkage = { ...linkage, eligibilityBasis: "audited_source_scope", evidenceOrigin: "host_audited_scope", sourceScopeRef: "audit_scope_a", approvalRef: null };
  const scopeChild = { ...child, eligibilityBasis: "audited_source_scope", evidenceOrigin: "host_audited_scope", sourceScopeRef: "audit_scope_a", approvalRef: null };
  assert.deepEqual(validateParentChildLinkage(scopeLinkage, scopeChild, authorityIds, expectedVersions), { ok: true });
  assert.equal(validateParentChildLinkage(scopeLinkage, { ...scopeChild, sourceScopeRef: "audit_scope_b" }, authorityIds, expectedVersions).ok, false);
  assert.equal(validateParentChildLinkage(scopeLinkage, { ...scopeChild, approvalRef: "audit_extra" }, authorityIds, expectedVersions).ok, false);

  // AT-57: incorrect parent subject identity
  assert.deepEqual(validateParentChildLinkage(linkage, { ...child, parentCanonicalId: buildSeriesId("hv", "other") }, authorityIds, expectedVersions), {
    ok: false,
    reason: "parent_linkage_invalid",
  });

  // AT-58: incorrect episode coordinates
  assert.deepEqual(validateParentChildLinkage(linkage, { ...child, episode: 99 }, authorityIds, expectedVersions), {
    ok: false,
    reason: "coordinates_mismatch",
  });
  assert.deepEqual(validateParentChildLinkage(linkage, { ...child, subjectCanonicalId: child.parentCanonicalId }, authorityIds, expectedVersions), {
    ok: false,
    reason: "coordinates_mismatch",
  });

  // AT-61: policyVersion and blocklistVersion mismatch
  assert.deepEqual(validateParentChildLinkage(linkage, { ...child, policyVersion: "policy_v2" }, authorityIds, expectedVersions), {
    ok: false,
    reason: "policy_version_mismatch",
  });
  assert.deepEqual(validateParentChildLinkage(linkage, { ...child, blocklistVersion: "other_bl" }, authorityIds, expectedVersions), {
    ok: false,
    reason: "policy_version_mismatch",
  });
});

test("AT-62: invokeWithAbortRace uses native EventTarget listener methods and cleans up on all exits", async () => {
  function spySignal() {
    const ac = new AbortController();
    let overrideCalls = 0;
    ac.signal.addEventListener = () => {
      overrideCalls += 1;
    };
    ac.signal.removeEventListener = () => {
      overrideCalls += 1;
    };
    return { ac, getOverrideCalls: () => overrideCalls };
  }

  // (a) fulfilled
  const s1 = spySignal();
  assert.deepEqual(await invokeWithAbortRace(s1.ac.signal, async () => 42), { ok: true, value: 42 });
  assert.equal(s1.getOverrideCalls(), 0);

  // (b) rejected (non-abort)
  const s2 = spySignal();
  assert.deepEqual(await invokeWithAbortRace(s2.ac.signal, async () => { throw new Error("boom"); }), { ok: false, reason: "operation_error" });
  assert.equal(s2.getOverrideCalls(), 0);

  // (c) aborted mid-flight
  const s3 = spySignal();
  const pending = invokeWithAbortRace(s3.ac.signal, () => new Promise(() => {}));
  setTimeout(() => s3.ac.abort(), 10);
  assert.deepEqual(await pending, { ok: false, reason: "cancellation" });
  assert.equal(s3.getOverrideCalls(), 0);

  // (d) synchronous throw
  const s4 = spySignal();
  assert.deepEqual(await invokeWithAbortRace(s4.ac.signal, () => { throw new Error("sync"); }), { ok: false, reason: "operation_error" });
  assert.equal(s4.getOverrideCalls(), 0);

  // (e) spoofed AbortError with aborted === false
  const s5 = spySignal();
  assert.deepEqual(
    await invokeWithAbortRace(s5.ac.signal, async () => {
      const e = new Error("spoof");
      e.name = "AbortError";
      throw e;
    }),
    { ok: false, reason: "operation_error" },
  );
  assert.equal(s5.getOverrideCalls(), 0);
});

test("AT-63: runtime replacement invalidates old facade and handles with new policyVersion", async () => {
  const h1 = makeRuntimeHarness({ policyVersion: "policy_v1" });
  const h2 = makeRuntimeHarness({ policyVersion: "policy_v2" });
  try {
    const r1 = await h1.gateway.getCatalog({ type: "series", catalogId: "main" }, new AbortController().signal);
    assert.equal(r1.status, "completed");
    assert.equal(r1.items[0].provenance.policyVersion, "policy_v1");

    // Atomic swap + invalidate old host
    h1.host.invalidate();
    assert.equal(h1.host.isActive(), false);
    assert.deepEqual(await h1.gateway.getCatalog({ type: "series", catalogId: "main" }, new AbortController().signal), {
      status: "denied",
      reason: "runtime_invalidated",
    });
    assert.deepEqual(h1.gateway.releaseAuthorizedPayload(r1.items[0].handle), {
      status: "rejected",
      reason: "runtime_invalidated",
    });

    const r2 = await h2.gateway.getCatalog({ type: "series", catalogId: "main" }, new AbortController().signal);
    assert.equal(r2.status, "completed");
    assert.equal(r2.items[0].provenance.policyVersion, "policy_v2");
    assert.equal(h2.gateway.releaseAuthorizedPayload(r2.items[0].handle).status, "released");
  } finally {
    h1.close();
    h2.close();
  }
});

test("AT-65: validateFinalStreamUrl enforces HTTPS default, explicit HTTP allowlist, and authority/control checks", () => {
  assert.equal(validateFinalStreamUrl("https://cdn.example/v.m3u8").ok, true);
  assert.equal(validateFinalStreamUrl("http://cdn.example/v.m3u8").ok, false);
  assert.equal(
    validateFinalStreamUrl("http://cdn.example/v.m3u8", { allowedHttpHosts: ["cdn.example"] }).ok,
    true,
  );
  for (const bad of [
    "javascript:alert(1)",
    "data:text/plain,hi",
    "file:///etc/passwd",
    "ftp://cdn.example/v.m3u8",
    "rtmp://cdn.example/live",
    "https://u:p@cdn.example/v.m3u8",
    "https://cdn.example/v\n.m3u8",
    "https://cdn.example/v\x00.m3u8",
    "",
    "   ",
    `https://cdn.example/${"a".repeat(2048)}`,
  ]) {
    assert.equal(validateFinalStreamUrl(bad).ok, false, `expected invalid URL: ${JSON.stringify(bad)}`);
  }
});

test("AT-67: isAllowedPhaseOperationBoundary enforces exact 1-to-1 phase, operation, and boundary", () => {
  const valid = [
    ["catalog_item", "catalog", "catalog"],
    ["search_item", "search", "search"],
    ["metadata", "metadata", "metadata"],
    ["episode_item", "episodes", "episodes"],
    ["stream_item", "streams", "streams"],
  ];
  for (const [phase, op, boundary] of valid) {
    assert.equal(isAllowedPhaseOperationBoundary(phase, op, boundary), true);
  }
  assert.equal(isAllowedPhaseOperationBoundary("catalog_item", "search", "search"), false);
  assert.equal(isAllowedPhaseOperationBoundary("episode_item", "episodes", "metadata"), false);
  assert.equal(isAllowedPhaseOperationBoundary("stream_item", "episodes", "streams"), false);
  assert.equal(isAllowedPhaseOperationBoundary("unknown", "catalog", "catalog"), false);
});

test("P2-1: episodes/streams binding mismatched metadataEndpointId vs registered Metadata binding throws ValidationError", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  const idMappingRepository = createIdMappingRepository(db);
  const denylistRepository = createSafetyDenylistRepository(db);
  try {
    assert.throws(() => createAppAuthorityHost({
      registry: createTrustedProviderRegistry([]),
      trustPolicy: createProviderTrustPolicy({ policyVersion: "policy_v1", defaultTrustLevel: "unknown", auditedSourceScopes: [], directEvidenceApprovals: [] }, []),
      idMappingRepository,
      denylistRepository,
      bindings: [
        { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
        { operation: "episodes", providerKey: "hv", providerCode: "hv", endpointId: "ep-ep", categoryId: null, metadataEndpointId: "WRONG-ep", metadataCategoryId: null },
      ],
    }), ValidationError);
  } finally {
    db.close();
  }
});

test("P2-1: episodes/streams binding mismatched metadataCategoryId vs registered Metadata binding throws ValidationError", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  const idMappingRepository = createIdMappingRepository(db);
  const denylistRepository = createSafetyDenylistRepository(db);
  try {
    assert.throws(() => createAppAuthorityHost({
      registry: createTrustedProviderRegistry([]),
      trustPolicy: createProviderTrustPolicy({ policyVersion: "policy_v1", defaultTrustLevel: "unknown", auditedSourceScopes: [], directEvidenceApprovals: [] }, []),
      idMappingRepository,
      denylistRepository,
      bindings: [
        { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: "old-cat" },
        { operation: "episodes", providerKey: "hv", providerCode: "hv", endpointId: "ep-ep", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: "WRONG-cat" },
      ],
    }), ValidationError);
  } finally {
    db.close();
  }
});

test("P2-2: releaseAuthorizedPayload with invalid hint and broken clock returns invalid_hint (not clock_error)", async () => {
  const db = openDatabase({ dbPath: ":memory:" });
  const idMappingRepository = createIdMappingRepository(db);
  const denylistRepository = createSafetyDenylistRepository(db);
  const clock = () => new Date("not-a-date");
  const host = createAppAuthorityHost({
    registry: createTrustedProviderRegistry([]),
    trustPolicy: createProviderTrustPolicy({ policyVersion: "policy_v1", defaultTrustLevel: "unknown", auditedSourceScopes: [], directEvidenceApprovals: [] }, []),
    idMappingRepository,
    denylistRepository,
    bindings: [],
    clock,
  });
  try {
    const result = await host.gateway.releaseAuthorizedPayload(undefined, "garbage");
    assert.equal(result.reason, "invalid_hint", `Expected invalid_hint, got ${result.reason}`);
  } finally {
    host.invalidate();
    db.close();
  }
});

test("P2-3: createAppAuthorityHost without denylistRepository throws ValidationError", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  const idMappingRepository = createIdMappingRepository(db);
  try {
    assert.throws(() => createAppAuthorityHost({
      registry: createTrustedProviderRegistry([]),
      trustPolicy: createProviderTrustPolicy({ policyVersion: "policy_v1", defaultTrustLevel: "unknown", auditedSourceScopes: [], directEvidenceApprovals: [] }, []),
      idMappingRepository,
      bindings: [],
    }), ValidationError);
  } finally {
    db.close();
  }
});

test("P2-1: episodes/streams binding matching metadataEndpointId/metadataCategoryId to registered Metadata binding constructs successfully", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  const idMappingRepository = createIdMappingRepository(db);
  const denylistRepository = createSafetyDenylistRepository(db);
  try {
    const host = createAppAuthorityHost({
      registry: createTrustedProviderRegistry([]),
      trustPolicy: createProviderTrustPolicy({ policyVersion: "policy_v1", defaultTrustLevel: "unknown", auditedSourceScopes: [], directEvidenceApprovals: [] }, []),
      idMappingRepository,
      denylistRepository,
      bindings: [
        { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
        { operation: "episodes", providerKey: "hv", providerCode: "hv", endpointId: "ep-ep", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: null },
      ],
    });
    assert.equal(typeof host.gateway.getCatalog, "function");
    host.invalidate();
  } finally {
    db.close();
  }
});

function p2HostWithBindings(bindings) {
  const db = openDatabase({ dbPath: ":memory:" });
  const idMappingRepository = createIdMappingRepository(db);
  const denylistRepository = createSafetyDenylistRepository(db);
  try {
    return createAppAuthorityHost({
      registry: createTrustedProviderRegistry([]),
      trustPolicy: createProviderTrustPolicy({ policyVersion: "policy_v1", defaultTrustLevel: "unknown", auditedSourceScopes: [], directEvidenceApprovals: [] }, []),
      idMappingRepository,
      denylistRepository,
      bindings,
    });
  } finally {
    db.close();
  }
}

test("P2-1: episodes target binding with no registered Metadata binding is rejected", () => {
  assert.throws(() => p2HostWithBindings([
    { operation: "episodes", providerKey: "hv", providerCode: "hv", endpointId: "ep-ep", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: null },
  ]), ValidationError);
});

test("P2-1: streams target binding with no registered Metadata binding is rejected", () => {
  assert.throws(() => p2HostWithBindings([
    { operation: "streams", providerKey: "hv", providerCode: "hv", endpointId: "st-ep", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: null },
  ]), ValidationError);
});

test("P2-1: episodes binding before matching Metadata binding is accepted", () => {
  assert.doesNotThrow(() => p2HostWithBindings([
    { operation: "episodes", providerKey: "hv", providerCode: "hv", endpointId: "ep-ep", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: null },
    { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
  ]));
});

test("P2-1: streams binding before matching Metadata binding is accepted", () => {
  assert.doesNotThrow(() => p2HostWithBindings([
    { operation: "streams", providerKey: "hv", providerCode: "hv", endpointId: "st-ep", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: null },
    { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
  ]));
});

test("P2-1: target-first episodes binding with endpoint mismatch is rejected", () => {
  assert.throws(() => p2HostWithBindings([
    { operation: "episodes", providerKey: "hv", providerCode: "hv", endpointId: "ep-ep", categoryId: null, metadataEndpointId: "WRONG-ep", metadataCategoryId: null },
    { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
  ]), ValidationError);
});

test("P2-1: target-first streams binding with category mismatch is rejected", () => {
  assert.throws(() => p2HostWithBindings([
    { operation: "streams", providerKey: "hv", providerCode: "hv", endpointId: "st-ep", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: "WRONG-cat" },
    { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: "old-cat" },
  ]), ValidationError);
});

test("P2-1: matching null categories accepted (target-first and metadata-first)", () => {
  assert.doesNotThrow(() => p2HostWithBindings([
    { operation: "episodes", providerKey: "hv", providerCode: "hv", endpointId: "ep-ep", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: null },
    { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
  ]));
  assert.doesNotThrow(() => p2HostWithBindings([
    { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
    { operation: "episodes", providerKey: "hv", providerCode: "hv", endpointId: "ep-ep", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: null },
  ]));
});

test("P2-1: null/non-null category mismatch rejected in both directions", () => {
  assert.throws(() => p2HostWithBindings([
    { operation: "episodes", providerKey: "hv", providerCode: "hv", endpointId: "ep-ep", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: null },
    { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: "some-cat" },
  ]), ValidationError);
  assert.throws(() => p2HostWithBindings([
    { operation: "episodes", providerKey: "hv", providerCode: "hv", endpointId: "ep-ep", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: "some-cat" },
    { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
  ]), ValidationError);
});
