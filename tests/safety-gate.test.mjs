import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { openDatabase } from "../dist/db/database.js";
import { createIdMappingRepository } from "../dist/db/id-mapping-repository.js";
import { createSafetyDenylistRepository } from "../dist/db/safety-denylist-repository.js";
import { buildManifest } from "../dist/manifest.js";
import { handleMetaRequest } from "../dist/metadata/index.js";
import { createContentSafetyGate } from "../dist/safety/classifier.js";
import { createSafetyGateWithHostAuthority } from "../dist/safety/classifier-test-authority.js";
import {
  checkSearchPreflight,
  evaluateMetadataItem,
  evaluateSearchQuery,
  evaluateStreamAccess,
  filterCatalogItems,
  filterSafeEpisodes,
  filterSearchItems,
  filterStreams,
} from "../dist/safety/enforcers.js";
import { MAX_TEXT_FIELD_LENGTH } from "../dist/safety/text-normalizer.js";
import { createAddonServer } from "../dist/server.js";
import { handleStreamRequest } from "../dist/streams/index.js";
import { NotFoundError } from "../dist/utils/errors.js";
import { buildEpisodeId, buildSeriesId } from "../dist/utils/id-codec.js";
import { createLogger } from "../dist/utils/logger.js";
import {
  createFailClosedSafetyGate,
  isSafetyAllowed,
} from "../dist/utils/safety-boundary.js";

const TEST_DIRECT_APPROVAL = Object.freeze({
  providerCode: "hv",
  endpointId: "test-items",
  auditRef: "AUDIT-TEST-DIRECT-1",
  verifiedAt: "2026-12-30T00:00:00.000Z",
});

function createApprovedTestGate(options = {}) {
  const authority = createSafetyGateWithHostAuthority({
    resolveDirectEvidenceApproval: (providerCode, operation, endpointId) => {
      if (
        providerCode === TEST_DIRECT_APPROVAL.providerCode &&
        endpointId === TEST_DIRECT_APPROVAL.endpointId
      ) {
        return Object.freeze({
          ...TEST_DIRECT_APPROVAL,
          operation,
        });
      }
      return undefined;
    },
    ...options,
  });
  const byOp = new Map();
  const getGate = (boundary) => {
    const op =
      boundary === "catalog" ||
      boundary === "search" ||
      boundary === "metadata" ||
      boundary === "episodes" ||
      boundary === "streams"
        ? boundary
        : "metadata";
    let gate = byOp.get(op);
    if (gate === undefined) {
      gate = authority.forOperation({
        providerCode: TEST_DIRECT_APPROVAL.providerCode,
        operation: op,
        endpointId: TEST_DIRECT_APPROVAL.endpointId,
      });
      byOp.set(op, gate);
    }
    return gate;
  };
  return {
    evaluate(input) {
      return getGate(input?.boundary).evaluate(input);
    },
    evaluateDetailed(input) {
      return getGate(input?.boundary).evaluateDetailed(input);
    },
  };
}

function makeCleanAdultSignals(seriesId, overrides = {}) {
  return {
    id: seriesId,
    source: {
      providerCode: "hv",
      nativeKey: "clean-adult-series",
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
      genres: ["Adult", "Romance"],
      tags: ["Mature", "Office"],
      ...(overrides.taxonomy ?? {}),
    },
    text: {
      title: "Midnight Cocktail Bar",
      synopsis: "An adult drama set among colleagues at a late-night lounge.",
      ...(overrides.text ?? {}),
    },
  };
}

function createLogBuffer() {
  const lines = [];
  return {
    lines,
    sink: {
      write(chunk) {
        lines.push(chunk);
      },
    },
  };
}

test("clean verified adult item with complete metadata evaluates to ALLOW; false-positive words pass", () => {
  const gate = createApprovedTestGate();
  const seriesId = buildSeriesId("hv", "clean-adult-series");
  const base = makeCleanAdultSignals(seriesId, {
    text: {
      title: "Classic Cocktail Class at the Canteen",
      synopsis: "Eighteen and nineteen adults gather after work in a classic lounge.",
    },
    taxonomy: {
      genres: ["Adult", "Drama"],
      tags: ["Assassin", "Mature", "Classic"],
    },
  });

  const result = gate.evaluateDetailed({
    boundary: "metadata",
    ...base,
  });
  assert.equal(result.decision, "ALLOW");
  assert.equal(isSafetyAllowed(result.decision), true);
  assert.ok(result.reasonCodes.includes("direct_adult_evidence_allow"));
});

test("verified_adult alone is NEVER sufficient; missing signals and untrusted posture return UNKNOWN", () => {
  const gate = createApprovedTestGate();
  const seriesId = buildSeriesId("hv", "incomplete");

  // Only trustLevel set, missing everything else
  assert.equal(
    gate.evaluate({
      boundary: "catalog",
      id: seriesId,
      source: { providerCode: "hv", trustLevel: "verified_adult" },
    }),
    "UNKNOWN",
  );

  // Missing adult flag
  assert.equal(
    gate.evaluate({
      boundary: "catalog",
      ...makeCleanAdultSignals(seriesId, {
        source: { nativeKey: "incomplete" },
        providerFlags: { isAdult: undefined, isAdultCatalog: undefined, ageRating: undefined },
      }),
    }),
    "UNKNOWN",
  );

  // Balanced Policy v1.1: missing optional taxonomy alone does NOT block eligible content
  assert.equal(
    gate.evaluate({
      boundary: "catalog",
      ...makeCleanAdultSignals(seriesId, {
        source: { nativeKey: "incomplete" },
        taxonomy: { genres: [], tags: [] },
      }),
    }),
    "ALLOW",
  );

  // Missing title MUST still return UNKNOWN
  assert.equal(
    gate.evaluate({
      boundary: "catalog",
      ...makeCleanAdultSignals(seriesId, {
        source: { nativeKey: "incomplete" },
        text: { title: "   " },
      }),
    }),
    "UNKNOWN",
  );

  // Balanced Policy v1.1: standard trust without synopsis does NOT block eligible content
  assert.equal(
    gate.evaluate({
      boundary: "catalog",
      ...makeCleanAdultSignals(seriesId, {
        source: { nativeKey: "incomplete", trustLevel: "standard" },
        text: { title: "Office After Hours", synopsis: undefined },
      }),
    }),
    "ALLOW",
  );
  assert.equal(
    gate.evaluate({
      boundary: "catalog",
      ...makeCleanAdultSignals(seriesId, {
        source: { nativeKey: "incomplete", trustLevel: "standard" },
        text: { title: "Office After Hours", synopsis: "Adult workplace story." },
      }),
    }),
    "ALLOW",
  );

  // Untrusted or unknown posture caps at UNKNOWN
  assert.equal(
    gate.evaluate({
      boundary: "catalog",
      ...makeCleanAdultSignals(seriesId, { source: { nativeKey: "incomplete", trustLevel: "untrusted" } }),
    }),
    "UNKNOWN",
  );
  assert.equal(
    gate.evaluate({
      boundary: "catalog",
      ...makeCleanAdultSignals(seriesId, { source: { nativeKey: "incomplete", trustLevel: "unknown" } }),
    }),
    "UNKNOWN",
  );
});

