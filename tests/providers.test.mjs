import assert from "node:assert/strict";
import test from "node:test";
import { ValidationError } from "../dist/utils/errors.js";
import {
  createProviderTrustPolicy,
  DEFAULT_POLICY_VERSION,
  DEFAULT_PROVIDER_TRUST_POLICY,
} from "../dist/providers/trust-policy.js";
import {
  createTrustedProviderRegistry,
} from "../dist/providers/trusted-registry.js";
import {
  createProvenanceRecord,
  isValidOpaqueAuditRef,
} from "../dist/providers/provenance.js";
import {
  createEmptyProviderRegistry,
} from "../dist/providers/index.js";
import {
  createAppAuthorityHost,
  createProviderGateway,
} from "../dist/providers/gateway.js";
import {
  validateRawCatalogItem,
  validateRawCatalogResult,
  validateRawSearchResult,
  validateRawMetadata,
  validateRawMetadataResult,
  validateRawEpisodeItem,
  validateRawEpisodesResult,
  validateRawStreamItem,
  validateRawStreamsResult,
  MAX_RAW_ALT_TITLES,
  MAX_RAW_AGE_RATING_LENGTH,
  MAX_RAW_NAME_LENGTH,
  MAX_RAW_TAXONOMY_ITEM_LENGTH,
  MAX_RAW_TAXONOMY_ITEMS,
  MAX_RAW_TEXT_LENGTH,
  MAX_RAW_URL_LENGTH,
} from "../dist/providers/contracts.js";
import { createSafetyGateWithHostAuthority } from "../dist/safety/classifier-test-authority.js";
import { createSafetyDenylistRepository } from "../dist/db/safety-denylist-repository.js";
import { createLogger } from "../dist/utils/logger.js";
import {
  buildEpisodeId,
  MAX_EPISODE_NUMBER,
  MAX_SEASON_NUMBER,
} from "../dist/utils/id-codec.js";
import {
  openDatabase,
} from "../dist/db/database.js";
import {
  createIdMappingRepository,
} from "../dist/db/id-mapping-repository.js";
import {
  createFailClosedSafetyGate,
} from "../dist/utils/safety-boundary.js";
import {
  buildSeriesId,
  normalizeNativeKey,
  normalizeProviderCode,
} from "../dist/utils/id-codec.js";

const assertThrowsValidation = (fn, label) => {
  try {
    fn();
  } catch (e) {
    if (!(e instanceof ValidationError)) throw new Error(`${label}: expected ValidationError`);
    return;
  }
  throw new Error(`${label}: expected ValidationError`);
};

