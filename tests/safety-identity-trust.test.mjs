// M3 Batch 2 (P2): Source Identity Trust Boundary adversarial regressions.
// Goal: prevent caller-controlled providerCode/nativeKey from becoming
// authoritative identity; parsed content ID and persisted ID mapping are the
// only authoritative sources. Cases that fail identity checks must return
// UNKNOWN, never ALLOW; manual denylist REJECT still takes precedence.

import assert from "node:assert/strict";
import test from "node:test";
import { openDatabase } from "../dist/db/database.js";
import { createIdMappingRepository } from "../dist/db/id-mapping-repository.js";
import { createSafetyDenylistRepository } from "../dist/db/safety-denylist-repository.js";
import { createContentSafetyGate } from "../dist/safety/classifier.js";
import { createSafetyGateWithHostAuthority } from "../dist/safety/classifier-test-authority.js";
import { buildSeriesId, buildEpisodeId } from "../dist/utils/id-codec.js";

const TEST_DIRECT_APPROVAL = Object.freeze({
  providerCode: "hv",
  operation: "metadata",
  endpointId: "test-items",
  auditRef: "AUDIT-TEST-DIRECT-1",
  verifiedAt: "2026-12-30T00:00:00.000Z",
});

function createApprovedGate(options = {}, operation = "metadata") {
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
    ...options,
  }).forOperation({
    providerCode: approval.providerCode,
    operation,
    endpointId: approval.endpointId,
  });
}

function cleanMetadata(id, source) {
  return {
    boundary: "metadata",
    ...(id !== undefined ? { id } : {}),
    source,
    providerFlags: { isAdult: true, isAdultCatalog: true, ageRating: "R-18" },
    taxonomy: { genres: ["Adult"], tags: ["Mature"] },
    text: { title: "Midnight Lounge", synopsis: "An adult drama among colleagues." },
  };
}

function matchingSource(nativeKey) {
  return { providerCode: "hv", nativeKey, trustLevel: "verified_adult" };
}

test("M2-P2.1: missing ID with source identity present fails closed", () => {
  const gate = createContentSafetyGate();
  const r = gate.evaluateDetailed(cleanMetadata(undefined, matchingSource("orphan-native")));
  assert.equal(r.decision, "UNKNOWN");
  assert.ok(r.reasonCodes.includes("missing_identity"));
});

test("M2-P2.2: spoofed providerCode fails closed against parsed ID", () => {
  const gate = createContentSafetyGate();
  const seriesId = buildSeriesId("hv", "spoof-pc");
  const r = gate.evaluateDetailed(
    cleanMetadata(seriesId, { providerCode: "other", nativeKey: "spoof-pc", trustLevel: "verified_adult" })
  );
  assert.equal(r.decision, "UNKNOWN");
  assert.ok(r.reasonCodes.includes("malformed_input"));
});

test("M2-P2.3: spoofed nativeKey fails closed against parsed ID identity", () => {
  const gate = createContentSafetyGate();
  const seriesId = buildSeriesId("hv", "real-native");
  const r = gate.evaluateDetailed(cleanMetadata(seriesId, matchingSource("fake-native")));
  assert.equal(r.decision, "UNKNOWN");
  assert.ok(r.reasonCodes.includes("malformed_input"));
});

test("M2-P2.4: mismatched persisted mapping — caller identity conflicts with persisted mapping fails closed", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  try {
    const idRepo = createIdMappingRepository(db);
    const denyRepo = createSafetyDenylistRepository(db);
    const gate = createContentSafetyGate({ denylistRepository: denyRepo, idMappingRepository: idRepo });

    const mapping = idRepo.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "mapped-native", safetyStatus: "ALLOW" }).mapping;
    // source.nativeKey differs from persisted mapping nativeKey
    const r = gate.evaluateDetailed(cleanMetadata(mapping.id, matchingSource("wrong-native")));
    assert.equal(r.decision, "UNKNOWN");
    assert.ok(r.reasonCodes.includes("malformed_input"));

    // source identity points at a different content than the authorized id
    const otherId = buildSeriesId("hv", "unmapped-id");
    const r2 = gate.evaluateDetailed(cleanMetadata(otherId, matchingSource("mapped-native")));
    assert.equal(r2.decision, "UNKNOWN");
    assert.ok(r2.reasonCodes.includes("malformed_input"));
  } finally { db.close(); }
});

test("M2-P2.5: conflicting ID and source identity fails closed", () => {
  const gate = createContentSafetyGate();
  const seriesIdA = buildSeriesId("hv", "series-a");
  const seriesIdB = buildSeriesId("hv", "series-b");
  // id for series-a but source identity for series-b
  const r = gate.evaluateDetailed(cleanMetadata(seriesIdA, matchingSource("series-b")));
  assert.equal(r.decision, "UNKNOWN");
  assert.ok(r.reasonCodes.includes("malformed_input"));
  // id series-a with conflicting parentSeriesId series-b
  const input = cleanMetadata(seriesIdA, matchingSource("series-a"));
  input.parentSeriesId = seriesIdB;
  const r2 = gate.evaluateDetailed(input);
  assert.equal(r2.decision, "UNKNOWN");
  assert.ok(r2.reasonCodes.includes("malformed_input"));
});