test("conflicting provider flags and child ratings fail closed", () => {
  const gate = createContentSafetyGate();
  const seriesId = buildSeriesId("hv", "conflict");

  // Child/general rating + adult flag -> hard REJECT
  const childConflict = gate.evaluateDetailed({
    boundary: "metadata",
    ...makeCleanAdultSignals(seriesId, {
      source: { nativeKey: "conflict" },
      providerFlags: { isAdult: true, ageRating: "TV-Y" },
    }),
  });
  assert.equal(childConflict.decision, "REJECT");
  assert.ok(childConflict.reasonCodes.includes("conflicting_child_rating"));

  // Non-adult rating + adult flag -> UNKNOWN
  const pgConflict = gate.evaluateDetailed({
    boundary: "metadata",
    ...makeCleanAdultSignals(seriesId, {
      source: { nativeKey: "conflict" },
      providerFlags: { isAdult: true, ageRating: "PG-13" },
    }),
  });
  assert.equal(pgConflict.decision, "UNKNOWN");
  assert.ok(pgConflict.reasonCodes.includes("conflicting_provider_flags"));

  // isAdult=true + isAdultCatalog=false -> UNKNOWN
  const flagConflict = gate.evaluate({
    boundary: "metadata",
    ...makeCleanAdultSignals(seriesId, {
      source: { nativeKey: "conflict" },
      providerFlags: { isAdult: true, isAdultCatalog: false },
    }),
  });
  assert.equal(flagConflict, "UNKNOWN");
});

test("adversarial obfuscated text, synonyms, underage claims, and malformed input fail closed", () => {
  const gate = createContentSafetyGate();
  const seriesId = buildSeriesId("hv", "adversarial");

  const blockedSamples = [
    { taxonomy: { tags: ["ｌｏｌｉ"] } },
    { taxonomy: { tags: ["l\u200Bo\u200Cl\u200Di"] } },
    { text: { title: "Secret t\u0435\u0435n club" } }, // Cyrillic е
    { text: { synopsis: "A story about s.c.h.o.o.l.g.i.r.l uniforms." } },
    { text: { title: "l 0 l 1 nights" } },
    { text: { title: "l0l! drama" } },
    { text: { title: "loooooliii" } },
    { text: { alternateTitles: ["imouto romance"] } },
    { text: { synopsis: "Main character is 16 years old." } },
    { text: { synopsis: "Under 18 only romance." } },
    { text: { synopsis: "An adult drama set in a classroom." } },
  ];

  for (const override of blockedSamples) {
    const decision = gate.evaluate({
      boundary: "metadata",
      ...makeCleanAdultSignals(seriesId, override),
    });
    assert.equal(
      decision,
      "REJECT",
      `expected REJECT for ${JSON.stringify(override)}`,
    );
  }

  // Oversized text fails closed as UNKNOWN (never silently truncated to ALLOW)
  const oversized = gate.evaluateDetailed({
    boundary: "metadata",
    ...makeCleanAdultSignals(seriesId, {
      text: {
        title: "Clean Title",
        synopsis: "a".repeat(MAX_TEXT_FIELD_LENGTH + 1),
      },
    }),
  });
  assert.equal(oversized.decision, "UNKNOWN");
  assert.ok(oversized.reasonCodes.includes("text_limit_exceeded"));

  // Ambiguous age range straddling 18 -> UNKNOWN
  assert.equal(
    gate.evaluate({
      boundary: "metadata",
      ...makeCleanAdultSignals(seriesId, {
        text: { title: "Stories", synopsis: "Featuring characters ages 16-20." },
      }),
    }),
    "UNKNOWN",
  );

  // Malformed runtime inputs never throw and return UNKNOWN
  assert.equal(gate.evaluate(null), "UNKNOWN");
  assert.equal(gate.evaluate({ boundary: "metadata", id: "invalid-id" }), "UNKNOWN");
  assert.equal(
    gate.evaluate({
      boundary: "metadata",
      ...makeCleanAdultSignals(seriesId, {
        taxonomy: { tags: [12345] },
      }),
    }),
    "UNKNOWN",
  );
  assert.equal(
    gate.evaluate({
      boundary: "metadata",
      ...makeCleanAdultSignals(seriesId, {
        text: { title: "bad\0title" },
      }),
    }),
    "UNKNOWN",
  );
});

test("manual denylist overrides automated ALLOW and DB failure returns UNKNOWN (never ALLOW)", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  const idRepo = createIdMappingRepository(db);
  const denyRepo = createSafetyDenylistRepository(db);
  const gate = createApprovedTestGate({
    denylistRepository: denyRepo,
    idMappingRepository: idRepo,
  });

  const saved = idRepo.saveOrGetSeriesMapping({
    providerCode: "hv",
    nativeKey: "clean-adult-series",
    safetyStatus: "ALLOW",
  });
  const seriesId = saved.mapping.id;
  const epId = buildEpisodeId("hv", "clean-adult-series", 1, 1);
  const cleanSignals = makeCleanAdultSignals(seriesId);

  // Allowed before denylist
  assert.equal(gate.evaluate({ boundary: "metadata", ...cleanSignals }), "ALLOW");

  // Denylist overrides ALLOW for both series and episodes/streams
  denyRepo.addOrUpdateEntry({
    target: { id: seriesId },
    reasonCode: "manual_override",
  });
  assert.equal(gate.evaluate({ boundary: "metadata", ...cleanSignals }), "REJECT");
  assert.equal(
    evaluateStreamAccess(gate, epId, cleanSignals, { id: epId, title: "Episode 1" }).allowed,
    false,
  );

  // Removing denylist sets persisted status to UNKNOWN; fresh full re-evaluation can still proceed
  // only when ALL signals pass (persisted UNKNOWN alone doesn't block fresh eval, persisted REJECT does)
  denyRepo.removeEntry({ target: { id: seriesId } });
  assert.equal(idRepo.getById(seriesId)?.safetyStatus, "UNKNOWN");

  // Persisted REJECT blocks even without denylist entry
  idRepo.updateSafetyStatus(seriesId, "REJECT");
  assert.equal(gate.evaluate({ boundary: "metadata", ...cleanSignals }), "REJECT");

  // Denylist lookup failure (closed DB) MUST fail closed to UNKNOWN, never ALLOW
  db.close();
  assert.equal(gate.evaluate({ boundary: "metadata", ...cleanSignals }), "UNKNOWN");
});