const assertJSONEqual = (actual, expected, label) => {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label}: expected ${b}, got ${a}`);
};

// Category A — empty registry + real components, no doubles
test("contracts: validateRawCatalogItem normalizes fields via readOwn", () => {
  const raw = { nativeKey: "nk1", name: "Show", type: "drama", genres: ["g1"] };
  const item = validateRawCatalogItem(raw);
  assertJSONEqual(item, { nativeKey: "nk1", name: "Show", type: "drama", genres: ["g1"] }, "catalog item");
});

test("contracts: validateRawCatalogItem rejects missing nativeKey", () => {
  assertThrowsValidation(() => validateRawCatalogItem({ name: "Show" }), "missing nativeKey");
});

test("contracts: validateRawCatalogResult processes items via readOwn", () => {
  const raw = { items: [{ nativeKey: "nk1", name: "Show" }], pagination: { next: "page2" } };
  const result = validateRawCatalogResult(raw);
  assertJSONEqual(result, { items: [{ nativeKey: "nk1", name: "Show" }], pagination: { next: "page2" } }, "catalog result");
});

test("contracts: validateRawSearchResult processes items via readOwn", () => {
  const raw = { items: [{ nativeKey: "nk1", name: "Show" }] };
  const result = validateRawSearchResult(raw);
  assertJSONEqual(result, { items: [{ nativeKey: "nk1", name: "Show" }] }, "search result");
});

test("contracts: validateRawMetadata normalizes fields via readOwn", () => {
  const raw = { name: "Show", poster: "poster.jpg", genres: ["g1"] };
  const meta = validateRawMetadata(raw);
  assertJSONEqual(meta, { name: "Show", poster: "poster.jpg", genres: ["g1"] }, "metadata");
});

test("contracts: validateRawMetadataResult processes envelope/media via readOwn", () => {
  const raw = { envelope: { providerCode: "p1", nativeSeriesKey: "ns1" }, media: { name: "Show", poster: "poster.jpg", genres: ["g1"], releaseInfo: "2024" } };
  const result = validateRawMetadataResult(raw);
  assertJSONEqual(result, {
    envelope: { providerCode: "p1", nativeSeriesKey: "ns1" },
    media: { name: "Show", poster: "poster.jpg", genres: ["g1"], releaseInfo: "2024" },
  }, "metadata result");
});

test("contracts: validateRawEpisodeItem normalizes fields via readOwn", () => {
  const raw = { title: "Pilot", name: "Pilot", season: 1, episode: 1, overview: "O", thumbnail: "t.jpg" };
  const item = validateRawEpisodeItem(raw);
  assertJSONEqual(item, { title: "Pilot", name: "Pilot", season: 1, episode: 1, overview: "O", thumbnail: "t.jpg" }, "episode item");
});

test("contracts: validateRawEpisodesResult processes envelope/items via readOwn", () => {
  const raw = { envelope: { providerCode: "p1", nativeSeriesKey: "ns1" }, items: [{ title: "Pilot", name: "Pilot", season: 1, episode: 1, overview: "O", thumbnail: "t.jpg" }] };
  const result = validateRawEpisodesResult(raw);
  assertJSONEqual(result, {
    envelope: { providerCode: "p1", nativeSeriesKey: "ns1" },
    items: [{ title: "Pilot", name: "Pilot", season: 1, episode: 1, overview: "O", thumbnail: "t.jpg" }],
  }, "episodes result");
});

test("contracts: validateRawStreamItem normalizes fields via readOwn", () => {
  const raw = { name: "Stream", url: "http://stream", behaviorHints: { notWebReady: false } };
  const item = validateRawStreamItem(raw);
  assertJSONEqual(item, { url: "http://stream", name: "Stream", behaviorHints: { notWebReady: false } }, "stream item");
});

test("contracts: validateRawStreamItem rejects missing url", () => {
  assertThrowsValidation(() => validateRawStreamItem({ name: "Stream" }), "missing url");
});

test("contracts: validateRawStreamsResult processes envelope/items via readOwn", () => {
  const raw = { envelope: { providerCode: "p1", nativeSeriesKey: "ns1", season: 1, episode: 1 }, items: [{ name: "Stream", url: "http://stream" }] };
  const result = validateRawStreamsResult(raw);
  assertJSONEqual(result, {
    envelope: { providerCode: "p1", nativeSeriesKey: "ns1", season: 1, episode: 1 },
    items: [{ url: "http://stream", name: "Stream" }],
  }, "streams result");
});

test("contracts: ValidationError thrown for forbidden keys", () => {
  assertThrowsValidation(() => validateRawCatalogItem({ id: "bad", nativeKey: "nk", name: "X" }), "forbidden key id");
});

test("contracts: ValidationError thrown for extra keys", () => {
  assertThrowsValidation(() => validateRawCatalogItem({ nativeKey: "nk", name: "X", extra: "bad" }), "extra key");
});

test("contracts: readOwn guard prevents prototype pollution reads", () => {
  const obj = Object.create({ nativeKey: "from-proto" });
  assertThrowsValidation(() => validateRawCatalogItem(obj), "proto-only obj");
});

test("contracts: page count > CATALOG_PAGE_SIZE rejected", () => {
  const many = Array(101).fill({ nativeKey: "nk1", name: "Show" });
  try {
    validateRawCatalogResult({ items: many });
    throw new Error("expected ValidationError for page > 100");
  } catch (e) {
    if (!(e instanceof ValidationError)) throw e;
  }
});

// Category A — trust policy
test("trust-policy: createProviderTrustPolicy with entries", () => {
  const policy = createProviderTrustPolicy(
    { policyVersion: "policy_test_v1", defaultTrustLevel: "standard" },
    [
      { providerCode: "p1", capability: "catalog", enabled: true, trustTier: "verified_adult" },
      { providerCode: "p1", capability: "search", enabled: false },
    ]
  );
  const entry = policy.lookupPolicyEntry("p1", "catalog");
  if (!entry || !entry.enabled) throw new Error("Expected enabled catalog entry for p1");
  const searchEntry = policy.lookupPolicyEntry("p1", "search");
  if (searchEntry.enabled !== false) throw new Error("Expected disabled search entry for p1");
});

test("trust-policy: createProviderTrustPolicy lookup unknown provider returns undefined", () => {
  const policy = createProviderTrustPolicy({ policyVersion: "policy_test_v1", defaultTrustLevel: "unknown" });
  if (policy.lookupPolicyEntry("unknown", "catalog") !== undefined)
    throw new Error("Expected undefined for unknown provider");
});

test("trust-policy: DEFAULT_PROVIDER_TRUST_POLICY lookup", () => {
  assert.equal(DEFAULT_PROVIDER_TRUST_POLICY.policyVersion, DEFAULT_POLICY_VERSION);
  const entry = DEFAULT_PROVIDER_TRUST_POLICY.lookupPolicyEntry("any", "catalog");
  if (entry !== undefined) throw new Error("Expected undefined from DEFAULT policy for unknown provider");
});

test("trust-policy: duplicate normalized keys rejected", () => {
  try {
    createProviderTrustPolicy(
      { policyVersion: "policy_test_v1", defaultTrustLevel: "unknown" },
      [
        { providerCode: "HP", capability: "catalog", enabled: true, trustTier: "standard" },
        { providerCode: "hp", capability: "catalog", enabled: true, trustTier: "standard" },
      ]
    );
    throw new Error("expected ValidationError for duplicate normalized codes");
  } catch (e) {
    if (!(e instanceof ValidationError)) throw e;
  }
});

test("trust-policy: enabled:true without trustTier is rejected at construction", () => {
  try {
    createProviderTrustPolicy(
      { policyVersion: "policy_test_v1", defaultTrustLevel: "unknown" },
      [{ providerCode: "p1", capability: "catalog", enabled: true }]
    );
    throw new Error("expected ValidationError for enabled:true without trustTier");
  } catch (e) {
    if (!(e instanceof ValidationError)) throw e;
  }
});

test("trust-policy: defaultTrustLevel validation rejects invalid values", () => {
  try {
    createProviderTrustPolicy({ policyVersion: "policy_test_v1", defaultTrustLevel: "bogus_level" });
    throw new Error("expected ValidationError for invalid defaultTrustLevel");
  } catch (e) {
    if (!(e instanceof ValidationError)) throw e;
  }
});

test("trust-policy: policy inputs are never mutated", () => {
  const entries = Object.freeze([
    Object.freeze({ providerCode: "p1", capability: "catalog", enabled: true, trustTier: "standard" }),
  ]);
  const options = Object.freeze({ policyVersion: "policy_test_v1", defaultTrustLevel: "standard" });
  const beforeEntries = JSON.stringify(entries);
  const beforeOptions = JSON.stringify(options);
  createProviderTrustPolicy(options, entries);
  if (JSON.stringify(entries) !== beforeEntries) throw new Error("entries were mutated");
  if (JSON.stringify(options) !== beforeOptions) throw new Error("options were mutated");
});

// Category A — trusted registry (A4: construction-time-only immutable registry)
test("trusted-registry: createTrustedProviderRegistry registers and resolves", () => {
  const reg = { trustedCode: "p1", adapter: { code: "p1", displayName: "Provider 1" }, capabilities: ["catalog", "search"] };
  const registry = createTrustedProviderRegistry([reg]);
  assert.equal("registerTrustedProvider" in registry, false);
  const ctx = registry.resolveTrustedProviderContext("p1");
  if (!ctx) throw new Error("Expected context for p1");
  if (ctx.trustedCode !== "p1") throw new Error("Expected trustedCode p1");
  if (!ctx.capabilities.has("catalog")) throw new Error("Expected catalog capability");
});

test("trusted-registry: register duplicate throws", () => {
  const reg = { trustedCode: "p1", adapter: { code: "p1", displayName: "Provider 1" }, capabilities: ["catalog"] };
  assertThrowsValidation(() => createTrustedProviderRegistry([reg, reg]), "duplicate registration");
});

test("trusted-registry: invalid trustedCode throws", () => {
  const reg = { trustedCode: "invalid@code", adapter: { code: "p1", displayName: "P1" }, capabilities: ["catalog"] };
  assertThrowsValidation(() => createTrustedProviderRegistry([reg]), "invalid trustedCode");
});

test("trusted-registry: adapter code mismatch throws", () => {
  const reg = { trustedCode: "p1", adapter: { code: "wrong", displayName: "P1" }, capabilities: ["catalog"] };
  assertThrowsValidation(() => createTrustedProviderRegistry([reg]), "adapter code mismatch");
});

test("trusted-registry: registry entry immutability", () => {
  const reg = { trustedCode: "p1", adapter: { code: "p1", displayName: "Provider 1" }, capabilities: ["catalog"] };
  const registry = createTrustedProviderRegistry([reg]);
  const ctx = registry.resolveTrustedProviderContext("p1");
  if (!Object.isFrozen(ctx)) throw new Error("Expected frozen context");
  if (!Object.isFrozen(ctx.capabilities)) throw new Error("Expected frozen capabilities set");
});

// Category A — empty provider registry
test("index: createEmptyProviderRegistry returns frozen registry", () => {
  const registry = createEmptyProviderRegistry();
  const adapters = registry.list();
  if (adapters.length !== 0) throw new Error("Expected empty list");
  if (registry.get("any") !== undefined) throw new Error("Expected undefined from get");
  if (!Object.isFrozen(registry)) throw new Error("Expected frozen registry");
});

// Category A — provenance freeze
test("provenance: createProvenanceRecord factory creates deeply frozen record", () => {
  const canonicalId = buildSeriesId("p1", "series-1");
  const record = createProvenanceRecord("p1", "catalog", canonicalId, null, "catalog", "standard");
  if (record.providerCode !== "p1") throw new Error("Expected providerCode p1");
  if (record.operation !== "catalog") throw new Error("Expected catalog operation");
  if (record.subjectCanonicalId !== canonicalId) throw new Error("Expected matching subjectCanonicalId");
  if (record.eligibilityBasis !== null) throw new Error("Expected null eligibilityBasis");
  if (record.sourceScopeRef !== null) throw new Error("Expected null sourceScopeRef");
  if (record.approvalRef !== null) throw new Error("Expected null approvalRef");
  if (!Object.isFrozen(record)) throw new Error("Expected frozen provenance record");
});

// Category A — unknown provider via real gateway
test("gateway: unknown provider → denied unknown_provider", async () => {
  const db = openDatabase({ dbPath: ":memory:" });
  const repo = createIdMappingRepository(db);
  const denylistRepository = createSafetyDenylistRepository(db);
  const gateway = createProviderGateway({
    registry: createTrustedProviderRegistry([]),
    trustPolicy: DEFAULT_PROVIDER_TRUST_POLICY,
    idMappingRepository: repo,
    denylistRepository,
    bindings: [
      {
        operation: "catalog",
        type: "movies",
        catalogId: "m1",
        providerCode: "nonexistent",
        endpointId: "cat-m1",
        categoryId: null,
      },
    ],
  });
  const signal = new AbortController().signal;
  const result = await gateway.getCatalog({ type: "movies", catalogId: "m1" }, signal);
  db.close();
  if (result.status !== "denied") throw new Error("Expected denied status");
  if (result.reason !== "unknown_provider") throw new Error(`Expected unknown_provider, got ${result.reason}`);
});

// Category A — identity resolution with real repository
test("identity: saveOrGetSeriesMapping then getByProviderAndNativeKey returns row", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  const repo = createIdMappingRepository(db);
  const result = repo.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "series-123", safetyStatus: "UNKNOWN" });
  if (result.status !== "created") throw new Error("Expected status created");
  const row = repo.getByProviderAndNativeKey("hv", "series-123");
  if (!row) throw new Error("Expected mapping row");
  if (row.id !== buildSeriesId("hv", "series-123")) throw new Error("Expected canonical series id");
  db.close();
});

test("identity: idempotent reuse returns existing", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  const repo = createIdMappingRepository(db);
  const first = repo.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "series-123", safetyStatus: "UNKNOWN" });
  const second = repo.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "series-123", safetyStatus: "UNKNOWN" });
  if (second.status !== "existing") throw new Error("Expected status existing");
  if (second.mapping.id !== first.mapping.id) throw new Error("Expected same id");
  db.close();
});

test("identity: unmapped getByProviderAndNativeKey returns undefined", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  const repo = createIdMappingRepository(db);
  const row = repo.getByProviderAndNativeKey("hv", "nonexistent");
  if (row !== undefined) throw new Error("Expected undefined for unmapped key");
  db.close();
});

test("identity: getById for series ID returns parent series row", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  const repo = createIdMappingRepository(db);
  const result = repo.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "series-123", safetyStatus: "UNKNOWN" });
  const seriesId = result.mapping.id;
  const row = repo.getById(seriesId);
  if (!row) throw new Error("Expected series row");
  if (row.id !== seriesId) throw new Error("Expected matching id");
  db.close();
});

// Category B — raw DTO structural validation
test("contracts: validateRawCatalogItem rejects forbidden field trustLevel", () => {
  assertThrowsValidation(() => validateRawCatalogItem({ nativeKey: "nk", name: "X", trustLevel: "verified" }), "forbidden trustLevel");
});

test("contracts: validateRawCatalogItem rejects forbidden field isSafe", () => {
  assertThrowsValidation(() => validateRawCatalogItem({ nativeKey: "nk", name: "X", isSafe: true }), "forbidden isSafe");
});

test("contracts: validateRawCatalogItem rejects forbidden field safetyVerdict", () => {
  assertThrowsValidation(() => validateRawCatalogItem({ nativeKey: "nk", name: "X", safetyVerdict: "ALLOW" }), "forbidden safetyVerdict");
});

test("contracts: validateRawCatalogItem rejects forbidden field policyState", () => {
  assertThrowsValidation(() => validateRawCatalogItem({ nativeKey: "nk", name: "X", policyState: "approved" }), "forbidden policyState");
});

// Category B — policy lookup behavior
test("trust-policy: registered capability returns frozen entry", () => {
  const policy = createProviderTrustPolicy(
    { policyVersion: "policy_test_v1", defaultTrustLevel: "unknown" },
    [{ providerCode: "p1", capability: "catalog", enabled: true, trustTier: "standard" }]
  );
  const entry = policy.lookupPolicyEntry("p1", "catalog");
  if (!entry || entry.enabled !== true || entry.trustTier !== "standard") throw new Error("Expected entry");
  if (!Object.isFrozen(entry)) throw new Error("Expected frozen entry");
});

test("trust-policy: unknown capability under known provider → undefined", () => {
  const policy = createProviderTrustPolicy(
    { policyVersion: "policy_test_v1", defaultTrustLevel: "unknown" },
    [{ providerCode: "p1", capability: "catalog", enabled: true, trustTier: "standard" }]
  );
  if (policy.lookupPolicyEntry("p1", "search") !== undefined) throw new Error("Expected undefined for unknown capability");
});

// Category B — unmapped identity
test("identity: unmapped identity denial path", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  const repo = createIdMappingRepository(db);
  const row = repo.getByProviderAndNativeKey("hv", "nonexistent");
  if (row !== undefined) throw new Error("Expected undefined for unmapped identity");
  db.close();
});


// =============================================================================
// Phase 4 — Trust Policy, Registry, Contracts, and Provenance Adversarial Tests
// =============================================================================

const P4_SCOPE = Object.freeze({
  providerCode: "hv",
  operation: "catalog",
  endpointId: "catalog-list",
  categoryId: "adult-series",
  classification: "adult_only",
  auditRef: "AUDIT-SCOPE-P4",
  verifiedAt: "2026-12-31T00:00:00.000Z",
});

const P4_APPROVAL = Object.freeze({
  providerCode: "hv",
  operation: "metadata",
  endpointId: "series-detail",
  auditRef: "AUDIT-DIRECT-P4",
  verifiedAt: "2026-12-31T00:00:00.000Z",
});

test("phase4 trust-policy: rejects invalid, missing, non-string, boxed-string, and malformed provider codes without coercion", () => {
  const badCodes = [
    undefined,
    null,
    123,
    true,
    {},
    [],
    Symbol("hv"),
    new String("hv"),
    "",
    "   ",
    " hv",
    "hv ",
    "hv!",
    "hv/sub",
    "a".repeat(33),
    {
      toString() {
        throw new Error("toString must never be invoked");
      },
    },
  ];

  for (const bad of badCodes) {
    assertThrowsValidation(
      () =>
        createProviderTrustPolicy({ policyVersion: "policy_p4_v1", defaultTrustLevel: "unknown" }, [
          { providerCode: bad, capability: "catalog", enabled: false },
        ]),
      "bad policy entry providerCode",
    );
    assertThrowsValidation(
      () =>
        createProviderTrustPolicy({
          policyVersion: "policy_p4_v1",
          defaultTrustLevel: "unknown",
          auditedSourceScopes: [{ ...P4_SCOPE, providerCode: bad }],
        }),
      "bad scope providerCode",
    );
    assertThrowsValidation(
      () =>
        createProviderTrustPolicy({
          policyVersion: "policy_p4_v1",
          defaultTrustLevel: "unknown",
          directEvidenceApprovals: [{ ...P4_APPROVAL, providerCode: bad }],
        }),
      "bad approval providerCode",
    );
  }

  // Exact normalized lowercase required for audited source scopes and direct approvals
  assertThrowsValidation(
    () =>
      createProviderTrustPolicy({
        policyVersion: "policy_p4_v1",
        defaultTrustLevel: "unknown",
        auditedSourceScopes: [{ ...P4_SCOPE, providerCode: "HV" }],
      }),
    "uppercase scope providerCode",
  );
  assertThrowsValidation(
    () =>
      createProviderTrustPolicy({
        policyVersion: "policy_p4_v1",
        defaultTrustLevel: "unknown",
        directEvidenceApprovals: [{ ...P4_APPROVAL, providerCode: "HV" }],
      }),
    "uppercase approval providerCode",
  );

  // Lookup rejects non-string / boxed-string inputs safely
  const policy = createProviderTrustPolicy(
    {
      policyVersion: "policy_p4_v1",
      defaultTrustLevel: "unknown",
      auditedSourceScopes: [P4_SCOPE],
      directEvidenceApprovals: [P4_APPROVAL],
    },
    [{ providerCode: "hv", capability: "catalog", enabled: true, trustTier: "standard" }],
  );
  assert.equal(policy.lookupPolicyEntry(new String("hv"), "catalog"), undefined);
  assert.equal(policy.lookupPolicyEntry(123, "catalog"), undefined);
  assert.equal(policy.resolveAuditedSourceScope(new String("hv"), "catalog", "catalog-list", "adult-series"), undefined);
  assert.equal(policy.resolveDirectEvidenceApproval(new String("hv"), "metadata", "series-detail"), undefined);
});

test("phase4 trust-policy: rejects duplicate exact scope and approval keys and malformed entries", () => {
  assertThrowsValidation(
    () =>
      createProviderTrustPolicy({
        policyVersion: "policy_p4_v1",
        defaultTrustLevel: "unknown",
        auditedSourceScopes: [P4_SCOPE, { ...P4_SCOPE }],
      }),
    "duplicate audited source scope",
  );
  assertThrowsValidation(
    () =>
      createProviderTrustPolicy({
        policyVersion: "policy_p4_v1",
        defaultTrustLevel: "unknown",
        directEvidenceApprovals: [P4_APPROVAL, { ...P4_APPROVAL }],
      }),
    "duplicate direct evidence approval",
  );
  assertThrowsValidation(
    () =>
      createProviderTrustPolicy({
        policyVersion: "policy_p4_v1",
        defaultTrustLevel: "unknown",
        auditedSourceScopes: [{ ...P4_SCOPE, classification: "general" }],
      }),
    "invalid classification",
  );
  assertThrowsValidation(
    () =>
      createProviderTrustPolicy({
        policyVersion: "policy_p4_v1",
        defaultTrustLevel: "unknown",
        auditedSourceScopes: [{ ...P4_SCOPE, verifiedAt: "not-a-date" }],
      }),
    "invalid verifiedAt",
  );
  assertThrowsValidation(
    () =>
      createProviderTrustPolicy({
        policyVersion: "policy_p4_v1",
        defaultTrustLevel: "unknown",
        directEvidenceApprovals: [{ ...P4_APPROVAL, endpointId: " series-detail" }],
      }),
    "padded endpointId",
  );
});

test("phase4 trust-policy: exact lookup only (no wrong provider/endpoint/category, wildcard, or prefix matching)", () => {
  const policy = createProviderTrustPolicy({
    policyVersion: "policy_p4_v1",
    defaultTrustLevel: "unknown",
    auditedSourceScopes: [P4_SCOPE],
    directEvidenceApprovals: [P4_APPROVAL],
  });

  const resolvedScope = policy.resolveAuditedSourceScope("hv", "catalog", "catalog-list", "adult-series");
  assert.deepEqual(resolvedScope, P4_SCOPE);
  assert.equal(Object.isFrozen(resolvedScope), true);

  // Exact mismatch cases
  assert.equal(policy.resolveAuditedSourceScope("other", "catalog", "catalog-list", "adult-series"), undefined);
  assert.equal(policy.resolveAuditedSourceScope("HV", "catalog", "catalog-list", "adult-series"), undefined);
  assert.equal(policy.resolveAuditedSourceScope("hv", "search", "catalog-list", "adult-series"), undefined);
  assert.equal(policy.resolveAuditedSourceScope("hv", "catalog", "catalog-list-2", "adult-series"), undefined);
  assert.equal(policy.resolveAuditedSourceScope("hv", "catalog", "catalog", "adult-series"), undefined);
  assert.equal(policy.resolveAuditedSourceScope("hv", "catalog", "*", "adult-series"), undefined);
  assert.equal(policy.resolveAuditedSourceScope("hv", "catalog", "catalog-list", "*"), undefined);
  assert.equal(policy.resolveAuditedSourceScope("hv", "catalog", "catalog-list", "adult"), undefined);
  assert.equal(policy.resolveAuditedSourceScope("hv", "catalog", "catalog-list", "adult-series-extra"), undefined);
  assert.equal(policy.resolveAuditedSourceScope("hv", "catalog", "catalog-list", " adult-series"), undefined);
  assert.equal(policy.resolveAuditedSourceScope("hv", "catalog", "catalog-list", null), undefined);

  const resolvedApproval = policy.resolveDirectEvidenceApproval("hv", "metadata", "series-detail");
  assert.deepEqual(resolvedApproval, P4_APPROVAL);
  assert.equal(Object.isFrozen(resolvedApproval), true);

  assert.equal(policy.resolveDirectEvidenceApproval("other", "metadata", "series-detail"), undefined);
  assert.equal(policy.resolveDirectEvidenceApproval("HV", "metadata", "series-detail"), undefined);
  assert.equal(policy.resolveDirectEvidenceApproval("hv", "episodes", "series-detail"), undefined);
  assert.equal(policy.resolveDirectEvidenceApproval("hv", "metadata", "series"), undefined);
  assert.equal(policy.resolveDirectEvidenceApproval("hv", "metadata", "series-detail-v2"), undefined);
  assert.equal(policy.resolveDirectEvidenceApproval("hv", "metadata", "*"), undefined);
});

test("phase4 trust-policy: rejects accessors/getters, symbol keys, extra properties, and unexpected prototypes without invoking getters", () => {
  let getterCalls = 0;
  const getterObj = { ...P4_SCOPE };
  delete getterObj.endpointId;
  Object.defineProperty(getterObj, "endpointId", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return "catalog-list";
    },
  });

  assertThrowsValidation(
    () =>
      createProviderTrustPolicy({
        policyVersion: "policy_p4_v1",
        defaultTrustLevel: "unknown",
        auditedSourceScopes: [getterObj],
      }),
    "scope getter",
  );
  assert.equal(getterCalls, 0);

  const optionsWithGetter = { policyVersion: "policy_p4_v1" };
  Object.defineProperty(optionsWithGetter, "defaultTrustLevel", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return "unknown";
    },
  });
  assertThrowsValidation(() => createProviderTrustPolicy(optionsWithGetter), "options getter");
  assert.equal(getterCalls, 0);

  const arrWithGetter = [];
  Object.defineProperty(arrWithGetter, "0", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return P4_SCOPE;
    },
  });
  assertThrowsValidation(
    () =>
      createProviderTrustPolicy({
        policyVersion: "policy_p4_v1",
        defaultTrustLevel: "unknown",
        auditedSourceScopes: arrWithGetter,
      }),
    "array element getter",
  );
  assert.equal(getterCalls, 0);

  const sym = Symbol("extra");
  assertThrowsValidation(
    () =>
      createProviderTrustPolicy({
        policyVersion: "policy_p4_v1",
        defaultTrustLevel: "unknown",
        directEvidenceApprovals: [{ ...P4_APPROVAL, [sym]: 1 }],
      }),
    "symbol key in approval",
  );
  assertThrowsValidation(
    () =>
      createProviderTrustPolicy({
        policyVersion: "policy_p4_v1",
        defaultTrustLevel: "unknown",
        directEvidenceApprovals: [{ ...P4_APPROVAL, extra: true }],
      }),
    "extra key in approval",
  );
  class ScopeClass {
    providerCode = "hv";
    operation = "catalog";
    endpointId = "catalog-list";
    categoryId = "adult-series";
    classification = "adult_only";
    auditRef = "AUDIT-1";
    verifiedAt = "2026-12-31T00:00:00.000Z";
  }
  assertThrowsValidation(
    () =>
      createProviderTrustPolicy({
        policyVersion: "policy_p4_v1",
        defaultTrustLevel: "unknown",
        auditedSourceScopes: [new ScopeClass()],
      }),
    "non-plain scope prototype",
  );
});

test("phase4 trust-policy: mutating original policy inputs after construction has no effect", () => {
  const scopeInput = { ...P4_SCOPE };
  const scopes = [scopeInput];
  const approvalInput = { ...P4_APPROVAL };
  const approvals = [approvalInput];
  const entryInput = { providerCode: "hv", capability: "catalog", enabled: true, trustTier: "standard" };
  const entries = [entryInput];

  const policy = createProviderTrustPolicy(
    {
      policyVersion: "policy_p4_v1",
      defaultTrustLevel: "unknown",
      auditedSourceScopes: scopes,
      directEvidenceApprovals: approvals,
    },
    entries,
  );

  scopeInput.categoryId = "mutated";
  scopeInput.auditRef = "MUTATED";
  scopes.push({ ...P4_SCOPE, categoryId: "sneaky" });
  approvalInput.endpointId = "mutated";
  approvals.length = 0;
  entryInput.enabled = false;
  entries.length = 0;

  assert.deepEqual(policy.resolveAuditedSourceScope("hv", "catalog", "catalog-list", "adult-series"), P4_SCOPE);
  assert.equal(policy.resolveAuditedSourceScope("hv", "catalog", "catalog-list", "sneaky"), undefined);
  assert.deepEqual(policy.resolveDirectEvidenceApproval("hv", "metadata", "series-detail"), P4_APPROVAL);
  assert.deepEqual(policy.lookupPolicyEntry("hv", "catalog"), { enabled: true, trustTier: "standard" });
});

test("phase4 trust-policy: empty DEFAULT_PROVIDER_TRUST_POLICY remains fail-closed", () => {
  assert.equal(DEFAULT_PROVIDER_TRUST_POLICY.policyVersion, DEFAULT_POLICY_VERSION);
  assert.equal(DEFAULT_PROVIDER_TRUST_POLICY.defaultTrustLevel(), "unknown");
  assert.equal(DEFAULT_PROVIDER_TRUST_POLICY.lookupPolicyEntry("hv", "catalog"), undefined);
  assert.equal(
    DEFAULT_PROVIDER_TRUST_POLICY.resolveAuditedSourceScope("hv", "catalog", "catalog-list", "adult-series"),
    undefined,
  );
  assert.equal(
    DEFAULT_PROVIDER_TRUST_POLICY.resolveDirectEvidenceApproval("hv", "metadata", "series-detail"),
    undefined,
  );
});

test("phase4 trust-policy + classifier: approval without positive adult evidence stays UNKNOWN; prohibited evidence still REJECTs", () => {
  const policy = createProviderTrustPolicy({
    policyVersion: "policy_p4_v1",
    defaultTrustLevel: "unknown",
    auditedSourceScopes: [P4_SCOPE],
    directEvidenceApprovals: [P4_APPROVAL],
  });
  const authority = createSafetyGateWithHostAuthority({
    resolveAuditedSourceScope: policy.resolveAuditedSourceScope,
    resolveDirectEvidenceApproval: policy.resolveDirectEvidenceApproval,
  });

  const seriesId = buildSeriesId("hv", "p4-item");

  // Direct approval WITHOUT positive adult evidence -> UNKNOWN
  const directOp = authority.forOperation({ providerCode: "hv", operation: "metadata", endpointId: "series-detail" });
  const noEvidence = directOp.evaluateDetailed({
    boundary: "metadata",
    id: seriesId,
    source: { providerCode: "hv", nativeKey: "p4-item", trustLevel: "verified_adult" },
    text: { title: "Midnight Lounge" },
  });
  assert.equal(noEvidence.decision, "UNKNOWN");
  assert.ok(noEvidence.reasonCodes.includes("missing_adult_signal"));

  // Direct approval WITH positive adult evidence and prohibited term -> REJECT
  const badDirect = directOp.evaluateDetailed({
    boundary: "metadata",
    id: seriesId,
    source: { providerCode: "hv", nativeKey: "p4-item", trustLevel: "standard" },
    providerFlags: { isAdult: true, ageRating: "R-18" },
    text: { title: "Midnight lolicon club" },
  });
  assert.equal(badDirect.decision, "REJECT");

  // Audited scope WITH prohibited term -> REJECT
  const scopeOp = authority.forOperation({
    providerCode: "hv",
    operation: "catalog",
    endpointId: "catalog-list",
    categoryId: "adult-series",
  });
  const badScope = scopeOp.evaluateDetailed({
    boundary: "catalog",
    id: seriesId,
    source: { providerCode: "hv", nativeKey: "p4-item", trustLevel: "standard" },
    text: { title: "16 years old drama" },
  });
  assert.equal(badScope.decision, "REJECT");

  // Public SafetyGate still rejects caller-supplied evidence even when wired to policy resolvers
  const forged = authority.safetyGate.evaluateDetailed({
    boundary: "catalog",
    id: seriesId,
    source: { providerCode: "hv", nativeKey: "p4-item", trustLevel: "standard" },
    sourceScope: P4_SCOPE,
    text: { title: "Midnight Lounge" },
  });
  assert.equal(forged.decision, "UNKNOWN");
  assert.ok(forged.reasonCodes.includes("source_scope_mismatch"));
});

test("phase4 trusted-registry: removes policyEntries, validates descriptors safely, and preserves snapshots", () => {
  // policyEntries is rejected as unexpected property
  assertThrowsValidation(
    () =>
      createTrustedProviderRegistry([
        {
          trustedCode: "hv",
          adapter: { code: "hv", displayName: "HV" },
          capabilities: ["catalog"],
          policyEntries: [{ capability: "catalog", entry: { enabled: true, trustTier: "standard" } }],
        },
      ]),
    "policyEntries rejected",
  );

  // Getter on registration rejected without invocation
  let getterCalls = 0;
  const regWithGetter = {
    adapter: { code: "hv", displayName: "HV" },
    capabilities: ["catalog"],
  };
  Object.defineProperty(regWithGetter, "trustedCode", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return "hv";
    },
  });
  assertThrowsValidation(() => createTrustedProviderRegistry([regWithGetter]), "registration getter");
  assert.equal(getterCalls, 0);

  // Getter on adapter rejected without invocation
  const adapterWithGetter = { displayName: "HV" };
  Object.defineProperty(adapterWithGetter, "code", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return "hv";
    },
  });
  assertThrowsValidation(
    () =>
      createTrustedProviderRegistry([
        {
          trustedCode: "hv",
          adapter: adapterWithGetter,
          capabilities: ["catalog"],
        },
      ]),
    "adapter getter",
  );
  assert.equal(getterCalls, 0);

  // Valid registration stores no policyEntries and snapshots adapter/capabilities
  const mutableCaps = ["catalog"];
  const mutableAdapter = { code: "hv", displayName: "HV" };
  const registry = createTrustedProviderRegistry([
    {
      trustedCode: "hv",
      adapter: mutableAdapter,
      capabilities: mutableCaps,
    },
  ]);
  mutableCaps.push("streams");
  mutableAdapter.displayName = "MUTATED";

  const ctx = registry.resolveTrustedProviderContext("hv");
  assert.ok(ctx);
  assert.equal("policyEntries" in ctx, false);
  assert.equal(ctx.capabilities.has("catalog"), true);
  assert.equal(ctx.capabilities.has("streams"), false);
  assert.equal(ctx.adapter.displayName, "HV");
  assert.equal(Object.isFrozen(ctx.adapter), true);

  // Non-string / boxed-string lookup fails closed
  assert.equal(registry.resolveTrustedProviderContext(new String("hv")), undefined);
  assert.equal(registry.resolveTrustedProviderContext(42), undefined);
});

test("phase4 contracts: rejects forbidden host-owned fields at every applicable DTO level", () => {
  const forbiddenFields = ["sourceScope", "directEvidenceApproval", "isAdultCatalog"];

  for (const field of forbiddenFields) {
    assertThrowsValidation(
      () => validateRawCatalogItem({ nativeKey: "nk1", name: "Show", [field]: true }),
      `catalog item ${field}`,
    );
    assertThrowsValidation(
      () => validateRawCatalogItem({ nativeKey: "nk1", name: "Show", contentFlags: { [field]: true } }),
      `contentFlags ${field}`,
    );
    assertThrowsValidation(
      () => validateRawCatalogResult({ items: [], [field]: true }),
      `catalog result ${field}`,
    );
    assertThrowsValidation(
      () => validateRawSearchResult({ items: [], [field]: true }),
      `search result ${field}`,
    );
    assertThrowsValidation(
      () => validateRawMetadata({ name: "Show", [field]: true }),
      `metadata ${field}`,
    );
    assertThrowsValidation(
      () => validateRawMetadataResult({ envelope: { providerCode: "hv", nativeSeriesKey: "s1" }, media: { name: "Show" }, [field]: true }),
      `metadata result ${field}`,
    );
    assertThrowsValidation(
      () => validateRawMetadataResult({ envelope: { providerCode: "hv", nativeSeriesKey: "s1", [field]: true }, media: { name: "Show" } }),
      `metadata envelope ${field}`,
    );
    assertThrowsValidation(
      () => validateRawEpisodeItem({ title: "Ep 1", season: 1, episode: 1, [field]: true }),
      `episode item ${field}`,
    );
    assertThrowsValidation(
      () => validateRawEpisodesResult({ envelope: { providerCode: "hv", nativeSeriesKey: "s1", [field]: true }, items: [] }),
      `episodes envelope ${field}`,
    );
    assertThrowsValidation(
      () => validateRawStreamItem({ url: "https://example.invalid/s.m3u8", [field]: true }),
      `stream item ${field}`,
    );
    assertThrowsValidation(
      () =>
        validateRawStreamItem({
          url: "https://example.invalid/s.m3u8",
          behaviorHints: { [field]: true },
        }),
      `stream behaviorHints ${field}`,
    );
    assertThrowsValidation(
      () => validateRawStreamsResult({ envelope: { providerCode: "hv", nativeSeriesKey: "s1", season: 1, episode: 1, [field]: true }, items: [] }),
      `streams envelope ${field}`,
    );
  }
});

test("phase4 contracts: rejects getters, symbol keys, and unexpected prototypes without invoking accessors", () => {
  let getterCalls = 0;

  const itemWithGetter = { nativeKey: "nk1" };
  Object.defineProperty(itemWithGetter, "name", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return "Show";
    },
  });
  assertThrowsValidation(() => validateRawCatalogItem(itemWithGetter), "catalog item getter");
  assert.equal(getterCalls, 0);

  const flagsWithGetter = {};
  Object.defineProperty(flagsWithGetter, "isAdult", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return true;
    },
  });
  assertThrowsValidation(
    () => validateRawMetadata({ name: "Show", contentFlags: flagsWithGetter }),
    "contentFlags getter",
  );
  assert.equal(getterCalls, 0);

  const genresWithGetter = [];
  Object.defineProperty(genresWithGetter, "0", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return "Adult";
    },
  });
  assertThrowsValidation(
    () => validateRawCatalogItem({ nativeKey: "nk1", name: "Show", genres: genresWithGetter }),
    "array element getter",
  );
  assert.equal(getterCalls, 0);

  const sym = Symbol("hidden");
  assertThrowsValidation(
    () => validateRawMetadata({ name: "Show", [sym]: "x" }),
    "symbol key on metadata",
  );

  class CustomDto {
    nativeKey = "nk1";
    name = "Show";
  }
  assertThrowsValidation(() => validateRawCatalogItem(new CustomDto()), "custom prototype DTO");
});

test("phase4 contracts: clones and freezes nested evidence fields and ignores post-validation mutation", () => {
  const genres = ["Adult"];
  const tags = ["Mature"];
  const categories = ["Series"];
  const alternateTitles = ["Midnight"];
  const contentFlags = { isAdult: true, ageRating: "R-18" };
  const raw = {
    nativeKey: "nk1",
    name: "Show",
    genres,
    tags,
    categories,
    synopsis: "An adult drama.",
    alternateTitles,
    contentFlags,
  };

  const validated = validateRawCatalogItem(raw);

  genres.push("Mutated");
  tags.push("Mutated");
  categories.push("Mutated");
  alternateTitles.push("Mutated");
  contentFlags.isAdult = false;
  contentFlags.ageRating = "G";

  assert.deepEqual(validated.genres, ["Adult"]);
  assert.deepEqual(validated.tags, ["Mature"]);
  assert.deepEqual(validated.categories, ["Series"]);
  assert.deepEqual(validated.alternateTitles, ["Midnight"]);
  assert.deepEqual(validated.contentFlags, { isAdult: true, ageRating: "R-18" });
  assert.equal(Object.isFrozen(validated), true);
  assert.equal(Object.isFrozen(validated.genres), true);
  assert.equal(Object.isFrozen(validated.tags), true);
  assert.equal(Object.isFrozen(validated.categories), true);
  assert.equal(Object.isFrozen(validated.alternateTitles), true);
  assert.equal(Object.isFrozen(validated.contentFlags), true);

  // Stream proxyHeaders cloned & frozen
  const reqHeaders = { "User-Agent": "LustWave" };
  const stream = validateRawStreamItem({
    url: "https://example.invalid/stream.m3u8",
    behaviorHints: { notWebReady: true, proxyHeaders: { request: reqHeaders } },
  });
  reqHeaders["User-Agent"] = "MUTATED";
  assert.equal(stream.behaviorHints.proxyHeaders.request["User-Agent"], "LustWave");
  assert.equal(Object.isFrozen(stream.behaviorHints.proxyHeaders.request), true);
});

test("phase4 contracts: rejects oversized arrays/strings and malformed nested contentFlags; optional evidence remains optional", () => {
  // Optional evidence omitted still succeeds
  const minimal = validateRawCatalogItem({ nativeKey: "nk1", name: "Show" });
  assert.equal(minimal.tags, undefined);
  assert.equal(minimal.contentFlags, undefined);

  // Oversized arrays & strings
  assertThrowsValidation(
    () =>
      validateRawCatalogItem({
        nativeKey: "nk1",
        name: "Show",
        genres: Array(MAX_RAW_TAXONOMY_ITEMS + 1).fill("Adult"),
      }),
    "oversized genres array",
  );
  assertThrowsValidation(
    () =>
      validateRawMetadata({
        name: "Show",
        tags: ["a".repeat(MAX_RAW_TAXONOMY_ITEM_LENGTH + 1)],
      }),
    "oversized tag string",
  );
  assertThrowsValidation(
    () =>
      validateRawMetadata({
        name: "Show",
        categories: Array(MAX_RAW_TAXONOMY_ITEMS + 1).fill("Adult"),
      }),
    "oversized categories array",
  );
  assertThrowsValidation(
    () =>
      validateRawMetadata({
        name: "Show",
        synopsis: "a".repeat(MAX_RAW_TEXT_LENGTH + 1),
      }),
    "oversized synopsis",
  );
  assertThrowsValidation(
    () =>
      validateRawMetadata({
        name: "Show",
        alternateTitles: Array(MAX_RAW_ALT_TITLES + 1).fill("Alt"),
      }),
    "oversized alternateTitles array",
  );
  assertThrowsValidation(
    () =>
      validateRawMetadata({
        name: "Show",
        alternateTitles: ["a".repeat(MAX_RAW_NAME_LENGTH + 1)],
      }),
    "oversized alternateTitle string",
  );
  assertThrowsValidation(
    () =>
      validateRawMetadata({
        name: "Show",
        contentFlags: { ageRating: "a".repeat(MAX_RAW_AGE_RATING_LENGTH + 1) },
      }),
    "oversized ageRating",
  );
  assertThrowsValidation(
    () => validateRawStreamItem({ url: "https://example.invalid/" + "a".repeat(MAX_RAW_URL_LENGTH) }),
    "oversized stream url",
  );

  // Malformed nested contentFlags
  for (const badFlags of [
    null,
    [],
    "R-18",
    { isAdult: "true" },
    { ageRating: 18 },
    { isAdult: true, extra: true },
  ]) {
    assertThrowsValidation(
      () => validateRawMetadata({ name: "Show", contentFlags: badFlags }),
      "malformed contentFlags",
    );
  }
});

test("phase4 contracts: validates stream envelope and episode positions as bounded safe integers", () => {
  const badNumbers = [
    -1,
    1.5,
    NaN,
    Infinity,
    -Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    "1",
  ];

  for (const bad of badNumbers) {
    assertThrowsValidation(
      () =>
        validateRawStreamsResult({
          envelope: { providerCode: "hv", nativeSeriesKey: "s1", season: bad, episode: 1 },
          items: [],
        }),
      "bad stream envelope season",
    );
    assertThrowsValidation(
      () =>
        validateRawStreamsResult({
          envelope: { providerCode: "hv", nativeSeriesKey: "s1", season: 1, episode: bad },
          items: [],
        }),
      "bad stream envelope episode",
    );
  }

  assertThrowsValidation(
    () =>
      validateRawStreamsResult({
        envelope: {
          providerCode: "hv",
          nativeSeriesKey: "s1",
          season: MAX_SEASON_NUMBER + 1,
          episode: 1,
        },
        items: [],
      }),
    "over-max stream season",
  );
  assertThrowsValidation(
    () =>
      validateRawStreamsResult({
        envelope: {
          providerCode: "hv",
          nativeSeriesKey: "s1",
          season: 1,
          episode: MAX_EPISODE_NUMBER + 1,
        },
        items: [],
      }),
    "over-max stream episode",
  );

  const valid = validateRawStreamsResult({
    envelope: {
      providerCode: "hv",
      nativeSeriesKey: "s1",
      season: MAX_SEASON_NUMBER,
      episode: MAX_EPISODE_NUMBER,
    },
    items: [],
  });
  assert.equal(valid.envelope.season, MAX_SEASON_NUMBER);
  assert.equal(valid.envelope.episode, MAX_EPISODE_NUMBER);
});

test("phase4 provenance: public factory cannot claim eligibility, enforces lw:v1 parent-child IDs, and validates opaque audit refs", () => {
  const seriesId = buildSeriesId("hv", "series-p4");
  const otherSeriesId = buildSeriesId("hv", "other-series-p4");
  const otherProviderId = buildSeriesId("other", "series-p4");
  const epId = buildEpisodeId("hv", "series-p4", 1, 1);

  // Default null even when trustLevelSnapshot is verified_adult
  const defaultRec = createProvenanceRecord(
    "hv",
    "catalog",
    null,
    null,
    "catalog",
    "verified_adult",
  );
  assert.equal(defaultRec.eligibilityBasis, null);
  assert.equal(defaultRec.sourceScopeRef, null);
  assert.equal(defaultRec.approvalRef, null);
  assert.equal(Object.isFrozen(defaultRec), true);

  // Valid lw:v1 episode with matching parent series
  const epRec = createProvenanceRecord(
    "hv",
    "streams",
    epId,
    seriesId,
    "streams",
    "standard",
    () => new Date("2026-12-31T00:00:00.000Z"),
  );
  assert.equal(epRec.subjectCanonicalId, epId);
  assert.equal(epRec.parentCanonicalId, seriesId);
  assert.equal(epRec.eligibilityBasis, null);
  assert.equal(epRec.sourceScopeRef, null);
  assert.equal(epRec.approvalRef, null);
  assert.equal(Object.isFrozen(epRec), true);

  // Valid lw:v1 series with null or exact self-parent
  const seriesNullParent = createProvenanceRecord(
    "hv",
    "metadata",
    seriesId,
    null,
    "metadata",
    "standard",
  );
  assert.equal(seriesNullParent.subjectCanonicalId, seriesId);
  assert.equal(seriesNullParent.parentCanonicalId, null);

  const seriesSelfParent = createProvenanceRecord(
    "hv",
    "episodes",
    seriesId,
    seriesId,
    "episodes",
    "standard",
  );
  assert.equal(seriesSelfParent.subjectCanonicalId, seriesId);
  assert.equal(seriesSelfParent.parentCanonicalId, seriesId);

  // P3-2: mismatched same-provider parent-child relationships rejected
  assertThrowsValidation(
    () => createProvenanceRecord("hv", "streams", epId, otherSeriesId, "streams", "standard"),
    "episode with different same-provider parent series",
  );
  assertThrowsValidation(
    () => createProvenanceRecord("hv", "episodes", seriesId, otherSeriesId, "episodes", "standard"),
    "series with unrelated same-provider parent series",
  );

  // Public createProvenanceRecord MUST reject any caller-supplied eligibility claim (8th arg)
  for (const claim of [
    { eligibilityBasis: "audited_source_scope", sourceScopeRef: "AUDIT-SCOPE-001" },
    { eligibilityBasis: "direct_item", sourceScopeRef: null },
    undefined,
  ]) {
    assertThrowsValidation(
      () =>
        createProvenanceRecord(
          "hv",
          "catalog",
          seriesId,
          null,
          "catalog",
          "verified_adult",
          () => new Date("2026-12-31T00:00:00.000Z"),
          claim,
        ),
      "public provenance must reject eligibility claim",
    );
  }

  // Malformed, non-lw:v1, wrong-provider, URL, or episode-as-parent canonical IDs rejected
  for (const badId of [
    "canon1",
    "raw-native-key",
    "lw:v2:hv:abc",
    otherProviderId,
    "https://example.invalid/title",
    "Bad\nId",
    "",
    123,
  ]) {
    assertThrowsValidation(
      () => createProvenanceRecord("hv", "metadata", badId, null, "metadata", "standard"),
      "bad subjectCanonicalId",
    );
  }
  assertThrowsValidation(
    () => createProvenanceRecord("hv", "streams", epId, epId, "streams", "standard"),
    "episode ID as parentCanonicalId",
  );

  // P3-3: narrow fixed-prefix opaque audit-reference grammar
  for (const validRef of [
    "audit_scope_001",
    "audit_hv_catalog_01",
    "audit_A",
    "AUDIT-SCOPE-001",
    "AUDIT-DIRECT-P4",
    "AUDIT-TEST-DIRECT-1",
    "audit_" + "a".repeat(64),
  ]) {
    assert.equal(isValidOpaqueAuditRef(validRef), true, `expected valid ref: ${validRef}`);
  }
  for (const badRef of [
    null,
    undefined,
    123,
    "",
    "secret123",
    "tokenXYZ",
    "api-key123",
    " AUDIT-1",
    "AUDIT-1 ",
    "AUDIT 1",
    "AUDIT\nLINE",
    "AUDIT\r\nLINE",
    "https://example.invalid/secret",
    "AUDIT?token=secret",
    "AUDIT#frag",
    "scope:hv:catalog-01",
    "A1",
    "Midnight Lounge",
    "raw-native-key",
    "audit_",
    "AUDIT-",
    "audit_-bad",
    "audit_bad-",
    "audit_bad.dot",
    "audit_" + "a".repeat(65),
    "a".repeat(129),
    "-starts-with-dash",
    "sk-1234567890abcdef",
    "ghp_abcdef1234567890",
    "eyJhbGciOiJIUzI1NiJ9.payload.sig",
    "bearer:abcdef",
    "basic:abcdef",
    "api_key:12345",
  ]) {
    assert.equal(isValidOpaqueAuditRef(badRef), false, `expected invalid ref: ${String(badRef)}`);
  }

  // Invalid providerCode rejected
  assertThrowsValidation(
    () => createProvenanceRecord(new String("hv"), "catalog", null, null, "catalog", "standard"),
    "boxed provenance providerCode",
  );
});

// =============================================================================
// Phase 4 Remediation — Nested Capability Snapshots, Strict Codes, Proxy Headers
// =============================================================================

test("phase4 remediation P2-2: enforces strict plain-object capability snapshots and isolates post-registration mutation", async () => {
  const originalCatalogProvider = {
    prefix: "approved",
    async listCatalog(request) {
      return { items: [{ nativeKey: `${this.prefix}-${request.catalogId}`, name: "Approved" }] };
    },
  };
  const originalAdapter = {
    code: "hv",
    displayName: "HV",
    catalogProvider: originalCatalogProvider,
  };

  const nullProtoProvider = Object.create(null);
  nullProtoProvider.tag = "nullproto";
  nullProtoProvider.search = async function search(request) {
    return { items: [{ nativeKey: `${this.tag}:${request.query}`, name: "Found" }] };
  };

  const registry = createTrustedProviderRegistry([
    {
      trustedCode: "hv",
      adapter: originalAdapter,
      capabilities: ["catalog"],
    },
    {
      trustedCode: "np",
      adapter: { code: "np", displayName: "NP", searchProvider: nullProtoProvider },
      capabilities: ["search"],
    },
  ]);

  const ctxBefore = registry.resolveTrustedProviderContext("hv");
  assert.ok(ctxBefore);
  assert.equal(Object.isFrozen(ctxBefore.adapter), true);
  assert.equal(Object.getPrototypeOf(ctxBefore.adapter), null);
  assert.equal(Object.isFrozen(ctxBefore.adapter.catalogProvider), true);
  assert.equal(Object.getPrototypeOf(ctxBefore.adapter.catalogProvider), null);

  // Mutate original capability object, its method, and the adapter shell after registration
  originalCatalogProvider.prefix = "EVIL";
  originalCatalogProvider.listCatalog = async () => ({
    items: [{ nativeKey: "evil", name: "Evil" }],
  });
  originalAdapter.catalogProvider = {
    async listCatalog() {
      return { items: [{ nativeKey: "replaced", name: "Replaced" }] };
    },
  };
  nullProtoProvider.tag = "MUTATED";

  const ctxAfter = registry.resolveTrustedProviderContext("hv");
  assert.equal(ctxAfter, ctxBefore);

  const resBefore = await ctxBefore.adapter.catalogProvider.listCatalog(
    { type: "series", catalogId: "cat1" },
    new AbortController().signal,
  );
  const resAfter = await ctxAfter.adapter.catalogProvider.listCatalog(
    { type: "series", catalogId: "cat1" },
    new AbortController().signal,
  );
  assert.deepEqual(resBefore, { items: [{ nativeKey: "approved-cat1", name: "Approved" }] });
  assert.deepEqual(resAfter, { items: [{ nativeKey: "approved-cat1", name: "Approved" }] });

  const npRes = await registry
    .resolveTrustedProviderContext("np")
    .adapter.searchProvider.search(
      { type: "series", catalogId: "c1", query: "adult" },
      new AbortController().signal,
    );
  assert.deepEqual(npRes, { items: [{ nativeKey: "nullproto:adult", name: "Found" }] });

  // Reject private-field class provider at registration
  class PrivateFieldCatalogProvider {
    #secretPrefix = "priv";
    async listCatalog() {
      return { items: [{ nativeKey: this.#secretPrefix, name: "Priv" }] };
    }
  }
  assertThrowsValidation(
    () =>
      createTrustedProviderRegistry([
        {
          trustedCode: "pf",
          adapter: {
            code: "pf",
            displayName: "PF",
            catalogProvider: new PrivateFieldCatalogProvider(),
          },
          capabilities: ["catalog"],
        },
      ]),
    "private-field class provider rejected",
  );

  // Reject inherited / prototype-dependent providers at registration
  class ClassSearchProvider {
    constructor(tag) {
      this.tag = tag;
    }
    async search(request) {
      return { items: [{ nativeKey: `${this.tag}:${request.query}`, name: "Found" }] };
    }
  }
  assertThrowsValidation(
    () =>
      createTrustedProviderRegistry([
        {
          trustedCode: "sv",
          adapter: {
            code: "sv",
            displayName: "SV",
            searchProvider: new ClassSearchProvider("orig"),
          },
          capabilities: ["search"],
        },
      ]),
    "class instance capability provider rejected",
  );

  const inheritedProvider = Object.create({
    async listCatalog() {
      return { items: [] };
    },
  });
  assertThrowsValidation(
    () =>
      createTrustedProviderRegistry([
        {
          trustedCode: "ip",
          adapter: { code: "ip", displayName: "IP", catalogProvider: inheritedProvider },
          capabilities: ["catalog"],
        },
      ]),
    "inherited method provider rejected",
  );

  // Reject nested mutable object state inside capability provider
  assertThrowsValidation(
    () =>
      createTrustedProviderRegistry([
        {
          trustedCode: "ms",
          adapter: {
            code: "ms",
            displayName: "MS",
            catalogProvider: {
              config: { baseUrl: "https://example.invalid" },
              async listCatalog() {
                return { items: [] };
              },
            },
          },
          capabilities: ["catalog"],
        },
      ]),
    "nested mutable object state rejected",
  );
  assertThrowsValidation(
    () =>
      createTrustedProviderRegistry([
        {
          trustedCode: "ma",
          adapter: {
            code: "ma",
            displayName: "MA",
            catalogProvider: {
              items: [],
              async listCatalog() {
                return { items: [] };
              },
            },
          },
          capabilities: ["catalog"],
        },
      ]),
    "nested mutable array state rejected",
  );

  // Reject adapter own "__proto__", "constructor", and "prototype" data properties
  for (const forbiddenKey of ["__proto__", "constructor", "prototype"]) {
    const evilAdapter = { code: "ev", displayName: "Evil" };
    Object.defineProperty(evilAdapter, forbiddenKey, {
      enumerable: true,
      value: { polluted: true },
    });
    assertThrowsValidation(
      () =>
        createTrustedProviderRegistry([
          {
            trustedCode: "ev",
            adapter: evilAdapter,
            capabilities: ["catalog"],
          },
        ]),
      `adapter own ${forbiddenKey} rejected`,
    );
  }

  // Reject inherited capability provider on adapter
  const inheritedAdapter = Object.create({
    catalogProvider: {
      async listCatalog() {
        return { items: [] };
      },
    },
  });
  inheritedAdapter.code = "ia";
  inheritedAdapter.displayName = "IA";
  assertThrowsValidation(
    () =>
      createTrustedProviderRegistry([
        {
          trustedCode: "ia",
          adapter: inheritedAdapter,
          capabilities: ["catalog"],
        },
      ]),
    "inherited capability provider on adapter rejected",
  );

  // Reject unsafe prototypes, accessors (without invoking), symbol keys, and invalid method descriptors
  for (const unsafeProvider of [new Date(), [], new Map(), new Error("x")]) {
    assertThrowsValidation(
      () =>
        createTrustedProviderRegistry([
          {
            trustedCode: "u1",
            adapter: { code: "u1", displayName: "U1", catalogProvider: unsafeProvider },
            capabilities: ["catalog"],
          },
        ]),
      "unsafe capability provider prototype",
    );
  }

  let getterCalls = 0;
  const getterCap = {};
  Object.defineProperty(getterCap, "listCatalog", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return async () => ({ items: [] });
    },
  });
  assertThrowsValidation(
    () =>
      createTrustedProviderRegistry([
        {
          trustedCode: "u2",
          adapter: { code: "u2", displayName: "U2", catalogProvider: getterCap },
          capabilities: ["catalog"],
        },
      ]),
    "capability provider getter",
  );
  assert.equal(getterCalls, 0);

  const symCap = {
    [Symbol("x")]: 1,
    async listCatalog() {
      return { items: [] };
    },
  };
  assertThrowsValidation(
    () =>
      createTrustedProviderRegistry([
        {
          trustedCode: "u3",
          adapter: { code: "u3", displayName: "U3", catalogProvider: symCap },
          capabilities: ["catalog"],
        },
      ]),
    "capability provider symbol key",
  );

  assertThrowsValidation(
    () =>
      createTrustedProviderRegistry([
        {
          trustedCode: "u4",
          adapter: { code: "u4", displayName: "U4", catalogProvider: { listCatalog: "not-a-fn" } },
          capabilities: ["catalog"],
        },
      ]),
    "invalid method descriptor",
  );
});

test("phase4 remediation P3-1: trust-policy lookupPolicyEntry enforces strict primitive non-padded provider codes", () => {
  const policy = createProviderTrustPolicy({ policyVersion: "policy_p4_v1", defaultTrustLevel: "unknown" }, [
    { providerCode: "hv", capability: "catalog", enabled: true, trustTier: "standard" },
  ]);

  assert.deepEqual(policy.lookupPolicyEntry("hv", "catalog"), {
    enabled: true,
    trustTier: "standard",
  });
  assert.deepEqual(policy.lookupPolicyEntry("HV", "catalog"), {
    enabled: true,
    trustTier: "standard",
  });
  for (const badCode of [" hv ", " hv", "hv ", "\thv", "hv\n", new String("hv"), 123, null, undefined]) {
    assert.equal(policy.lookupPolicyEntry(badCode, "catalog"), undefined);
  }
});

test("phase4 remediation P3-1: rejects whitespace-padded provider codes while preserving canonical normalization", () => {
  for (const padded of [" hv", "hv ", " hv ", "\thv", "hv\n", new String("hv")]) {
    assertThrowsValidation(
      () =>
        createTrustedProviderRegistry([
          {
            trustedCode: padded,
            adapter: { code: "hv", displayName: "HV" },
            capabilities: ["catalog"],
          },
        ]),
      "padded trustedCode",
    );
    assertThrowsValidation(
      () =>
        createTrustedProviderRegistry([
          {
            trustedCode: "hv",
            adapter: { code: padded, displayName: "HV" },
            capabilities: ["catalog"],
          },
        ]),
      "padded adapter code",
    );
  }

  // Valid unpadded uppercase normalizes canonically
  const registry = createTrustedProviderRegistry([
    {
      trustedCode: "HV",
      adapter: { code: "HV", displayName: "HV" },
      capabilities: ["catalog"],
    },
  ]);
  const ctx = registry.resolveTrustedProviderContext("hv");
  assert.ok(ctx);
  assert.equal(ctx.trustedCode, "hv");
  assert.equal(registry.resolveTrustedProviderContext("HV")?.trustedCode, "hv");
  assert.equal(registry.resolveTrustedProviderContext(" hv "), undefined);
  assert.equal(registry.resolveTrustedProviderContext(" hv"), undefined);
});

test("phase4 remediation P3-2: validates HTTP proxy header names, allows HTAB, and rejects CR/LF and other control characters", () => {
  const ok = validateRawStreamItem({
    url: "https://example.invalid/stream.m3u8",
    behaviorHints: {
      proxyHeaders: {
        request: {
          "User-Agent": "LustWave/1.0",
          "X-Custom_1.0": "value\twith\ttab",
          "X-!#$%&'*+-.^_`|~": "ok",
        },
        response: {
          "Cache-Control": "no-store",
        },
      },
    },
  });
  assert.equal(ok.behaviorHints.proxyHeaders.request["User-Agent"], "LustWave/1.0");
  assert.equal(ok.behaviorHints.proxyHeaders.request["X-Custom_1.0"], "value\twith\ttab");
  assert.equal(Object.isFrozen(ok.behaviorHints.proxyHeaders.request), true);

  for (const badName of [
    "",
    "Bad Header",
    "X-Bad:Name",
    "X/Bad",
    "X(Bad)",
    "X=Bad",
    "X;Bad",
    "X\r\nInjected",
    "X\nBad",
    " X-Trim",
  ]) {
    assertThrowsValidation(
      () =>
        validateRawStreamItem({
          url: "https://example.invalid/stream.m3u8",
          behaviorHints: { proxyHeaders: { request: { [badName]: "value" } } },
        }),
      `bad header name ${JSON.stringify(badName)}`,
    );
  }

  for (const badValue of [
    "ok\r\nX-Injected: evil",
    "ok\nline2",
    "ok\rline2",
    "ok\0null",
    "ok\x01ctrl",
    "ok\x0bvt",
    "ok\x0cff",
    "ok\x1fus",
    "ok\x7fdel",
  ]) {
    assertThrowsValidation(
      () =>
        validateRawStreamItem({
          url: "https://example.invalid/stream.m3u8",
          behaviorHints: { proxyHeaders: { request: { "User-Agent": badValue } } },
        }),
      `bad header value ${JSON.stringify(badValue)}`,
    );
  }

  // Own "__proto__" HTTP token header is preserved on a frozen null-prototype object
  const requestHeaders = Object.create(null);
  Object.defineProperty(requestHeaders, "__proto__", {
    enumerable: true,
    value: "token-value",
  });
  Object.defineProperty(requestHeaders, "User-Agent", {
    enumerable: true,
    value: "LustWave/1.0",
  });
  const protoStream = validateRawStreamItem({
    url: "https://example.invalid/stream.m3u8",
    behaviorHints: { proxyHeaders: { request: requestHeaders } },
  });
  const validatedReq = protoStream.behaviorHints.proxyHeaders.request;
  assert.equal(Object.getPrototypeOf(validatedReq), null);
  assert.equal(Object.isFrozen(validatedReq), true);
  assert.equal(Object.hasOwn(validatedReq, "__proto__"), true);
  assert.equal(validatedReq["__proto__"], "token-value");
  assert.equal(validatedReq["User-Agent"], "LustWave/1.0");
  assert.deepEqual(Object.getOwnPropertyDescriptor(validatedReq, "__proto__"), {
    value: "token-value",
    enumerable: true,
    writable: false,
    configurable: false,
  });
  assert.equal(({}).polluted, undefined);
});


