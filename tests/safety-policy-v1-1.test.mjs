// Balanced Policy v1.1 classifier & enforcer tests (Phase 2 + P1 remediation).
// Verifies strict separation between public SafetyGate and host-authorized
// operation-bound evaluators (createSafetyGateWithHostAuthority().forOperation),
// closed-schema host context validation (rejecting accessors/extra keys/mutation),
// exact scope & direct-approval binding, live revocation, optional metadata rules,
// minor/denylist precedence, MINOR_SETTING_* adult-context enforcement, episode
// inheritance, and strict episode-only stream authorization.

import assert from "node:assert/strict";
import test from "node:test";
import { openDatabase } from "../dist/db/database.js";
import { createIdMappingRepository } from "../dist/db/id-mapping-repository.js";
import { createSafetyDenylistRepository } from "../dist/db/safety-denylist-repository.js";
import { createContentSafetyGate } from "../dist/safety/classifier.js";
import { createSafetyGateWithHostAuthority } from "../dist/safety/classifier-test-authority.js";
import {
  evaluateStreamAccess,
  filterSafeEpisodes,
  filterStreams,
} from "../dist/safety/enforcers.js";
import { buildEpisodeId, buildSeriesId } from "../dist/utils/id-codec.js";

const AUDITED_SCOPE = Object.freeze({
  providerCode: "hv",
  operation: "catalog",
  endpointId: "catalog-list",
  categoryId: "adult-series",
  classification: "adult_only",
  auditRef: "AUDIT-SCOPE-001",
  verifiedAt: "2026-12-30T00:00:00.000Z",
});

const DIRECT_APPROVAL = Object.freeze({
  providerCode: "hv",
  operation: "metadata",
  endpointId: "series-detail",
  auditRef: "AUDIT-DIRECT-001",
  verifiedAt: "2026-12-30T00:00:00.000Z",
});

function createPolicyAuthority(options = {}) {
  const { extraScopes = [], extraApprovals = [], ...gateOptions } = options;
  let scopeEnabled = true;
  let directEnabled = true;
  const allScopes = [AUDITED_SCOPE, ...extraScopes];
  const allApprovals = [DIRECT_APPROVAL, ...extraApprovals];
  const authority = createSafetyGateWithHostAuthority({
    resolveAuditedSourceScope: (providerCode, operation, endpointId, categoryId) => {
      if (!scopeEnabled) {
        return undefined;
      }
      return allScopes.find(
        (scope) =>
          providerCode === scope.providerCode &&
          operation === scope.operation &&
          endpointId === scope.endpointId &&
          categoryId === scope.categoryId,
      );
    },
    resolveDirectEvidenceApproval: (providerCode, operation, endpointId) => {
      if (!directEnabled) {
        return undefined;
      }
      return allApprovals.find(
        (approval) =>
          providerCode === approval.providerCode &&
          operation === approval.operation &&
          endpointId === approval.endpointId,
      );
    },
    ...gateOptions,
  });
  return {
    ...authority,
    setScopeEnabled(next) {
      scopeEnabled = next;
    },
    setDirectEnabled(next) {
      directEnabled = next;
    },
  };
}

test("P1: public SafetyGate rejects caller-supplied sourceScope and directEvidenceApproval even when valid host resolvers exist", () => {
  const { safetyGate } = createPolicyAuthority();
  const defaultGate = createContentSafetyGate();
  const seriesId = buildSeriesId("hv", "forged-scope");

  for (const gate of [safetyGate, defaultGate]) {
    // Even passing the EXACT real host-audited scope object on public SafetyGate -> UNKNOWN
    const forgedScopeResult = gate.evaluateDetailed({
      boundary: "catalog",
      id: seriesId,
      source: { providerCode: "hv", nativeKey: "forged-scope", trustLevel: "standard" },
      sourceScope: { ...AUDITED_SCOPE },
      text: { title: "Midnight Lounge" },
    });
    assert.equal(forgedScopeResult.decision, "UNKNOWN");
    assert.ok(forgedScopeResult.reasonCodes.includes("source_scope_mismatch"));

    // Even passing the EXACT real directEvidenceApproval object on public SafetyGate -> UNKNOWN
    const forgedDirectResult = gate.evaluateDetailed({
      boundary: "catalog",
      id: seriesId,
      source: { providerCode: "hv", nativeKey: "forged-scope", trustLevel: "standard" },
      directEvidenceApproval: { ...DIRECT_APPROVAL },
      providerFlags: { isAdult: true, ageRating: "R-18" },
      text: { title: "Midnight Lounge" },
    });
    assert.equal(forgedDirectResult.decision, "UNKNOWN");
    assert.ok(forgedDirectResult.reasonCodes.includes("direct_evidence_unapproved"));

    // isAdultCatalog alone never self-authenticates on public SafetyGate
    const forgedCatalogFlag = gate.evaluateDetailed({
      boundary: "catalog",
      id: seriesId,
      source: { providerCode: "hv", nativeKey: "forged-scope", trustLevel: "verified_adult" },
      providerFlags: { isAdultCatalog: true },
      text: { title: "Midnight Lounge" },
    });
    assert.equal(forgedCatalogFlag.decision, "UNKNOWN");
    assert.ok(forgedCatalogFlag.reasonCodes.includes("direct_evidence_unapproved"));
  }
});