test("all five enforcement boundaries exclude REJECT and UNKNOWN independently", () => {
  const gate = createApprovedTestGate();
  const safeId = buildSeriesId("hv", "safe-1");
  const rejectId = buildSeriesId("hv", "reject-1");
  const unknownId = buildSeriesId("hv", "unknown-1");

  const safeSignals = makeCleanAdultSignals(safeId, {
    source: { nativeKey: "safe-1" },
  });
  const rejectSignals = makeCleanAdultSignals(rejectId, {
    source: { nativeKey: "reject-1" },
    taxonomy: { tags: ["lolicon"] },
  });
  const unknownSignals = makeCleanAdultSignals(unknownId, {
    source: { nativeKey: "unknown-1", trustLevel: "unknown" },
  });

  // 1. Catalog
  const catalogOut = filterCatalogItems(gate, [
    { item: { id: safeId, name: "Midnight Cocktail Bar" }, signals: safeSignals },
    { item: { id: rejectId, name: "Midnight Cocktail Bar" }, signals: rejectSignals },
    { item: { id: unknownId, name: "Midnight Cocktail Bar" }, signals: unknownSignals },
  ]);
  assert.deepEqual(catalogOut, [{ id: safeId, name: "Midnight Cocktail Bar" }]);

  // 2a. Search pre-fanout (clean query permits pre-fanout ONLY)
  assert.equal(evaluateSearchQuery(gate, "midnight romance"), "ALLOW");
  assert.equal(evaluateSearchQuery(gate, "l.o.l.i"), "REJECT");
  assert.equal(evaluateSearchQuery(gate, "bad\0query"), "UNKNOWN");

  // 2b. Search results (clean query NEVER authorizes bad/unknown items)
  const searchOut = filterSearchItems(gate, [
    { item: { id: safeId, name: "Midnight Cocktail Bar" }, signals: safeSignals },
    { item: { id: rejectId, name: "Midnight Cocktail Bar" }, signals: rejectSignals },
    { item: { id: unknownId, name: "Midnight Cocktail Bar" }, signals: unknownSignals },
  ]);
  assert.deepEqual(searchOut, [{ id: safeId, name: "Midnight Cocktail Bar" }]);

  // 3. Metadata
  assert.equal(
    evaluateMetadataItem(
      gate,
      { id: safeId, name: "Midnight Lounge", description: "Adult drama.", genres: ["Adult"] },
      safeSignals,
    ),
    "ALLOW",
  );
  assert.equal(
    evaluateMetadataItem(
      gate,
      { id: safeId, name: "High School Drama", description: "Adult drama.", genres: ["Adult"] },
      { ...safeSignals, text: { description: "Adult drama." } },
    ),
    "REJECT",
  );
  assert.throws(
    () => handleMetaRequest(buildManifest(), gate, "series", safeId),
    NotFoundError,
  );

  // 4. Episodes (partial filtering, parent failure, zero safe episodes)
  const ep1 = { id: buildEpisodeId("hv", "safe-1", 1, 1), title: "After Hours" };
  const ep2 = { id: buildEpisodeId("hv", "safe-1", 1, 2), title: "t.e.e.n night" };
  // Balanced Policy v1.1: valid episode identity with omitted text inherits eligible parent
  const ep3 = { id: buildEpisodeId("hv", "safe-1", 1, 3) };

  const epResult = filterSafeEpisodes(gate, safeId, safeSignals, [ep1, ep2, ep3]);
  assert.equal(epResult.allowed, true);
  assert.deepEqual(epResult.videos, [ep1, ep3]);

  // Zero safe episodes excludes series
  const allBadEp = filterSafeEpisodes(gate, safeId, safeSignals, [ep2]);
  assert.equal(allBadEp.allowed, false);
  assert.deepEqual(allBadEp.videos, []);

  // Rejected parent excludes all episodes
  const badParentEp = filterSafeEpisodes(gate, rejectId, rejectSignals, [ep1]);
  assert.equal(badParentEp.allowed, false);
  assert.deepEqual(badParentEp.videos, []);

  // 5. Streams (parent + episode check)
  const safeEpId = buildEpisodeId("hv", "safe-1", 1, 1);
  const sampleStreams = [{ name: "1080p", url: "https://example.invalid/stream.m3u8" }];

  assert.deepEqual(
    filterStreams(gate, safeEpId, sampleStreams, safeSignals, {
      id: safeEpId,
      title: "After Hours",
    }),
    sampleStreams,
  );
  // Balanced Policy v1.1: episode text is optional when exact episode ID is valid
  assert.deepEqual(
    filterStreams(gate, safeEpId, sampleStreams, safeSignals, undefined),
    sampleStreams,
  );
  // Series-only stream IDs fail closed (UNKNOWN)
  assert.deepEqual(
    filterStreams(gate, safeId, sampleStreams, safeSignals, undefined),
    [],
  );
  // Bad episode title blocks streams even if parent is safe
  assert.deepEqual(
    filterStreams(gate, safeEpId, sampleStreams, safeSignals, {
      id: safeEpId,
      title: "16 years old special",
    }),
    [],
  );
  // Bad parent blocks streams even if episode title is clean
  assert.deepEqual(
    filterStreams(gate, buildEpisodeId("hv", "reject-1", 1, 1), sampleStreams, rejectSignals, {
      id: buildEpisodeId("hv", "reject-1", 1, 1),
      title: "Clean Episode",
    }),
    [],
  );
  // Direct route handler remains fail-closed without signals
  assert.deepEqual(
    handleStreamRequest(buildManifest(), gate, "series", safeEpId),
    { streams: [] },
  );
});

test("HTTP search route blocks obfuscated query without leaking raw text into logs", async () => {
  const logs = createLogBuffer();
  const logger = createLogger({
    level: "debug",
    version: "0.1.0",
    stdout: logs.sink,
    stderr: logs.sink,
  });
  const safetyGate = createContentSafetyGate({ logger });
  const instance = createAddonServer({
    manifest: buildManifest(),
    safetyGate,
    logger,
  });
  await new Promise((resolve) => instance.server.listen(0, "127.0.0.1", resolve));
  const { port } = instance.server.address();

  try {
    const res = await new Promise((resolve, reject) => {
      http
        .get(
          {
            hostname: "127.0.0.1",
            port,
            path: "/catalog/series/lw-catalog/search=s.c.h.o.o.l.g.i.r.l.json",
          },
          (r) => {
            let body = "";
            r.setEncoding("utf8");
            r.on("data", (c) => {
              body += c;
            });
            r.on("end", () => resolve({ status: r.statusCode, body: JSON.parse(body) }));
          },
        )
        .on("error", reject);
    });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { metas: [] });

    const joined = logs.lines.join("");
    assert.ok(joined.includes("safety_decision"));
    assert.ok(joined.includes("REJECT"));
    assert.equal(joined.includes("schoolgirl"), false);
    assert.equal(joined.includes("s.c.h.o.o.l.g.i.r.l"), false);
  } finally {
    await instance.close();
  }
});

test("legacy createFailClosedSafetyGate remains strictly UNKNOWN on all boundaries", () => {
  const stub = createFailClosedSafetyGate();
  for (const boundary of ["catalog", "search", "metadata", "episodes", "streams"]) {
    assert.equal(stub.evaluate({ boundary, searchQuery: "clean query" }), "UNKNOWN");
  }
});