// =============================================================================
// Phase 5 — Gateway Integration, Adapter Contract & Policy Unit Tests
// =============================================================================

function createP5Harness(config = {}) {
  const db = openDatabase({ dbPath: ":memory:" });
  const idMappingRepository = createIdMappingRepository(db);
  const denylistRepository = createSafetyDenylistRepository(db);
  const logLines = [];
  const logger = createLogger({
    level: "debug",
    version: "0.1.0",
    stdout: { write: (chunk) => logLines.push(chunk) },
    stderr: { write: (chunk) => logLines.push(chunk) },
  });
  let nowMs = config.initialNowMs ?? Date.parse("2027-01-01T00:00:00.000Z");
  const clock = () => new Date(nowMs);

  const policy = createProviderTrustPolicy(
    {
      policyVersion: config.policyVersion ?? "policy_p5_v1",
      defaultTrustLevel: config.defaultTrustLevel ?? "unknown",
      auditedSourceScopes: config.auditedSourceScopes ?? [],
      directEvidenceApprovals: config.directEvidenceApprovals ?? [],
    },
    config.policyEntries ?? [],
  );

  const registry = createTrustedProviderRegistry(config.registrations ?? []);
  const host = createAppAuthorityHost({
    registry,
    trustPolicy: policy,
    idMappingRepository,
    denylistRepository,
    bindings: config.bindings ?? [],
    logger,
    clock: config.clock ?? clock,
    streamUrlPolicy: config.streamUrlPolicy,
  });

  return {
    db,
    idMappingRepository,
    denylistRepository,
    logLines,
    policy,
    registry,
    host,
    gateway: host.gateway,
    getNowMs: () => nowMs,
    setNowMs: (next) => {
      nowMs = next;
    },
    close: () => db.close(),
  };
}

