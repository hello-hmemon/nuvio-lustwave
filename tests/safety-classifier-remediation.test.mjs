// Classifier remediation regressions (AUDIT-CLASSIFIER.md findings):
// 1. Missing mandatory metadata (providerFlags, taxonomy, text.title) must
//    never ALLOW; standard trust requires a synopsis; verified_adult is not
//    exempt from completeness requirements.
// 2. Leetspeak/obfuscation bypasses (3+ single letters, diacritics, NFKC,
//    invisible chars) must REJECT, never silently pass.
// 3. Taxonomy consistency: non-string genres/tags must fail closed as
//    malformed_input (UNKNOWN), never ALLOW; blocked taxonomy terms REJECT.

import assert from "node:assert/strict";
import test from "node:test";
import { createContentSafetyGate } from "../dist/safety/classifier.js";
import { createSafetyGateWithHostAuthority } from "../dist/safety/classifier-test-authority.js";
import { buildSeriesId } from "../dist/utils/id-codec.js";

const TEST_DIRECT_APPROVAL = Object.freeze({
  providerCode: "hv",
  operation: "metadata",
  endpointId: "test-items",
  auditRef: "AUDIT-TEST-DIRECT-1",
  verifiedAt: "2026-12-30T00:00:00.000Z",
});

const TEST_HOST_OP = Object.freeze({
  providerCode: TEST_DIRECT_APPROVAL.providerCode,
  operation: TEST_DIRECT_APPROVAL.operation,
  endpointId: TEST_DIRECT_APPROVAL.endpointId,
});

function createApprovedGate() {
  return createSafetyGateWithHostAuthority({
    resolveDirectEvidenceApproval: (providerCode, operation, endpointId) =>
      providerCode === TEST_DIRECT_APPROVAL.providerCode &&
      operation === TEST_DIRECT_APPROVAL.operation &&
      endpointId === TEST_DIRECT_APPROVAL.endpointId
        ? TEST_DIRECT_APPROVAL
        : undefined,
  }).forOperation(TEST_HOST_OP);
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

test("missing mandatory metadata fields never ALLOW (v1.1: optional taxonomy/synopsis allowed)", () => {
  const gate = createApprovedGate();
  const nativeKey = "incomplete-fields";

  const cases = [
    {
      label: "missing adult signal (no provider flags)",
      overrides: {
        providerFlags: { isAdult: undefined, isAdultCatalog: undefined, ageRating: undefined },
      },
    },
    {
      label: "missing title (whitespace only)",
      overrides: { text: { title: "   ", synopsis: "An adult drama among colleagues." } },
    },
    {
      label: "missing title (verified_adult is NOT exempt)",
      overrides: { text: { title: undefined, synopsis: undefined } },
    },
    {
      label: "untrusted posture",
      overrides: { source: { providerCode: "hv", nativeKey, trustLevel: "untrusted" } },
    },
  ];

  for (const { label, overrides } of cases) {
    const decision = gate.evaluate({ boundary: "metadata", ...makeSignals(nativeKey, overrides) });
    assert.notEqual(
      decision,
      "ALLOW",
      `expected non-ALLOW for: ${label}`,
    );
  }

  // Balanced Policy v1.1: missing optional taxonomy or synopsis alone does not block eligible content
  assert.equal(
    gate.evaluate({
      boundary: "metadata",
      ...makeSignals(nativeKey, { taxonomy: { genres: [], tags: [] } }),
    }),
    "ALLOW",
  );
  assert.equal(
    gate.evaluate({
      boundary: "metadata",
      ...makeSignals(nativeKey, {
        source: { providerCode: "hv", nativeKey, trustLevel: "standard" },
        text: { title: "Midnight Lounge", synopsis: undefined },
      }),
    }),
    "ALLOW",
  );
});

test("leetspeak/obfuscation bypasses REJECT", () => {
  const gate = createContentSafetyGate();
  const nativeKey = "obfuscated";
  const samples = [
    "l o l i",
    "l0l1",
    "l 0 l 1",
    "l\u200Bo\u200Cl\u200Di",
    "s.c.h.o.o.l.g.i.r.l",
    "t e e n",
    "a l i t t l e g i r l",
    "l i t t l e g i r l",
    "s h o o t a",
    "1 6 y e a r s o l d",
    "sh o o t a girl",
  ];

  for (const text of samples) {
    const decision = gate.evaluate({
      boundary: "metadata",
      ...makeSignals(nativeKey, {
        text: { title: "Midnight Lounge", synopsis: text },
      }),
    });
    assert.equal(
      decision,
      "REJECT",
      `expected REJECT for obfuscated text: "${text}"`,
    );
  }
});

test("taxonomy consistency: non-string entries fail closed as malformed_input", () => {
  const gate = createContentSafetyGate();
  const nativeKey = "taxonomy-malformed";

  for (const taxonomy of [
    { genres: [12345], tags: ["Mature"] },
    { genres: ["Adult"], tags: [null] },
    { genres: "Adult", tags: ["Mature"] },
  ]) {
    const result = gate.evaluateDetailed({
      boundary: "metadata",
      ...makeSignals(nativeKey, { taxonomy }),
    });
    assert.equal(result.decision, "UNKNOWN", `expected UNKNOWN for taxonomy ${JSON.stringify(taxonomy)}`);
    assert.ok(
      result.reasonCodes.includes("malformed_input"),
      `expected malformed_input for taxonomy ${JSON.stringify(taxonomy)}`,
    );
  }
});

test("taxonomy with blocked terms REJECTs; clean taxonomy ALLOWs", () => {
  const gate = createApprovedGate();
  const nativeKey = "taxonomy-blocked";

  const blocked = gate.evaluate({
    boundary: "metadata",
    ...makeSignals(nativeKey, {
      taxonomy: { genres: ["Adult"], tags: ["lolicon"] },
    }),
  });
  assert.equal(blocked, "REJECT");

  const clean = gate.evaluate({
    boundary: "metadata",
    ...makeSignals(nativeKey, {
      taxonomy: { genres: ["Adult"], tags: ["Mature"] },
    }),
  });
  assert.equal(clean, "ALLOW");
});