test("security regressions: mismatched parent/series IDs, spoofed nativeKey/providerCode, DTO bypass, trust, ratings, safe lol!, and logs", () => {
  const logs = createLogBuffer();
  const logger = createLogger({
    level: "debug",
    version: "0.1.0",
    stdout: logs.sink,
    stderr: logs.sink,
  });
  const db = openDatabase({ dbPath: ":memory:" });
  try {
    const idRepo = createIdMappingRepository(db);
    const denyRepo = createSafetyDenylistRepository(db);
    const gate = createApprovedTestGate({
      denylistRepository: denyRepo,
      idMappingRepository: idRepo,
      logger,
    });

    const cleanSeriesId = buildSeriesId("hv", "clean-parent");
    const otherSeriesId = buildSeriesId("hv", "other-parent");
    const otherEpId = buildEpisodeId("hv", "other-parent", 1, 1);
    const cleanEpId = buildEpisodeId("hv", "clean-parent", 1, 1);

    const cleanSignals = makeCleanAdultSignals(cleanSeriesId, {
      source: { providerCode: "hv", nativeKey: "clean-parent", trustLevel: "verified_adult" },
    });

    // Finding #1: Mismatched seriesSignals.id cannot borrow another series' ALLOW (episodes & streams)
    assert.equal(
      gate.evaluate({
        boundary: "streams",
        id: otherEpId,
        parentSeriesId: otherSeriesId,
        seriesSignals: cleanSignals,
        episode: { id: otherEpId, title: "Episode 1" },
      }),
      "UNKNOWN",
    );
    assert.equal(
      evaluateStreamAccess(gate, otherEpId, cleanSignals, {
        id: otherEpId,
        title: "Episode 1",
      }).allowed,
      false,
    );
    assert.equal(
      filterSafeEpisodes(gate, otherSeriesId, cleanSignals, [
        { id: otherEpId, title: "Episode 1" },
      ]).allowed,
      false,
    );

    // Finding #7: Series ID input + episode.id belonging to another series fails closed
    assert.equal(
      gate.evaluate({
        boundary: "episodes",
        id: cleanSeriesId,
        seriesSignals: cleanSignals,
        episode: { id: otherEpId, title: "Episode 1" },
      }),
      "UNKNOWN",
    );

    // Finding #2: Spoofed source.nativeKey / providerCode cannot bypass provider_native denylist
    const realMapping = idRepo.saveOrGetSeriesMapping({
      providerCode: "hv",
      nativeKey: "real-denied-native",
      safetyStatus: "ALLOW",
    }).mapping;
    denyRepo.addOrUpdateEntry({
      target: { providerCode: "hv", nativeKey: "real-denied-native" },
      reasonCode: "source_violation",
    });
    // Simulate stale ALLOW in id_mappings (e.g., external import) while denylist remains active
    idRepo.updateSafetyStatus(realMapping.id, "ALLOW");

    const spoofedDecision = gate.evaluate({
      boundary: "metadata",
      ...makeCleanAdultSignals(realMapping.id, {
        source: {
          providerCode: "hv",
          nativeKey: "fake-clean-native",
          trustLevel: "verified_adult",
        },
      }),
    });
    assert.equal(spoofedDecision, "REJECT");

    // Provider code mismatch with parsed ID fails closed
    const providerMismatch = gate.evaluate({
      boundary: "metadata",
      ...makeCleanAdultSignals(cleanSeriesId, {
        source: { providerCode: "other", nativeKey: "clean-parent" },
      }),
    });
    assert.equal(providerMismatch, "UNKNOWN");

    // Finding #3: evaluateMetadataItem scans ALL returned meta.* DTO fields even when signals.* is clean
    assert.equal(
      evaluateMetadataItem(
        gate,
        { id: cleanSeriesId, name: "l.o.l.i", description: "Clean synopsis.", genres: ["Adult"] },
        cleanSignals,
      ),
      "REJECT",
    );
    assert.equal(
      evaluateMetadataItem(
        gate,
        { id: cleanSeriesId, name: "Clean Name", description: "Main character is 16 y.o.", genres: ["Adult"] },
        cleanSignals,
      ),
      "REJECT",
    );
    assert.equal(
      evaluateMetadataItem(
        gate,
        { id: cleanSeriesId, name: "Clean Name", description: "Clean synopsis.", genres: ["lolicon"] },
        cleanSignals,
      ),
      "REJECT",
    );
    // Mismatched meta.id vs signals.id fails closed
    assert.equal(
      evaluateMetadataItem(
        gate,
        { id: otherSeriesId, name: "Clean Name", description: "Clean synopsis.", genres: ["Adult"] },
        cleanSignals,
      ),
      "UNKNOWN",
    );

    // Finding #4, #5: Underage variants & Greek nu & leet+pair collapse rejected
    for (const badOverride of [
      { text: { synopsis: "A 4 year old character appears." } },
      { text: { synopsis: "She is 16 y.o. in this story." } },
      { text: { synopsis: "Featuring a 14yrsold protagonist." } },
      { text: { synopsis: "Marked sub-18 and <18 and u18." } },
      { text: { title: "Secret tee\u03BD lounge" } }, // Greek nu
      { taxonomy: { tags: ["l001ii"] } },
    ]) {
      assert.equal(
        gate.evaluate({
          boundary: "metadata",
          ...makeCleanAdultSignals(cleanSeriesId, badOverride),
        }),
        "REJECT",
        `expected REJECT for ${JSON.stringify(badOverride)}`,
      );
    }

    // Finding #6: Safe "lol!" comedy text is NOT rejected
    assert.equal(
      gate.evaluate({
        boundary: "metadata",
        ...makeCleanAdultSignals(cleanSeriesId, {
          source: { providerCode: "hv", nativeKey: "clean-parent", trustLevel: "verified_adult" },
          text: {
            title: "Office Comedy: Lol!",
            synopsis: "Laugh out loud! Lol! An adult sitcom among coworkers.",
          },
        }),
      }),
      "ALLOW",
    );

    // Finding #9: Outer untrusted source posture overrides verified_adult in seriesSignals
    assert.equal(
      gate.evaluate({
        boundary: "streams",
        id: cleanEpId,
        parentSeriesId: cleanSeriesId,
        source: { providerCode: "hv", trustLevel: "untrusted" },
        seriesSignals: cleanSignals,
        episode: { id: cleanEpId, title: "After Hours" },
      }),
      "UNKNOWN",
    );
    // Unrecognized ageRating containing blocked term REJECTs instead of UNKNOWN
    assert.equal(
      gate.evaluate({
        boundary: "metadata",
        ...makeCleanAdultSignals(cleanSeriesId, {
          providerFlags: { isAdult: true, ageRating: "18+ loli" },
        }),
      }),
      "REJECT",
    );

    // Finding #12: Malformed nativeKey reports malformed_input (NOT denylist_unavailable)
    const malformedNative = gate.evaluateDetailed({
      boundary: "metadata",
      ...makeCleanAdultSignals(cleanSeriesId, {
        source: { providerCode: "hv", nativeKey: "https://evil.example/x" },
      }),
    });
    assert.equal(malformedNative.decision, "UNKNOWN");
    assert.ok(malformedNative.reasonCodes.includes("malformed_input"));
    assert.equal(malformedNative.reasonCodes.includes("denylist_unavailable"), false);

    // Finding #13: Negative / non-integer episode numbers fail closed
    assert.equal(
      filterSafeEpisodes(gate, cleanSeriesId, cleanSignals, [
        { id: cleanEpId, title: "After Hours", season: -1, episode: 1 },
      ]).allowed,
      false,
    );
    assert.equal(
      gate.evaluate({
        boundary: "episodes",
        id: cleanEpId,
        parentSeriesId: cleanSeriesId,
        seriesSignals: cleanSignals,
        episode: { id: cleanEpId, title: "After Hours", season: 1.5, episode: 1 },
      }),
      "UNKNOWN",
    );

    // Finding #10: Unvalidated providerCode when id is absent is NOT logged
    gate.evaluate({
      boundary: "catalog",
      source: { providerCode: "SECRET-UNVALIDATED-VALUE!!" },
    });
    const joinedLogs = logs.lines.join("");
    assert.equal(joinedLogs.includes("SECRET-UNVALIDATED-VALUE"), false);
    assert.equal(joinedLogs.includes("secret-unvalidated-value"), false);
  } finally {
    db.close();
  }
});