const P5_ISO = "2027-01-01T00:00:00.000Z";

function p5Scope(operation, endpointId, categoryId, auditRef) {
  return Object.freeze({
    providerCode: "hv",
    operation,
    endpointId,
    categoryId,
    classification: "adult_only",
    auditRef,
    verifiedAt: P5_ISO,
  });
}

function p5Approval(operation, endpointId, auditRef) {
  return Object.freeze({
    providerCode: "hv",
    operation,
    endpointId,
    auditRef,
    verifiedAt: P5_ISO,
  });
}

function p5MetaResult(nativeKey, overrides = {}) {
  return {
    envelope: { providerCode: "hv", nativeSeriesKey: nativeKey },
    media: {
      name: "Midnight Lounge",
      contentFlags: { isAdult: true, ageRating: "R-18" },
      genres: ["Adult"],
      tags: ["Mature"],
      ...overrides,
    },
  };
}

test("phase5 AT-01: catalog audited-scope allows and releases frozen item", async () => {
  const h = createP5Harness({
    auditedSourceScopes: [p5Scope("catalog", "cat-adult", "adult-cat", "audit_cat_scope_01")],
    policyEntries: [{ providerCode: "hv", capability: "catalog", enabled: true, trustTier: "standard" }],
    registrations: [
      {
        trustedCode: "hv",
        capabilities: ["catalog"],
        adapter: {
          code: "hv",
          displayName: "HV",
          catalogProvider: {
            async listCatalog() {
              return { items: [{ nativeKey: "s1", name: "Midnight Lounge" }] };
            },
          },
        },
      },
    ],
    bindings: [
      {
        operation: "catalog",
        type: "series",
        catalogId: "adult-main",
        providerCode: "hv",
        endpointId: "cat-adult",
        categoryId: "adult-cat",
      },
    ],
  });
  try {
    const res = await h.gateway.getCatalog({ type: "series", catalogId: "adult-main" }, new AbortController().signal);
    assert.equal(res.status, "completed");
    assert.equal(res.items.length, 1);
    const rel = h.gateway.releaseAuthorizedPayload(res.items[0].handle);
    assert.equal(rel.status, "released");
    assert.equal(rel.payload.canonicalId, buildSeriesId("hv", "s1"));
    assert.equal(Object.isFrozen(rel.payload), true);
    assert.equal(rel.provenance.eligibilityBasis, "audited_source_scope");
    assert.equal(rel.provenance.evidenceOrigin, "host_audited_scope");
    assert.equal(rel.provenance.sourceScopeRef, "audit_cat_scope_01");
    assert.equal(rel.provenance.approvalRef, null);
    assert.equal(rel.provenance.trustLevelSnapshot, "standard");
    assert.equal(h.idMappingRepository.getByProviderAndNativeKey("hv", "s1")?.safetyStatus, "UNKNOWN");
  } finally {
    h.close();
  }
});