test("P1: forOperation validates closed schema, rejects accessors/extra/symbol keys, and ignores post-creation mutation", () => {
  const { forOperation } = createPolicyAuthority();
  const seriesId = buildSeriesId("hv", "host-ctx");

  const evalWith = (ctx) =>
    forOperation(ctx).evaluateDetailed({
      boundary: "catalog",
      id: seriesId,
      source: { providerCode: "hv", nativeKey: "host-ctx", trustLevel: "standard" },
      text: { title: "Midnight Lounge" },
    });

  // Getter/accessor MUST be rejected without ever invoking it
  let getterCalls = 0;
  const getterCtx = { providerCode: "hv", operation: "catalog", categoryId: "adult-series" };
  Object.defineProperty(getterCtx, "endpointId", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return "catalog-list";
    },
  });
  const getterRes = evalWith(getterCtx);
  assert.equal(getterRes.decision, "UNKNOWN");
  assert.equal(getterCalls, 0);
  assert.ok(getterRes.reasonCodes.includes("source_scope_mismatch"));

  // Extra property, symbol property, non-plain prototype, invalid values -> UNKNOWN
  const sym = Symbol("extra");
  const symCtx = {
    providerCode: "hv",
    operation: "catalog",
    endpointId: "catalog-list",
    categoryId: "adult-series",
    [sym]: "sneaky",
  };
  class CustomCtx {
    providerCode = "hv";
    operation = "catalog";
    endpointId = "catalog-list";
    categoryId = "adult-series";
  }
  for (const badCtx of [
    null,
    undefined,
    [],
    "hv",
    { providerCode: "hv", operation: "catalog", endpointId: "catalog-list", categoryId: "adult-series", extra: true },
    symCtx,
    new CustomCtx(),
    { providerCode: "hv", operation: "catalog", endpointId: " catalog-list", categoryId: "adult-series" },
    { providerCode: "hv", operation: "catalog", endpointId: "catalog-list", categoryId: "adult\nseries" },
    { providerCode: "bad!", operation: "catalog", endpointId: "catalog-list", categoryId: "adult-series" },
    { providerCode: "hv", operation: "catalog", endpointId: "" },
  ]) {
    const res = evalWith(badCtx);
    assert.equal(res.decision, "UNKNOWN", `expected UNKNOWN for bad host context`);
    assert.ok(res.reasonCodes.includes("source_scope_mismatch"));
  }

  // Post-creation mutation of the caller object MUST have zero effect on the frozen bound context
  const mutableCtx = {
    providerCode: "hv",
    operation: "catalog",
    endpointId: "catalog-list",
    categoryId: "adult-series",
  };
  const opGate = forOperation(mutableCtx);
  mutableCtx.endpointId = "other-endpoint";
  mutableCtx.categoryId = "general";
  mutableCtx.providerCode = "other";
  mutableCtx.operation = "metadata";

  assert.equal(
    opGate.evaluate({
      boundary: "catalog",
      id: seriesId,
      source: { providerCode: "hv", nativeKey: "host-ctx", trustLevel: "standard" },
      text: { title: "Midnight Lounge" },
    }),
    "ALLOW",
  );
});