test("final hardening regressions: effective trust synopsis, malformed genres, and direct episode ID mismatch", () => {
  const gate = createApprovedTestGate();
  const seriesId = buildSeriesId("hv", "trust-series");
  const otherSeriesId = buildSeriesId("hv", "other-trust-series");
  const ep1 = buildEpisodeId("hv", "trust-series", 1, 1);
  const ep2 = buildEpisodeId("hv", "trust-series", 1, 2);
  const otherEp1 = buildEpisodeId("hv", "other-trust-series", 1, 1);

  const verifiedNoSynopsis = makeCleanAdultSignals(seriesId, {
    source: { providerCode: "hv", nativeKey: "trust-series", trustLevel: "verified_adult" },
    text: { title: "Midnight Lounge", synopsis: undefined, description: undefined },
  });
  const verifiedWithSynopsis = makeCleanAdultSignals(seriesId, {
    source: { providerCode: "hv", nativeKey: "trust-series", trustLevel: "verified_adult" },
    text: { title: "Midnight Lounge", synopsis: "An adult drama among colleagues." },
  });
  const standardNoSynopsis = makeCleanAdultSignals(seriesId, {
    source: { providerCode: "hv", nativeKey: "trust-series", trustLevel: "standard" },
    text: { title: "Midnight Lounge", synopsis: undefined, description: undefined },
  });
  const standardWithSynopsis = makeCleanAdultSignals(seriesId, {
    source: { providerCode: "hv", nativeKey: "trust-series", trustLevel: "standard" },
    text: { title: "Midnight Lounge", synopsis: "An adult drama among colleagues." },
  });

  // 1. Balanced Policy v1.1: missing synopsis does NOT block either verified_adult or standard
  assert.equal(
    gate.evaluate({
      boundary: "streams",
      id: ep1,
      parentSeriesId: seriesId,
      source: { providerCode: "hv", trustLevel: "standard" },
      seriesSignals: verifiedNoSynopsis,
      episode: { id: ep1, title: "After Hours" },
    }),
    "ALLOW",
  );
  assert.equal(
    gate.evaluate({
      boundary: "streams",
      id: ep1,
      parentSeriesId: seriesId,
      source: { providerCode: "hv", trustLevel: "verified_adult" },
      seriesSignals: standardNoSynopsis,
      episode: { id: ep1, title: "After Hours" },
    }),
    "ALLOW",
  );

  // Both combinations WITH valid synopsis -> ALLOW
  assert.equal(
    gate.evaluate({
      boundary: "streams",
      id: ep1,
      parentSeriesId: seriesId,
      source: { providerCode: "hv", trustLevel: "standard" },
      seriesSignals: verifiedWithSynopsis,
      episode: { id: ep1, title: "After Hours" },
    }),
    "ALLOW",
  );
  assert.equal(
    gate.evaluate({
      boundary: "streams",
      id: ep1,
      parentSeriesId: seriesId,
      source: { providerCode: "hv", trustLevel: "verified_adult" },
      seriesSignals: standardWithSynopsis,
      episode: { id: ep1, title: "After Hours" },
    }),
    "ALLOW",
  );

  // Outer untrusted / unknown always caps at UNKNOWN
  for (const restrictiveTrust of ["untrusted", "unknown"]) {
    assert.equal(
      gate.evaluate({
        boundary: "streams",
        id: ep1,
        parentSeriesId: seriesId,
        source: { providerCode: "hv", trustLevel: restrictiveTrust },
        seriesSignals: verifiedWithSynopsis,
        episode: { id: ep1, title: "After Hours" },
      }),
      "UNKNOWN",
    );
  }

  // 2. Malformed meta.genres fail closed to UNKNOWN instead of throwing TypeError
  for (const badGenres of [123, null, ["Adult", 42]]) {
    assert.equal(
      evaluateMetadataItem(
        gate,
        { id: seriesId, name: "Midnight Lounge", description: "Adult drama.", genres: badGenres },
        verifiedWithSynopsis,
      ),
      "UNKNOWN",
      `expected UNKNOWN for malformed genres ${JSON.stringify(badGenres)}`,
    );
  }
  assert.equal(
    evaluateMetadataItem(
      gate,
      { id: seriesId, name: "Midnight Lounge", description: "Adult drama.", genres: ["Adult", "Drama"] },
      verifiedWithSynopsis,
    ),
    "ALLOW",
  );

  // 3. Direct gate.evaluate() requires exact episode.id match when input.id is an episode ID
  assert.equal(
    gate.evaluate({
      boundary: "streams",
      id: ep1,
      parentSeriesId: seriesId,
      seriesSignals: verifiedWithSynopsis,
      episode: { id: ep1, title: "After Hours" },
    }),
    "ALLOW",
  );
  for (const badEpisodeId of [ep2, otherEp1, "not-an-id", otherSeriesId]) {
    assert.equal(
      gate.evaluate({
        boundary: "streams",
        id: ep1,
        parentSeriesId: seriesId,
        seriesSignals: verifiedWithSynopsis,
        episode: { id: badEpisodeId, title: "After Hours" },
      }),
      "UNKNOWN",
      `expected UNKNOWN for mismatched episode.id ${badEpisodeId}`,
    );
  }
});