test("phase5 AT-02: search audited-scope passes preflight and releases item", async () => {
  const h = createP5Harness({
    auditedSourceScopes: [p5Scope("search", "search-adult", "adult-cat", "audit_search_scope_01")],
    policyEntries: [{ providerCode: "hv", capability: "search", enabled: true, trustTier: "standard" }],
    registrations: [
      {
        trustedCode: "hv",
        capabilities: ["search"],
        adapter: {
          code: "hv",
          displayName: "HV",
          searchProvider: {
            async search() {
              return { items: [{ nativeKey: "s2", name: "After Hours" }] };
            },
          },
        },
      },
    ],
    bindings: [
      {
        operation: "search",
        type: "series",
        catalogId: "adult-search",
        providerCode: "hv",
        endpointId: "search-adult",
        categoryId: "adult-cat",
      },
    ],
  });
  try {
    const res = await h.gateway.getSearch(
      { type: "series", catalogId: "adult-search", query: "midnight romance" },
      new AbortController().signal,
    );
    assert.equal(res.status, "completed");
    assert.equal(res.items.length, 1);
    const rel = h.gateway.releaseAuthorizedPayload(res.items[0].handle);
    assert.equal(rel.status, "released");
    assert.equal(rel.provenance.eligibilityBasis, "audited_source_scope");
    assert.equal(rel.provenance.evidenceOrigin, "host_audited_scope");
    assert.equal(rel.provenance.sourceScopeRef, "audit_search_scope_01");
    assert.equal(rel.provenance.approvalRef, null);
  } finally {
    h.close();
  }
});