test("P1: bound evaluator enforces exact provider+endpoint+category, blocks caller overrides, rejects missing category, and supports live revocation", () => {
  const authority = createPolicyAuthority();
  const { forOperation } = authority;
  const seriesId = buildSeriesId("hv", "scoped-item");
  const otherProviderId = buildSeriesId("other", "scoped-item");

  // Exact bound audited scope -> ALLOW without providerFlags or optional metadata
  const adultOp = forOperation({
    providerCode: "hv",
    operation: "catalog",
    endpointId: "catalog-list",
    categoryId: "adult-series",
  });
  const okScope = adultOp.evaluateDetailed({
    boundary: "catalog",
    id: seriesId,
    source: { providerCode: "hv", nativeKey: "scoped-item", trustLevel: "standard" },
    text: { title: "Midnight Lounge" },
  });
  assert.equal(okScope.decision, "ALLOW");
  assert.ok(okScope.reasonCodes.includes("audited_source_scope_allow"));

  // Caller-supplied sourceScope/directEvidenceApproval inside opGate -> UNKNOWN (never widens or overrides)
  const overrideScope = adultOp.evaluateDetailed({
    boundary: "catalog",
    id: seriesId,
    source: { providerCode: "hv", nativeKey: "scoped-item", trustLevel: "standard" },
    sourceScope: { ...AUDITED_SCOPE, categoryId: "other" },
    text: { title: "Midnight Lounge" },
  });
  assert.equal(overrideScope.decision, "UNKNOWN");
  assert.ok(overrideScope.reasonCodes.includes("source_scope_mismatch"));

  const overrideDirect = adultOp.evaluateDetailed({
    boundary: "catalog",
    id: seriesId,
    source: { providerCode: "hv", nativeKey: "scoped-item", trustLevel: "standard" },
    directEvidenceApproval: DIRECT_APPROVAL,
    text: { title: "Midnight Lounge" },
  });
  assert.equal(overrideDirect.decision, "UNKNOWN");
  assert.ok(overrideDirect.reasonCodes.includes("direct_evidence_unapproved"));

  // General/mixed endpoint cannot borrow audited adult-list scope via caller input.sourceScope
  const generalOp = forOperation({
    providerCode: "hv",
    operation: "catalog",
    endpointId: "general-list",
    categoryId: "general",
  });
  const crossEndpoint = generalOp.evaluateDetailed({
    boundary: "catalog",
    id: seriesId,
    source: { providerCode: "hv", nativeKey: "scoped-item", trustLevel: "verified_adult" },
    sourceScope: AUDITED_SCOPE,
    text: { title: "Midnight Lounge" },
  });
  assert.equal(crossEndpoint.decision, "UNKNOWN");
  assert.ok(crossEndpoint.reasonCodes.includes("source_scope_mismatch"));

  // Missing categoryId (normalizes to null) cannot match non-null audited scope
  const missingCategoryOp = forOperation({
    providerCode: "hv",
    operation: "catalog",
    endpointId: "catalog-list",
  });
  assert.equal(
    missingCategoryOp.evaluate({
      boundary: "catalog",
      id: seriesId,
      source: { providerCode: "hv", nativeKey: "scoped-item", trustLevel: "standard" },
      text: { title: "Midnight Lounge" },
    }),
    "UNKNOWN",
  );

  // Explicit categoryId: null scope matches strictly null (never string "null")
  const nullScopeAuthority = createPolicyAuthority({
    extraScopes: [
      Object.freeze({
        providerCode: "hv",
        operation: "catalog",
        endpointId: "null-cat-list",
        categoryId: null,
        classification: "adult_only",
        auditRef: "AUDIT-NULL-CAT-1",
        verifiedAt: "2026-12-30T00:00:00.000Z",
      }),
    ],
  });
  const nullCatOutcome = nullScopeAuthority
    .forOperation({
      providerCode: "hv",
      operation: "catalog",
      endpointId: "null-cat-list",
      categoryId: null,
    })
    .evaluateDetailedWithProvenance({
      boundary: "catalog",
      id: seriesId,
      source: { providerCode: "hv", nativeKey: "scoped-item", trustLevel: "standard" },
      text: { title: "Midnight Lounge" },
    });
  assert.equal(nullCatOutcome.result.decision, "ALLOW");
  assert.equal(nullCatOutcome.provenance?.eligibilityBasis, "audited_source_scope");
  assert.equal(nullCatOutcome.provenance?.evidenceOrigin, "host_audited_scope");
  assert.equal(nullCatOutcome.provenance?.sourceScopeRef, "AUDIT-NULL-CAT-1");
  assert.equal(nullCatOutcome.provenance?.approvalRef, null);
  assert.equal(
    nullScopeAuthority
      .forOperation({
        providerCode: "hv",
        operation: "catalog",
        endpointId: "null-cat-list",
        categoryId: "null",
      })
      .evaluate({
        boundary: "catalog",
        id: seriesId,
        source: { providerCode: "hv", nativeKey: "scoped-item", trustLevel: "standard" },
        text: { title: "Midnight Lounge" },
      }),
    "UNKNOWN",
  );

  // Provider mismatch between bound host context and item ID -> UNKNOWN
  assert.equal(
    adultOp.evaluate({
      boundary: "catalog",
      id: otherProviderId,
      source: { providerCode: "other", nativeKey: "scoped-item", trustLevel: "verified_adult" },
      text: { title: "Midnight Lounge" },
    }),
    "UNKNOWN",
  );

  // Live revocation: revoking scope or direct approval immediately fails closed on the same evaluator
  authority.setScopeEnabled(false);
  assert.equal(
    adultOp.evaluate({
      boundary: "catalog",
      id: seriesId,
      source: { providerCode: "hv", nativeKey: "scoped-item", trustLevel: "standard" },
      text: { title: "Midnight Lounge" },
    }),
    "UNKNOWN",
  );

  const directOp = forOperation({
    providerCode: "hv",
    operation: "metadata",
    endpointId: "series-detail",
  });
  assert.equal(
    directOp.evaluate({
      boundary: "metadata",
      id: seriesId,
      source: { providerCode: "hv", nativeKey: "scoped-item", trustLevel: "standard" },
      providerFlags: { isAdult: true },
      text: { title: "Midnight Lounge" },
    }),
    "ALLOW",
  );
  authority.setDirectEnabled(false);
  assert.equal(
    directOp.evaluate({
      boundary: "metadata",
      id: seriesId,
      source: { providerCode: "hv", nativeKey: "scoped-item", trustLevel: "standard" },
      providerFlags: { isAdult: true },
      text: { title: "Midnight Lounge" },
    }),
    "UNKNOWN",
  );

  // Throwing resolver fails closed to UNKNOWN
  const throwingAuthority = createSafetyGateWithHostAuthority({
    resolveAuditedSourceScope: () => {
      throw new Error("policy store unavailable");
    },
    resolveDirectEvidenceApproval: () => {
      throw new Error("policy store unavailable");
    },
  });
  assert.equal(
    throwingAuthority
      .forOperation({
        providerCode: "hv",
        operation: "catalog",
        endpointId: "catalog-list",
        categoryId: "adult-series",
      })
      .evaluate({
        boundary: "catalog",
        id: seriesId,
        source: { providerCode: "hv", nativeKey: "scoped-item", trustLevel: "standard" },
        text: { title: "Midnight Lounge" },
      }),
    "UNKNOWN",
  );
});