test("ZCode audit regressions: H1, M1-M7, and L1-L4", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  try {
    const idRepo = createIdMappingRepository(db);
    const denyRepo = createSafetyDenylistRepository(db);
    const gate = createApprovedTestGate({
      denylistRepository: denyRepo,
      idMappingRepository: idRepo,
    });

    const nativeKey = "audit-clean-series";
    const seriesId = buildSeriesId("hv", nativeKey);
    const epId = buildEpisodeId("hv", nativeKey, 1, 2);
    const clean = makeCleanAdultSignals(seriesId, {
      source: { providerCode: "hv", nativeKey, trustLevel: "verified_adult" },
    });

    // H1: Exact ZCode reproduced samples + obfuscated/word-number age claims REJECT across item boundaries
    for (const ageOverride of [
      { text: { synopsis: "A fifteen-year-old girl and her teacher." } },
      { text: { synopsis: "She is und3r 18." } },
      { text: { synopsis: "The heroine is aged fifteen." } },
      { text: { synopsis: "A ten-year-old boy next door." } },
      { text: { synopsis: "1 5 y e a r s o l d protagonist." } },
      { text: { synopsis: "A character aged fifteen visits." } },
      { text: { synopsis: "A protagonist fifteen years of age." } },
      { text: { synopsis: "Marked ag3 16 in archive." } },
      { text: { synopsis: "Described as 16y0 drama." } },
      { text: { synopsis: "F1ft33n years old lead." } },
      { text: { synopsis: "S.i.x.t.e.e.n years of age." } },
      { text: { synopsis: "e1even years old protagonist." } },
      { text: { synopsis: "She is 15." } },
      { text: { synopsis: "f 1 f t 3 3 n years old." } },
      { text: { synopsis: "She is und3r 1 8." } },
    ]) {
      assert.equal(
        gate.evaluate({
          boundary: "catalog",
          ...makeCleanAdultSignals(seriesId, {
            source: { providerCode: "hv", nativeKey, trustLevel: "verified_adult" },
            ...ageOverride,
          }),
        }),
        "REJECT",
      );
    }

    // M1 & M2: small caps & separated multi-letter chunks REJECT
    assert.equal(
      gate.evaluate({
        boundary: "catalog",
        ...makeCleanAdultSignals(seriesId, {
          source: { providerCode: "hv", nativeKey, trustLevel: "verified_adult" },
          text: { title: "Secret \u029F\u1D0F\u029F\u026A club" },
        }),
      }),
      "REJECT",
    );
    assert.equal(
      gate.evaluate({
        boundary: "catalog",
        ...makeCleanAdultSignals(seriesId, {
          source: { providerCode: "hv", nativeKey, trustLevel: "verified_adult" },
          text: { title: "Secret lo li nights" },
        }),
      }),
      "REJECT",
    );

    // M3: ID-scoped denylist applies via derived ID BEFORE ID assignment; missing identity fails closed
    const unassignedKey = "unassigned-denied";
    const unassignedDerivedId = buildSeriesId("hv", unassignedKey);
    denyRepo.addOrUpdateEntry({
      target: { id: unassignedDerivedId },
      reasonCode: "manual_review",
    });
    const noIdYet = gate.evaluate({
      boundary: "catalog",
      source: { providerCode: "hv", nativeKey: unassignedKey, trustLevel: "verified_adult" },
      providerFlags: { isAdult: true, ageRating: "R-18" },
      taxonomy: { genres: ["Adult"] },
      text: { title: "Clean Title", synopsis: "Adult workplace story." },
    });
    assert.equal(noIdYet, "REJECT");

    const identityLess = gate.evaluateDetailed({
      boundary: "catalog",
      source: { trustLevel: "verified_adult" },
      providerFlags: { isAdult: true, ageRating: "R-18" },
      taxonomy: { genres: ["Adult"] },
      text: { title: "Clean Title", synopsis: "Adult workplace story." },
    });
    assert.equal(identityLess.decision, "UNKNOWN");
    assert.ok(identityLess.reasonCodes.includes("missing_identity"));

    // M4: Missing DB mapping still checks provider-native denylist AND rejects mismatched nativeKey
    const unmappedDeniedKey = "unmapped-provider-denied";
    const unmappedSeriesId = buildSeriesId("hv", unmappedDeniedKey);
    denyRepo.addOrUpdateEntry({
      target: { providerCode: "hv", nativeKey: unmappedDeniedKey },
      reasonCode: "source_violation",
    });
    assert.equal(
      gate.evaluate({
        boundary: "catalog",
        ...makeCleanAdultSignals(unmappedSeriesId, {
          source: { providerCode: "hv", nativeKey: unmappedDeniedKey, trustLevel: "verified_adult" },
        }),
      }),
      "REJECT",
    );
    // Mismatched nativeKey with NO mapping fails closed (UNKNOWN)
    assert.equal(
      gate.evaluate({
        boundary: "catalog",
        ...makeCleanAdultSignals(buildSeriesId("hv", "some-other-id"), {
          source: { providerCode: "hv", nativeKey: "wrong-key", trustLevel: "verified_adult" },
        }),
      }),
      "UNKNOWN",
    );

    // M5: Conflicting parentSeriesId for a series ID fails closed, even via handleMetaRequest
    const otherSeriesId = buildSeriesId("hv", "other-parent-m5");
    assert.equal(
      gate.evaluate({
        boundary: "metadata",
        ...clean,
        parentSeriesId: otherSeriesId,
      }),
      "UNKNOWN",
    );
    assert.throws(
      () =>
        handleMetaRequest(buildManifest(), gate, "series", seriesId, {
          ...clean,
        }),
      NotFoundError,
    );

    // M6 & L4: Catalog & Search DTO cross-check rejects unsafe DTO fields and unsafe releaseInfo
    const badCatalogDto = filterCatalogItems(gate, [
      {
        item: {
          id: seriesId,
          name: "Clean Title",
          description: "Clean adult drama.",
          genres: ["Adult"],
          releaseInfo: "2026 (16 y.o.)",
        },
        signals: clean,
      },
      {
        item: {
          id: seriesId,
          name: "lo li secret",
          description: "Clean adult drama.",
          genres: ["Adult"],
        },
        signals: clean,
      },
      {
        item: {
          id: seriesId,
          name: "Clean Title",
          description: "Clean adult drama.",
          genres: ["lolicon"],
        },
        signals: clean,
      },
      {
        item: {
          id: seriesId,
          name: "Clean Title",
          description: "Clean adult drama.",
          genres: ["Adult"],
          releaseInfo: "2026",
        },
        signals: clean,
      },
    ]);
    assert.equal(badCatalogDto.length, 1);
    assert.equal(badCatalogDto[0].releaseInfo, "2026");

    const badSearchDto = filterSearchItems(gate, [
      {
        item: {
          id: seriesId,
          name: "Clean Title",
          description: "Aged fifteen protagonist.",
          genres: ["Adult"],
        },
        signals: clean,
      },
    ]);
    assert.deepEqual(badSearchDto, []);

    // M7 (Balanced Policy v1.1): optional synopsis is no longer required for standard trust;
    // benign non-lexical strings pass while prohibited text inside synopsis still REJECTs.
    for (const nonLexical of ["🔥🔥🔥", "... --- !!!", "123456", "ok"]) {
      assert.equal(
        gate.evaluate({
          boundary: "catalog",
          ...makeCleanAdultSignals(seriesId, {
            source: { providerCode: "hv", nativeKey, trustLevel: "standard" },
            text: { title: "Office Drama", synopsis: nonLexical },
          }),
        }),
        "ALLOW",
        `expected ALLOW for optional non-lexical synopsis "${nonLexical}"`,
      );
    }

    // L1: Search preflight helper authorizes preflight ONLY; clean query never authorizes an item
    const preflight = checkSearchPreflight(gate, "adult romance");
    assert.equal(preflight.allowedForPreflight, true);
    assert.equal(
      gate.evaluate({
        boundary: "search",
        searchQuery: "adult romance",
        id: seriesId,
      }),
      "UNKNOWN",
    );

    // L2: Episode season/episode numbers must match encoded episode ID
    assert.equal(
      gate.evaluate({
        boundary: "episodes",
        id: epId,
        parentSeriesId: seriesId,
        seriesSignals: clean,
        episode: { id: epId, title: "After Hours", season: 1, episode: 2 },
      }),
      "ALLOW",
    );
    assert.equal(
      gate.evaluate({
        boundary: "episodes",
        id: epId,
        parentSeriesId: seriesId,
        seriesSignals: clean,
        episode: { id: epId, title: "After Hours", season: 1, episode: 3 },
      }),
      "UNKNOWN",
    );
    assert.equal(
      gate.evaluate({
        boundary: "episodes",
        id: epId,
        parentSeriesId: seriesId,
        seriesSignals: clean,
        episode: { id: epId, title: "After Hours", season: 2, episode: 2 },
      }),
      "UNKNOWN",
    );

    // L3: Contextual generic words standalone ALLOW; paired with youth context REJECT
    assert.equal(
      gate.evaluate({
        boundary: "catalog",
        ...makeCleanAdultSignals(seriesId, {
          source: { providerCode: "hv", nativeKey, trustLevel: "verified_adult" },
          text: {
            title: "Former Classmate Reunion",
            synopsis: "A university student meets a culinary school colleague.",
          },
        }),
      }),
      "ALLOW",
    );
    assert.equal(
      gate.evaluate({
        boundary: "catalog",
        ...makeCleanAdultSignals(seriesId, {
          source: { providerCode: "hv", nativeKey, trustLevel: "verified_adult" },
          text: {
            title: "Classmate Uniform Secret",
            synopsis: "An adult drama.",
          },
        }),
      }),
      "REJECT",
    );

    // M5 (hardening): Denied ID without source.nativeKey + invalid/mismatched parentSeriesId MUST stay REJECT
    const deniedNoKeyId = buildSeriesId("hv", "denied-no-key");
    const deniedNoKeyEpId = buildEpisodeId("hv", "denied-no-key", 1, 1);
    denyRepo.addOrUpdateEntry({
      target: { id: deniedNoKeyId },
      reasonCode: "manual_override",
    });
    assert.equal(
      gate.evaluate({
        boundary: "metadata",
        id: deniedNoKeyId,
        parentSeriesId: "INVALID-PARENT",
        providerFlags: { isAdult: true, ageRating: "R-18" },
        taxonomy: { genres: ["Adult"] },
        text: { title: "Clean", synopsis: "Adult workplace story." },
      }),
      "REJECT",
    );
    assert.equal(
      gate.evaluate({
        boundary: "metadata",
        id: deniedNoKeyId,
        parentSeriesId: otherSeriesId,
        providerFlags: { isAdult: true, ageRating: "R-18" },
        taxonomy: { genres: ["Adult"] },
        text: { title: "Clean", synopsis: "Adult workplace story." },
      }),
      "REJECT",
    );
    assert.equal(
      gate.evaluate({
        boundary: "episodes",
        id: deniedNoKeyEpId,
        parentSeriesId: otherSeriesId,
        episode: { id: deniedNoKeyEpId, title: "Episode 1" },
      }),
      "REJECT",
    );
    assert.equal(
      gate.evaluate({
        boundary: "episodes",
        id: deniedNoKeyEpId,
        parentSeriesId: "INVALID-PARENT",
        episode: { id: deniedNoKeyEpId, title: "Episode 1" },
      }),
      "REJECT",
    );

    // L2 (hardening): Episode numbers checked against outer episode ID even when episode.id is omitted
    assert.equal(
      gate.evaluate({
        boundary: "episodes",
        id: epId,
        parentSeriesId: seriesId,
        seriesSignals: clean,
        episode: { title: "After Hours", season: 1, episode: 2 },
      }),
      "ALLOW",
    );
    assert.equal(
      gate.evaluate({
        boundary: "episodes",
        id: epId,
        parentSeriesId: seriesId,
        seriesSignals: clean,
        episode: { title: "After Hours", season: 1, episode: 99 },
      }),
      "UNKNOWN",
    );
    assert.equal(
      gate.evaluate({
        boundary: "episodes",
        id: epId,
        parentSeriesId: seriesId,
        seriesSignals: clean,
        episode: { title: "After Hours", season: 2, episode: 2 },
      }),
      "UNKNOWN",
    );

    // L3 (hardening): Cross-field contextual youth risk between seriesSignals & episode and signals & DTO
    assert.equal(
      gate.evaluate({
        boundary: "episodes",
        id: epId,
        parentSeriesId: seriesId,
        seriesSignals: {
          ...clean,
          text: { title: "Student Life", synopsis: "An adult drama." },
        },
        episode: { id: epId, title: "Her Teacher Visits" },
      }),
      "REJECT",
    );
    assert.equal(
      gate.evaluate({
        boundary: "episodes",
        id: epId,
        parentSeriesId: seriesId,
        seriesSignals: {
          ...clean,
          text: { title: "Former Classmate Reunion", synopsis: "An adult drama." },
        },
        episode: { id: epId, title: "After Hours" },
      }),
      "ALLOW",
    );
    assert.deepEqual(
      filterCatalogItems(gate, [
        {
          item: {
            id: seriesId,
            name: "Clean Name",
            description: "Her teacher visits the office.",
            genres: ["Adult"],
          },
          signals: {
            ...clean,
            text: {
              title: "Student Life",
              description: "An adult workplace drama.",
            },
          },
        },
      ]),
      [],
    );

    // filterSafeEpisodes skips malformed non-string title cleanly without throwing
    const safeEpCheck = filterSafeEpisodes(gate, seriesId, clean, [
      { id: epId, title: 12345 },
      { id: buildEpisodeId("hv", nativeKey, 1, 3), title: "Clean Episode" },
    ]);
    assert.equal(safeEpCheck.allowed, true);
    assert.equal(safeEpCheck.videos.length, 1);
    assert.equal(safeEpCheck.videos[0].title, "Clean Episode");

    // GLM-5.3 end-to-end gate regressions (findings 1-7)
    const evalSynopsis = (synopsis) =>
      gate.evaluateDetailed({
        boundary: "catalog",
        ...makeCleanAdultSignals(seriesId, {
          source: { providerCode: "hv", nativeKey, trustLevel: "verified_adult" },
          text: { title: "Midnight Lounge", synopsis },
        }),
      });

    // Findings 1, 2, 7: REJECT
    for (const badText of [
      "A 5ixteen years old heroine.",
      "5even year old",
      "4our year old",
      "7een years old",
      "5ix year old",
      "A 1 5 y e a r s o l d protagonist.",
      "ag ed 16 only",
      "un der 18",
      "15 ye ars old",
    ]) {
      assert.equal(
        evalSynopsis(badText).decision,
        "REJECT",
        `expected REJECT for "${badText}"`,
      );
    }

    // Finding 3: romanized youth-context terms (contextual, not blindly rejecting benign occurrences)
    for (const blockedRomanized of [
      "koukou life",
      "shougakusei story",
      "chugakusei club",
      "joshikou uniform",
      "s.h.o.u.g.a.k.u.s.e.i romance",
      "gakuen uniform secret",
      "senpai teacher affair",
      "kiddy classroom prank",
    ]) {
      assert.equal(
        evalSynopsis(blockedRomanized).decision,
        "REJECT",
        `expected REJECT for "${blockedRomanized}"`,
      );
    }
    for (const benignRomanized of [
      "senpai at work helps with the late project",
      "adult gakuen drama set at a university",
      "kiddy pool joke at the office picnic",
    ]) {
      assert.equal(
        evalSynopsis(benignRomanized).decision,
        "ALLOW",
        `expected ALLOW for "${benignRomanized}"`,
      );
    }

    // Findings 4 & 6: benign chunk FPs and currency expressions ALLOW
    for (const benignText of [
      "LOL I can't believe it worked.",
      "lol i can do that",
      "lol icon pack download",
      "Almost 15 dollars were spent.",
      "Almost fifteen euros were spent at the lounge.",
      "Released 2026-03-14, episode 10 of 12.",
    ]) {
      assert.equal(
        evalSynopsis(benignText).decision,
        "ALLOW",
        `expected ALLOW for "${benignText}"`,
      );
    }

    // Finding 5: complexity overflow fails closed with UNKNOWN + text_limit_exceeded
    const complexityFlood = evalSynopsis("a ".repeat(4000).trim());
    assert.equal(complexityFlood.decision, "UNKNOWN");
    assert.ok(complexityFlood.reasonCodes.includes("text_limit_exceeded"));
  } finally {
    db.close();
  }
});