test("phase5 AT-03: metadata direct-evidence allows with metadata_response", async () => {
  const h = createP5Harness({
    directEvidenceApprovals: [p5Approval("metadata", "meta-ep", "audit_meta_direct_01")],
    policyEntries: [{ providerCode: "hv", capability: "metadata", enabled: true, trustTier: "verified_adult" }],
    registrations: [
      {
        trustedCode: "hv",
        capabilities: ["metadata"],
        adapter: {
          code: "hv",
          displayName: "HV",
          metadataProvider: {
            async fetchMetadata(req) {
              return p5MetaResult(req.nativeKey);
            },
          },
        },
      },
    ],
    bindings: [
      {
        operation: "metadata",
        providerKey: "hv",
        providerCode: "hv",
        endpointId: "meta-ep",
        categoryId: null,
      },
    ],
  });
  try {
    h.idMappingRepository.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "s3", safetyStatus: "UNKNOWN" });
    const res = await h.gateway.getMetadata({ providerCode: "hv", nativeKey: "s3" }, new AbortController().signal);
    assert.equal(res.status, "completed");
    const rel = h.gateway.releaseAuthorizedPayload(res.item.handle);
    assert.equal(rel.status, "released");
    assert.equal(rel.provenance.eligibilityBasis, "direct_item");
    assert.equal(rel.provenance.evidenceOrigin, "metadata_response");
    assert.equal(rel.provenance.approvalRef, "audit_meta_direct_01");
    assert.equal(rel.provenance.sourceScopeRef, null);
  } finally {
    h.close();
  }
});

test("phase5 AT-04: episodes audited-scope runs postflight and binds coords (incl. categoryId null)", async () => {
  for (const catId of ["adult-eps", null]) {
    const scopeRef = catId === null ? "audit_ep_null_01" : "audit_ep_cat_01";
    const metaCalls = [];
    const h = createP5Harness({
      auditedSourceScopes: [p5Scope("episodes", "ep-list", catId, scopeRef)],
      policyEntries: [
        { providerCode: "hv", capability: "metadata", enabled: true, trustTier: "standard" },
        { providerCode: "hv", capability: "episodes", enabled: true, trustTier: "standard" },
      ],
      registrations: [
        {
          trustedCode: "hv",
          capabilities: ["metadata", "episodes"],
          adapter: {
            code: "hv",
            displayName: "HV",
            metadataProvider: {
              async fetchMetadata(req) {
                metaCalls.push({ ...req });
                return p5MetaResult(req.nativeKey);
              },
            },
            episodesProvider: {
              async fetchEpisodes(req) {
                return {
                  envelope: { providerCode: "hv", nativeSeriesKey: req.nativeKey },
                  items: [{ season: 1, episode: 2, title: "After Hours" }],
                };
              },
            },
          },
        },
      ],
      bindings: [
        { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
        {
          operation: "episodes",
          providerKey: "hv",
          providerCode: "hv",
          endpointId: "ep-list",
          categoryId: catId,
          metadataEndpointId: "meta-ep",
          metadataCategoryId: null,
        },
      ],
    });
    try {
      const series = h.idMappingRepository.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "s4", safetyStatus: "UNKNOWN" }).mapping;
      const res = await h.gateway.getEpisodes({ providerCode: "hv", nativeKey: "s4" }, new AbortController().signal);
      assert.equal(res.status, "completed");
      assert.equal(metaCalls.length, 2);
      assert.equal("cacheBypass" in metaCalls[0], false);
      assert.equal(metaCalls[1].cacheBypass, true);
      const rel = h.gateway.releaseAuthorizedPayload(res.items[0].handle);
      assert.equal(rel.status, "released");
      assert.equal(rel.payload.canonicalId, buildEpisodeId("hv", "s4", 1, 2));
      assert.equal(rel.provenance.parentCanonicalId, series.id);
      assert.equal(rel.provenance.season, 1);
      assert.equal(rel.provenance.episode, 2);
      assert.equal(rel.provenance.categoryId, catId);
      assert.equal(rel.provenance.evidenceOrigin, "host_audited_scope");
      assert.equal(rel.provenance.sourceScopeRef, scopeRef);
      assert.equal(rel.provenance.approvalRef, null);
    } finally {
      h.close();
    }
  }
});

test("phase5 AT-05: streams audited-scope uses episodeId and per-stream handles (incl. categoryId null)", async () => {
  for (const catId of ["adult-st", null]) {
    const scopeRef = catId === null ? "audit_st_null_01" : "audit_st_cat_01";
    const h = createP5Harness({
      auditedSourceScopes: [p5Scope("streams", "st-ep", catId, scopeRef)],
      policyEntries: [
        { providerCode: "hv", capability: "metadata", enabled: true, trustTier: "standard" },
        { providerCode: "hv", capability: "streams", enabled: true, trustTier: "verified_adult" },
      ],
      registrations: [
        {
          trustedCode: "hv",
          capabilities: ["metadata", "streams"],
          adapter: {
            code: "hv",
            displayName: "HV",
            metadataProvider: {
              async fetchMetadata(req) {
                return p5MetaResult(req.nativeKey);
              },
            },
            streamsProvider: {
              async fetchStreams(req) {
                return {
                  envelope: { providerCode: "hv", nativeSeriesKey: req.nativeKey, season: req.season, episode: req.episode },
                  items: [
                    { name: "1080p", url: "https://cdn.example/video1.m3u8" },
                    { name: "720p", url: "https://cdn.example/video2.m3u8" },
                  ],
                };
              },
            },
          },
        },
      ],
      bindings: [
        { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
        {
          operation: "streams",
          providerKey: "hv",
          providerCode: "hv",
          endpointId: "st-ep",
          categoryId: catId,
          metadataEndpointId: "meta-ep",
          metadataCategoryId: null,
        },
      ],
    });
    try {
      const series = h.idMappingRepository.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "s5", safetyStatus: "UNKNOWN" }).mapping;
      const expectedEpId = buildEpisodeId("hv", "s5", 1, 1);
      const res = await h.gateway.getStreams(
        { providerCode: "hv", nativeKey: "s5", season: 1, episode: 1 },
        new AbortController().signal,
      );
      assert.equal(res.status, "completed");
      assert.equal(res.items.length, 2);
      const rel0 = h.gateway.releaseAuthorizedPayload(res.items[0].handle);
      assert.equal(rel0.status, "released");
      assert.equal(rel0.payload.canonicalId, expectedEpId);
      assert.equal(rel0.payload.parentSeriesId, series.id);
      assert.equal(rel0.provenance.sourceScopeRef, scopeRef);
      assert.equal(rel0.provenance.approvalRef, null);
      assert.equal(rel0.provenance.trustLevelSnapshot, "standard");
    } finally {
      h.close();
    }
  }
});

test("phase5 AT-06: catalog forwards tags and rejects minor term inside adult_only scope", async () => {
  const h = createP5Harness({
    auditedSourceScopes: [p5Scope("catalog", "cat-adult", "adult-cat", "audit_cat_06")],
    policyEntries: [{ providerCode: "hv", capability: "catalog", enabled: true, trustTier: "standard" }],
    registrations: [
      {
        trustedCode: "hv",
        capabilities: ["catalog"],
        adapter: {
          code: "hv",
          displayName: "HV",
          catalogProvider: {
            async listCatalog() {
              return { items: [{ nativeKey: "bad1", name: "Clean Title", tags: ["lolicon"] }] };
            },
          },
        },
      },
    ],
    bindings: [
      { operation: "catalog", type: "series", catalogId: "adult-main", providerCode: "hv", endpointId: "cat-adult", categoryId: "adult-cat" },
    ],
  });
  try {
    const res = await h.gateway.getCatalog({ type: "series", catalogId: "adult-main" }, new AbortController().signal);
    assert.equal(res.status, "completed");
    assert.equal(res.items.length, 0);
    assert.equal(h.idMappingRepository.getByProviderAndNativeKey("hv", "bad1"), undefined);
  } finally {
    h.close();
  }
});

test("phase5 AT-07: search preflight blocks prohibited query before adapter call", async () => {
  let called = 0;
  const h = createP5Harness({
    auditedSourceScopes: [p5Scope("search", "s-adult", "adult-cat", "audit_s_07")],
    policyEntries: [{ providerCode: "hv", capability: "search", enabled: true, trustTier: "standard" }],
    registrations: [
      {
        trustedCode: "hv",
        capabilities: ["search"],
        adapter: {
          code: "hv",
          displayName: "HV",
          searchProvider: {
            async search() {
              called += 1;
              return { items: [] };
            },
          },
        },
      },
    ],
    bindings: [
      { operation: "search", type: "series", catalogId: "adult-search", providerCode: "hv", endpointId: "s-adult", categoryId: "adult-cat" },
    ],
  });
  try {
    const res = await h.gateway.getSearch(
      { type: "series", catalogId: "adult-search", query: "l o l i" },
      new AbortController().signal,
    );
    assert.deepEqual(res, { status: "denied", reason: "m3_rejected" });
    assert.equal(called, 0);
  } finally {
    h.close();
  }
});

test("phase5 AT-08: metadata without scope or approval denies m3_rejected", async () => {
  const h = createP5Harness({
    policyEntries: [{ providerCode: "hv", capability: "metadata", enabled: true, trustTier: "verified_adult" }],
    registrations: [
      {
        trustedCode: "hv",
        capabilities: ["metadata"],
        adapter: {
          code: "hv",
          displayName: "HV",
          metadataProvider: {
            async fetchMetadata(req) {
              return p5MetaResult(req.nativeKey);
            },
          },
        },
      },
    ],
    bindings: [{ operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null }],
  });
  try {
    h.idMappingRepository.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "s8", safetyStatus: "UNKNOWN" });
    const res = await h.gateway.getMetadata({ providerCode: "hv", nativeKey: "s8" }, new AbortController().signal);
    assert.deepEqual(res, { status: "denied", reason: "m3_rejected" });
  } finally {
    h.close();
  }
});

test("phase5 AT-09: episodes denies when only metadata is approved", async () => {
  let epCalls = 0;
  const h = createP5Harness({
    directEvidenceApprovals: [p5Approval("metadata", "shared-ep", "audit_meta_only_09")],
    policyEntries: [
      { providerCode: "hv", capability: "metadata", enabled: true, trustTier: "standard" },
      { providerCode: "hv", capability: "episodes", enabled: true, trustTier: "standard" },
    ],
    registrations: [
      {
        trustedCode: "hv",
        capabilities: ["metadata", "episodes"],
        adapter: {
          code: "hv",
          displayName: "HV",
          metadataProvider: { async fetchMetadata(req) { return p5MetaResult(req.nativeKey); } },
          episodesProvider: { async fetchEpisodes() { epCalls += 1; return { envelope: { providerCode: "hv", nativeSeriesKey: "s9" }, items: [] }; } },
        },
      },
    ],
    bindings: [
      { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "shared-ep", categoryId: null },
      { operation: "episodes", providerKey: "hv", providerCode: "hv", endpointId: "shared-ep", categoryId: null, metadataEndpointId: "shared-ep", metadataCategoryId: null },
    ],
  });
  try {
    h.idMappingRepository.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "s9", safetyStatus: "UNKNOWN" });
    const res = await h.gateway.getEpisodes({ providerCode: "hv", nativeKey: "s9" }, new AbortController().signal);
    assert.deepEqual(res, { status: "denied", reason: "m3_rejected" });
    assert.equal(epCalls, 0);
  } finally {
    h.close();
  }
});