test("v1.1 rules 1-8: missing title/unrecognized rating/trust separation, minor evidence, denylist, contradictions, and MINOR_SETTING_*", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  try {
    const idRepo = createIdMappingRepository(db);
    const denyRepo = createSafetyDenylistRepository(db);
    const { forOperation } = createPolicyAuthority({
      denylistRepository: denyRepo,
      idMappingRepository: idRepo,
    });
    const adultOp = forOperation({
      providerCode: "hv",
      operation: "catalog",
      endpointId: "catalog-list",
      categoryId: "adult-series",
    });
    const seriesId = buildSeriesId("hv", "scoped-conflict");

    // Missing title -> UNKNOWN even under bound audited scope
    assert.equal(
      adultOp.evaluate({
        boundary: "catalog",
        id: seriesId,
        source: { providerCode: "hv", nativeKey: "scoped-conflict", trustLevel: "standard" },
      }),
      "UNKNOWN",
    );

    // Unrecognized ageRating -> UNKNOWN even under bound audited scope
    const badRating = adultOp.evaluateDetailed({
      boundary: "catalog",
      id: seriesId,
      source: { providerCode: "hv", nativeKey: "scoped-conflict", trustLevel: "standard" },
      providerFlags: { ageRating: "CUSTOM-NR" },
      text: { title: "Midnight Lounge" },
    });
    assert.equal(badRating.decision, "UNKNOWN");
    assert.ok(badRating.matchedRuleIds.includes("RATING_UNRECOGNIZED"));

    // untrusted / unknown posture caps even bound audited scope at UNKNOWN
    for (const trustLevel of ["untrusted", "unknown"]) {
      assert.equal(
        adultOp.evaluate({
          boundary: "catalog",
          id: seriesId,
          source: { providerCode: "hv", nativeKey: "scoped-conflict", trustLevel },
          text: { title: "Midnight Lounge" },
        }),
        "UNKNOWN",
      );
    }

    // Explicit minor/prohibited terms REJECT even in bound audited adult-only scope
    assert.equal(
      adultOp.evaluate({
        boundary: "catalog",
        id: seriesId,
        source: { providerCode: "hv", nativeKey: "scoped-conflict", trustLevel: "standard" },
        text: { title: "Midnight lolicon club" },
      }),
      "REJECT",
    );

    // MINOR_SETTING_* MUST REJECT under bound audited adult-only scope without providerFlags
    for (const settingText of ["Secret classroom lounge", "koukou drama"]) {
      const res = adultOp.evaluateDetailed({
        boundary: "catalog",
        id: seriesId,
        source: { providerCode: "hv", nativeKey: "scoped-conflict", trustLevel: "standard" },
        text: { title: settingText },
      });
      assert.equal(res.decision, "REJECT", `expected REJECT for "${settingText}"`);
      assert.ok(res.reasonCodes.includes("minor_setting_adult_conflict"));
    }

    // Child/general rating + bound audited scope -> REJECT
    assert.equal(
      adultOp.evaluate({
        boundary: "catalog",
        id: seriesId,
        source: { providerCode: "hv", nativeKey: "scoped-conflict", trustLevel: "standard" },
        providerFlags: { ageRating: "TV-Y" },
        text: { title: "Midnight Lounge" },
      }),
      "REJECT",
    );

    // Contradictory flags / non-adult conflict rating + bound audited scope -> UNKNOWN
    for (const providerFlags of [
      { isAdult: false },
      { isAdultCatalog: false },
      { ageRating: "PG-13" },
    ]) {
      assert.equal(
        adultOp.evaluate({
          boundary: "catalog",
          id: seriesId,
          source: { providerCode: "hv", nativeKey: "scoped-conflict", trustLevel: "standard" },
          providerFlags,
          text: { title: "Midnight Lounge" },
        }),
        "UNKNOWN",
      );
    }

    // Manual denylist overrides bound audited adult-only scope
    denyRepo.addOrUpdateEntry({
      target: { id: seriesId },
      reasonCode: "manual_override",
    });
    assert.equal(
      adultOp.evaluate({
        boundary: "catalog",
        id: seriesId,
        source: { providerCode: "hv", nativeKey: "scoped-conflict", trustLevel: "verified_adult" },
        text: { title: "Midnight Lounge" },
      }),
      "REJECT",
    );
  } finally {
    db.close();
  }
});