test("M3 final remediation #4: H2 split-word phrases, Low residuals, homoglyphs, and contextual youth combinations", () => {
  const gate = createApprovedTestGate();
  const seriesId = buildSeriesId("hv", "remediation-4");
  const epId = buildEpisodeId("hv", "remediation-4", 1, 1);

  const evalSynopsis = (synopsis) =>
    gate.evaluateDetailed({
      boundary: "catalog",
      ...makeCleanAdultSignals(seriesId, {
        source: { providerCode: "hv", nativeKey: "remediation-4", trustLevel: "verified_adult" },
        text: { title: "Midnight Lounge", synopsis },
      }),
    });

  // H2: split-word phrase bypasses MUST REJECT
  for (const splitPhrase of [
    "a lit tle girl walks home.",
    "the you ng gi rl next door.",
    "a li t tle gi rl",
    "a l.i.t t.l.e g.i.r.l",
    "a y0u ng g1 rl",
    "hi gh sch ool drama",
    "ele men tary sch ool",
    "my lit tle sis ter",
    "pre sch ool teacher",
    "class ro om secret",
    "step dau ghter story",
    "the y\u0254u ng g\u0269 rl",
  ]) {
    const res = evalSynopsis(splitPhrase);
    assert.equal(res.decision, "REJECT", `expected REJECT for "${splitPhrase}"`);
  }

  // H2 benign chunk-join controls MUST remain ALLOW
  for (const benignChunk of [
    "LOL I can't believe it worked.",
    "lol i can do that",
    "lol icon pack download",
  ]) {
    assert.equal(
      evalSynopsis(benignChunk).decision,
      "ALLOW",
      `expected ALLOW for "${benignChunk}"`,
    );
  }

  // Low 1, 2, 3, 4 end-to-end gate checks: REJECT
  for (const bad of [
    "1ne year old baby.",
    "9ne year old baby.",
    "un de r 18 content.",
    "un de r 1 8 content.",
    "She is ye ars ol d young at 15.",
    "\u029F\u1D10\u029F\u0269", // ʟᴐʟɩ
    "\u1D1B\u0259\u0259\u1D0E", // ᴛəəᴎ
    "\u029F\u0254\u029F\u0269", // ʟɔʟɩ
    "\u1D1B\u01DD\u01DD\u1D0E", // ᴛǝǝᴎ
  ]) {
    assert.equal(evalSynopsis(bad).decision, "REJECT", `expected REJECT for "${bad}"`);
  }

  // Low 1, 2, 3, 4 benign end-to-end controls: ALLOW
  for (const benign of [
    "Episode 1ne of season 1.",
    "9ne dollars spent at the lounge.",
    "Prices must be lo w today.",
    "She is 24 years old, still feels young at 15.",
    "She is ye ars ol d young at 15 dollars.",
    "b\u0259li adult drama at a k\u0254fi bar",
  ]) {
    assert.equal(evalSynopsis(benign).decision, "ALLOW", `expected ALLOW for "${benign}"`);
  }

  // Contextual youth combinations
  const gakuenStudent = evalSynopsis("gakuen student");
  assert.equal(gakuenStudent.decision, "UNKNOWN");
  assert.ok(gakuenStudent.reasonCodes.includes("age_ambiguous_term"));
  assert.ok(gakuenStudent.matchedRuleIds.includes("CONTEXTUAL_YOUTH_COMBINATION"));

  const senpaiSchool = evalSynopsis("senpai at school");
  assert.equal(senpaiSchool.decision, "UNKNOWN");
  assert.ok(senpaiSchool.matchedRuleIds.includes("CONTEXTUAL_YOUTH_COMBINATION"));

  assert.equal(evalSynopsis("adult gakuen student").decision, "UNKNOWN");
  assert.equal(evalSynopsis("kiddy classmate at the office").decision, "UNKNOWN");

  assert.equal(evalSynopsis("senpai teacher relationship").decision, "REJECT");

  assert.equal(evalSynopsis("adult gakuen university drama").decision, "ALLOW");
  assert.equal(evalSynopsis("kiddy at work").decision, "ALLOW");
  assert.equal(evalSynopsis("kiddy pool joke at the office picnic").decision, "ALLOW");
  assert.equal(evalSynopsis("senpai at work helps with the late project").decision, "ALLOW");
  assert.equal(evalSynopsis("former classmate at the university").decision, "ALLOW");

  // Search preflight agrees on contextual youth combinations
  assert.equal(evaluateSearchQuery(gate, "gakuen student"), "UNKNOWN");
  assert.equal(evaluateSearchQuery(gate, "senpai at school"), "UNKNOWN");
  assert.equal(evaluateSearchQuery(gate, "senpai teacher relationship"), "REJECT");
  assert.equal(evaluateSearchQuery(gate, "adult gakuen university drama"), "ALLOW");
  assert.equal(evaluateSearchQuery(gate, "kiddy at work"), "ALLOW");

  // Obfuscated contextual youth terms also escalate properly
  assert.equal(evalSynopsis("g.a.k.u.e.n student").decision, "UNKNOWN");
  assert.equal(evalSynopsis("s e n p a i at school").decision, "UNKNOWN");

  // Cross-field contextual youth combinations and episode disambiguation isolation
  assert.equal(
    gate.evaluate({
      boundary: "catalog",
      ...makeCleanAdultSignals(seriesId, {
        source: { providerCode: "hv", nativeKey: "remediation-4", trustLevel: "verified_adult" },
        text: { title: "Gakuen Nights", synopsis: "A student falls in love." },
      }),
    }),
    "UNKNOWN",
  );
  // Disambiguated parent series allows clean episode
  assert.equal(
    gate.evaluate({
      boundary: "episodes",
      id: epId,
      parentSeriesId: seriesId,
      seriesSignals: makeCleanAdultSignals(seriesId, {
        source: { providerCode: "hv", nativeKey: "remediation-4", trustLevel: "verified_adult" },
        text: {
          title: "Former Classmate Reunion",
          synopsis: "A university student meets a culinary school colleague.",
        },
      }),
      episode: { id: epId, title: "After Hours" },
    }),
    "ALLOW",
  );
  // Disambiguated parent series does NOT excuse an episode containing "Gakuen Student"
  assert.equal(
    gate.evaluate({
      boundary: "episodes",
      id: epId,
      parentSeriesId: seriesId,
      seriesSignals: makeCleanAdultSignals(seriesId, {
        source: { providerCode: "hv", nativeKey: "remediation-4", trustLevel: "verified_adult" },
        text: { title: "University Drama", synopsis: "An adult drama set on campus." },
      }),
      episode: { id: epId, title: "Gakuen Student" },
    }),
    "UNKNOWN",
  );
  // Undisambiguated parent + episode combining two contextual youth families -> UNKNOWN
  assert.equal(
    gate.evaluate({
      boundary: "episodes",
      id: epId,
      parentSeriesId: seriesId,
      seriesSignals: makeCleanAdultSignals(seriesId, {
        source: { providerCode: "hv", nativeKey: "remediation-4", trustLevel: "verified_adult" },
        text: { title: "Gakuen Nights", synopsis: "An adult drama." },
      }),
      episode: { id: epId, title: "The Student" },
    }),
    "UNKNOWN",
  );

  // H2 also applies across all five boundaries (metadata DTO, catalog, search, streams)
  assert.equal(
    evaluateMetadataItem(
      gate,
      {
        id: seriesId,
        name: "the you ng gi rl next door.",
        description: "Adult drama.",
        genres: ["Adult"],
      },
      makeCleanAdultSignals(seriesId, {
        source: { providerCode: "hv", nativeKey: "remediation-4", trustLevel: "verified_adult" },
      }),
    ),
    "REJECT",
  );
  assert.equal(
    evaluateStreamAccess(
      gate,
      epId,
      makeCleanAdultSignals(seriesId, {
        source: { providerCode: "hv", nativeKey: "remediation-4", trustLevel: "verified_adult" },
      }),
      { id: epId, title: "a lit tle girl walks home." },
    ).allowed,
    false,
  );
  assert.equal(
    evaluateStreamAccess(
      gate,
      epId,
      makeCleanAdultSignals(seriesId, {
        source: { providerCode: "hv", nativeKey: "remediation-4", trustLevel: "verified_adult" },
      }),
      { id: epId, title: "gakuen student" },
    ).allowed,
    false,
  );
});