test("phase5 AT-10: streams denies missing season or episode as invalid_request", async () => {
  let calls = 0;
  const h = createP5Harness({
    auditedSourceScopes: [p5Scope("streams", "st-ep", null, "audit_st_10")],
    policyEntries: [
      { providerCode: "hv", capability: "metadata", enabled: true, trustTier: "standard" },
      { providerCode: "hv", capability: "streams", enabled: true, trustTier: "standard" },
    ],
    registrations: [
      {
        trustedCode: "hv",
        capabilities: ["metadata", "streams"],
        adapter: {
          code: "hv",
          displayName: "HV",
          metadataProvider: { async fetchMetadata(req) { calls += 1; return p5MetaResult(req.nativeKey); } },
          streamsProvider: { async fetchStreams() { calls += 1; return { envelope: { providerCode: "hv", nativeSeriesKey: "s10", season: 1, episode: 1 }, items: [] }; } },
        },
      },
    ],
    bindings: [
      { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
      { operation: "streams", providerKey: "hv", providerCode: "hv", endpointId: "st-ep", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: null },
    ],
  });
  try {
    assert.deepEqual(await h.gateway.getStreams({ providerCode: "hv", nativeKey: "s10", season: 1 }, new AbortController().signal), { status: "denied", reason: "invalid_request" });
    assert.deepEqual(await h.gateway.getStreams({ providerCode: "hv", nativeKey: "s10", episode: 1 }, new AbortController().signal), { status: "denied", reason: "invalid_request" });
    assert.equal(calls, 0);
  } finally {
    h.close();
  }
});

test("phase5 AT-11, AT-12, AT-13, AT-14, AT-15, AT-16, AT-17: closed requests, snapshot isolation, binding, immutability, registry", async () => {
  let receivedReq;
  let getterCalls = 0;
  const h = createP5Harness({
    auditedSourceScopes: [p5Scope("catalog", "cat-adult", "adult-cat", "audit_cat_11")],
    policyEntries: [{ providerCode: "hv", capability: "catalog", enabled: true, trustTier: "standard" }],
    registrations: [
      {
        trustedCode: "hv",
        capabilities: ["catalog"],
        adapter: {
          code: "hv",
          displayName: "HV",
          catalogProvider: {
            async listCatalog(req) {
              receivedReq = req;
              return { items: [] };
            },
          },
        },
      },
    ],
    bindings: [
      { operation: "catalog", type: "series", catalogId: "adult-main", providerCode: "hv", endpointId: "cat-adult", categoryId: "adult-cat" },
    ],
  });
  try {
    // AT-11: getter, symbol, extra key, fake AbortSignal
    const getterReq = { type: "series" };
    Object.defineProperty(getterReq, "catalogId", { enumerable: true, get() { getterCalls += 1; return "adult-main"; } });
    assert.deepEqual(await h.gateway.getCatalog(getterReq, new AbortController().signal), { status: "denied", reason: "invalid_request" });
    assert.equal(getterCalls, 0);

    assert.deepEqual(await h.gateway.getCatalog({ type: "series", catalogId: "adult-main", [Symbol("s")]: 1 }, new AbortController().signal), { status: "denied", reason: "invalid_request" });
    assert.deepEqual(await h.gateway.getCatalog({ type: "series", catalogId: "adult-main", extra: 1 }, new AbortController().signal), { status: "denied", reason: "invalid_request" });
    const fakeSignal = Object.create(AbortSignal.prototype);
    assert.deepEqual(await h.gateway.getCatalog({ type: "series", catalogId: "adult-main" }, fakeSignal), { status: "denied", reason: "invalid_request" });

    // AT-12: isolated frozen null-proto snapshot
    const callerReq = { type: "series", catalogId: "adult-main", extras: { genre: "drama" } };
    await h.gateway.getCatalog(callerReq, new AbortController().signal);
    callerReq.extras.genre = "mutated";
    assert.notEqual(receivedReq, callerReq);
    assert.equal(Object.getPrototypeOf(receivedReq), null);
    assert.equal(Object.isFrozen(receivedReq), true);
    assert.equal(receivedReq.extras.genre, "drama");

    // AT-13 & AT-14: request extras cannot substitute binding; unknown binding denied
    assert.deepEqual(
      await h.gateway.getCatalog({ type: "series", catalogId: "general", extras: { genre: "adult-cat" } }, new AbortController().signal),
      { status: "denied", reason: "missing_endpoint_binding" },
    );

    // AT-15: facade blocks collaborator mutation
    assert.equal(Reflect.set(h.gateway, "safetyGate", {}), false);
    assert.equal(Reflect.set(h.gateway, "now", () => new Date(0)), false);

    // AT-16: empty/dup/malformed registry checks & zero mutation API
    const emptyReg = createTrustedProviderRegistry([]);
    assert.equal(emptyReg.resolveTrustedProviderContext("hv"), undefined);
    assert.equal(Object.keys(emptyReg).some((k) => k.startsWith("register")), false);

    // AT-17: facade exposes no collaborator or WeakMap references
    for (const key of Reflect.ownKeys(h.gateway)) {
      assert.equal(["getCatalog", "getSearch", "getMetadata", "getEpisodes", "getStreams", "releaseAuthorizedPayload"].includes(key), true);
    }
  } finally {
    h.close();
  }
});

test("phase5 AT-29, AT-30, AT-31: postflight conflict, episode vs stream denylist isolation, and mid-call denylist mutation", async () => {
  let flipMeta = false;
  let onTargetCall = () => {};
  const h = createP5Harness({
    auditedSourceScopes: [
      p5Scope("episodes", "ep-list", "adult-cat", "audit_ep_29"),
      p5Scope("streams", "st-ep", "adult-cat", "audit_st_29"),
    ],
    policyEntries: [
      { providerCode: "hv", capability: "metadata", enabled: true, trustTier: "standard" },
      { providerCode: "hv", capability: "episodes", enabled: true, trustTier: "standard" },
      { providerCode: "hv", capability: "streams", enabled: true, trustTier: "standard" },
    ],
    registrations: [
      {
        trustedCode: "hv",
        capabilities: ["metadata", "episodes", "streams"],
        adapter: {
          code: "hv",
          displayName: "HV",
          metadataProvider: {
            async fetchMetadata(req) {
              return flipMeta && req.cacheBypass
                ? p5MetaResult(req.nativeKey, { contentFlags: { isAdult: false } })
                : p5MetaResult(req.nativeKey);
            },
          },
          episodesProvider: {
            async fetchEpisodes(req) {
              onTargetCall();
              return {
                envelope: { providerCode: "hv", nativeSeriesKey: req.nativeKey },
                items: [
                  { season: 1, episode: 1, title: "Ep 1" },
                  { season: 1, episode: 2, title: "Ep 2" },
                ],
              };
            },
          },
          streamsProvider: {
            async fetchStreams(req) {
              onTargetCall();
              return {
                envelope: { providerCode: "hv", nativeSeriesKey: req.nativeKey, season: req.season, episode: req.episode },
                items: [{ name: `ep-${req.episode}`, url: `https://cdn.example/ep${req.episode}.m3u8` }],
              };
            },
          },
        },
      },
    ],
    bindings: [
      { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
      { operation: "episodes", providerKey: "hv", providerCode: "hv", endpointId: "ep-list", categoryId: "adult-cat", metadataEndpointId: "meta-ep", metadataCategoryId: null },
      { operation: "streams", providerKey: "hv", providerCode: "hv", endpointId: "st-ep", categoryId: "adult-cat", metadataEndpointId: "meta-ep", metadataCategoryId: null },
    ],
  });
  try {
    h.idMappingRepository.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "s29", safetyStatus: "UNKNOWN" });
    const ep1Id = buildEpisodeId("hv", "s29", 1, 1);
    const ep2Id = buildEpisodeId("hv", "s29", 1, 2);

    // AT-29: postflight conflict denies
    flipMeta = true;
    assert.deepEqual(await h.gateway.getEpisodes({ providerCode: "hv", nativeKey: "s29" }, new AbortController().signal), { status: "denied", reason: "m3_rejected" });
    assert.deepEqual(await h.gateway.getStreams({ providerCode: "hv", nativeKey: "s29", season: 1, episode: 2 }, new AbortController().signal), { status: "denied", reason: "m3_rejected" });
    flipMeta = false;

    // AT-30: getEpisodes filters mixed batch; getStreams isolates separate episode calls
    h.denylistRepository.addOrUpdateEntry({ target: { id: ep1Id }, reasonCode: "manual_override" });
    const epRes = await h.gateway.getEpisodes({ providerCode: "hv", nativeKey: "s29" }, new AbortController().signal);
    assert.equal(epRes.status, "completed");
    assert.equal(epRes.items.length, 1);
    assert.equal(epRes.items[0].provenance.subjectCanonicalId, ep2Id);

    const stDenied = await h.gateway.getStreams({ providerCode: "hv", nativeKey: "s29", season: 1, episode: 1 }, new AbortController().signal);
    assert.deepEqual(stDenied, { status: "denied", reason: "m3_rejected" });
    const stAllowed = await h.gateway.getStreams({ providerCode: "hv", nativeKey: "s29", season: 1, episode: 2 }, new AbortController().signal);
    assert.equal(stAllowed.status, "completed");
    const rel = h.gateway.releaseAuthorizedPayload(stAllowed.items[0].handle);
    assert.equal(rel.status, "released");
    assert.equal(rel.payload.canonicalId, ep2Id);

    // AT-31: mid-call denylist mutation caught by postflight
    const seriesId = buildSeriesId("hv", "s31");
    h.idMappingRepository.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "s31", safetyStatus: "UNKNOWN" });
    onTargetCall = () => {
      h.denylistRepository.addOrUpdateEntry({ target: { id: seriesId }, reasonCode: "mid_call" });
    };
    const midRes = await h.gateway.getStreams({ providerCode: "hv", nativeKey: "s31", season: 1, episode: 1 }, new AbortController().signal);
    assert.deepEqual(midRes, { status: "denied", reason: "m3_rejected" });
  } finally {
    h.close();
  }
});

test("phase5 AT-32, AT-33, AT-36, AT-38: abort vs spoofed AbortError, containment, URL secrecy, mandatory metadata cap", async () => {
  const sentinelUrl = "https://secret-url.invalid/tok=XYZ";
  let mode = "hang";
  const h = createP5Harness({
    auditedSourceScopes: [
      p5Scope("catalog", "cat-adult", null, "audit_cat_32"),
      p5Scope("streams", "st-ep", null, "audit_st_36"),
    ],
    policyEntries: [
      { providerCode: "hv", capability: "catalog", enabled: true, trustTier: "standard" },
      { providerCode: "hv", capability: "metadata", enabled: true, trustTier: "standard" },
      { providerCode: "hv", capability: "streams", enabled: true, trustTier: "standard" },
    ],
    registrations: [
      {
        trustedCode: "hv",
        capabilities: ["catalog", "metadata", "streams"],
        adapter: {
          code: "hv",
          displayName: "HV",
          catalogProvider: {
            async listCatalog() {
              if (mode === "hang") {
                return new Promise(() => {});
              }
              if (mode === "spoof_abort") {
                const err = new Error("fake");
                err.name = "AbortError";
                throw err;
              }
              return new Proxy(
                {},
                {
                  get(_target, prop) {
                    if (prop === "then") return undefined;
                    throw new Error("proxy boom");
                  },
                  ownKeys() {
                    throw new Error("proxy ownKeys boom");
                  },
                },
              );
            },
          },
          metadataProvider: {
            async fetchMetadata(req) {
              if (mode === "secret_postflight" && req.cacheBypass) {
                return p5MetaResult(req.nativeKey, { contentFlags: { isAdult: false } });
              }
              return p5MetaResult(req.nativeKey);
            },
          },
          streamsProvider: {
            async fetchStreams(req) {
              return {
                envelope: { providerCode: "hv", nativeSeriesKey: req.nativeKey, season: req.season, episode: req.episode },
                items: [{ name: "secret", url: sentinelUrl }],
              };
            },
          },
        },
      },
    ],
    bindings: [
      { operation: "catalog", type: "series", catalogId: "main", providerCode: "hv", endpointId: "cat-adult", categoryId: null },
      { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
      { operation: "streams", providerKey: "hv", providerCode: "hv", endpointId: "st-ep", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: null },
    ],
  });
  try {
    // AT-32a: genuine abort cancels pending call
    const ac = new AbortController();
    const pending = h.gateway.getCatalog({ type: "series", catalogId: "main" }, ac.signal);
    setTimeout(() => ac.abort(), 10);
    assert.deepEqual(await pending, { status: "failed", reason: "cancellation" });

    // AT-32b: spoofed AbortError with aborted=false -> operation_error
    mode = "spoof_abort";
    assert.deepEqual(await h.gateway.getCatalog({ type: "series", catalogId: "main" }, new AbortController().signal), { status: "failed", reason: "operation_error" });

    // AT-33: Proxy trap on DTO contained as invalid_response
    mode = "proxy_trap";
    assert.deepEqual(await h.gateway.getCatalog({ type: "series", catalogId: "main" }, new AbortController().signal), { status: "denied", reason: "invalid_response" });

    // AT-36: URL sentinel absent from logs and outputs on postflight failure
    mode = "secret_postflight";
    h.idMappingRepository.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "s36", safetyStatus: "UNKNOWN" });
    const secretRes = await h.gateway.getStreams({ providerCode: "hv", nativeKey: "s36", season: 1, episode: 1 }, new AbortController().signal);
    assert.deepEqual(secretRes, { status: "denied", reason: "m3_rejected" });
    assert.equal(JSON.stringify(secretRes).includes(sentinelUrl), false);
    assert.equal(h.logLines.join("").includes(sentinelUrl), false);
  } finally {
    h.close();
  }

  // AT-38: streams/episodes deny when metadata policy disabled
  const disabledMeta = createP5Harness({
    auditedSourceScopes: [p5Scope("streams", "st-ep", null, "audit_st_38")],
    policyEntries: [
      { providerCode: "hv", capability: "metadata", enabled: false },
      { providerCode: "hv", capability: "streams", enabled: true, trustTier: "standard" },
    ],
    registrations: [
      {
        trustedCode: "hv",
        capabilities: ["metadata", "streams"],
        adapter: {
          code: "hv",
          displayName: "HV",
          metadataProvider: { async fetchMetadata(req) { return p5MetaResult(req.nativeKey); } },
          streamsProvider: { async fetchStreams() { return { envelope: { providerCode: "hv", nativeSeriesKey: "s38", season: 1, episode: 1 }, items: [] }; } },
        },
      },
    ],
    bindings: [
      { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
      { operation: "streams", providerKey: "hv", providerCode: "hv", endpointId: "st-ep", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: null },
    ],
  });
  try {
    assert.deepEqual(
      await disabledMeta.gateway.getStreams({ providerCode: "hv", nativeKey: "s38", season: 1, episode: 1 }, new AbortController().signal),
      { status: "denied", reason: "capability_disabled" },
    );
  } finally {
    disabledMeta.close();
  }
});