test("v1.1 + P1 rules 9-12: parent-supported episodes, exact episode denylist, episode-only streams, and enforcer rejection of caller scope", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  try {
    const idRepo = createIdMappingRepository(db);
    const denyRepo = createSafetyDenylistRepository(db);
    const { safetyGate, forOperation } = createPolicyAuthority({
      denylistRepository: denyRepo,
      idMappingRepository: idRepo,
      extraScopes: [
        Object.freeze({
          providerCode: "hv",
          operation: "episodes",
          endpointId: "episodes-list",
          categoryId: "adult-series",
          classification: "adult_only",
          auditRef: "AUDIT-EP-SCOPE-1",
          verifiedAt: "2026-12-30T00:00:00.000Z",
        }),
        Object.freeze({
          providerCode: "hv",
          operation: "streams",
          endpointId: "streams-list",
          categoryId: "adult-series",
          classification: "adult_only",
          auditRef: "AUDIT-ST-SCOPE-1",
          verifiedAt: "2026-12-30T00:00:00.000Z",
        }),
      ],
    });
    const episodesOp = forOperation({
      providerCode: "hv",
      operation: "episodes",
      endpointId: "episodes-list",
      categoryId: "adult-series",
    });
    const streamsOp = forOperation({
      providerCode: "hv",
      operation: "streams",
      endpointId: "streams-list",
      categoryId: "adult-series",
    });
    const nativeKey = "ep-stream-series";
    const seriesId = buildSeriesId("hv", nativeKey);
    const ep1 = buildEpisodeId("hv", nativeKey, 1, 1);
    const ep2 = buildEpisodeId("hv", nativeKey, 1, 2);
    const ep3 = buildEpisodeId("hv", nativeKey, 1, 3);
    const sampleStreams = [{ name: "1080p", url: "https://example.invalid/ep.m3u8" }];

    const parentSignals = {
      id: seriesId,
      source: { providerCode: "hv", nativeKey, trustLevel: "standard" },
      text: { title: "Midnight Lounge" },
    };

    // Valid episode IDs with omitted text inherit eligible bound parent; prohibited episode text REJECTs
    const epsResult = filterSafeEpisodes(episodesOp, seriesId, parentSignals, [
      { id: ep1, season: 1, episode: 1 },
      { id: ep2, season: 1, episode: 2, title: "16 years old special" },
      { id: ep3, season: 1, episode: 3, overview: "Clean adult episode" },
    ]);
    assert.equal(epsResult.allowed, true);
    assert.deepEqual(epsResult.videos.map((v) => v.id), [ep1, ep3]);

    // Enforcers reject caller-supplied sourceScope/directEvidenceApproval even on public or bound gates
    const smuggledParent = { ...parentSignals, sourceScope: AUDITED_SCOPE };
    assert.equal(
      filterSafeEpisodes(safetyGate, seriesId, smuggledParent, [{ id: ep1, season: 1, episode: 1 }]).allowed,
      false,
    );
    assert.equal(evaluateStreamAccess(safetyGate, ep1, smuggledParent).allowed, false);
    assert.equal(evaluateStreamAccess(streamsOp, ep1, smuggledParent).allowed, false);

    // Series-only stream IDs MUST fail closed with UNKNOWN
    const seriesStream = evaluateStreamAccess(streamsOp, seriesId, parentSignals);
    assert.equal(seriesStream.allowed, false);
    assert.equal(seriesStream.decision, "UNKNOWN");
    assert.deepEqual(filterStreams(streamsOp, seriesId, sampleStreams, parentSignals), []);

    // Direct evaluate on series-only stream ID -> UNKNOWN (missing_episode_identity)
    const directSeriesStream = streamsOp.evaluateDetailed({
      boundary: "streams",
      id: seriesId,
      seriesSignals: parentSignals,
    });
    assert.equal(directSeriesStream.decision, "UNKNOWN");
    assert.ok(directSeriesStream.reasonCodes.includes("missing_episode_identity"));

    // Valid episode ID without episode text -> ALLOW under bound host authority
    const okStream = evaluateStreamAccess(streamsOp, ep1, parentSignals);
    assert.equal(okStream.allowed, true);
    assert.equal(okStream.decision, "ALLOW");

    // Mismatched season/episode coordinates -> UNKNOWN
    assert.equal(
      evaluateStreamAccess(streamsOp, ep1, parentSignals, { id: ep1, season: 1, episode: 99 }).decision,
      "UNKNOWN",
    );
    assert.equal(
      evaluateStreamAccess(streamsOp, ep1, parentSignals, { id: ep1, season: 2, episode: 1 }).decision,
      "UNKNOWN",
    );

    // Exact episode denylist blocks ONLY the denied episode; sibling episode remains ALLOW
    denyRepo.addOrUpdateEntry({
      target: { id: ep1 },
      reasonCode: "episode_violation",
    });
    const deniedEpStream = evaluateStreamAccess(streamsOp, ep1, parentSignals);
    assert.equal(deniedEpStream.allowed, false);
    assert.equal(deniedEpStream.decision, "REJECT");

    const siblingStream = evaluateStreamAccess(streamsOp, ep3, parentSignals);
    assert.equal(siblingStream.allowed, true);
    assert.equal(siblingStream.decision, "ALLOW");
  } finally {
    db.close();
  }
});