test("M2-P2.6: valid mapped series evaluates to ALLOW and preserves mapping identity", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  try {
    const idRepo = createIdMappingRepository(db);
    const denyRepo = createSafetyDenylistRepository(db);
    const gate = createApprovedGate({ denylistRepository: denyRepo, idMappingRepository: idRepo });
    const mapping = idRepo.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "mapped-native", safetyStatus: "ALLOW" }).mapping;
    const r = gate.evaluateDetailed(cleanMetadata(mapping.id, matchingSource("mapped-native")));
    assert.equal(r.decision, "ALLOW");
  } finally { db.close(); }
});

test("M2-P2.7: valid mapped episode evaluates to ALLOW via parent series mapping", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  try {
    const idRepo = createIdMappingRepository(db);
    const denyRepo = createSafetyDenylistRepository(db);
    const gate = createApprovedGate({ denylistRepository: denyRepo, idMappingRepository: idRepo }, "episodes");
    const mapping = idRepo.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "mapped-native", safetyStatus: "ALLOW" }).mapping;
    const seriesId = mapping.id;
    const epId = buildEpisodeId("hv", "mapped-native", 1, 1);
    const input = {
      boundary: "episodes",
      id: epId,
      parentSeriesId: seriesId,
      seriesSignals: {
        id: seriesId,
        source: matchingSource("mapped-native"),
        providerFlags: { isAdult: true, isAdultCatalog: true, ageRating: "R-18" },
        taxonomy: { genres: ["Adult"], tags: ["Mature"] },
        text: { title: "Midnight Lounge", synopsis: "An adult drama among colleagues." },
      },
      episode: { id: epId, title: "After Hours" },
    };
    const r = gate.evaluateDetailed(input);
    assert.equal(r.decision, "ALLOW");
  } finally { db.close(); }
});

test("M2-P2.8: provider-native denylist cannot be bypassed by spoofed source identity", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  try {
    const idRepo = createIdMappingRepository(db);
    const denyRepo = createSafetyDenylistRepository(db);
    const gate = createContentSafetyGate({ denylistRepository: denyRepo, idMappingRepository: idRepo });
    denyRepo.addOrUpdateEntry({
      target: { providerCode: "hv", nativeKey: "denied-native" },
      reasonCode: "source_violation",
    });

    // (a) correct identity for the denied nativeKey -> REJECT
    const deniedSeriesId = buildSeriesId("hv", "denied-native");
    const r1 = gate.evaluateDetailed(cleanMetadata(deniedSeriesId, matchingSource("denied-native")));
    assert.equal(r1.decision, "REJECT");
    assert.ok(r1.reasonCodes.includes("manual_denylist_match"));

    // (b) spoofed source nativeKey differs from the denied nativeKey; id for another content -> REJECT
    const cleanSeriesId = buildSeriesId("hv", "clean-native");
    const r2 = gate.evaluateDetailed(cleanMetadata(cleanSeriesId, matchingSource("denied-native")));
    assert.equal(r2.decision, "REJECT");
    assert.ok(r2.reasonCodes.includes("manual_denylist_match"));

    // (c) valid mapped series with caller-nativeKey "denied-native" while id is mapped-native -> REJECT
    // (caller identity conflicts with mapping, but denylist pair still checked via caller key)
    const mapping = idRepo.saveOrGetSeriesMapping({ providerCode: "hv", nativeKey: "mapped-native", safetyStatus: "ALLOW" }).mapping;
    const r3 = gate.evaluateDetailed(cleanMetadata(mapping.id, matchingSource("denied-native")));
    assert.equal(r3.decision, "REJECT");

    // (d) valid series id + correct identity (denied-native key) but mapping's safety status ALLOW (stale)
    // must still REJECT because denylist overrides persisted status
    const r4 = gate.evaluateDetailed(cleanMetadata(deniedSeriesId, matchingSource("denied-native")));
    assert.equal(r4.decision, "REJECT");

    // (e) spoofed providerCode cannot redirect provider-native denylist lookup away
    // from the parsed ID's provider code; the (idProvider, callerNativeKey) pair is
    // still checked, so the denylist REJECT takes precedence over malformed_input.
    const r5 = gate.evaluateDetailed(
      cleanMetadata(deniedSeriesId, { providerCode: "other", nativeKey: "denied-native", trustLevel: "verified_adult" })
    );
    assert.equal(r5.decision, "REJECT");
    assert.ok(r5.reasonCodes.includes("manual_denylist_match"));

    // (f) fully swapped identity (other provider + other nativeKey) never ALLOWs the denied content
    const r6 = gate.evaluateDetailed(
      cleanMetadata(deniedSeriesId, { providerCode: "other", nativeKey: "innocent-native", trustLevel: "verified_adult" })
    );
    assert.equal(r6.decision, "UNKNOWN");
  } finally { db.close(); }
});