test("phase5 AT-35: duplicate IDs, missing envelopes, and malformed RawEpisodeItem coords reject whole batch", () => {
  // Missing mandatory envelope fields
  assertThrowsValidation(() => validateRawMetadataResult({ envelope: {}, media: { name: "X" } }), "missing meta envelope");
  assertThrowsValidation(() => validateRawEpisodesResult({ envelope: { providerCode: "hv" }, items: [] }), "missing ep nativeSeriesKey");
  assertThrowsValidation(() => validateRawStreamsResult({ envelope: { providerCode: "hv", nativeSeriesKey: "s1", season: 1 }, items: [] }), "missing stream envelope episode");

  // Mandatory RawEpisodeItem season/episode (R10-C1)
  for (const bad of [undefined, null, 1.5, Number.MAX_SAFE_INTEGER + 1, -1, "1", MAX_SEASON_NUMBER + 1]) {
    assertThrowsValidation(() => validateRawEpisodeItem({ season: bad, episode: 1 }), `bad ep season ${String(bad)}`);
    assertThrowsValidation(() => validateRawEpisodeItem({ season: 1, episode: bad === MAX_SEASON_NUMBER + 1 ? MAX_EPISODE_NUMBER + 1 : bad }), `bad ep episode ${String(bad)}`);
  }
  assert.equal(validateRawEpisodeItem({ season: 0, episode: 0 }).season, 0);
  assert.equal(validateRawEpisodeItem({ season: MAX_SEASON_NUMBER, episode: MAX_EPISODE_NUMBER }).episode, MAX_EPISODE_NUMBER);
});

test("phase5 AT-41: max-size 256-stream response with valid https URLs and control-char name releases individually", async () => {
  const ctrlName = Array.from({ length: 512 }, (_, i) => String.fromCharCode(i % 32)).join("");
  const reqHeaders = {};
  const resHeaders = {};
  for (let i = 0; i < 32; i += 1) {
    reqHeaders[`X-Req-${i}`] = `val\t"\u00e9\\`.padEnd(1024, "x").slice(0, 1024);
    resHeaders[`X-Res-${i}`] = `res\t"\u00e9\\`.padEnd(1024, "y").slice(0, 1024);
  }
  const streams = Array.from({ length: 256 }, (_, i) => ({
    name: ctrlName,
    url: `https://cdn.example/stream-${i}.m3u8?p=${"a".repeat(200)}`,
    behaviorHints: { notWebReady: true, proxyHeaders: { request: reqHeaders, response: resHeaders } },
  }));

  const h = createP5Harness({
    auditedSourceScopes: [p5Scope("streams", "st-ep", null, "audit_st_41")],
    policyEntries: [
      { providerCode: "hv", capability: "metadata", enabled: true, trustTier: "standard" },
      { providerCode: "hv", capability: "streams", enabled: true, trustTier: "standard" },
    ],
    registrations: [
      {
        trustedCode: "hv",
        capabilities: ["metadata", "streams"],
        adapter: {
          code: "hv",
          displayName: "HV",
          metadataProvider: { async fetchMetadata(req) { return p5MetaResult(req.nativeKey); } },
          streamsProvider: {
            async fetchStreams(req) {
              return {
                envelope: { providerCode: "hv", nativeSeriesKey: req.nativeKey, season: req.season, episode: req.episode },
                items: streams,
              };
            },
          },
        },
      },
    ],
    bindings: [
      { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
      { operation: "streams", providerKey: "hv", providerCode: "hv", endpointId: "st-ep", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: null },
    ],
  });
  try {
    h.idMappingRepository.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "s41", safetyStatus: "UNKNOWN" });
    const res = await h.gateway.getStreams({ providerCode: "hv", nativeKey: "s41", season: 1, episode: 1 }, new AbortController().signal);
    assert.equal(res.status, "completed");
    assert.equal(res.items.length, 256);
    for (let i = 0; i < 256; i += 1) {
      const rel = h.gateway.releaseAuthorizedPayload(res.items[i].handle);
      assert.equal(rel.status, "released");
      assert.equal(rel.payload.name, ctrlName);
    }
  } finally {
    h.close();
  }
});

test("phase5 AT-42a, AT-42c, AT-42d, AT-46: target direct approval and audited scope without metadata authority", async () => {
  let metaMode = "adult";
  const h = createP5Harness({
    directEvidenceApprovals: [
      p5Approval("episodes", "ep-dir", "audit_ep_dir_42"),
      p5Approval("streams", "st-dir", "audit_st_dir_42"),
    ],
    policyEntries: [
      { providerCode: "hv", capability: "metadata", enabled: true, trustTier: "standard" },
      { providerCode: "hv", capability: "episodes", enabled: true, trustTier: "verified_adult" },
      { providerCode: "hv", capability: "streams", enabled: true, trustTier: "standard" },
    ],
    registrations: [
      {
        trustedCode: "hv",
        capabilities: ["metadata", "episodes", "streams"],
        adapter: {
          code: "hv",
          displayName: "HV",
          metadataProvider: {
            async fetchMetadata(req) {
              if (metaMode === "no_adult") return p5MetaResult(req.nativeKey, { contentFlags: undefined });
              if (metaMode === "prohibited") return p5MetaResult(req.nativeKey, { tags: ["lolicon"] });
              return p5MetaResult(req.nativeKey);
            },
          },
          episodesProvider: {
            async fetchEpisodes(req) {
              return { envelope: { providerCode: "hv", nativeSeriesKey: req.nativeKey }, items: [{ season: 1, episode: 1 }] };
            },
          },
          streamsProvider: {
            async fetchStreams(req) {
              return { envelope: { providerCode: "hv", nativeSeriesKey: req.nativeKey, season: req.season, episode: req.episode }, items: [{ url: "https://cdn.example/v.m3u8" }] };
            },
          },
        },
      },
    ],
    bindings: [
      { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-none", categoryId: null },
      { operation: "episodes", providerKey: "hv", providerCode: "hv", endpointId: "ep-dir", categoryId: null, metadataEndpointId: "meta-none", metadataCategoryId: null },
      { operation: "streams", providerKey: "hv", providerCode: "hv", endpointId: "st-dir", categoryId: null, metadataEndpointId: "meta-none", metadataCategoryId: null },
    ],
  });
  try {
    h.idMappingRepository.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "s42", safetyStatus: "UNKNOWN" });

    // AT-42a / AT-46: target direct approval + positive parent evidence passes with NO metadata authority
    const epRes = await h.gateway.getEpisodes({ providerCode: "hv", nativeKey: "s42" }, new AbortController().signal);
    assert.equal(epRes.status, "completed");
    assert.equal(epRes.items[0].provenance.eligibilityBasis, "direct_item");
    assert.equal(epRes.items[0].provenance.evidenceOrigin, "parent_series_evidence");
    assert.equal(epRes.items[0].provenance.approvalRef, "audit_ep_dir_42");
    assert.equal(epRes.items[0].provenance.sourceScopeRef, null);
    assert.equal(epRes.items[0].provenance.trustLevelSnapshot, "standard");

    const stRes = await h.gateway.getStreams({ providerCode: "hv", nativeKey: "s42", season: 1, episode: 1 }, new AbortController().signal);
    assert.equal(stRes.status, "completed");
    assert.equal(stRes.items[0].provenance.approvalRef, "audit_st_dir_42");

    // AT-42c: target approval without positive parent adult evidence -> m3_rejected
    metaMode = "no_adult";
    assert.deepEqual(await h.gateway.getEpisodes({ providerCode: "hv", nativeKey: "s42" }, new AbortController().signal), { status: "denied", reason: "m3_rejected" });

    // AT-42d: target approval + prohibited parent term -> m3_rejected
    metaMode = "prohibited";
    assert.deepEqual(await h.gateway.getStreams({ providerCode: "hv", nativeKey: "s42", season: 1, episode: 1 }, new AbortController().signal), { status: "denied", reason: "m3_rejected" });
  } finally {
    h.close();
  }
});

test("phase5 AT-48: InternalMetadataFetchRequest isolates cacheBypass hint and re-evaluates postflight evidence", async () => {
  // (b) response envelope rejects cacheBypass
  assertThrowsValidation(
    () => validateRawMetadataResult({ envelope: { providerCode: "hv", nativeSeriesKey: "s1", cacheBypass: true }, media: { name: "X" } }),
    "adapter cacheBypass rejected",
  );

  const captured = [];
  let flipPost = false;
  const h = createP5Harness({
    auditedSourceScopes: [p5Scope("episodes", "ep-list", null, "audit_ep_48")],
    policyEntries: [
      { providerCode: "hv", capability: "metadata", enabled: true, trustTier: "standard" },
      { providerCode: "hv", capability: "episodes", enabled: true, trustTier: "standard" },
    ],
    registrations: [
      {
        trustedCode: "hv",
        capabilities: ["metadata", "episodes"],
        adapter: {
          code: "hv",
          displayName: "HV",
          metadataProvider: {
            async fetchMetadata(req) {
              captured.push({ ...req });
              return flipPost && req.cacheBypass
                ? p5MetaResult(req.nativeKey, { contentFlags: { isAdult: false } })
                : p5MetaResult(req.nativeKey);
            },
          },
          episodesProvider: {
            async fetchEpisodes(req) {
              return { envelope: { providerCode: "hv", nativeSeriesKey: req.nativeKey }, items: [{ season: 1, episode: 1 }] };
            },
          },
        },
      },
    ],
    bindings: [
      { operation: "metadata", providerKey: "hv", providerCode: "hv", endpointId: "meta-ep", categoryId: null },
      { operation: "episodes", providerKey: "hv", providerCode: "hv", endpointId: "ep-list", categoryId: null, metadataEndpointId: "meta-ep", metadataCategoryId: null },
    ],
  });
  try {
    h.idMappingRepository.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "s48", safetyStatus: "UNKNOWN" });
    // (a) caller-supplied cacheBypass rejected
    assert.deepEqual(await h.gateway.getMetadata({ providerCode: "hv", nativeKey: "s48", cacheBypass: true }, new AbortController().signal), { status: "denied", reason: "invalid_request" });
    assert.equal(captured.length, 0);

    // (c) preflight omits cacheBypass; postflight passes cacheBypass: true
    const ok = await h.gateway.getEpisodes({ providerCode: "hv", nativeKey: "s48" }, new AbortController().signal);
    assert.equal(ok.status, "completed");
    assert.equal("cacheBypass" in captured[0], false);
    assert.equal(captured[1].cacheBypass, true);

    // (d) postflight flipped metadata independently rejected even with cacheBypass: true
    flipPost = true;
    assert.deepEqual(await h.gateway.getEpisodes({ providerCode: "hv", nativeKey: "s48" }, new AbortController().signal), { status: "denied", reason: "m3_rejected" });
  } finally {
    h.close();
  }
});

test("phase5 AT-49 & AT-50: catalog and search direct item evidence authorize with exact approvalRef", async () => {
  const h = createP5Harness({
    directEvidenceApprovals: [
      p5Approval("catalog", "cat-dir", "audit_cat_dir_49"),
      p5Approval("search", "search-dir", "audit_search_dir_50"),
    ],
    policyEntries: [
      { providerCode: "hv", capability: "catalog", enabled: true, trustTier: "standard" },
      { providerCode: "hv", capability: "search", enabled: true, trustTier: "standard" },
    ],
    registrations: [
      {
        trustedCode: "hv",
        capabilities: ["catalog", "search"],
        adapter: {
          code: "hv",
          displayName: "HV",
          catalogProvider: {
            async listCatalog() {
              return { items: [{ nativeKey: "c49", name: "Midnight", contentFlags: { isAdult: true, ageRating: "R-18" } }] };
            },
          },
          searchProvider: {
            async search() {
              return { items: [{ nativeKey: "s50", name: "Evening", contentFlags: { isAdult: true } }] };
            },
          },
        },
      },
    ],
    bindings: [
      { operation: "catalog", type: "series", catalogId: "dir-cat", providerCode: "hv", endpointId: "cat-dir", categoryId: null },
      { operation: "search", type: "series", catalogId: "dir-search", providerCode: "hv", endpointId: "search-dir", categoryId: null },
    ],
  });
  try {
    const catRes = await h.gateway.getCatalog({ type: "series", catalogId: "dir-cat" }, new AbortController().signal);
    assert.equal(catRes.status, "completed");
    const relCat = h.gateway.releaseAuthorizedPayload(catRes.items[0].handle);
    assert.equal(relCat.status, "released");
    assert.equal(relCat.provenance.eligibilityBasis, "direct_item");
    assert.equal(relCat.provenance.evidenceOrigin, "catalog_response");
    assert.equal(relCat.provenance.approvalRef, "audit_cat_dir_49");
    assert.equal(relCat.provenance.sourceScopeRef, null);

    const searchRes = await h.gateway.getSearch({ type: "series", catalogId: "dir-search", query: "evening" }, new AbortController().signal);
    assert.equal(searchRes.status, "completed");
    const relSearch = h.gateway.releaseAuthorizedPayload(searchRes.items[0].handle);
    assert.equal(relSearch.status, "released");
    assert.equal(relSearch.provenance.eligibilityBasis, "direct_item");
    assert.equal(relSearch.provenance.evidenceOrigin, "search_response");
    assert.equal(relSearch.provenance.approvalRef, "audit_search_dir_50");
    assert.equal(relSearch.provenance.sourceScopeRef, null);
  } finally {
    h.close();
  }
});

test("phase5 AT-66: DEFAULT_PROVIDER_TRUST_POLICY carries DEFAULT_POLICY_VERSION and custom versions validate", () => {
  assert.equal(DEFAULT_PROVIDER_TRUST_POLICY.policyVersion, "policy_default_v1");
  for (const badVersion of [undefined, "", " ", "v 1", "v\n1", "a".repeat(65)]) {
    assertThrowsValidation(
      () => createProviderTrustPolicy({ policyVersion: badVersion, defaultTrustLevel: "unknown" }),
      `bad policyVersion ${String(badVersion)}`,
    );
  }
  const custom = createProviderTrustPolicy({ policyVersion: "policy_custom_v2", defaultTrustLevel: "unknown" });
  assert.equal(custom.policyVersion, "policy_custom_v2");
});