test("phase5 AT-42b: metadata approval or scope never authorizes episodes or streams", () => {
  const sharedEndpoint = "shared-endpoint";
  const seriesId = buildSeriesId("hv", "no-transfer");
  const epId = buildEpisodeId("hv", "no-transfer", 1, 1);
  const authority = createSafetyGateWithHostAuthority({
    resolveAuditedSourceScope: (providerCode, operation, endpointId, categoryId) =>
      providerCode === "hv" &&
      operation === "metadata" &&
      endpointId === sharedEndpoint &&
      categoryId === "adult-cat"
        ? {
            providerCode: "hv",
            operation: "metadata",
            endpointId: sharedEndpoint,
            categoryId: "adult-cat",
            classification: "adult_only",
            auditRef: "AUDIT-META-SCOPE",
            verifiedAt: "2026-12-30T00:00:00.000Z",
          }
        : undefined,
    resolveDirectEvidenceApproval: (providerCode, operation, endpointId) =>
      providerCode === "hv" && operation === "metadata" && endpointId === sharedEndpoint
        ? {
            providerCode: "hv",
            operation: "metadata",
            endpointId: sharedEndpoint,
            auditRef: "AUDIT-META-DIRECT",
            verifiedAt: "2026-12-30T00:00:00.000Z",
          }
        : undefined,
  });

  const parentSignals = {
    id: seriesId,
    source: { providerCode: "hv", nativeKey: "no-transfer", trustLevel: "standard" },
    providerFlags: { isAdult: true, ageRating: "R-18" },
    text: { title: "Midnight Lounge" },
  };

  // Even sharing exact endpointId & categoryId, metadata scope/approval cannot authorize episodes or streams
  for (const op of ["episodes", "streams"]) {
    const opGate = authority.forOperation({
      providerCode: "hv",
      operation: op,
      endpointId: sharedEndpoint,
      categoryId: "adult-cat",
    });
    const res = opGate.evaluateDetailed({
      boundary: op,
      id: epId,
      parentSeriesId: seriesId,
      seriesSignals: parentSignals,
      episode: { id: epId, season: 1, episode: 1 },
    });
    assert.equal(res.decision, "UNKNOWN", `metadata authority must not transfer to ${op}`);
  }
});

test("phase5 AT-64: episodes and streams apply moreRestrictiveTrust between metadata and target", () => {
  const seriesId = buildSeriesId("hv", "trust-matrix");
  const epId = buildEpisodeId("hv", "trust-matrix", 1, 1);
  const authority = createSafetyGateWithHostAuthority({
    resolveDirectEvidenceApproval: (providerCode, operation, endpointId) =>
      providerCode === "hv" &&
      (operation === "episodes" || operation === "streams") &&
      endpointId === "target-ep"
        ? {
            providerCode: "hv",
            operation,
            endpointId: "target-ep",
            auditRef: operation === "episodes" ? "AUDIT-EP-DIRECT" : "AUDIT-ST-DIRECT",
            verifiedAt: "2026-12-30T00:00:00.000Z",
          }
        : undefined,
  });

  for (const op of ["episodes", "streams"]) {
    const opGate = authority.forOperation({
      providerCode: "hv",
      operation: op,
      endpointId: "target-ep",
    });
    const evalTrust = (metadataTrust, targetTrust) =>
      opGate.evaluateDetailedWithProvenance({
        boundary: op,
        id: epId,
        parentSeriesId: seriesId,
        source: { providerCode: "hv", nativeKey: "trust-matrix", trustLevel: targetTrust },
        seriesSignals: {
          id: seriesId,
          source: { providerCode: "hv", nativeKey: "trust-matrix", trustLevel: metadataTrust },
          providerFlags: { isAdult: true, ageRating: "R-18" },
          text: { title: "Midnight Lounge" },
        },
        episode: { id: epId, season: 1, episode: 1 },
      });

    // (a) metadata=unknown, target=standard -> UNKNOWN
    const a = evalTrust("unknown", "standard");
    assert.equal(a.result.decision, "UNKNOWN");
    assert.ok(a.result.reasonCodes.includes("untrusted_source_posture"));
    assert.equal(a.provenance, null);

    // (b) metadata=standard, target=unknown -> UNKNOWN
    const b = evalTrust("standard", "unknown");
    assert.equal(b.result.decision, "UNKNOWN");
    assert.ok(b.result.reasonCodes.includes("untrusted_source_posture"));
    assert.equal(b.provenance, null);

    // (c) metadata=standard, target=verified_adult -> ALLOW with NO metadata ALLOW prerequisite
    const c = evalTrust("standard", "verified_adult");
    assert.equal(c.result.decision, "ALLOW");
    assert.equal(c.provenance?.eligibilityBasis, "direct_item");
    assert.equal(c.provenance?.evidenceOrigin, "parent_series_evidence");
    assert.equal(c.provenance?.sourceScopeRef, null);
    assert.equal(c.provenance?.approvalRef, op === "episodes" ? "AUDIT-EP-DIRECT" : "AUDIT-ST-DIRECT");
    assert.equal(c.provenance?.trustLevelSnapshot, "standard");
  }
});
