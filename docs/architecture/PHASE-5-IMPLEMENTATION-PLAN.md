# Phase 5 Implementation Plan — Nuvio LustWave (Revision 11)

| Field | Value |
| :--- | :--- |
| **Document Path** | `docs/architecture/PHASE-5-IMPLEMENTATION-PLAN.md` |
| **Revision** | **Revision 11** (Revision 10 Findings `R10-C1`–`R10-C5` & `A1`–`A5` — Documentation Only) |
| **Date** | `2027-01-01` |
| **Status** | **IMPLEMENTATION COMPLETE — INDEPENDENT FINAL AUDIT VERDICT: PASS WITH FINDINGS** |
| **Next Gate** | None (independent final audit of the completed Phase 5 implementation and remediation) |
| **Code / Test Execution** | **Executed** — Phase 5 implementation and remediation built with `tsc` and tested with `node --test` (204 tests passing) |
| **Git Baseline** | `main` @ `02eaaba` (`feat: complete M3 fail-closed content safety gate`). **Historical Phase 4 working-tree snapshot:** 8 modified tracked files, 7 untracked Phase 4 source/test files, 6 untracked scratch scripts (see §2.2). **Current Phase 5 working-tree state** (post-implementation): 8 modified tracked files (Phase 5 edits), 4 new Phase 5 source files, 2 new Phase 5 test files, 7 untracked Phase 4 source/test files preserved, 6 untracked scratch scripts preserved. |

> **Phase 5 implementation status update:** Phase 5 implementation and remediation are complete. The independent final audit verdict is **PASS WITH FINDINGS**. **No P1/P2 findings remain; four P3 findings remain open and non-blocking; P3-5 (documentation status drift) is resolved by this Revision 11 documentation revision.** The original plan's historical decisions and scope are preserved below unchanged.
>
> **Final GLM-5.4 Max audit P3 findings disposition:**
> - **P3-1:** No dedicated regression test replays the TTL exploit — *open, non-blocking*.
> - **P3-2:** Invalid non-TypeScript denylist repository values can pass construction; evaluation fails closed — *open, non-blocking*.
> - **P3-3:** `createProviderGateway()` does not expose runtime invalidation — *open, non-blocking*.
> - **P3-4:** Combined hardening/observability findings: poster/thumbnail URL validation, Proxy-wrapped AbortSignal detection, repository-error reporting — *open, non-blocking*.
> - **P3-5:** Documentation status drift — *resolved by this Revision 11 documentation revision*.

> **Status labels used throughout this document:**
> - **EXISTING** — Verified directly in the current workspace (cited by file + symbol, with snapshot line numbers only where helpful).
> - **IMPLEMENTED** — Complete in `src/` and `tests/`.
> - **ACCEPTED LIMITATION** — Honest boundary that cannot be eliminated inside single-process Node.js/JavaScript without OS/process/worker isolation or adapter-side guarantees.
> - **DEFERRED** — Explicitly outside Phase 5 scope and gated to a later milestone.

---

## 1. Revision Identifier & Summary of Revision 11 Changes

Revision 11 incorporates every finding from the **Revision 10 independent re-audit** (`R10-C1`–`R10-C5` and `A1`–`A5`) while preserving Balanced Policy v1.1, Revision 9's P1 proof-linkage invariants (`AT-51`–`AT-58`), Revision 10's verified `S-1`–`S-9` / `U-1`–`U-8` decisions, M1/M2/M3 history, and the B1+B2 baseline. **Implementation complete; gate OPEN and AUTHORIZED.**

1. **`R10-C1` (Mandatory episode coordinates, §10.5, §13 `AT-35`, §14 Wave 2–3):** `RawEpisodeItem.season` and `.episode` become **mandatory** own enumerable data properties (bounded safe integers `[0, MAX_SEASON_NUMBER]` / `[0, MAX_EPISODE_NUMBER]`). Missing, `undefined`, `null`, fractional, unsafe, negative, non-number, and out-of-range values fail closed as `invalid_response` with zero fallback coordinates (`?? 0` removed).
2. **`R10-C2` (Internal metadata postflight request contract, §8.2, §10.1, §10.4–10.6, §13 `AT-48`, §14 Wave 2–3):** Introduced distinct adapter-facing `InternalMetadataFetchRequest` (`extends SeriesSubjectRequest { readonly cacheBypass?: true }`) on `MetadataProvider.fetchMetadata`. Public `getMetadata(request: SeriesSubjectRequest)` stays strictly closed and rejects caller-supplied `cacheBypass`. Gateway alone constructs postflight `cacheBypass: true`; hint only, never authorization.
3. **`R10-C3` (Native `AbortSignal` listener capture & cleanup, §5.2, §8.2, §11, §13 `AT-32`, `AT-62`, §14 Wave 3):** Capture `EventTarget.prototype.addEventListener` and `removeEventListener` at module load; invoke via `Reflect.apply` (defeating own-property overrides). Clean up on fulfillment, rejection, abort, and synchronous throw. Abort races pending adapter promises; spoofed `AbortError` without genuine `readGenuineAborted(signal) === true` maps to `operation_error`.
4. **`R10-C4` (Immutable policy & runtime replacement, §5.1, §6.2–6.3, §10.2–10.6, §13 `AT-63`, §14 Wave 3):** Removed all contradictory `"live revocation"` phrasing for immutable policy/bindings/approvals. Policy updates require a **replacement runtime** with a new `policyVersion`; composition root swaps atomically and invalidates the old runtime (`active = false`, `rejected: "runtime_invalidated"`). Failed transitions fail closed.
5. **`R10-C5` (Corrected `AT-30` Streams semantics, §13 `AT-30`):** Distinguished `getEpisodes` (single mixed batch `[ep1, ep2]`) from `getStreams` (two separate calls for separate episode coordinates — denied call releases zero URLs, allowed call releases only its own exact stream, zero cross-call proof/URL transfer).
6. **`A1` (Metadata & target `moreRestrictiveTrust`, §3.2, §10.5–10.6, §13 `AT-64`, §14 Wave 3):** Verified existing `moreRestrictiveTrust` (`classifier.ts:63–68, 99–104, 2001–2013`). Effective evaluation trust for `episodes`/`streams` MUST be `moreRestrictiveTrust(metadataTrust, targetTrust)` without adding a metadata-context `ALLOW` prerequisite.
7. **`A2` (Final post-ALLOW stream URL validation, §9.1, §10.6, §13 `AT-41`, `AT-65`, §14 Wave 3):** Kept raw URLs opaque/bounded/unlogged prior to final authorization. Only after final postflight `ALLOW`, validate & normalize via `validateFinalStreamUrl()` (`https:` default; `http:` only via explicit `allowedHttpHosts`; reject unsupported schemes, literal control chars, empty/oversized URLs, and userinfo authority components) using module-load-captured `URL`. Updated `AT-41` (valid `https://` URLs; control chars kept on `name` + HTAB/BMP/`"`/`\` on headers) and added `AT-65`.
8. **`A3` (Default policy version, §8.1, §13 `AT-66`, §14 Wave 2):** Added `DEFAULT_POLICY_VERSION = "policy_default_v1"` to `DEFAULT_PROVIDER_TRUST_POLICY` with construction-time `assertValidPolicyVersion`, propagation into proofs, and mismatch rejection.
9. **`A4` (Complete registry test migration inventory, §12):** Listed **every** `createTrustedProviderRegistry` / `registerTrustedProvider` / `createEmptyProviderRegistry` / `DEFAULT_PROVIDER_TRUST_POLICY` usage in `tests/providers.test.mjs` by exact line and test name (preserving empty registry, duplicate, and malformed-registration checks).
10. **`A5` (Exact `phase → operation → boundary` mapping, §6.3, §7, §13 `AT-67`, §14 Wave 3):** Enforced `catalog_item → catalog → catalog`, `search_item → search → search`, `metadata → metadata → metadata`, `episode_item → episodes → episodes`, and `stream_item → streams → streams` at mint time and Phase B via pure stateless `isAllowedPhaseOperationBoundary()`.

*(All 64 prior AT IDs are preserved; 6 new ATs added — `AT-62`–`AT-67`, totaling **70** specifications, each tagged with explicit **Test Type**.)*

---

## 2. Source-of-Truth & Baseline Inventory

### 2.1 Document Lineage

- **On-disk `docs/architecture/B1-B2-IMPLEMENTATION-PLAN.md`** (`EXISTING`): stale Revision 2 (`2026-12-30`), untouched as historical baseline (16 test files / 91 tests cited; §16 stops at row 22).
- **On-disk `docs/architecture/PHASE-5-IMPLEMENTATION-PLAN.md`** (`EXISTING`, modified in place for Revision 11): created in Revision 5 from verified repo state + historical Revision 2 facts + reconstructed Revision 3/4 decisions + review findings, revised in Revisions 6–10, and now updated to **Revision 11**.

### 2.2 Repository Inventory

#### Historical Phase 4 working-tree snapshot (`PRE-IMPLEMENTATION`)

The inventory below is a **historical pre-implementation snapshot** recorded during Revision 11 planning, before Phase 5 implementation began. It reflects the working-tree state at that time, not the current state after implementation.

- **HEAD:** `02eaaba` (`feat: complete M3 fail-closed content safety gate`). Prior commits: `f774560`, `30c87dc`.
- **Modified tracked files (8, uncommitted — M1/M2/M3 baseline files later edited by Phase 5):**
  - `src/providers/index.ts`, `src/safety/classifier.ts`, `src/safety/enforcers.ts`, `src/utils/safety-boundary.ts`
  - `tests/safety-classifier-remediation.test.mjs`, `tests/safety-gate.test.mjs`, `tests/safety-identity-trust.test.mjs`, `tests/safety-route.test.mjs`
- **Untracked Phase 4 files (7):**
  - `src/providers/contracts.ts`, `src/providers/gateway.ts`, `src/providers/provenance.ts`, `src/providers/trust-policy.ts`, `src/providers/trusted-registry.ts`
  - `tests/providers.test.mjs`, `tests/safety-policy-v1-1.test.mjs`
- **Untracked scratch scripts (6 — preserved untouched):**
  - `probe-identity.mjs`, `probe-identity2.mjs`, `test-audit.mjs`, `test-audit-fixed.mjs`, `test-audit-full.mjs`, `test-audit-v3.mjs`
- **Test inventory (historical planned baseline at Revision 11, pre-implementation):** **16 test files, 91 `test()` declarations** (original 16 Phase 4 test files). **Verified actual executed inventory (§2.2):** **20 test files, 204 `test()` declarations** — latest execution `node --test`: **204 passed, 0 failed**. Zero Revision 11 tests existed at the time of this historical snapshot.

#### Current Phase 5 working-tree state (`POST-IMPLEMENTATION`, verified)

- **Modified tracked files (8 — Phase 5 edits to M1/M2/M3 files):**
  - `src/providers/index.ts`, `src/safety/classifier.ts`, `src/safety/enforcers.ts`, `src/utils/safety-boundary.ts`
  - `tests/safety-classifier-remediation.test.mjs`, `tests/safety-gate.test.mjs`, `tests/safety-identity-trust.test.mjs`, `tests/safety-route.test.mjs`
- **New Phase 5 source files (4 — untracked):**
  - `src/providers/authority-runtime.ts`
  - `src/safety/classifier-test-authority.ts` (test-only entry point; NOT in production barrels)
  - `src/utils/audit-ref.ts`
  - `src/utils/canonical-json.ts`
- **New Phase 5 test files (2 — untracked):**
  - `tests/phase5-authority-runtime.test.mjs`
  - `tests/phase5-canonical-json.test.mjs`
- **Preserved untracked Phase 4 files (7):** `src/providers/contracts.ts`, `src/providers/gateway.ts`, `src/providers/provenance.ts`, `src/providers/trust-policy.ts`, `src/providers/trusted-registry.ts`, `tests/providers.test.mjs`, `tests/safety-policy-v1-1.test.mjs`
- **Preserved untracked scratch scripts (6):** `probe-identity.mjs`, `probe-identity2.mjs`, `test-audit.mjs`, `test-audit-fixed.mjs`, `test-audit-full.mjs`, `test-audit-v3.mjs`
- **Document path:** `docs/architecture/PHASE-5-IMPLEMENTATION-PLAN.md` (untracked; created in Revision 5 and modified in place for Revision 11 — not tracked under `main`)
- **Test inventory:** **Actual executed inventory:** **20 test files, 204 `test()` declarations** — latest execution `node --test`: **204 passed, 0 failed**. Phase 5 test files exist and executed; Phase 5 coverage added tests across existing files.
- **Verified key existing symbols & behaviors:**
  - `ProviderGateway` (`src/providers/gateway.ts`): declares `private readonly` collaborator fields (`registry`, `trustPolicy`, `idMappingRepository`, `safetyGate`, `now`) which compile to ordinary mutable own properties at runtime in JS.
  - `ProviderGateway.buildCatalogSpecs` & `getMetadata` (`src/providers/gateway.ts`): silently drop validated `tags`, `categories`, `synopsis`, `alternateTitles`, `contentFlags.isAdult`, and `contentFlags.ageRating`.
  - `ProviderGateway.getStreams` (`src/providers/gateway.ts`): passes series ID (`record.id`) instead of episode ID to `evaluateStreamAccess()` (`src/safety/enforcers.ts`), which rejects non-episode IDs.
  - `ProviderGateway.callCapability` (`src/providers/gateway.ts`): does not race host `AbortSignal` and trusts adapter-thrown `{ name: "AbortError" }` even when `signal.aborted === false`.
  - `ProviderGateway.getSearch` & `getStreams` (`src/providers/gateway.ts`): misclassify request errors as `invalid_response`; `resolveIdentity` rethrows unknown errors; `buildSeriesId` and `this.now()` are unguarded.
  - `RawMetadataEnvelope` / `RawEpisodesEnvelope` / `RawStreamsEnvelope` (`src/providers/contracts.ts`): envelope identity fields are optional.
  - `OPAQUE_AUDIT_REF_REGEX` / `isValidOpaqueAuditRef` (`src/providers/provenance.ts`): enforced in `provenance.ts`, **not** enforced in `trust-policy.ts` (`parseAuditedSourceScope`, `parseDirectEvidenceApproval`) or `classifier.ts` (`parseSourceScopeShape`, `parseDirectEvidenceApprovalShape`).
  - `createGateEvaluator` (`src/safety/classifier.ts`, around `evaluateDetailed` episodes/streams branch, verified at lines 1996–1997 and 2024–2026): permits target `ALLOW` when `parentEval.hasPositiveAdultSignal && effectiveDirectApprovalValid` or `flagResult.hasPositiveAdultSignal` is true under the **target** host context's own direct-evidence approval.
  - `createSafetyGateWithHostAuthority` (`src/safety/classifier.ts`): exported directly from `classifier.ts`, **not** re-exported by `src/safety/index.ts`, and **not** wired in `src/index.ts`.
  - Existing DTO maxima (`src/providers/contracts.ts`, `src/safety/text-normalizer.ts`, `src/utils/id-codec.ts`, `src/catalog/index.ts`):
    - `CATALOG_PAGE_SIZE = 100`, `MAX_SKIP = 10_000`, `MAX_GENRE_LENGTH = 64`, `MAX_SEARCH_QUERY_LENGTH = 200`
    - `MAX_RAW_NAME_LENGTH = 512`, `MAX_RAW_URL_LENGTH = 2_048`, `MAX_RAW_RELEASE_INFO_LENGTH = 128`, `MAX_RAW_TYPE_LENGTH = 64`, `MAX_RAW_AGE_RATING_LENGTH = 64`, `MAX_RAW_PROVIDER_CODE_LENGTH = 64`
    - `MAX_TEXT_FIELD_LENGTH = 8_000`, `MAX_TAG_LENGTH = 160`, `MAX_TAXONOMY_ITEMS_PER_LIST = 256`, `MAX_ALT_TITLES = 64`
    - `MAX_RAW_EPISODES_COUNT = 2_000`, `MAX_RAW_STREAMS_COUNT = 256`, `MAX_RAW_PROXY_HEADERS = 32` (per `request` and per `response`), `MAX_RAW_HEADER_NAME_LENGTH = 128`, `MAX_RAW_HEADER_VALUE_LENGTH = 1_024`
    - `MAX_NATIVE_KEY_LENGTH = 512`, `MAX_SEASON_NUMBER = 9_999`, `MAX_EPISODE_NUMBER = 99_999`
- **Runtime environment (`EXISTING`):** Node.js `>=22.13.0`, ESM (`"type": "module"`), TypeScript `strict: true`, `exactOptionalPropertyTypes: true`, `noUncheckedIndexedAccess: true`, `verbatimModuleSyntax: true`, `isolatedModules: true`, `declaration: true`, zero runtime dependencies.

---

## 3. Preserved Project Decisions & Balanced Policy v1.1

### 3.1 Product & Roadmap Decisions (Unchanged)

- **Adult Video Streaming Addon:** Live-action adult videos, hentai/animated adult videos, and other NSFW adult video content. **Manga, doujin, and gallery content remain permanently out of scope.**
- **Primary metric:** Streaming and playback reliability.
- **Fixed roadmap (do not rewrite history):**
  - **M1:** HTTP addon server skeleton — *Completed* (unchanged).
  - **M2:** Stable `lw:v1` ID codec + `node:sqlite` persistence — *Completed* (unchanged).
  - **M3:** Fail-closed Content Safety Gate — *Completed* (unchanged).
  - **B1+B2 (Phase 5 hardening):** Post-M3 Foundation Hardening (**not** a new milestone); completes before M4.
  - **M4:** Mock Fixture Provider + Nuvio Smoke.
  - **M5:** Hentaverse provider audit.
  - **M6:** First real provider adapter.
- **Phase 5 hard exclusions:** Zero real providers, network access, scraping, fixtures/mock modules in `src/`, new dependencies, DB migrations, proxy/SSRF routes, or router/handler/composition-root wiring.

### 3.2 Authoritative Balanced Policy v1.1 Rules (Corrected per P1-1)

1. **Two valid positive authorization bases (either required for `ALLOW`):**
   - **Basis A — Exact host-audited `adult_only` source scope** bound to `(providerCode, operation, endpointId, categoryId, boundary)`, **OR**
   - **Basis B — Exact host `directEvidenceApproval`** bound to `(providerCode, operation, endpointId, boundary)` combined with positive direct adult evidence (`isAdult: true`, `isAdultCatalog: true`, or recognized adult `ageRating`).
2. **Parent-series evidence vs. endpoint authority for target operations (`episodes` and `streams`):**
   - **Parent-series positive adult evidence MAY be preserved and forwarded as *evidence*** when evaluating `episodes` and `streams` (matching existing verified `createGateEvaluator` behavior in `src/safety/classifier.ts` and existing M3 regression tests such as `M2-P2.7` in `tests/safety-identity-trust.test.mjs`).
   - **Metadata endpoint authority/approval MUST NEVER transfer to `episodes` or `streams`.** A `directEvidenceApproval` or `audited_source_scope` granted for `operation: "metadata"` / `metaEndpointId` authorizes **only** metadata evaluation.
   - **Metadata endpoint `ALLOW` is NOT an additional mandatory condition for `episodes` or `streams` (P1-N1 fix).** Target operations evaluate the parent series **under the target operation's own host context** (`episodes` or `streams`). Requiring a separate metadata-endpoint `ALLOW` would narrow Balanced Policy v1.1 beyond the verified M3/v1.1 baseline.
   - **Target operation (`episodes` / `streams`) MUST independently hold its own exact host-owned authorization:**
     - **Either** its own exact audited `adult_only` source scope `(providerCode, targetOp, targetEndpointId, targetCategoryId, targetBoundary)`,
     - **Or** its own exact `directEvidenceApproval` `(providerCode, targetOp, targetEndpointId, targetBoundary)` backed by positive parent-series adult evidence (or future target-item adult evidence) with zero disqualifying signals.
   - **Summary rule:** *Metadata-origin positive evidence may **support** target evaluation; only the **target operation's own** host-owned approval or audited scope may **authorize** the target operation — and no separate metadata-endpoint authority is required.*
3. **Preserved fail-closed invariants:**
   - All negative, prohibited, minor, age-ambiguous, and conflicting evidence (`isAdult: false`, `isAdultCatalog: false`, child/general ratings, non-adult conflict ratings, unrecognized ratings, minor terms in `tags`, `categories`, `synopsis`, `alternateTitles`, `description`, `releaseInfo`, episode fields) MUST be forwarded and evaluated.
   - Target approval + positive parent evidence + definitive prohibited evidence → **`REJECT`**.
   - Target approval + parent lacking positive adult evidence (and no target audited scope) → **`UNKNOWN`**.
   - Metadata approval + target lacking its own approval or audited scope → **`UNKNOWN` / denied**.
   - Missing positive evidence remains `UNKNOWN` (re-evaluable; never persisted as `REJECT`).
   - Manual denylist (parent series, `(providerCode, nativeKey)`, exact episode ID) and persisted `REJECT` remain hard blocks regardless of scope or approval.
   - Exact parent series identity AND exact episode identity (`season` + `episode`) are mandatory for stream authorization.

---

## 4. Architecture & Complete Dependency Graph

### 4.1 Verified Existing Import Graph (`EXISTING`, including `src/search/index.ts`)

- `src/utils/errors.ts`, `src/utils/id-boundary.ts`, `src/utils/id-codec.ts`, `src/utils/logger.ts`, `src/utils/safety-boundary.ts` → leaf utilities (zero imports from `safety/`, `providers/`, `catalog/`, `search/`).
- `src/search/index.ts` → `../utils/errors.js` only.
- `src/catalog/index.ts` → `../search/index.js` (`validateSearchQuery`, `handleSearchStub`), `../safety/enforcers.js`, `../utils/*`, and **type-only** `../manifest.js` (`AddonManifest`, erased at compile time).
- `src/safety/blocklists.ts` → `../utils/safety-boundary.js` (type-only).
- `src/safety/text-normalizer.ts` → zero internal imports.
- `src/safety/enforcers.ts` → **type-only** DTO imports (erased at compile time; zero runtime import) from `../catalog/index.js` (`MetaPreview`), `../episodes/index.js` (`VideoEntry`), `../metadata/index.js` (`MetaDetail`), and `../streams/index.js` (`StreamItem`), plus runtime/type imports from `../utils/*`.
- `src/safety/classifier.ts` → type-only `../db/*`, `../utils/*`, `./blocklists.js`, `./text-normalizer.js`.
- `src/safety/index.ts` → public safety exports only (does **not** export `createSafetyGateWithHostAuthority`).
- `src/providers/contracts.ts` → `../utils/errors.js`, `../catalog/index.js` (`CATALOG_PAGE_SIZE`, which itself imports `../search/index.js`), `../utils/id-codec.js`, `../safety/text-normalizer.js`.
- `src/providers/trust-policy.ts` → `../utils/*`.
- `src/providers/trusted-registry.ts` → `./index.js`, `./trust-policy.js`, `../utils/*`.
- `src/providers/provenance.ts` → `./trust-policy.js` (type-only), `../utils/*`.
- `src/providers/gateway.ts` → `./*`, `../db/*` (type-only), `../safety/enforcers.js`, `../search/index.js` (`validateSearchQuery`), `../utils/*`.
- **Verified invariant:** `src/safety/*` contains **zero** runtime or type-only imports from `src/providers/*`.

### 4.2 Phase 5 Acyclic Layer DAG (implemented; originally `PROPOSED` at Revision 11 planning)

```mermaid
flowchart TD
  L0["Layer 0: Leaf Utils\nerrors, id-boundary, id-codec, logger,\naudit-ref (NEW), canonical-json (NEW),\nsafety-boundary (shared primitive types)"]
  L1["Layer 1: Domain Leaf & Safety Core\nsearch/index (EXISTING, untouched),\nsafety/text-normalizer, safety/blocklists,\nsafety/enforcers, safety/classifier, safety/index\n(ZERO imports from providers/*)"]
  L2["Layer 2: DB & Route Handlers\ndatabase, migrations, id-mapping-repo,\nsafety-denylist-repo, catalog/index,\nmetadata/index, episodes/index, streams/index\n(EXISTING, untouched)"]
  L3["Layer 3: Provider Pure Helpers\nproviders/contracts -> catalog/index -> search/index,\nproviders/index, providers/provenance,\nproviders/trust-policy, providers/trusted-registry"]
  L4["Layer 4: Authority Runtime Kernel\nproviders/authority-runtime (NEW)\n(imports host-context evaluator factory from L1 classifier,\nNEVER imports LT test module)"]
  L5["Layer 5: Gateway Facade\nproviders/gateway"]
  L6["Layer 6: Composition Root (M5/M6 gate)\nsrc/index.ts (untouched in Phase 5)"]
  LT["Test-Only Entry Point (NOT in prod barrels)\nsrc/safety/classifier-test-authority.ts (Option 1)"]

  L0 --> L1
  L0 --> L2
  L1 --> L2
  L1 -. "type-only DTOs (erased at runtime)" .-> L2
  L0 --> L3
  L1 --> L3
  L2 --> L3
  L1 --> L4
  L2 --> L4
  L3 --> L4
  L4 --> L5
  L5 --> L6
  L1 --> LT
```

**Note on type-only vs. runtime edges (P3-5):**
- Existing `src/safety/enforcers.ts` has four **type-only** imports (`MetaPreview`, `VideoEntry`, `MetaDetail`, `StreamItem`) pointing to Layer 2 handler modules (`catalog/index.ts`, `episodes/index.ts`, `metadata/index.ts`, `streams/index.ts`). Because TypeScript erases `import type` completely at compile time, the **runtime** import graph remains strictly acyclic (`L0 → L1 → L2 → L3 → L4 → L5 → L6`).
- `contracts.ts → catalog/index.ts → search/index.ts` carries `CATALOG_PAGE_SIZE` read-only; `src/search/index.ts` is explicitly tracked as an untouched read-only dependency in §14.
- `src/providers/authority-runtime.ts` imports the internal host-context evaluator factory directly from Layer 1 (`src/safety/classifier.ts` or equivalent lower-level production module); it **must NEVER** import `src/safety/classifier-test-authority.ts`.
- `src/safety/*` contains **zero** runtime or type-only imports from `src/providers/*`.

---

## 5. Trust, Runtime Authority & Composition Boundary

### 5.1 Phase 5 Provable Guarantee vs. M5/M6 Composition Gate (P2-4, U-1/S-8, P2-D)

- **Construction-time-only immutable registry (Decision for U-1 / S-8 — Option a):** `createTrustedProviderRegistry(registrations: readonly TrustedProviderRegistration[])` in `src/providers/trusted-registry.ts` validates, snapshots, and freezes all providers **at construction time** and returns **only** `{ resolveTrustedProviderContext }` — removing `registerTrustedProvider` completely. Zero post-construction registration or mutation API exists.
- **Single authoritative default-trust source (Decision for P2-D):** `ProviderTrustPolicy.defaultTrustLevel()` is the **sole** authoritative default trust source inside the Phase 5 runtime; `authority-runtime.ts` passes it as `defaultSourceTrust` when constructing its L1 host-context evaluator. Conflicting independent `defaultSourceTrust` defaults are disallowed in runtime construction. Default `"unknown"` never authorizes content.
- **Immutable policy & runtime replacement (`R10-C4`):** Policy entries, `auditedSourceScopes`, `directEvidenceApprovals`, `HostEndpointBinding` table, and `policyVersion` are **immutable per runtime instance** (do **not** describe immutable lookup as live revocation). Any policy/scope/approval/binding change requires constructing a **replacement** `AppAuthorityHost` / runtime instance carrying a new `policyVersion`, fresh instance UUIDs, fresh `WeakMap`s, and a new composition-root generation. The composition root atomically swaps `activeHost = nextHost` and calls `oldHost.invalidate()` (flipping a closure-private `active = false` flag). Invalidated facades reject new calls, and outstanding unconsumed handles minted by the old runtime fail closed (`rejected: "runtime_invalidated"`). If construction or swap fails, the host fails closed — never falling back to a stale invalidated runtime. *(Contrast with manual denylist DB reads: denylist rows are queried live at preflight/postflight, with only the Phase B release window bounded by the 30 s proof TTL.)*
- **What Phase 5 CAN prove:** Any single constructed runtime instance is internally immutable — collaborators (`registry`, `trustPolicy`, `endpointStore`, `safetyEvaluator`, `idMappingRepository`, `denylistRepository`, `clock`, `logger`, `sealedStore`, `linkageStore`) live exclusively in closure / ECMAScript `#private` state, never on mutable own properties (fixing `ProviderGateway`'s TypeScript `private readonly` flaw in `src/providers/gateway.ts`). Zero post-construction registration or mutation API exists.
- **What Phase 5 CANNOT prove yet:** Because `src/index.ts`, `src/router.ts`, and handlers are **not** wired in Phase 5, Phase 5 **cannot** prove that a production composition root exclusively controls the live application authority. A caller creating an alternate runtime remains a composition-level risk until M5/M6 wiring.
- **Mandatory M5/M6 Composition Gate (before any live provider executes):**
  1. Exactly **one** production runtime (`AppAuthorityHost`) is constructed in `src/index.ts` at startup.
  2. Only `src/index.ts` may construct the production runtime; handlers/routers receive only the frozen facade (`getCatalog`, `getSearch`, `getMetadata`, `getEpisodes`, `getStreams`, `releaseAuthorizedPayload`).
  3. Production code (`src/` excluding any test-only file) must **not** import `classifier-test-authority.ts` or any test-only factory (enforced via static check / lint / audit).
  4. No alternate runtime created elsewhere can satisfy `AppAuthorityHost`'s instance-bound `releaseAuthorizedPayload()` (disjoint per-instance `WeakMap`s + UUIDs).
  5. Entry-point integration tests verify `src/index.ts` wires the exact intended runtime instance into the server.

### 5.2 Dependency Classification & Non-Sandbox Disclaimer

- **Host-owned closed data:** Policy entries, audited scopes, direct-evidence approvals, endpoint bindings, `defaultTrustLevel`, `policyVersion` — extracted once via closed own-data validation (no getters, symbols, unknown keys, or callback resolvers) into private closure `Map`s.
- **Trusted executable dependencies:** `idMappingRepository`, `denylistRepository`, `clock`, `logger`, registered adapter capability functions — held strictly in closure variables, never exposed, never passed to adapters.
- **Untrusted inputs:** Caller requests, `AbortSignal`, raw adapter DTOs/envelopes, public-API callers attempting forgery/mutation/replay.
- **Accepted limitation (`WeakMap`/closures ≠ sandbox):** Arbitrary malicious JS adapter *code* running in the same Node.js process / V8 isolate can patch globals before module load, read `app.db`/`process.env` via `node:fs`, or import internal `dist/providers/*` modules. True code sandboxing requires OS process/container/worker isolation (out of scope for Phase 5).
- **ESM module duplication:** Distinct resolved URLs (`?v=2`, symlink vs realpath, dual package copy) create separate `WeakMap`s; handles fail closed (`unknown_or_forged_handle`). No `Symbol.for()` or `globalThis` registries.
- **Load-time built-in capture (defense-in-depth, `R10-C3`, `A2`):** Capture `Object.freeze`, `Object.getOwnPropertyDescriptor`, `Object.getPrototypeOf`, `Reflect.ownKeys`, `Reflect.apply`, `WeakMap.prototype.get/set`, `Map.prototype.get/set/has`, `Array.isArray`, `Number.isSafeInteger`, `Number.isFinite`, `Date.prototype.getTime`, `Promise.prototype.then`, `Promise.race`, `URL`, `AbortSignal.prototype.aborted` getter, `EventTarget.prototype.addEventListener`, and `EventTarget.prototype.removeEventListener` at module load.

---

## 6. Proof, Linkage, Payload Sealing & Lifecycle Specification

### 6.1 Compilable Opaque Handle Exports (P2-8)

Shared primitive unions (`LogicalOperation`, `EvidenceOrigin`, `EligibilityBasis`, `PolicyVersion`) are placed in Layer 0 (`src/utils/safety-boundary.ts`), keeping `src/safety/*` completely free of `src/providers/*` imports (including type-only).

To satisfy `declaration: true`, `isolatedModules: true`, and `verbatimModuleSyntax: true` **without** exporting a runtime symbol or unexported class in an exported signature:

```ts
// Exported AMBIENT TYPE-ONLY declarations — zero runtime JS emitted,
// avoids TS4023/declaration-emission errors under `declaration: true` and `verbatimModuleSyntax: true`.
// Consumers MUST use `import type` for these symbols; never reference them in value position.
export declare const sealedPayloadBrand: unique symbol;
export interface SealedPayloadHandle<T> {
  readonly [sealedPayloadBrand]: T;
}

export declare const parentLinkageBrand: unique symbol;
export interface ParentLinkageHandle {
  readonly [parentLinkageBrand]: "parent_linkage";
}

// Module-private inside src/providers/authority-runtime.ts — NEVER exported.
class InternalSealedHandle {
  readonly #opaque = true;
  constructor() { Object.freeze(this); }
}

class InternalParentLinkageHandle {
  readonly #opaque = true;
  constructor() { Object.freeze(this); }
}
```

At mint time, instances of `InternalSealedHandle` / `InternalParentLinkageHandle` are created internally and cast strictly within `authority-runtime.ts` to the exported opaque brand interfaces `SealedPayloadHandle<T>` / `ParentLinkageHandle`. External callers receive empty frozen objects with zero constructor export and zero runtime symbol leakage. *(Verification note: `tsc --noEmit` and `declaration: true` emit checks have been performed and passed; see §16 for the historical verification record.)*

### 6.2 Sealed Record, Non-Consumable Parent Linkage & Per-Stream Choice (P2-2, P2-5, P2-6, P3)

- **Streams handle granularity (explicit choice — Option B: per-stream handles):**
  - Every accepted stream item gets its **own** `AuthorizedItemEnvelope<NormalizedStream>` (`handle`, `provenance`) — identical to Catalog, Search, and Episodes.
  - **Justification:** Eliminates the 64–112 MiB single-array canonicalization cliff (see §9.2), keeps peak memory `< 1.5 MiB` per item, isolates individual stream releases, and prevents any batch-level authorization shortcut.
- **Concrete TTL & clock-skew constants (P2-6):**
  - `export const DEFAULT_PROOF_TTL_MS = 30_000;` (30 seconds).
  - **Rationale:** `DEFAULT_PROOF_TTL_MS = 30_000` is a conservative in-process headroom budget (no measured mint-to-release latency claim is asserted in this plan) intended to accommodate GC pauses and event-loop scheduling delays while remaining strictly below Nuvio's configured 60-second fanout budget (not a verified provider adapter HTTP timeout) and bounding stale unconsumed handles and the non-instantaneous release-time denylist window.
  - **Immediate release expectation:** Callers are expected to release handles within the same request lifecycle immediately after gateway completion.
  - **Exact boundary rules:**
    - `nowMs < record.issuedAtMs` → `rejected: "clock_skew"` (**distinct** from `"expired"`, **does not consume**).
    - `record.issuedAtMs <= nowMs && nowMs <= record.expiresAtMs` → valid (inclusive bounds).
    - `nowMs > record.expiresAtMs` → `rejected: "expired"` (**does not consume**).
- **Non-consumable parent linkage record (`ParentLinkageHandle`, P2-5):**
  - Children (`episodes`, `streams`) depend on parent authorization **even after** any parent metadata payload has already been released/consumed.
  - Therefore parent linkage is stored in a **separate** closure-private `WeakMap<ParentLinkageHandle, InternalParentLinkage>` with **`consumable: false`**:

```ts
interface InternalParentLinkage {
  readonly runtimeInstanceId: string;
  readonly gatewayInstanceId: string;
  readonly policyInstanceId: string;
  readonly registryInstanceId: string;
  readonly policyVersion: string;
  readonly blocklistVersion: string;
  readonly providerCode: string;
  readonly operation: "episodes" | "streams";
  readonly endpointId: string;
  readonly categoryId: string | null;
  readonly subjectCanonicalId: string;            // parent series lw:v1 ID
  readonly nativeKey: string;
  readonly decision: "ALLOW";
  readonly eligibilityBasis: EligibilityBasis;
  readonly sourceScopeRef: string | null;         // non-null valid opaque auditRef IFF audited_source_scope
  readonly approvalRef: string | null;            // non-null valid opaque auditRef IFF direct_item (exact TARGET-context approval)
  readonly evidenceOrigin: "host_audited_scope" | "parent_series_evidence";
  readonly freshPostflight: boolean;
  readonly metadataDigest: string;                // SHA-256 of postflight metadata
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly consumable: false;                     // NEVER consumed by child verification
}
```

- **Parent-linkage authorization-reference rules (`approvalRef` / `sourceScopeRef`, P1-R9-1):**
  - **Direct basis (`eligibilityBasis === "direct_item"`):**
    - `InternalParentLinkage.approvalRef` MUST carry the **exact** target-context `auditRef` resolved from host-owned `directEvidenceApproval` under the exact target operation context `(providerCode, operation, endpointId, boundary)` — never from metadata context, never from caller/adapter input, and never supplied, defaulted, or replaced by a child record.
    - `sourceScopeRef` MUST be strictly `null`.
    - `evidenceOrigin` MUST be `"parent_series_evidence"`.
    - **Approval alone MUST NEVER establish positive adult eligibility:** parent linkage may only be minted after the fresh postflight parent-series evaluation finds positive direct adult evidence (`isAdult: true`, `isAdultCatalog: true`, or recognized adult `ageRating`) with zero disqualifying, minor, or conflicting signals.
  - **Audited-source-scope alternative (`eligibilityBasis === "audited_source_scope"`):**
    - Kept strictly separate from direct approval. `InternalParentLinkage.sourceScopeRef` MUST carry the exact target-context audited scope `auditRef` resolved from host-owned `auditedSourceScope` for `(providerCode, operation, endpointId, categoryId, boundary)`.
    - `approvalRef` MUST be strictly `null` (do **not** require `approvalRef` for `host_audited_scope`).
    - `evidenceOrigin` MUST be `"host_audited_scope"`.
  - **Nullability & mutual exclusivity (enforced identically on `InternalParentLinkage` and `InternalSealedRecord`):**
    - Exactly one of `sourceScopeRef` or `approvalRef` MUST be a valid non-null opaque audit reference (`isValidOpaqueAuditRef(ref) === true`), and the other MUST be strictly `null` (never `undefined`, empty string, whitespace, non-string, both populated, or both `null`).
    - Any missing, mismatched, malformed, cross-origin, or mutually non-exclusive reference fails closed at both mint time and Phase B release verification.
  - **Exact `categoryId` equality:** `categoryId` comparisons use strict equality (`===`), including `null === null`; `null` is never coerced to `""` or treated as a wildcard.
  - **Pure stateless testability (matching N-4 / `AT-28`):** `authority-runtime.ts` exposes **zero** production `WeakMap` mutation API or backdoor. Adversarial linkage-equality and closed-origin checks (`AT-51`–`AT-60`) unit-test the pure, stateless helpers `validateParentChildLinkage(linkage, child, authorityIds, expectedVersions)` and `isAllowedEvidenceOriginTuple(tuple)` directly with synthetic inputs, while legitimate end-to-end Phase B paths are covered by integration tests (`AT-01`–`AT-05`, `AT-42a`, `AT-45`, `AT-46`, `AT-49`, `AT-50`) and source inspection.

- **Single-use payload release record (`InternalSealedRecord<T>`):**

```ts
interface InternalSealedRecord<T> {
  readonly runtimeInstanceId: string;
  readonly gatewayInstanceId: string;
  readonly policyInstanceId: string;
  readonly registryInstanceId: string;
  readonly policyVersion: string;
  readonly blocklistVersion: string;
  readonly providerCode: string;
  readonly operation: LogicalOperation;
  readonly boundary: SafetyBoundary;
  readonly phase: "catalog_item" | "search_item" | "metadata" | "episode_item" | "stream_item";
  readonly endpointId: string;
  readonly categoryId: string | null;
  readonly subjectCanonicalId: string;            // series ID (catalog/search/meta) or episode ID (ep/stream)
  readonly parentCanonicalId: string | null;      // series ID for episodes/streams; null otherwise
  readonly nativeKey: string;
  readonly season: number | null;
  readonly episode: number | null;
  readonly decision: "ALLOW";
  readonly eligibilityBasis: EligibilityBasis;
  readonly sourceScopeRef: string | null;         // non-null IFF audited_source_scope
  readonly approvalRef: string | null;            // non-null IFF direct_item; for episodes/streams MUST equal parent linkage's exact TARGET-context approvalRef
  readonly evidenceOrigin: EvidenceOrigin;        // strictly validated against closed (operation, eligibilityBasis) allowlist (§7)
  readonly trustLevelSnapshot: SourceTrustLevel;  // must be "standard" or "verified_adult" for ALLOW; separate from adult eligibility evidence
  readonly freshPostflight: boolean;
  readonly parentLinkageHandle: ParentLinkageHandle | null; // non-null IFF operation in {"episodes", "streams"}
  // Stream mint-time binding evidence (NOT claimed as release-time raw recomputation; see P2-2):
  readonly rawItemDigest: string | null;          // SHA-256 of single validated RawStreamItem (unparsed URL)
  readonly rawBatchDigest: string | null;         // streaming SHA-256 over envelope + itemCount + all rawItemDigests
  readonly streamIndex: number | null;            // 0 .. rawStreamCount - 1
  readonly rawStreamCount: number | null;         // validatedRawStreamsResult.items.length
  readonly finalNormalizedDigest: string;         // SHA-256 recomputed at release over frozenPayload
  readonly frozenPayload: DeepReadonly<T>;        // exact deep-frozen payload held strictly inside WeakMap
  readonly provenance: AuthorizedItemProvenance;  // deep-frozen read-only projection (NO payload/URL)
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  consumed: boolean;                              // mutable ONLY in private WeakMap record; NO eviction
}
```

- **Honest raw digest semantics (P2-2):**
  - Because raw unnormalized stream responses are discarded immediately after sealing (avoiding retaining duplicate raw URLs in memory), `rawItemDigest` and `rawBatchDigest` are **explicitly mint-time binding evidence** computed synchronously over the validated opaque raw stream response right before normalization and permanently bound inside `InternalSealedRecord`.
  - Release-time verification **recomputes `finalNormalizedDigest`** over `record.frozenPayload` and verifies the presence, format, and bounds of `rawItemDigest`, `rawBatchDigest`, `streamIndex`, and `rawStreamCount` (`0 <= streamIndex < rawStreamCount`) via the pure stateless helper `validateRawStreamBindingMetadata()`. **It does NOT claim release-time raw-response re-hashing.**
- **Pure-helper test scope for `AT-28` (P3-4, N-4):**
  - `authority-runtime.ts` exposes **zero** production mutation API, **zero** `WeakMap` inspection/mutation hook, and **zero** backdoor to alter live `InternalSealedRecord` instances.
  - Rejection semantics for corrupted raw-binding metadata are unit-tested directly against the **pure, stateless helper** `validateRawStreamBindingMetadata(meta: { rawItemDigest: string | null; rawBatchDigest: string | null; streamIndex: number | null; rawStreamCount: number | null }): boolean` with synthetic corrupted inputs (e.g., malformed hex, `null` digest, `streamIndex >= rawStreamCount`).
  - Phase B uses **no** production white-box mutation hook; the legitimate Phase B call path is covered by positive integration-flow tests (`AT-05`, `AT-41`) and source inspection.
- **Release-time denylist TTL window (P3-7):**
  - Because Phase B performs **no database read** (by design, to remain a trap-free, synchronous critical section with zero I/O), a manual denylist entry added **after** postflight proof minting and **before** `releaseAuthorizedPayload(handle)` may **not** be detected during that release.
  - This residual window is strictly **bounded by `DEFAULT_PROOF_TTL_MS` (30 seconds)**. Sealed proofs are **NOT** described as providing instantaneous revocation.
- **Batch envelope:**
  - `BatchSummaryProvenance` carries `authorizing: false` and has no handle; passing it to `releaseAuthorizedPayload()` always returns `rejected: "batch_summary_non_authorizing"`.
  - Releasing one item consumes only that item's handle.

### 6.3 Verifier-Derived Expectations & Trap-Free Synchronous Critical Section (P2-1, P2-3)

**Primary API (NO caller-supplied authoritative expectations!):**

```ts
releaseAuthorizedPayload<T>(
  handle: SealedPayloadHandle<T>,
  nonAuthoritativeHint?: unknown, // optional misuse-detection hint ONLY; NEVER establishes authority
): ReleaseOutcome<T>;
```

**Phase A — Caller-Controlled Pre-Check (runs BEFORE critical section; may touch caller objects / clock; normative order verified in implementation):**
1. **Extract and validate caller-controlled hints:** If `nonAuthoritativeHint` is provided, run closed own-data extraction inside `try/catch` (no getters invoked; Proxy traps caught and turned into `rejected("invalid_hint")` **without** entering the critical section or consuming any handle). The hint is copied strictly into fresh local primitives; it is **never** passed into the critical section as a live reference and **never** establishes authorization. If `nonAuthoritativeHint` is absent, skip extraction.
2. **Validate handle and batch summary immediately:** If `handle` is not an object (or is a known `BatchSummaryProvenance` marker), return `rejected("unknown_or_forged_handle")` or `rejected("batch_summary_non_authorizing")`.
3. **Read the clock exactly once after caller-controlled processing:** `let nowMs: number; try { nowMs = validateFiniteTimestamp(clock()); } catch { return rejected("clock_error"); }` — never call the clock again.

**Phase B — Trap-Free Synchronous Critical Section (ZERO `await`, ZERO callbacks, ZERO getters, ZERO loggers, ZERO injected clock calls, ZERO Proxy traps):**
4. **Private WeakMap lookup:** `const record = sealedStoreGet(sealedStore, handle);` — if `undefined`, return `rejected("unknown_or_forged_handle")` (`Proxy` wrapping a real handle also fails `WeakMap.get` because Proxy identity !== target identity!).
5. **Instance identity & active-runtime generation check (`R10-C4`):** If closure-private `active === false` (runtime replaced/invalidated by composition root), return `rejected("runtime_invalidated")` without consuming. Compare `record.runtimeInstanceId`, `gatewayInstanceId`, `policyInstanceId`, and `registryInstanceId` against closure-captured UUID constants. Mismatch → `rejected("cross_instance_handle")`.
6. **Consumed, clock-skew & expiry checks (non-consuming):**
   - If `record.consumed === true` → `rejected("already_consumed")`.
   - If `nowMs < record.issuedAtMs` → `rejected("clock_skew")` (do **not** consume).
   - If `nowMs > record.expiresAtMs` → `rejected("expired")` (do **not** consume).
7. **Verifier-derived context, closed origin allowlist & full parent/child linkage checks (non-consuming):**
   - Confirm `record.policyVersion` and `record.blocklistVersion` match verifier-owned versions (`policy_version_mismatch` on mismatch).
   - Verify `(record.operation, record.eligibilityBasis, record.evidenceOrigin, record.sourceScopeRef, record.approvalRef)` against the **closed runtime allowlist** via pure stateless `isAllowedEvidenceOriginTuple(...)` (§7): reject unknown/malformed origins, cross-operation origins, `metadata_response` transferred into `episodes`/`streams` (`metadata_transfer_forbidden`), or any nullability/mutual-exclusivity/`auditRef` violation (`invalid_evidence_origin`).
   - Verify exact **`phase → operation → boundary` mapping (`A5`)** via pure stateless `isAllowedPhaseOperationBoundary(record.phase, record.operation, record.boundary)` (must match exactly: `"catalog_item" → "catalog" → "catalog"`, `"search_item" → "search" → "search"`, `"metadata" → "metadata" → "metadata"`, `"episode_item" → "episodes" → "episodes"`, `"stream_item" → "streams" → "streams"`; every cross-phase mismatch fails closed with `context_mismatch`). Match `(providerCode, operation, endpointId, categoryId)` against the verifier's own private binding/policy maps (`context_mismatch` on mismatch).
   - Verify `record.trustLevelSnapshot` is strictly `"standard"` or `"verified_adult"` (never treating `"unknown"` or `"untrusted"` as positive; `context_mismatch` on mismatch).
   - For `episodes` / `streams` (`phase === "episode_item" || phase === "stream_item"`), verify `record.freshPostflight === true`, resolve `record.parentLinkageHandle !== null` in private `linkageStore` (`linkage.consumable === false`, `linkage.decision === "ALLOW"`, `linkage.freshPostflight === true`, `linkage.issuedAtMs <= nowMs && nowMs <= linkage.expiresAtMs`, without consuming `linkage`), and enforce **complete parent/child host-binding equality** via pure stateless `validateParentChildLinkage(...)` — matching subject ID and operation alone is insufficient:
     - **Runtime / authority instance identity (all 4 IDs):** `linkage.runtimeInstanceId === record.runtimeInstanceId === runtimeInstanceId`, `linkage.gatewayInstanceId === record.gatewayInstanceId === gatewayInstanceId`, `linkage.policyInstanceId === record.policyInstanceId === policyInstanceId`, `linkage.registryInstanceId === record.registryInstanceId === registryInstanceId` (`cross_instance_handle` on mismatch).
     - **Host binding:** `linkage.providerCode === record.providerCode`, `linkage.operation === record.operation`, `linkage.endpointId === record.endpointId`, and `linkage.categoryId === record.categoryId` (strict equality incl. `null === null`; `parent_linkage_invalid` on mismatch).
     - **Policy & blocklist versions:** `linkage.policyVersion === record.policyVersion === policyVersion` and `linkage.blocklistVersion === record.blocklistVersion === blocklistVersion` (`policy_version_mismatch` on mismatch).
     - **Eligibility basis, origin & exact authorization reference:** `linkage.eligibilityBasis === record.eligibilityBasis`, `linkage.evidenceOrigin === record.evidenceOrigin`, and both satisfy the closed target allowlist (`"host_audited_scope"` or `"parent_series_evidence"` only; `metadata_transfer_forbidden` / `invalid_evidence_origin`).
       - If `audited_source_scope`: `linkage.sourceScopeRef !== null && isValidOpaqueAuditRef(linkage.sourceScopeRef)`, `record.sourceScopeRef === linkage.sourceScopeRef`, and `linkage.approvalRef === null && record.approvalRef === null`.
       - If `direct_item`: `linkage.approvalRef !== null && isValidOpaqueAuditRef(linkage.approvalRef)`, `record.approvalRef === linkage.approvalRef`, and `linkage.sourceScopeRef === null && record.sourceScopeRef === null` (child may **never** supply, omit, or replace the parent's target-context approval reference).
     - **Parent series subject identity:** `linkage.subjectCanonicalId === record.parentCanonicalId` and `linkage.nativeKey === record.nativeKey` (`parent_linkage_invalid` on mismatch).
     - **Exact episode child coordinates (mandatory for `episode_item` and `stream_item`):** `record.subjectCanonicalId` is non-empty exact episode ID (`!== record.parentCanonicalId`), `record.parentCanonicalId` matches `buildSeriesId(record.providerCode, record.nativeKey)`, `record.season` is a safe integer in `[0, MAX_SEASON_NUMBER]`, `record.episode` is a safe integer in `[0, MAX_EPISODE_NUMBER]` (matching `src/utils/id-codec.ts`), and `record.subjectCanonicalId === buildEpisodeId(record.providerCode, record.nativeKey, record.season, record.episode)` (`coordinates_mismatch` on mismatch).
   - For `catalog_item` / `search_item` / `metadata`: require `record.parentLinkageHandle === null`, `record.parentCanonicalId === null`, `record.season === null`, and `record.episode === null` (`context_mismatch` on mismatch).
   - If `nonAuthoritativeHint` was provided, compare extracted primitive hint fields against `record` (mismatch → `rejected("hint_mismatch")`, **do not consume**).
8. **Actual payload digest verification (non-consuming):**
   - Recompute `canonicalDigest(domainTagFor(record.phase), record.frozenPayload)` directly over the null-prototype deep-frozen internal snapshot (guaranteed trap-free because `deepFreezeClone()` creates plain null-proto own-data objects and plain arrays!) and compare against `record.finalNormalizedDigest`.
   - For `stream_item`: verify `rawItemDigest` and `rawBatchDigest` are valid 64-hex digests, `rawStreamCount >= 1`, and `0 <= streamIndex < rawStreamCount`.
   - Mismatch → `rejected("digest_mismatch")` / `rejected("raw_digest_mismatch")` (do **not** consume).
9. **Mark consumed (ONLY after steps 4–8 all succeed):** `record.consumed = true;`.
10. **Release exact payload (ONLY after step 9):** Return frozen `{ status: "released", payload: record.frozenPayload, provenance: record.provenance }`.

**`ReleaseRejectionReason` (closed union):** `unknown_or_forged_handle`, `runtime_invalidated`, `cross_instance_handle`, `already_consumed`, `clock_skew`, `expired`, `clock_error`, `invalid_hint`, `hint_mismatch`, `context_mismatch`, `policy_version_mismatch`, `coordinates_mismatch`, `digest_mismatch`, `raw_digest_mismatch`, `parent_linkage_invalid`, `invalid_evidence_origin`, `metadata_transfer_forbidden`, `batch_summary_non_authorizing`.

**Non-consumption & re-entrancy proof:** Because Phase A finishes all caller-code execution (hint extraction/Proxy traps, handle/batch validation, clock read) before Phase B begins, and Phase B contains zero `await`, callbacks, getters, loggers, clocks, DB reads, or Proxy-trappable operations, no re-entrant presentation can execute inside Phase B. Concurrent duplicate attempts serialize atomically in JS: the first wins step 9; the second hits step 6 (`already_consumed`). *(Residual denylist window note per P3-7: because Phase B performs no DB read, a denylist mutation between minting and release is bounded by the 30 s proof TTL rather than instantaneously revoked at release time.)*

---

## 7. Provenance Semantics & Closed Runtime Evidence-Origin Allowlist (Updated for P1-R9-1 & P2-R9-3)

```ts
// Shared primitive union defined in Layer 0 src/utils/safety-boundary.ts
export type LogicalOperation = "catalog" | "search" | "metadata" | "episodes" | "streams";

export type EligibilityBasis = "audited_source_scope" | "direct_item";

export type EvidenceOrigin =
  | "host_audited_scope"      // exact host-audited adult-only source scope for this operation
  | "catalog_response"        // direct adult evidence from catalog item response (catalog op only)
  | "search_response"         // direct adult evidence from search item response (search op only)
  | "metadata_response"       // direct adult evidence from metadata response (metadata op only)
  | "parent_series_evidence"; // parent-series positive adult evidence authorized by TARGET op's own directEvidenceApproval (episodes/streams only)
```

**Closed Runtime `(operation, eligibilityBasis, evidenceOrigin, sourceScopeRef, approvalRef)` Allowlist (mint time AND Phase B verify time):**

No negative-only check (e.g., `!== "metadata_response"` or `!== "host_audited_scope"`) is sufficient. Runtime validation MUST accept **only** the exact combinations in the table below via pure stateless `isAllowedEvidenceOriginTuple(...)`:

| `operation` | `eligibilityBasis` | Permitted `evidenceOrigin` | `sourceScopeRef` | `approvalRef` |
| :--- | :--- | :--- | :--- | :--- |
| `"catalog"` | `"audited_source_scope"` | `"host_audited_scope"` | valid opaque `auditRef` (non-null) | `null` |
| `"catalog"` | `"direct_item"` | `"catalog_response"` | `null` | valid opaque `auditRef` (non-null, catalog approval) |
| `"search"` | `"audited_source_scope"` | `"host_audited_scope"` | valid opaque `auditRef` (non-null) | `null` |
| `"search"` | `"direct_item"` | `"search_response"` | `null` | valid opaque `auditRef` (non-null, search approval) |
| `"metadata"` | `"audited_source_scope"` | `"host_audited_scope"` | valid opaque `auditRef` (non-null) | `null` |
| `"metadata"` | `"direct_item"` | `"metadata_response"` | `null` | valid opaque `auditRef` (non-null, metadata approval) |
| `"episodes"` | `"audited_source_scope"` | `"host_audited_scope"` | valid opaque `auditRef` (non-null, episodes scope) | `null` |
| `"episodes"` | `"direct_item"` | `"parent_series_evidence"` | `null` | valid opaque `auditRef` (non-null, episodes approval) |
| `"streams"` | `"audited_source_scope"` | `"host_audited_scope"` | valid opaque `auditRef` (non-null, streams scope) | `null` |
| `"streams"` | `"direct_item"` | `"parent_series_evidence"` | `null` | valid opaque `auditRef` (non-null, streams approval) |

**How `parent_series_evidence` binds to parent proof and target authority (P1-R9-1, P2-R9-3):**
- `parent_series_evidence` is valid **only** for `operation` in `{"episodes", "streams"}` with `eligibilityBasis === "direct_item"`.
- It does **not** carry or transfer metadata-endpoint authority (`metadata_response` and metadata-context `approvalRef` / `sourceScopeRef` are strictly rejected on target operations).
- It binds to:
  1. the non-consumable `InternalParentLinkage` minted from fresh postflight parent metadata evaluated **under the target operation's own host context** (`metadataDigest`, `freshPostflight: true`, `decision: "ALLOW"` with positive parent adult evidence and zero disqualifying/minor/conflict signals), **AND**
  2. the target operation's **own** exact `directEvidenceApproval.auditRef`, stored identically as `approvalRef` on **both** `InternalParentLinkage` and every linked child `InternalSealedRecord`.
- Child records may **never** supply, omit, or replace the parent linkage's `approvalRef` or `sourceScopeRef`.
- Approval alone never establishes positive adult eligibility.

**Mandatory fail-closed rejections (mint time AND Phase B):**
- Unknown values, empty strings, case/whitespace variants, or non-string `evidenceOrigin` values → reject (`invalid_evidence_origin`).
- Origins valid for another operation (e.g., `catalog_response` on `search`/`metadata`/`episodes`/`streams`, `search_response` on `catalog`/`metadata`/`episodes`/`streams`, `parent_series_evidence` on `catalog`/`search`/`metadata`) → reject (`invalid_evidence_origin`).
- `metadata_response` transferred into `episodes` or `streams` (or used on `catalog`/`search`) → reject (`metadata_transfer_forbidden` on target ops; `invalid_evidence_origin` elsewhere).
- Any inconsistent `(eligibilityBasis, evidenceOrigin, sourceScopeRef, approvalRef)` tuple (e.g., `host_audited_scope` with `direct_item` or non-null `approvalRef`; `direct_item` with non-null `sourceScopeRef` or `null` `approvalRef`; both refs non-null; both refs `null`; `undefined` instead of strict `null`) → reject (`invalid_evidence_origin`).
- **Strict `auditRef` grammar (Decision for U-2 / S-1):** Extract `src/utils/audit-ref.ts` (Layer 0 leaf) exporting `MAX_SOURCE_SCOPE_REF_LENGTH = 70`, `OPAQUE_AUDIT_REF_REGEX = /^(?:audit_|AUDIT-)[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9])?$/`, and `isValidOpaqueAuditRef()`. Substitute it for `isValidExactScopeToken` / `assertValidExactScopeToken` on **all four** `auditRef` parse sites (`classifier.ts:parseSourceScopeShape`, `classifier.ts:parseDirectEvidenceApprovalShape`, `trust-policy.ts:parseAuditedSourceScope`, `trust-policy.ts:parseDirectEvidenceApproval`), as well as `provenance.ts` and `authority-runtime.ts`. Keep `MAX_SCOPE_TOKEN_LENGTH = 128` strictly for `endpointId` and `categoryId` (not `auditRef`).
- **Explicit operation binding (Decision for U-4 / U-8 / S-2 — Option a):** Add `readonly operation: LogicalOperation` to `SafetySourceScopeEvidence` and `SafetyDirectEvidenceApproval` (`src/utils/safety-boundary.ts`) and to `HostOperationContext` (`src/safety/classifier.ts`), and extend both resolver signatures and `ProviderTrustPolicy` methods to `(providerCode, operation, endpointId, categoryId: string | null)` and `(providerCode, operation, endpointId)`. Internal policy maps key on `operation` first (or `(providerCode, operation, endpointId[, categoryKey])`). Even if a provider reuses the same `endpointId` across `metadata` and `episodes`/`streams`, metadata authority can never match a target operation lookup.
- **Nullable `categoryId` support (Decision for U-3 / S-3):** Change `SafetySourceScopeEvidence.categoryId`, `HostOperationContext.categoryId`, and `AuditedSourceScopeResolver` / `ProviderTrustPolicy.resolveAuditedSourceScope` to accept `string | null`. Use an explicit non-string symbol sentinel (`const NULL_CATEGORY_KEY = Symbol("null_category")`) in internal policy maps so `null` and literal `"null"` can never collide. Enforce strict equality (`null === null`; `null` is never a wildcard and never matches any string). Normalize omitted (`undefined`) `categoryId` in `HostOperationContext` to `null` (while keeping `null` vs. non-`null` strictly mismatched).
- **Two-layer provenance model (Decision for U-6 / P2-E / P2-F):**
  - **Public non-authorizing projection (`ProvenanceRecord` in `src/providers/provenance.ts`):** Add `readonly approvalRef: null` alongside existing `eligibilityBasis: null` and `sourceScopeRef: null`. Public `createProvenanceRecord()` remains strictly non-authorizing (all three fields always `null`, extra args rejected).
  - **Authorizing runtime record (`InternalSealedRecord<T>` in `src/providers/authority-runtime.ts`):** A **new** module-private record stored strictly inside closure `WeakMap`, projected read-only to `AuthorizedItemProvenance` (`eligibilityBasis`, `evidenceOrigin`, `sourceScopeRef`, `approvalRef`, `trustLevelSnapshot`) without payload/URL.
- **Host-evaluator provenance handoff (Decision for T-2):** Keep public `SafetyEvaluationResult` (`src/utils/safety-boundary.ts`) **unchanged** so existing M3 `assert.deepEqual` and `reasonCodes` tests remain 100% compatible. Introduce an internal L1 host-bound evaluation return type `HostBoundEvaluationOutcome = { readonly result: SafetyEvaluationResult; readonly provenance: HostEvaluationProvenance | null }` populated **only** by the host-context evaluator factory when `result.decision === "ALLOW"` (`provenance: null` otherwise), consumed directly by `authority-runtime.ts` (and testable via `classifier-test-authority.ts`).

---

## 8. Unified Host Binding & Closed Request Snapshotting

### 8.1 Unified Atomic Host Binding (No Split Resolution)

| Operation | Exact Host Lookup Key | Atomic Returned Binding | Forbidden Request Fields for Scope Selection |
| :--- | :--- | :--- | :--- |
| `catalog` | `(type, catalogId)` | `{ providerCode, endpointId, categoryId \| null, adapter, boundary: "catalog", operation: "catalog" }` | `extras.search`, `extras.genre`, `extras.skip` |
| `search` | `(type, catalogId)` | `{ providerCode, endpointId, categoryId \| null, adapter, boundary: "search", operation: "search" }` | `query`, `extras` |
| `metadata` | `("metadata", providerKey)` | `{ providerCode, endpointId, categoryId \| null, adapter, boundary: "metadata", operation: "metadata" }` | `nativeKey`, envelope fields |
| `episodes` | `("episodes", providerKey)` | `{ providerCode, endpointId, categoryId \| null, adapter, metadataBinding, boundary: "episodes", operation: "episodes" }` | `nativeKey`, envelope fields |
| `streams` | `("streams", providerKey)` | `{ providerCode, endpointId, categoryId \| null, adapter, metadataBinding, boundary: "streams", operation: "streams" }` | `nativeKey`, `season`, `episode`, envelope fields |

- Exact matching only; unknown binding → `denied: missing_endpoint_binding` (no adapter called).
- `episodes` and `streams` require enabled `metadata` capability + enabled `metadata` policy + exact `metadataBinding` for the same `providerCode`.
- **Order-independent two-pass Metadata binding correspondence validation:** During host construction, all bindings are parsed in the first pass (collecting catalog/search, metadata, episodes, and streams bindings). A second pass validates every `episodes`/`streams` target binding against the complete set of registered `metadata` bindings for the same `providerKey`: the target binding must have a corresponding registered Metadata binding, and its `metadataEndpointId` must exactly match the Metadata binding's `endpointId`, with its `metadataCategoryId` exactly matching the Metadata binding's `categoryId` (strict `null === null` matching; null never matches a non-null category and vice versa). Input order (metadata-first vs. target-first) does not affect the validation result.
- **Dedicated `HostEndpointBinding` table (Decision for U-7 / P2-B / P2-C):** Keep `PolicyEntry` (`src/providers/trust-policy.ts`) capability-level (`{ readonly enabled: boolean; readonly trustTier?: SourceTrustLevel }`) and introduce a closed host-owned `HostEndpointBinding` table passed to `createAppAuthorityHost` / `authority-runtime.ts` (validated once into private closure `Map`s at construction, keyed atomically per the table above).
- **Policy version & default version (`P2-A`, `A3`):** Add `readonly policyVersion: string` to `ProviderTrustPolicyOptions` and `ProviderTrustPolicy`, validated at construction by `assertValidPolicyVersion()` (non-empty trimmed ASCII token, max 64 chars, no control chars). Export `DEFAULT_POLICY_VERSION = "policy_default_v1" as const` and migrate `DEFAULT_PROVIDER_TRUST_POLICY` (`src/providers/trust-policy.ts:468–470`) to include `policyVersion: DEFAULT_POLICY_VERSION`. Pair `policyVersion` with `BLOCKLIST_VERSION` (`src/safety/blocklists.ts`) on every sealed record and parent linkage (`AT-61`, `AT-66`).

### 8.2 Request Snapshotting, Internal Metadata Request Contract (`R10-C2`) & Strengthened `AbortSignal` (`R10-C3`)

- **Closed own-data extraction:** Reject non-plain prototypes, arrays, primitives, `null`, symbol keys, accessors/getters (without invocation), non-enumerable keys, forbidden keys (`__proto__`, `constructor`, `prototype`), and extra keys. Copy primitive values into a new frozen null-prototype snapshot; original request is never passed to adapters.
- **Distinct internal metadata-fetch request contract (`R10-C2`, P3-2):**
  ```ts
  // Public caller request (src/providers/contracts.ts) — cacheBypass FORBIDDEN:
  export interface SeriesSubjectRequest {
    readonly providerCode: string;
    readonly nativeKey: string;
  }

  // Distinct adapter-facing internal request (src/providers/contracts.ts + src/providers/index.ts):
  export interface InternalMetadataFetchRequest extends SeriesSubjectRequest {
    readonly cacheBypass?: true; // gateway-internal hint ONLY; adapters may honor to bypass local caches
  }
  ```
  - `MetadataProvider.fetchMetadata(request: InternalMetadataFetchRequest, signal: AbortSignal)` accepts the distinct internal type so adapters can type-safely honor `cacheBypass: true` when present.
  - Public `getMetadata(request: SeriesSubjectRequest, signal)` and all other public request validators (`CatalogRequest`, `SearchRequest`, `SeriesSubjectRequest`, `StreamsSubjectRequest`) **reject** any caller-supplied `cacheBypass` with `denied: invalid_request`. DTO envelope validation rejects adapter-returned `cacheBypass` with `denied: invalid_response`.
  - **Only** the gateway constructs `InternalMetadataFetchRequest`: preflight calls omit `cacheBypass` completely; postflight calls inject `cacheBypass: true`. Adapters cannot select preflight vs. postflight. `cacheBypass` is strictly a cache hint, never authorization; postflight evidence is independently re-evaluated.
- **Proxy traps during validation:** Every `Reflect.ownKeys`, `getOwnPropertyDescriptor`, `getPrototypeOf` call executes inside `executeOperation()`'s outer `try/catch`; throwing Proxy traps fail closed (`denied: invalid_request` for requests; `denied: invalid_response` for DTOs) with zero raw exception escape.
- **Native `AbortSignal` brand check & captured listener methods (`R10-C3`, P3-3):**
  ```ts
  const nativeReflectApply = Reflect.apply;
  const nativeAbortedGetter = Object.getOwnPropertyDescriptor(
    AbortSignal.prototype,
    "aborted",
  )?.get;
  const nativeAddEventListener = EventTarget.prototype.addEventListener;
  const nativeRemoveEventListener = EventTarget.prototype.removeEventListener;

  function readGenuineAborted(signal: unknown): boolean | null {
    if (nativeAbortedGetter === undefined || signal === null || typeof signal !== "object") {
      return null;
    }
    try {
      const value: unknown = nativeReflectApply(nativeAbortedGetter, signal, []);
      return typeof value === "boolean" ? value : null;
    } catch {
      // Throws TypeError on Object.create(AbortSignal.prototype), plain objects, Proxies without internal slot.
      return null;
    }
  }
  ```
  - `readGenuineAborted(signal) === null` → `denied: invalid_request`.
  - `true` → `failed: cancellation` (short-circuit before adapter call).
  - `invokeWithAbortRace()` attaches and detaches the `{ once: true }` `"abort"` listener using **only** `nativeReflectApply(nativeAddEventListener, ...)` and `nativeReflectApply(nativeRemoveEventListener, ...)` — never overridable instance `signal.addEventListener` / `signal.removeEventListener` methods. Listener cleanup executes on fulfillment, rejection, genuine abort, and synchronous adapter throw.

---

## 9. Canonicalization & Fingerprint Specification (P1-2, Availability Cliff Removed)

Implemented in Layer 0 leaf `src/utils/canonical-json.ts` (`IMPLEMENTED`).

### 9.1 RFC 8785 / JCS-Subset Rules

- **Accepted types:** Plain objects (`Object.prototype` or `null`), plain arrays (`Array.prototype`), strings, finite numbers, booleans, `null`. Reject functions, `bigint`, `symbol`, `undefined` values, `Date`, `Map`, `Set`, `RegExp`, boxed primitives.
- **Property descriptors:** Own, enumerable data properties only (`Object.hasOwn(desc, "value") && desc.enumerable === true`). Accessors/getters rejected without invocation; non-enumerables & symbols rejected.
- **Sparse arrays:** Every index `0..length-1` must be an own enumerable data property; no holes or extra properties.
- **Missing vs. `null`:** Absent optional key omitted; `null` serialized as `null`; explicit `{ k: undefined }` rejected.
- **Strings & Unicode:** Exact UTF-16 code units escaped per RFC 8785 §3.2.2.2; **no** implicit NFC/NFKC/NFKD normalization during canonicalization (`text-normalizer.ts` handles folding separately for safety scanning). **Lone surrogates rejected.**
- **Object-key order:** UTF-16 code-unit lexicographic (`a < b ? -1 : a > b ? 1 : 0`), exact RFC 8785 §3.2.3.
- **Numbers:** Finite IEEE-754 via RFC 8785 §3.2.2.3; `NaN`, `Infinity`, `-Infinity` rejected; `-0` serialized as `"0"`.
- **Array order:** Preserved strictly.
- **Domain-separated SHA-256:** `sha256(domainTag + "\0" + canonicalUtf8Bytes)` with distinct tags: `lw:canon:v1:catalog_item`, `lw:canon:v1:search_item`, `lw:canon:v1:metadata`, `lw:canon:v1:episode_item`, `lw:canon:v1:stream_raw_env`, `lw:canon:v1:stream_raw_item`, `lw:canon:v1:stream_raw_batch`, `lw:canon:v1:stream_final_item`.
- **Stream URLs (`A2`):** Kept strictly opaque, unparsed, bounded (`1..2_048` chars), and unlogged during raw DTO validation, `stream_raw_item` canonicalization, and preflight/postflight safety evaluation. **Only after final postflight `ALLOW`** (prior to sealing/release), `validateFinalStreamUrl(rawUrl, urlPolicy)` parses with module-load-captured native `URL` and enforces:
  - **Supported schemes (aligned with `docs/ARCHITECTURE.md:212` HTTPS-only policy):** `https:` permitted by default; `http:` permitted **only** when hostname matches an explicit host-configured `allowedHttpHosts` entry (never implicit). All other schemes (`javascript:`, `data:`, `file:`, `ftp:`, `rtmp:`, `blob:`, `about:`, etc.) rejected.
  - **Mandatory rejections:** empty/whitespace-only or `> MAX_RAW_URL_LENGTH (2_048)` strings, literal ASCII control characters `[\x00-\x1f\x7f]`, unparseable strings, missing/empty hostname, and disallowed userinfo authority components (`username` or `password`). Invalid stream URLs are dropped/rejected without logging or exposing the raw URL string.
- **Failure behavior:** Throws internal `CanonicalizationError` → fail closed (`denied: invalid_response` or `failed: internal_error`); **never truncates**.

### 9.2 DTO-Derived Worst-Case Bounds & Overflow-Safe Arithmetic (Option B Justification)

Why Revision 5 failed: sealing 256 streams as one array hits `256 × 82 = ~21,008` items and `~55–103 MiB` worst-case bytes — far over `2,000` items / `1 MiB`.

**Option B (per-stream sealing + streaming `rawBatchDigest`, retained across Revisions 6–9):**

| DTO (single sealed unit) | Max Keys/Items (worst case) | Max Serialized UTF-8 Bytes (ultra-conservative 6 B/char escaping) |
| :--- | ---: | :--- |
| Single `RawStreamItem` / `NormalizedStream` (9 fields + `behaviorHints` + 32 req + 32 res headers, `name` 512, `url` 2,048, `nativeKey` 512, header name 128 ASCII, header val 1,024) | `10 + 3 + 3 + 33 + 33 = 82` | `64×(132+6,148) + 12,304 + 3,088 + 3,092 + 600 ≈ 421,260 B` (~411 KiB) |
| Single `RawCatalogItem` / `RawMetadata` (all fields incl. 3×256 tags/genres/categories @ 160, 64 altTitles @ 512, desc+synopsis @ 8,000, poster @ 2,048) | `3×256 + 64 + 20 = 852` | `3×256×963 + 64×3,075 + 2×48,000 + 12,288 + 6,144 + 1,000 ≈ 1,051,816 B` (~1.00 MiB) |
| Single `NormalizedEpisode` (`title` 512, `name` 512, `overview` 8,000, `thumbnail` 2,048) | `≤ 16` | `≈ 72,000 B` (~70 KiB) |
| Streaming `rawBatchDigest` (chaining envelope + count + `256 × 64`-hex digests) | `O(1)` per chunk | `≈ 20 KiB` total in-flight hash state (zero 108 MiB allocation!) |

**Unified single-item hard bounds (every valid DTO fits; zero availability cliff):**
- `MAX_CANON_DEPTH = 16`
- `MAX_CANON_ITEMS = 1_024` (headroom over `852` max)
- `MAX_CANON_STRING_CHARS = 8_000` (exact match to `MAX_TEXT_FIELD_LENGTH`)
- `MAX_CANON_TOTAL_BYTES = 1_572_864` (1.5 MiB; headroom over `1,051,816 B` worst-case single item)

**Overflow-safe accumulation:** Before every increment, check `if (delta > max - current) throw new CanonicalizationError("limit_exceeded"); current += delta;` (with `Number.isSafeInteger` guards on lengths/counts).

---

## 10. Complete Operation-Level Flows (All Five Operations)

### 10.1 Second Metadata Fetch Threat Model & Cache Bypass (P2-7)

For `episodes` and `streams`, the gateway constructs a distinct `InternalMetadataFetchRequest` (`{ providerCode, nativeKey, cacheBypass: true }`, `R10-C2`) after the target adapter settles (preflight omits `cacheBypass`):
- **Threat addressed:** Detects mid-call upstream metadata changes (rating flips, `isAdult: false`, prohibited edits, removed titles) and mid-call DB mapping / denylist mutations.
- **Cost:** **2× metadata calls** per `episodes`/`streams` operation (preflight + postflight).
- **Cache-bypass caveat (`ACCEPTED LIMITATION`, P3-2, `R10-C2`):** `cacheBypass: true` is a **gateway-internal hint** on `InternalMetadataFetchRequest` injected exclusively on the gateway's internal postflight fetch call (never accepted from caller requests or adapter-controlled inputs; unexpected caller-supplied `cacheBypass` fails closed as `denied: invalid_request`). If a provider adapter ignores it or sits behind an upstream CDN cache, the gateway cannot cryptographically prove upstream freshness; DB mapping/denylist checks always re-run live against SQLite during postflight evaluation, and immutable policy/scope/approval checks run against the current active runtime instance (`R10-C4`). Postflight metadata evidence is always independently re-evaluated. Real cache-bypass behavior is audited per provider during M5/M6.
- **No extra metadata-endpoint `ALLOW` requirement (P1-N1) & `moreRestrictiveTrust` (`A1`):** The preflight and postflight metadata fetches supply **evidence** (including positive adult evidence and negative/conflict/prohibited evidence) for evaluation **under the target operation's own host context** (`episodes` or `streams`). Metadata-endpoint `ALLOW` is **not** an additional mandatory condition. However, matching verified `src/safety/classifier.ts:63–68, 99–104, 2001–2013` (`TRUST_RANK`: `untrusted: 0 < unknown: 1 < standard: 2 < verified_adult: 3`), effective evaluation trust MUST be **`moreRestrictiveTrust(metadataTrust, targetTrust)`** — where `metadataTrust` comes from the `metadata` endpoint's policy entry (fallback `trustPolicy.defaultTrustLevel()`) and `targetTrust` comes from the target operation's policy entry (fallback `trustPolicy.defaultTrustLevel()`). Effective trust is never more permissive than either posture; `"unknown"` or `"untrusted"` on either side caps evaluation at `UNKNOWN` (`untrusted_source_posture`).

### 10.2 Catalog (`getCatalog(request, signal)`)
1. **Preflight:** Validate `signal` via `readGenuineAborted()`. Snapshot closed `CatalogRequest`. Resolve unified binding `(type, catalogId) → { providerCode, endpointId, categoryId, adapter, boundary: "catalog" }`. Check enabled `"catalog"` policy.
2. **Adapter call:** `invokeWithAbortRace(signal, () => adapter.catalogProvider.listCatalog(frozenSnapshot, signal))`.
3. **Response validation:** Closed `RawCatalogResult` (≤100 items, no forbidden fields, valid `nativeKey`, all evidence preserved). Derive `canonicalId`; reject entire batch (`invalid_response`) on duplicate `canonicalId`.
4. **Postflight:** Confirm `!readGenuineAborted(signal)`; live denylist DB read + immutable active-runtime policy lookup (`R10-C4`).
5. **Proof minting:** Inline per-item evaluation with all evidence fields (`tags`, `categories`, `synopsis`, `alternateTitles`, `contentFlags`, etc.). Exclude non-`ALLOW` items. Deep-freeze, compute `lw:canon:v1:catalog_item` digest, seal unique `SealedPayloadHandle` with closed allowlist provenance (`evidenceOrigin: "host_audited_scope"` + `sourceScopeRef` / `approvalRef: null`, **or** `evidenceOrigin: "catalog_response"` + exact catalog `approvalRef` / `sourceScopeRef: null`). Persist `saveOrGetSeriesMapping(..., safetyStatus: "UNKNOWN")` **only** for accepted items.
6. **Proof verification:** `releaseAuthorizedPayload(handle)` (Phase A + trap-free Phase B). `BatchSummaryProvenance` rejected.
7. **Payload release:** Exact deep-frozen `NormalizedCatalogItem` per consumed handle. (0 accepted = valid `completed` with `items: []`.)

### 10.3 Search (`getSearch(request, signal)`)
1. **Preflight:** Validate `signal` & snapshot closed `SearchRequest` (`validateSearchQuery`). Resolve unified binding `(type, catalogId)`. Check enabled `"search"` policy. Run `checkSearchPreflight(query)` — non-`ALLOW` → `denied: m3_rejected` (adapter never called; preflight never authorizes items).
2. **Adapter call:** `invokeWithAbortRace(signal, () => adapter.searchProvider.search(frozenSnapshot, signal))`.
3. **Response validation:** Closed `RawSearchResult` (≤100), full evidence preserved, duplicate `canonicalId` rejects entire batch.
4. **Postflight:** Confirm `!readGenuineAborted(signal)`; live denylist DB read + immutable active-runtime policy lookup (`R10-C4`).
5. **Proof minting:** Inline per-item eval (`lw:canon:v1:search_item`) with closed allowlist provenance (`evidenceOrigin: "host_audited_scope"` + `sourceScopeRef` / `approvalRef: null`, **or** `evidenceOrigin: "search_response"` + exact search `approvalRef` / `sourceScopeRef: null`). Persist `UNKNOWN` mappings only for accepted items.
6. **Proof verification & 7. Payload release:** Independent 9/10-step verify-then-consume per handle.

### 10.4 Metadata (`getMetadata(request, signal)`)
1. **Preflight:** Validate `signal` & snapshot closed `SeriesSubjectRequest`. Resolve unified binding `("metadata", providerKey)` & enabled `"metadata"` policy. Verify existing series mapping (`getByProviderAndNativeKey` + `buildSeriesId` match); missing → `identity_unmapped`, mismatch → `identity_violation`.
2. **Adapter call:** `invokeWithAbortRace(signal, () => adapter.metadataProvider.fetchMetadata(frozenSnapshot, signal))`.
3. **Response validation:** Mandatory `envelope.providerCode` & `envelope.nativeSeriesKey` verified; closed `RawMetadata` with all evidence preserved.
4. **Postflight:** Confirm `!readGenuineAborted(signal)`; fresh DB re-read (`getByProviderAndNativeKey`).
5. **Proof minting:** Inline eval under `("metadata", metaEndpointId, metaCategoryId, "metadata")`. Direct flags authorize here only with metadata's own `directEvidenceApproval`. Deep-freeze, compute `lw:canon:v1:metadata`, seal handle (`evidenceOrigin: "metadata_response"` or `"host_audited_scope"`).
6. **Proof verification & 7. Payload release:** Exact deep-frozen `NormalizedMetadata` after verify-then-consume.

### 10.5 Episodes (`getEpisodes(request, signal)`)
1. **Preflight (Series-level under target context — P1-N1 & P2-9 fixes):** Validate `signal` & snapshot closed `SeriesSubjectRequest` (rejecting any caller-supplied `cacheBypass`). Resolve unified binding `("episodes", providerKey)` (requires enabled `metadata` + `episodes` capabilities/policies & `metadataBinding`). Verify existing series mapping. Abort-raced preflight `fetchMetadata`. Run **target series-level preflight evaluator** (`boundary: "metadata"` series check evaluated **under the target `"episodes"` host context** — **NOT** calling the public `boundary: "episodes"` evaluator with a series ID, and **NOT** requiring a separate metadata-endpoint `ALLOW`!):
   - Parent-series positive adult evidence remains available as *evidence* to the target `"episodes"` evaluation.
   - Target `"episodes"` operation must independently hold its own exact host authority: exact audited `adult_only` source scope **or** its own `directEvidenceApproval` for `(providerCode, "episodes", targetEndpointId, "episodes")`.
   - Metadata-endpoint authority never transfers to `"episodes"`.
   - All prohibited/minor/conflict scans, `moreRestrictiveTrust(metadataTrust, targetTrust)` (`A1`), missing-positive → `UNKNOWN`, and manual denylist checks are preserved.
   - Non-`ALLOW` → `denied: m3_rejected` (**episodes adapter never called**).
2. **Adapter call:** `invokeWithAbortRace(signal, () => binding.adapter.fetchEpisodes(frozenSnapshot, signal))`.
3. **Response validation (`R10-C1`):** Mandatory `envelope.providerCode` & `envelope.nativeSeriesKey` matched. **`RawEpisodeItem.season` and `.episode` are mandatory own enumerable data properties** (bounded safe integers `[0, MAX_SEASON_NUMBER]` / `[0, MAX_EPISODE_NUMBER]`; reject missing, `undefined`, `null`, fractional, unsafe, negative, non-number, and out-of-range values as `denied: invalid_response`; zero fallback coordinates) — validated **before** calling `buildEpisodeId(...)`. **Reject entire batch (`invalid_response`) on duplicate `(season, episode)` / `episodeId`.**
4. **Postflight:** Abort-raced **second** `fetchMetadata` (distinct `InternalMetadataFetchRequest` with `cacheBypass: true` hint, `R10-C2`) + mandatory envelope + fresh DB re-read. Re-run **target series-level evaluation** on the fresh parent metadata **under the target `"episodes"` host context** (`moreRestrictiveTrust(metadataTrust, targetTrust)`, own exact scope or own direct approval; all negative/conflict/prohibited evidence forwarded; live parent denylist DB check; immutable active-runtime policy lookup; **no** separate mandatory metadata-endpoint `ALLOW`). Non-`ALLOW` → discard target response (`denied: m3_rejected`).
5. **Proof minting:**
   - Seal **non-consumable** `ParentLinkageHandle` (`consumable: false`, `freshPostflight: true`, `metadataDigest`), binding all 4 instance IDs, `policyVersion`, `blocklistVersion`, `providerCode`, `operation: "episodes"`, `endpointId`, `categoryId`, parent `subjectCanonicalId`, `nativeKey`, `eligibilityBasis`, `evidenceOrigin` (`"host_audited_scope"` or `"parent_series_evidence"`), and the exact mutually exclusive target reference (`sourceScopeRef` or target-context `approvalRef`, never metadata-context and never replaced by a child record).
   - Now evaluate **each** episode independently with exact `episodeId`, `parentSeriesId`, `(season, episode)`, episode text, fresh parent evidence, target host context, and **exact episode + parent denylist** checks.
   - Zero safe episodes → `denied: m3_rejected`.
   - Deep-freeze each `ALLOW` episode, compute `lw:canon:v1:episode_item`, link `parentLinkageHandle`, seal unique `SealedPayloadHandle` carrying **identical** host-binding fields, `eligibilityBasis`, `evidenceOrigin` (`"host_audited_scope"` or `"parent_series_evidence"`), and mutually exclusive target reference (`sourceScopeRef` / `approvalRef`) matching the parent linkage, plus exact `episodeId`, `parentSeriesId`, `season`, and `episode`.
6. **Proof verification:** Verify each episode handle via Phase A + trap-free Phase B (checking live non-consumable `ParentLinkageHandle`, closed origin allowlist, full parent/child host-binding equality, and exact episode coordinates per §6.3).
7. **Payload release:** Exact deep-frozen `NormalizedEpisode` per consumed episode handle.

### 10.6 Streams (`getStreams(request, signal)`)
1. **Preflight (under target context — P1-N1 fix):** Validate `signal` & snapshot closed `StreamsSubjectRequest` (mandatory bounded `season` AND `episode`; rejecting any caller-supplied `cacheBypass`). Resolve unified binding `("streams", providerKey)` (requires enabled `metadata` + `streams` capabilities/policies & `metadataBinding`). Verify existing series mapping & derive exact `episodeId = buildEpisodeId(...)`. Abort-raced preflight `fetchMetadata`. Run **target stream preflight** via `evaluateStreamAccess()` **under the target `"streams"` host context** (with **`episodeId`** — never `record.id`! — exact `(season, episode)`, parent + exact episode denylist, parent positive adult evidence preserved as *evidence*, requiring target's **own** exact `audited_source_scope` **or** target's **own** `directEvidenceApproval`, metadata authority never transferred, and **no** extra mandatory metadata-endpoint `ALLOW`!). Non-`ALLOW` → `denied: m3_rejected` (**streams adapter never called**).
2. **Adapter call:** `invokeWithAbortRace(signal, () => binding.adapter.fetchStreams(frozenSnapshot, signal))`.
3. **Response validation (URL-opaque):** Mandatory `envelope.providerCode`, `nativeSeriesKey`, `season`, `episode` matched. Closed `RawStreamItem[]` bounds + RFC 9110 header syntax (zero `new URL()`, normalization, logging, or exposure). Compute streaming `rawItemDigest` per item (`lw:canon:v1:stream_raw_item`) and streaming `rawBatchDigest` (`lw:canon:v1:stream_raw_batch`).
4. **Postflight:** Abort-raced **second** `fetchMetadata` (with gateway-internal `cacheBypass: true` hint) + mandatory envelope + fresh DB re-read. Re-run target `evaluateStreamAccess()` on fresh parent metadata **under the target `"streams"` host context** (`episodeId`, exact coords, fresh parent evidence, target's own authorization, live parent + exact episode denylist; **no** extra mandatory metadata-endpoint `ALLOW`). Failure → drop raw response immediately (`denied: m3_rejected`, zero URLs exposed/logged).
5. **Proof minting (Option B — per-stream sealing + post-ALLOW URL validation `A2`):** After final postflight `ALLOW`, validate each stream URL via `validateFinalStreamUrl(stream.url, hostUrlPolicy)` (§9.1; `https:` default, explicit `allowedHttpHosts` for `http:`, reject unsupported schemes, literal control chars, empty/oversized URLs, and userinfo authority components — dropping/rejecting invalid URLs without logging or exposing raw URLs). Seal non-consumable `ParentLinkageHandle` (`consumable: false`, `freshPostflight: true`, `metadataDigest`), binding all 4 instance IDs, `policyVersion`, `blocklistVersion`, `providerCode`, `operation: "streams"`, `endpointId`, `categoryId`, parent `subjectCanonicalId`, `nativeKey`, `eligibilityBasis`, `evidenceOrigin` (`"host_audited_scope"` or `"parent_series_evidence"`), and the exact mutually exclusive target reference (`sourceScopeRef` or target-context `approvalRef`, never metadata-context and never replaced by a child record). For each valid stream item `i`, construct & deep-freeze `NormalizedStream` (`canonicalId: episodeId`, `parentSeriesId`, `season`, `episode`, normalized `url`, `behaviorHints`), compute `finalNormalizedDigest` (`lw:canon:v1:stream_final_item`), store mint-time `rawItemDigest`, `rawBatchDigest`, `streamIndex: i`, `rawStreamCount`, and seal unique `SealedPayloadHandle` carrying **identical** host-binding fields, `eligibilityBasis`, `evidenceOrigin`, and mutually exclusive target reference matching the parent linkage, plus exact `episodeId`, `parentSeriesId`, `season`, and `episode`.
6. **Proof verification:** Phase A + trap-free Phase B verifies handle, active runtime generation (`R10-C4`), instance, expiry/clock-skew, exact `phase → operation → boundary` mapping (`A5`), non-consumable parent linkage, closed origin allowlist, full parent/child host-binding equality, exact episode coordinates (§6.3), `finalNormalizedDigest`, and mint-time raw binding metadata via `validateRawStreamBindingMetadata()`.
7. **Payload release:** Only after step 6 consumes the handle is that exact deep-frozen `NormalizedStream` released.

---

## 11. Error, Cancellation & Containment Contract

- **Closed `GatewayDenialReason`:** `invalid_request`, `missing_endpoint_binding`, `unknown_provider`, `unsupported_capability`, `capability_disabled`, `missing_trust_policy`, `identity_unmapped`, `identity_violation`, `invalid_response`, `m3_rejected`.
- **Closed `GatewayFailureReason`:** `operation_error`, `cancellation`, `repository_error`, `clock_error`, `internal_error`.
- **Single outer boundary (`executeOperation`):** Traps all throws including Proxy traps during DTO/request validation, `buildSeriesId`, repo errors, clock errors, and unexpected exceptions. Zero raw exception escape; zero operational failures disguised as empty `completed`.
- **Genuine cancellation race (`invokeWithAbortRace`, `R10-C3`):** Races preflight metadata, target adapter, and postflight metadata against `{ once: true }` `"abort"` listener attached/detached via module-load-captured `EventTarget.prototype.addEventListener` / `removeEventListener` (never overridable instance methods). Losing rejections receive `.catch(() => {})`; listener detached in `finally` on fulfillment, rejection, abort, and synchronous throw. Returns `"cancellation"` **iff `readGenuineAborted(signal) === true`**. Spoofed `{ name: "AbortError" }` with `aborted === false` → `failed: operation_error`. DTO fields never spoof cancellation.
- **Zero secret/URL logging:** No stream URLs, poster/thumbnail URLs, `proxyHeaders`, raw text, queries, notes, or native keys logged.
- **Release-time denylist TTL window (P3-7):** Because Phase B performs no database read, manual denylist mutations between proof minting (postflight) and `releaseAuthorizedPayload(handle)` may not be detected during that release. This residual window is bounded by `DEFAULT_PROOF_TTL_MS` (`30_000 ms`); proofs do **not** provide instantaneous revocation.

---

## 12. Option 1 Migration Inventory & Complete Test Migration Matrix (P2-10, P3-6, S-1–S-9, T-1–T-7)

**Decision: Option 1 (RECOMMENDED).** Relocate/reshape the host-context evaluator factory inside `src/safety/classifier.ts` (or an equivalent lower-level Layer 1 production module) so **`src/providers/authority-runtime.ts` (Layer 4) can still construct its private evaluator directly** — it is **not** deleted, and `authority-runtime.ts` **must NOT import** the test-only module. Expose `src/safety/classifier-test-authority.ts` strictly as a **test-only** entry point for the 6 test files below. Production barrels (`src/safety/index.ts`, `src/providers/index.ts`, `src/index.ts`) and the application runtime must **not** re-export or expose `classifier-test-authority.ts` (verified by **AT-47**). Zero M3 regression coverage is removed.

**Return-type & assertion compatibility decisions (resolving DeepSeek §5 item 1):**
- **`filterSafeEpisodes` / `filterStreams` (`src/safety/enforcers.ts`):** Retained **unchanged** returning raw `SafeEpisodesResult` / `readonly StreamItem[]` for M1–M3 route compatibility (Layer 2 route handlers are untouched in Phase 5). Phase 5 sealed handles (`SealedPayloadHandle<T>`) are minted strictly inside `src/providers/authority-runtime.ts`. Therefore existing `filterSafeEpisodes` / `filterStreams` assertions in `tests/safety-gate.test.mjs` and `tests/safety-policy-v1-1.test.mjs` **do NOT break**.
- **`SafetyEvaluationResult` (`src/utils/safety-boundary.ts`):** Retained **unchanged**; provenance assertions (`eligibilityBasis`, `evidenceOrigin`, `sourceScopeRef`, `approvalRef`, `trustLevelSnapshot`) run against `HostBoundEvaluationOutcome` (internal L1 host-context evaluator / `classifier-test-authority.ts`) and `AuthorizedItemProvenance` (Phase 5 gateway responses). Existing M3 `assert.deepEqual` and `reasonCodes` assertions **do NOT break**.

**Verified complete migration table — all 6 affected test files (`EXISTING`):**

| Test File | Existing Authority / Resolver / Helper Usage (Verified Lines) | Breaking Changes on Phase 5 Impl | Required Migration Action | Existing `filterSafeEpisodes` / `filterStreams` / `SafetyEvaluationResult` Assertions |
| :--- | :--- | :--- | :--- | :--- |
| `tests/providers.test.mjs` (59 tests) | `createSafetyGateWithHostAuthority` import (`:39`), 1 direct call (`:724`); `policy.resolveAuditedSourceScope(prov, ep, cat)` (`:508, :562–575, :699–700, :709`); `policy.resolveDirectEvidenceApproval(prov, ep)` (`:509, :577–585, :701, :713`); `P4_SCOPE` / `P4_APPROVAL` fixtures (`:418, :425`); **`DEFAULT_PROVIDER_TRUST_POLICY` tests (`:192` `trust-policy: DEFAULT_PROVIDER_TRUST_POLICY lookup`, `:306` `gateway: unknown provider → denied unknown_provider`, `:705` `phase4 trust-policy: empty DEFAULT_PROVIDER_TRUST_POLICY remains fail-closed`)**; **ALL `createTrustedProviderRegistry` / `registerTrustedProvider` / `createEmptyProviderRegistry` tests (`A4`):** `:246` `"trusted-registry: createTrustedProviderRegistry registers and resolves"`, `:256` `"trusted-registry: register duplicate throws"`, `:263` `"trusted-registry: invalid trustedCode throws"`, `:269` `"trusted-registry: adapter code mismatch throws"`, `:275` `"trusted-registry: registry entry immutability"`, `:285` `"index: createEmptyProviderRegistry returns frozen registry"` *(preserve untouched M1 stub)*, `:306` `"gateway: unknown provider → denied unknown_provider"` (`:310`), `:777` `"phase4 trusted-registry: removes policyEntries, validates descriptors safely, and preserves snapshots"`, `:1342` `"phase4 remediation P2-2: enforces strict plain-object capability snapshots and isolates post-registration mutation"` (`:1343–1600`), `:1627` `"phase4 remediation P3-1: rejects whitespace-padded provider codes while preserving canonical normalization"` (`:1628–1652`); `ProvenanceRecord` checks (`:300–301, :1185–1186, :1201–1202`); `validateRaw*Result` optional envelopes/coords (`:105, :114, :120, :139, :1100`) | **S-1**, **S-2**, **S-3**, **S-4**, **S-6**, **S-8**/**A4** (construction-time registry), **R10-C1** (mandatory `RawEpisodeItem.season`/`.episode`), **R10-C2** (`InternalMetadataFetchRequest`), **P2-A**/**A3** (`policyVersion` + `DEFAULT_POLICY_VERSION`), **P2-F** (`approvalRef: null` on `ProvenanceRecord`), **A2** (final stream URL validation) | Switch authority import to `classifier-test-authority.ts`; add `operation` to `P4_SCOPE`/`P4_APPROVAL`, `forOperation`, and all resolver calls; pass `policyVersion` to `createProviderTrustPolicy` & assert `DEFAULT_POLICY_VERSION` on `DEFAULT_PROVIDER_TRUST_POLICY`; migrate all 9 `createTrustedProviderRegistry` tests above to construction-time `createTrustedProviderRegistry(regs)` (keep `:285` M1 `createEmptyProviderRegistry` untouched; preserve empty `[]`, duplicate, and malformed rejection behavior); assert `approvalRef: null` on public `ProvenanceRecord`; populate mandatory envelope fields & mandatory episode `season`/`episode` in DTO tests | No `filterSafeEpisodes`/`filterStreams` calls; `noEvidence.decision === "UNKNOWN"` (`:738`) preserved + extend with `missing_adult_signal` & target-op `AT-42c` |
| `tests/safety-classifier-remediation.test.mjs` (4 tests) | `createSafetyGateWithHostAuthority` import (`:14`); helper `createApprovedGate()` (`:30`) with operation-less `resolveDirectEvidenceApproval(providerCode, endpointId)`; 2 calling tests (`:69`, `:176`); fixture `AUDIT-TEST-DIRECT-1` (`:21`, valid auditRef) | **S-2** (`operation` field on fixture + resolver param + `forOperation`) | Switch import to `classifier-test-authority.ts`; add `operation` to fixture, `resolveDirectEvidenceApproval(providerCode, operation, endpointId)`, and `forOperation(...)`; preserve all 4 tests and M3 assertions | No `filterSafeEpisodes`/`filterStreams`; `SafetyEvaluationResult` unchanged |
| `tests/safety-gate.test.mjs` (12 tests) | `createSafetyGateWithHostAuthority` import (`:11`); helper `createApprovedTestGate(options)` (`:46`) with operation-less `resolveDirectEvidenceApproval`; **8 calling test blocks** (`:101, :124, :327, :373, :555, :786, :921, :1426`); fixture `AUDIT-TEST-DIRECT-1` (`:37`, valid auditRef) | **S-2** (`operation` field on fixture + resolver param + `forOperation`) | Switch import to `classifier-test-authority.ts`; add `operation` to fixture, resolver, and `forOperation(...)`; preserve all 12 tests | `filterSafeEpisodes` (`:439, :444, :449, :601, :757, :1335`) & `filterStreams` (`:458, :466, :471, :476, :484`) **unchanged** (enforcers stay raw); `SafetyEvaluationResult` unchanged |
| `tests/safety-identity-trust.test.mjs` (8 tests) | `createSafetyGateWithHostAuthority` import (`:14`); helper `createApprovedGate(options)` (`:30`) with operation-less `resolveDirectEvidenceApproval`; 2 calling tests (`M2-P2.6` at `:118`, `M2-P2.7` at `:130`); fixture `AUDIT-TEST-DIRECT-1` (`:21`, valid auditRef) | **S-2** (`operation` field on fixture + resolver param + `forOperation`) | Switch import to `classifier-test-authority.ts`; add `operation` to fixture, resolver, and `forOperation(...)`; preserve all 8 tests (incl. `M2-P2.7` parent-evidence regression) | No `filterSafeEpisodes`/`filterStreams`; `SafetyEvaluationResult` unchanged |
| `tests/safety-policy-v1-1.test.mjs` (5 tests) | `createSafetyGateWithHostAuthority` import (`:16`); helper `createPolicyAuthority(options)` (`:41`) with operation-less `resolveAuditedSourceScope` (`:45`) & `resolveDirectEvidenceApproval` (`:56`); 1 throwing-resolver call (`:324`); fixtures `AUDIT-SCOPE-001` (`:30`), `AUDIT-DIRECT-001` (`:37`, valid auditRefs); **5 test blocks** (`:79, :121, :201, :349, :471`) | **S-2** (`operation` field + resolver params + `forOperation`), **S-3** (omitted `categoryId` test at `:260–272` must distinguish `categoryId: null` audited scope vs. no matching scope!) | Switch import to `classifier-test-authority.ts`; add `operation` to fixtures, resolvers, and `forOperation(...)`; update `:260–272` to keep non-matching-category failure AND add explicit `categoryId: null` scope test; add `AT-42b` (metadata-authority non-transfer) and `HostBoundEvaluationOutcome` provenance assertions | `filterSafeEpisodes` (`:499, :510`) & `filterStreams` (`:520`) **unchanged** (enforcers stay raw); `SafetyEvaluationResult` unchanged |
| `tests/safety-route.test.mjs` (6 tests) | `createSafetyGateWithHostAuthority` import (`:17`); helper `createApprovedGate()` (`:38`) with operation-less `resolveDirectEvidenceApproval`; 4 calling tests (`:130, :151, :188, :272`); fixture `AUDIT-TEST-DIRECT-1` (`:29`, valid auditRef) | **S-2** (`operation` field + resolver param + `forOperation`) | Switch import to `classifier-test-authority.ts`; add `operation` to fixture, resolver, and `forOperation(...)`; preserve all 6 route tests | Calls route handlers directly (not `filterSafeEpisodes`/`filterStreams`); `SafetyEvaluationResult` unchanged |

**New Phase 5 test files (implemented and executed under final audit):**
- `tests/phase5-authority-runtime.test.mjs` — sealed-proof lifecycle, non-consumable parent linkage, trap-free Phase B, runtime replacement/invalidation (`R10-C4`), native `AbortSignal` listener capture (`R10-C3`), pure stateless helpers (`validateRawStreamBindingMetadata`, `validateParentChildLinkage`, `isAllowedEvidenceOriginTuple`, `isAllowedPhaseOperationBoundary`, `validateFinalStreamUrl`), and static isolation checks (`AT-18`–`AT-28`, `AT-39`, `AT-40`, `AT-43`–`AT-45`, `AT-47`, `AT-51`–`AT-67`).
- `tests/phase5-canonical-json.test.mjs` — RFC 8785 subset canonicalization & overflow-safe DTO bounds (`AT-34`).

*(Option 2 fallback — keeping `createSafetyGateWithHostAuthority()` exported from `classifier.ts` while banned from `authority-runtime.ts` and `src/safety/index.ts` — is NOT recommended and remains only a last-resort compatibility fallback.)*

---

## 13. Complete Acceptance-Test Matrix (implemented and executed under final audit)

> **Test-type legend:** **`[gateway integration]`** = end-to-end runtime/gateway flow; **`[adapter contract]`** = DTO/request/envelope contract validation; **`[pure helper]`** = stateless validator unit test (zero production `WeakMap` mutation hook); **`[classifier/policy unit]`** = L1 safety/trust-policy unit test; **`[static check]`** = AST/grep import check. *(Source-inspection-only behaviors are never claimed as runtime test coverage.)*

| Test ID | Test Type | Target Test File & Concrete Test Name | Scenario | Preconditions | Attack / Action | Expected Result | Adapter Allowed? | Payload Release? | Invariant |
| :--- | :---: | :--- | :--- | :--- | :--- | :--- | :---: | :---: | :--- |
| **AT-01** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-01: catalog audited-scope allows and releases frozen item` | Successful Catalog (Audited Scope) | Valid binding `(type, catalogId)`, explicit `trustTier: "standard"` or `"verified_adult"` (separate from adult eligibility evidence; default/unknown trust tier not treated as positive), exact audited scope, clean item | `getCatalog` → `releaseAuthorizedPayload(h)` | `completed`; `released` frozen item; `eligibilityBasis: "audited_source_scope"`, `evidenceOrigin: "host_audited_scope"`, `sourceScopeRef` = exact audited ref, `approvalRef: null` | Yes (1x) | Yes (1x) | Catalog audited-scope E2E |
| **AT-02** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-02: search audited-scope passes preflight and releases item` | Successful Search (Audited Scope) | Valid binding, explicit `trustTier: "standard"` or `"verified_adult"` (separate from adult eligibility evidence; default/unknown not treated as positive), clean query, exact audited scope, clean item | `getSearch` → release | `completed`; preflight + item pass; `eligibilityBasis: "audited_source_scope"`, `evidenceOrigin: "host_audited_scope"`, `sourceScopeRef` = exact audited ref, `approvalRef: null` | Yes (1x) | Yes (1x) | Search audited-scope E2E |
| **AT-03** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-03: metadata direct-evidence allows with metadata_response` | Successful Metadata (Direct Evidence) | Mapped series, explicit `trustTier: "standard"` or `"verified_adult"` (separate from adult eligibility evidence; default/unknown not treated as positive), metadata `directEvidenceApproval`, `isAdult: true` | `getMetadata` → release | `completed`; `eligibilityBasis: "direct_item"`, `evidenceOrigin: "metadata_response"`, `approvalRef` = exact metadata ref, `sourceScopeRef: null` | Yes (1x) | Yes (1x) | Metadata direct-evidence E2E |
| **AT-04** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-04: episodes audited-scope runs postflight and binds coords (incl. categoryId null)` | Successful Episodes (Audited Scope) | Mapped series, `metadata`+`episodes` enabled, explicit `trustTier: "standard"` or `"verified_adult"` on policy entries (separate from adult eligibility evidence; default/unknown not treated as positive), exact target scope (both non-null and `categoryId: null` sub-cases), clean pre/post meta | `getEpisodes` → release each ep | `completed`; fresh postflight; 1 handle/ep; `evidenceOrigin: "host_audited_scope"`, `sourceScopeRef` = target ref, `approvalRef: null`; full parent/child linkage + exact episode coords match | Pre, ep, post | Yes (1x/ep) | Episodes audited-scope E2E |
| **AT-05** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-05: streams audited-scope uses episodeId and per-stream handles (incl. categoryId null)` | Successful Streams (Audited Scope) | Mapped series, `s=1,e=1`, `metadata`+`streams` enabled, explicit `trustTier: "standard"` or `"verified_adult"` on policy entries (separate from adult eligibility evidence; default/unknown not treated as positive), exact target scope (both non-null and `categoryId: null` sub-cases), valid `https://` URL | `getStreams` → release each stream | `completed`; `canonicalId = episodeId`; `parentSeriesId = seriesId`; per-stream handles; `evidenceOrigin: "host_audited_scope"`, `sourceScopeRef` = target ref, `approvalRef: null`; full parent/child linkage + exact episode coords match | Pre, stream, post | Yes (1x/stream) | Streams audited-scope E2E |
| **AT-06** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-06: catalog forwards tags and rejects minor term inside adult_only scope` | Denied Catalog | Minor term in `tags` inside `adult_only` scope | `getCatalog` | `completed`, `items: []`; 0 mappings | Yes | No | Scope never overrides prohibited |
| **AT-07** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-07: search preflight blocks prohibited query before adapter call` | Denied Search | Prohibited query | `getSearch` | `denied: m3_rejected` | **No** | No | Preflight block |
| **AT-08** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-08: metadata without scope or approval denies m3_rejected` | Denied Metadata | No approval & no audited scope | `getMetadata` | `denied: m3_rejected` | Yes | No | Fail-closed |
| **AT-09** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-09: episodes denies when only metadata is approved` | Denied Episodes (no target auth) | Metadata approved; `episodes` has neither scope nor approval | `getEpisodes` | `denied: m3_rejected` | Pre-meta only | No | No metadata authority transfer |
| **AT-10** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-10: streams denies missing season or episode as invalid_request` | Denied Streams | Missing `season` or `episode` | `getStreams` | `denied: invalid_request` | **No** | No | Mandatory coords |
| **AT-11** | `adapter contract` | `tests/providers.test.mjs`: `phase5 AT-11: closed request validation rejects getters, symbols, extras, and fake AbortSignal` | Request Schema / Fake Signal | Getter, symbol, extra key, `Object.create(AbortSignal.prototype)` | Any op | `denied: invalid_request`; getter calls = 0 | **No** | No | Closed req + native signal check |
| **AT-12** | `adapter contract` | `tests/providers.test.mjs`: `phase5 AT-12: adapter receives isolated frozen request snapshot` | Request Snapshot Isolation | Caller mutates `request.extras` after call | Adapter inspects input | Frozen null-proto copy `!== original` | Yes | N/A | Snapshot isolation |
| **AT-13** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-13: request extras cannot substitute host endpoint binding` | Endpoint Substitution | `catalogId: "general"`, `extras.genre = "adult-cat"` | `getCatalog` / `getSearch` | `missing_endpoint_binding` / `m3_rejected` | **No** (unbound) | No | Host binding only |
| **AT-14** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-14: unknown catalog binding denies missing_endpoint_binding` | Unknown Catalog | Unregistered `(type, catalogId)` | `getCatalog` / `getSearch` | `denied: missing_endpoint_binding` | **No** | No | Fail-closed binding |
| **AT-15** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-15: runtime facade blocks collaborator mutation via assignment or Reflect.set` | Collaborator Mutation | `gw.safetyGate = fake`, `Reflect.set(gw, "now", fake)` | Mutate facade | Throws / zero effect | N/A | No | Closure/`#private` state |
| **AT-16** | `classifier/policy unit` | `tests/providers.test.mjs`: `phase5 AT-16: registry is construction-time only with zero mutation API` | Registry Late Registration (`A4`) | Mutate input array; check empty `[]`, duplicate, and malformed registrations; look for `register*` | Construct / inspect | Empty returns frozen resolver (`undefined`); dup/malformed throw `ValidationError`; zero mutation method | N/A | No | Immutable registry |
| **AT-17** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-17: facade and handles expose no collaborator or WeakMap references` | Reflection Reach | `Reflect.ownKeys` / descriptors on facade & handle | Inspect internals | Zero collaborator/WeakMap refs | N/A | No | Private authority |
| **AT-18** | `gateway integration` | `tests/phase5-authority-runtime.test.mjs`: `AT-18: forged ALLOW object rejected by releaseAuthorizedPayload` | Forged `ALLOW` Result | Pass `{ decision: "ALLOW" }` to release | Verify fake | `rejected: unknown_or_forged_handle` | N/A | No | Inline minting |
| **AT-19** | `gateway integration` | `tests/phase5-authority-runtime.test.mjs`: `AT-19: handle from alternate runtime instance rejected` | Alternate Runtime Proof | `evilRuntime` handle passed to `appHost.gateway` | Cross-runtime release | `rejected: unknown_or_forged_handle` | N/A | No | Per-instance isolation |
| **AT-20** | `gateway integration` | `tests/phase5-authority-runtime.test.mjs`: `AT-20: proof replay rejected with no eviction after 10k evaluations` | Proof Replay (No Eviction) | Release `h1`, run 10,000 evals, replay `h1` & release/replay `h2` | Second release | `already_consumed` | N/A | 1st only | Per-proof WeakMap flag |
| **AT-21** | `gateway integration` | `tests/phase5-authority-runtime.test.mjs`: `AT-21: invalid nonAuthoritativeHint fails without consuming handle` | Invalid Hint Non-Consumption | Valid handle + wrong `nonAuthoritativeHint`, then valid `releaseAuthorizedPayload(h)` | 2 calls | 1st `hint_mismatch` (unconsumed), 2nd `released` | N/A | 2nd only | Consume-after-verify |
| **AT-22** | `gateway integration` | `tests/phase5-authority-runtime.test.mjs`: `AT-22: expired handle rejected without consuming` | Expired Proof | Clock > `expiresAtMs` | Present handle | `rejected: expired` (unconsumed) | N/A | No | Expiry check |
| **AT-23** | `gateway integration` | `tests/phase5-authority-runtime.test.mjs`: `AT-23: getter inside nonAuthoritativeHint rejected in Phase A without invocation` | Re-Entrant Getter Hint | Getter in `nonAuthoritativeHint` | Call release | Rejected in Phase A (`invalid_hint`), getter calls = 0 | N/A | No | Trap-free Phase B |
| **AT-24** | `gateway integration` | `tests/phase5-authority-runtime.test.mjs`: `AT-24: concurrent duplicate release permits exactly one consumption` | Concurrent Duplicate Release | `Promise.all([release(h), release(h)])` | Dual presentation | Exactly 1 `released`, 1 `already_consumed` | N/A | 1x | Atomic sync consume |
| **AT-25** | `gateway integration` | `tests/phase5-authority-runtime.test.mjs`: `AT-25: each sealed handle releases only its own bound payload` | Payload Swapping | Two handles `h1`, `h2`; check bound payload | Verify swap impossible | `h1` releases only item 1; `h2` only item 2 | N/A | Exact match | Sealed binding |
| **AT-26** | `gateway integration` | `tests/phase5-authority-runtime.test.mjs`: `AT-26: released payload is deeply frozen` | In-Place Payload Mutation | Mutate released `payload` / nested arrays | Post-release write | Throws `TypeError` | N/A | Immutable | Deep freeze |
| **AT-27** | `gateway integration` | `tests/phase5-authority-runtime.test.mjs`: `AT-27: batch summary is non-authorizing and items isolate cleanly` | Batch Item Isolation | Catalog `[clean, unsafe]`; pass `batchSummary` | Release summary | `batch_summary_non_authorizing`; clean only | Yes | Clean only | No batch shortcut |
| **AT-28** | `pure helper` | `tests/phase5-authority-runtime.test.mjs`: `AT-28: validateRawStreamBindingMetadata rejects corrupted metadata without prod hook` | Raw Binding Metadata Integrity (P3-4, N-4) | Pure stateless helper `validateRawStreamBindingMetadata(meta)` invoked directly with synthetic corrupted inputs (bad hex, `null` digest, `streamIndex >= rawStreamCount`); **no** production white-box mutation hook or `WeakMap` exposure *(Phase B call site is source-inspection + `AT-05`/`AT-41` E2E)* | Direct helper unit test | Invalid metadata rejected (`false`); encapsulation intact | N/A | No | Pure stateless validator |
| **AT-29** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-29: postflight metadata adult flag conflict denies m3_rejected` | Conflicting Metadata Evidence | Parent `isAdult: true` + postflight `isAdult: false` conflict | `getEpisodes` / `getStreams` | `denied: m3_rejected` | Pre + post | No | Conflict always blocks |
| **AT-30** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-30: getEpisodes filters mixed batch while getStreams isolates separate episode calls` | Exact Episode Denylist (`R10-C5`) | Parent clean; `ep1` (`s=1,e=1`) denylisted, `ep2` (`s=1,e=2`) clean | (a) `getEpisodes`: **one mixed batch** `[ep1, ep2]`; (b) `getStreams`: **Call 1** for `ep1` (`s=1,e=1`), **Call 2** for `ep2` (`s=1,e=2`) | (a) `getEpisodes` returns only `ep2` handle; (b) Call 1 `denied: m3_rejected` (zero URLs/handles), Call 2 `completed` (only `ep2`'s exact stream handle); zero cross-call proof/URL transfer | (a) Yes; (b) Call 1 pre-meta only, Call 2 pre/stream/post | `ep2` only | Exact ep denylist; no batch/call leak |
| **AT-31** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-31: mid-call denylist mutation caught by postflight check` | Mid-Call Denylist Mutation (P3 fix) | Test harness hook (NOT adapter repo ref!) adds denylist entry during target call | `getEpisodes` / `getStreams` | Postflight catches → `denied: m3_rejected` | Yes | No | Live postflight DB check |
| **AT-32** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-32: genuine abort cancels pending call while spoofed AbortError returns operation_error` | Genuine Abort vs Spoofed `AbortError` (`R10-C3`) | (a) Pending adapter + host `abort()`; (b) throw `{ name: "AbortError" }` with `aborted=false` | Pre/target/post | (a) `cancellation`; (b) `operation_error` | Yes | No | Authoritative host signal |
| **AT-33** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-33: executeOperation contains repo, clock, codec, and Proxy trap throws` | Dependency Exceptions & DTO Proxy Traps | Throwing repo/clock/codec; throwing Proxy traps on DTO | Any op | Closed `GatewayResult`; zero raw throw | Per case | No | Single outer boundary |
| **AT-34** | `pure helper` | `tests/phase5-canonical-json.test.mjs`: `AT-34: RFC 8785 subset rules and overflow-safe DTO bounds` | Canonicalization Bounds (P1-2 fix) | Key order, `-0`==`+0`, missing≠`null`, `{k:undefined}`, NFC≠NFD, lone surrogate, sparse array, valid 8,000-char string (PASS), 8,001-char string (REJECT), depth 17 (REJECT), items 1,025 (REJECT), bytes 1,572,865 (REJECT) | `canonicalize()` | Valid maxima PASS; genuinely over-bound REJECT (never truncated) | N/A | N/A | Bounded RFC 8785 subset |
| **AT-35** | `adapter contract` | `tests/providers.test.mjs`: `phase5 AT-35: duplicate IDs, missing envelopes, and malformed RawEpisodeItem coords reject whole batch` | Duplicate IDs, Missing Envelopes & Mandatory Episode Coords (`R10-C1`) | Catalog `["abc","abc/"]`; Ep dup `(1,1)`; missing envelope `providerCode`/`nativeSeriesKey`/stream `season`/`episode`; **`RawEpisodeItem` with missing, `undefined`, `null`, fractional (`1.5`), unsafe (`Number.MAX_SAFE_INTEGER + 1`), negative (`-1`), string (`"1"`), and out-of-range (`MAX_SEASON_NUMBER + 1` / `MAX_EPISODE_NUMBER + 1`) `season`/`episode` (REJECT) vs. valid `0`, `1`, `MAX_SEASON_NUMBER`, `MAX_EPISODE_NUMBER` (PASS)** | Invoke validators & ops | Invalid cases → entire batch `denied: invalid_response` (no `?? 0` fallback); valid boundaries PASS | Yes | No | Whole-batch fail-closed & mandatory coords |
| **AT-36** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-36: stream URL sentinel absent from logs and outputs on postflight failure` | URL Secrecy Before Final Auth | Stream sentinel `https://secret-url.invalid/tok=XYZ` failing postflight | Spy logger + inspect | Sentinel absent everywhere | Yes | No | Zero pre-auth URL exposure |
| **AT-37** | `pure helper` | `tests/providers.test.mjs`: `phase5 AT-37: auditRef grammar rejects secret123, URLs, and spaces identically across all layers` | Strict `auditRef` Grammar (`S-1`) | `"secret123"`, `"https://x"`, `"bad ref"` | Policy/classifier/prov/runtime | Rejected identically everywhere | **No** | No | Shared `audit-ref.ts` validator |
| **AT-38** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-38: episodes and streams reject missing or disabled metadata capability/policy` | Mandatory Metadata Capability (`S-9`) | `episodes`/`streams` without enabled `metadata` cap/policy | Construct / invoke | Rejected | **No** | No | Mandatory metadata cap |
| **AT-39** | `static check` | `tests/phase5-authority-runtime.test.mjs`: `AT-39: static scan confirms zero src/safety imports from providers/*` | Dependency Graph Acyclicity | Static import scan of `src/safety/**/*.ts` | AST/grep check | Zero `providers/*` imports (incl. type-only) | N/A | N/A | Acyclic DAG |
| **AT-40** | `pure helper` | `tests/phase5-authority-runtime.test.mjs`: `AT-40: closed origin allowlist table enforced identically on mint and verify` | Provenance Biconditional & Closed Origin Allowlist (P2-R9-3) | Check all valid `(operation, eligibilityBasis, evidenceOrigin, sourceScopeRef, approvalRef)` tuples | Mint & verify | Exact closed allowlist table (§7) enforced, incl. strict nullability & mutual exclusivity | Yes | Exact match | Accurate closed provenance |
| **AT-41** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-41: max-size 256-stream response with valid https URLs and control-char name releases individually` | **Max-Size 256-Stream Response (P1-2, Rev 8 N-1, `A2`)** | Valid 256-stream DTO with max `name` (**control-char-rich `\u0000`–`\u001f`**), valid max-length **`https://` URLs** (no literal control chars, matching `A2`), valid HTAB (`\t`), BMP non-ASCII, `"`, and `\` in proxy header values, and clean valid `nativeKey` | `getStreams` → release all 256 handles | `completed`; all 256 individually released; escaping/byte bounds respected; raw+final digests bound; zero pre-auth URL exposure | Pre, stream, post | Yes (256x1) | No availability cliff under worst-case valid escaping |
| **AT-42a** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-42a: target direct approval plus parent evidence passes without metadata ALLOW` | **Target Direct Approval + Parent Evidence + No Metadata Authority (P1-N1, N-2, P1-R9-1, P2-R9-1)** | Parent `isAdult: true`; explicit acceptable `trustTier: "standard"` or `"verified_adult"` on both metadata & target; valid metadata capability/binding/enabled policy with **NO** metadata scope/approval; target has own exact `directEvidenceApproval` | `getEpisodes` / `getStreams` | `ALLOW` / `completed`; parent linkage & every child proof share identical `approvalRef` = target ref, `sourceScopeRef: null`, `evidenceOrigin: "parent_series_evidence"` | Pre, target, post | Yes | Balanced Policy v1.1 + target `approvalRef` linkage |
| **AT-42b** | `classifier/policy unit` | `tests/safety-policy-v1-1.test.mjs`: `phase5 AT-42b: metadata approval or scope never authorizes episodes or streams` | **Metadata Approval Alone (P1-N1, T-7)** | Metadata has `directEvidenceApproval` (or audited scope), including shared `endpointId` test case; target has neither approval nor audited scope | `getEpisodes` / `getStreams` | `denied: m3_rejected` | Pre-meta only | No | Zero metadata→target authority transfer |
| **AT-42c** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-42c: target direct approval without parent positive adult evidence stays UNKNOWN` | **Target Approval Without Parent Evidence (P1-N1, T-6)** | Target has `directEvidenceApproval`; parent lacks positive adult evidence; no target audited scope *(existing partial `metadata`-only check at `tests/providers.test.mjs:718–738` lacks reason-code specificity and target ops — extend here!)* | `getEpisodes` / `getStreams` | `denied: m3_rejected` (`UNKNOWN`, reason code includes `missing_adult_signal`) | Pre-meta only | No | Positive evidence still required |
| **AT-42d** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-42d: target direct approval with prohibited parent term rejects` | **Target Approval + Prohibited Evidence (P1-N1)** | Target approval + parent `isAdult: true` + minor/prohibited term | `getEpisodes` / `getStreams` | `denied: m3_rejected` (`REJECT`) | Pre/post per place | No | Hard block always wins |
| **AT-43** | `gateway integration` | `tests/phase5-authority-runtime.test.mjs`: `AT-43: Proxy trap attempting re-entrant release rejected in Phase A` | **Proxy Trap Re-Entrancy (P2-1)** | Caller passes `Proxy` with trap attempting re-entrant `releaseAuthorizedPayload(h)` | Release call | Phase A catches/rejects without entering Phase B; at most 1 valid release possible | N/A | ≤1x | Trap-free Phase B |
| **AT-44** | `gateway integration` | `tests/phase5-authority-runtime.test.mjs`: `AT-44: TTL boundary inclusive checks and distinct clock_skew` | **Expiry Boundary & Clock Skew (P2-6)** | Handle minted at `T0`, TTL `30_000` | Test `T0-1`, `T0`, `T0+30_000`, `T0+30_001` | `T0-1` → `clock_skew`; `T0` & `T0+30_000` → valid; `T0+30_001` → `expired` (all failures unconsumed) | N/A | Valid window only | Exact TTL & skew |
| **AT-45** | `gateway integration` | `tests/phase5-authority-runtime.test.mjs`: `AT-45: non-consumable ParentLinkageHandle survives child releases after metaHandle consumed` | **Non-Consumable Parent Linkage (P2-5, P3-3)** | Step 1: separate `getMetadata` → consume `metaHandle`. Step 2: `getEpisodes`/`getStreams` → separate `ParentLinkageHandle` (`consumable: false`) + child handles | Release child handles & replay `metaHandle` | Child releases succeed; `metaHandle` replay → `already_consumed` | Meta, pre, target, post | Child yes; meta 1x only | Separate consumable vs. non-consumable linkage |
| **AT-46** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-46: target audited scope or direct approval succeeds without metadata authority` | **Target Authority Without Metadata Authority (P1-N1, N-2, P2-R9-1)** | Explicit `trustTier: "standard"` or `"verified_adult"` on metadata & target; valid metadata capability/binding/enabled policy with **NO** metadata scope/approval; target has own exact `audited_source_scope` (and separately own exact `directEvidenceApproval` + clean parent `isAdult: true`) | `getEpisodes` & `getStreams` | Both `completed` / `ALLOW`; exact `sourceScopeRef`/`approvalRef`/`evidenceOrigin` per basis | Pre, target, post | Yes | Pins P1-N1, N-2 & trust posture |
| **AT-47** | `static check` | `tests/phase5-authority-runtime.test.mjs`: `AT-47: static scan confirms classifier-test-authority isolated from prod barrels and runtime` | **Static Check: Test-Only Authority Isolation (P3-6)** | Full static import scan across `src/**/*.ts` (excl. `classifier-test-authority.ts`) and prod barrels | AST / grep check | Zero imports or re-exports of `classifier-test-authority.ts` | N/A | N/A | Test-only entry strictly isolated |
| **AT-48** | `adapter contract` | `tests/providers.test.mjs`: `phase5 AT-48: InternalMetadataFetchRequest isolates cacheBypass hint and re-evaluates postflight evidence` | **`cacheBypass` Contract & Postflight Re-Evaluation (P3-2, N-3, `R10-C2`)** | (a) Caller passes `cacheBypass` on any public request DTO; (b) adapter returns `cacheBypass` in response envelope; (c) valid `getEpisodes`/`getStreams` capturing preflight & postflight `InternalMetadataFetchRequest` args; (d) postflight returns flipped `isAdult: false` even with `cacheBypass: true` | Invoke ops & inspect captured args | (a) `denied: invalid_request` (adapter never called); (b) `denied: invalid_response`; (c) preflight omits `cacheBypass`, postflight passes `cacheBypass: true` (hint only); (d) postflight evidence independently evaluated → `denied: m3_rejected` | (a) **No**; (b)–(d) Yes | (c) Yes; (a)/(b)/(d) No | `cacheBypass` internal hint only |
| **AT-49** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-49: catalog direct item evidence authorizes with catalog_response` | **Successful Catalog — Direct Item Evidence (P2-R9-2)** | Valid binding, explicit `trustTier: "standard"` or `"verified_adult"`, exact catalog `directEvidenceApproval`, NO audited scope, clean item with `isAdult: true` or adult `ageRating` | `getCatalog` → release | `completed`; `direct_item`, `catalog_response`, exact `approvalRef`, `sourceScopeRef: null` | Yes (1x) | Yes (1x) | Catalog direct-evidence E2E |
| **AT-50** | `gateway integration` | `tests/providers.test.mjs`: `phase5 AT-50: search direct item evidence authorizes with search_response` | **Successful Search — Direct Item Evidence (P2-R9-2)** | Valid binding, explicit `trustTier: "standard"` or `"verified_adult"`, clean query, exact search `directEvidenceApproval`, NO audited scope, clean item with `isAdult: true` or adult `ageRating` | `getSearch` → release | `completed`; `direct_item`, `search_response`, exact `approvalRef`, `sourceScopeRef: null` | Yes (1x) | Yes (1x) | Search direct-evidence E2E |
| **AT-51** | `pure helper` | `tests/phase5-authority-runtime.test.mjs`: `AT-51: validateParentChildLinkage rejects mismatched, missing, malformed, or replaced approvalRef` | **Adversarial Linkage: Mismatched `approvalRef` (P1-R9-1, P1-R9-2, T-4)** | Valid direct-basis `InternalParentLinkage` (`approvalRef: "audit_target_a"`) paired with child carrying `approvalRef: "audit_target_b"` (plus `null`/missing, malformed, replacement sub-cases) | `validateParentChildLinkage()` | Rejected (`parent_linkage_invalid` / `invalid_evidence_origin`); zero consumption | N/A | **No** | Exact target `approvalRef` equality |
| **AT-52** | `pure helper` | `tests/phase5-authority-runtime.test.mjs`: `AT-52: validateParentChildLinkage rejects different endpointId` | **Adversarial Linkage: Different Endpoint (P1-R9-2, T-4)** | Same `providerCode`, series, `operation`, different `endpointId` | `validateParentChildLinkage()` | Rejected (`parent_linkage_invalid`); zero consumption | N/A | **No** | Full host-binding equality |
| **AT-53** | `pure helper` | `tests/phase5-authority-runtime.test.mjs`: `AT-53: validateParentChildLinkage rejects different categoryId incl. null vs string` | **Adversarial Linkage: Different Category (P1-R9-2, T-3, T-4)** | Same `providerCode`, series, `operation`, `endpointId`, different `categoryId` (incl. `null` vs string) | `validateParentChildLinkage()` | Rejected (`parent_linkage_invalid`); zero consumption | N/A | **No** | Strict `categoryId` equality |
| **AT-54** | `pure helper` | `tests/phase5-authority-runtime.test.mjs`: `AT-54: validateParentChildLinkage rejects mismatched providerCode` | **Adversarial Linkage: Mismatched Provider (P1-R9-2, T-4)** | Mismatched `providerCode` | `validateParentChildLinkage()` | Rejected (`parent_linkage_invalid`); zero consumption | N/A | **No** | `providerCode` equality |
| **AT-55** | `pure helper` | `tests/phase5-authority-runtime.test.mjs`: `AT-55: validateParentChildLinkage rejects mismatched eligibilityBasis` | **Adversarial Linkage: Mismatched Eligibility Basis (P1-R9-2, T-4)** | `audited_source_scope` vs `direct_item` (both directions) | `validateParentChildLinkage()` | Rejected (`parent_linkage_invalid`); zero consumption | N/A | **No** | `eligibilityBasis` equality |
| **AT-56** | `pure helper` | `tests/phase5-authority-runtime.test.mjs`: `AT-56: validateParentChildLinkage rejects mismatched, missing, or malformed sourceScopeRef` | **Adversarial Linkage: Mismatched `sourceScopeRef` (P1-R9-2, T-4)** | Different `sourceScopeRef` (plus `null`/missing, malformed, or non-null `approvalRef` with `host_audited_scope`) | `validateParentChildLinkage()` | Rejected (`parent_linkage_invalid` / `invalid_evidence_origin`); zero consumption | N/A | **No** | Exact `sourceScopeRef` equality |
| **AT-57** | `pure helper` | `tests/phase5-authority-runtime.test.mjs`: `AT-57: validateParentChildLinkage rejects incorrect parent subject identity` | **Adversarial Linkage: Incorrect Parent Subject (P1-R9-2, T-4)** | Child `parentCanonicalId` (or `nativeKey`) !== parent linkage `subjectCanonicalId` (or `nativeKey`) | `validateParentChildLinkage()` | Rejected (`parent_linkage_invalid`); zero consumption | N/A | **No** | Parent subject identity equality |
| **AT-58** | `pure helper` | `tests/phase5-authority-runtime.test.mjs`: `AT-58: validateParentChildLinkage rejects incorrect episode coordinates` | **Adversarial Linkage: Incorrect Episode Coordinates (P1-R9-2, T-4)** | Wrong `season`/`episode`, missing/`null`, series ID as `subjectCanonicalId`, or `episodeId` mismatch | `validateParentChildLinkage()` | Rejected (`coordinates_mismatch`); zero consumption | N/A | **No** | Exact episode coordinates binding |
| **AT-59** | `pure helper` | `tests/phase5-authority-runtime.test.mjs`: `AT-59: isAllowedEvidenceOriginTuple rejects unknown and malformed origins` | **Closed Origin Allowlist: Invalid & Malformed Origins (P2-R9-3)** | Unknown string, empty, case/whitespace variant, non-string | `isAllowedEvidenceOriginTuple()` | Rejected (`invalid_evidence_origin`); zero consumption | N/A | **No** | Closed runtime allowlist |
| **AT-60** | `pure helper` | `tests/phase5-authority-runtime.test.mjs`: `AT-60: isAllowedEvidenceOriginTuple rejects cross-op, metadata transfer, and inconsistent tuples` | **Closed Origin Allowlist: Cross-Operation & Inconsistent Tuples (P2-R9-3)** | Cross-op origin, `metadata_response` on target ops, inconsistent basis/ref/nullability tuples | `isAllowedEvidenceOriginTuple()` | Rejected (`metadata_transfer_forbidden` / `invalid_evidence_origin`); zero consumption | N/A | **No** | No cross-op origin or metadata transfer |
| **AT-61** | `pure helper` | `tests/phase5-authority-runtime.test.mjs`: `AT-61: validateParentChildLinkage rejects policyVersion and blocklistVersion mismatch` | **Adversarial Linkage: Version Mismatch (P2-A)** | Child `policyVersion` or `blocklistVersion` differs from parent linkage or verifier version | `validateParentChildLinkage()` | Rejected (`policy_version_mismatch`); zero consumption | N/A | **No** | Version equality invariant |
| **AT-62** | `gateway integration` | `tests/phase5-authority-runtime.test.mjs`: `AT-62: invokeWithAbortRace uses native EventTarget listener methods and cleans up on all exits` | **Native `AbortSignal` Listeners, Cleanup & Sync Throw (`R10-C3`)** | Signal with overridden own `addEventListener`/`removeEventListener` spies; (a) fulfilled, (b) rejected, (c) aborted mid-flight while adapter pending, (d) synchronous adapter throw, (e) spoofed `AbortError` (`aborted === false`) | Run `invokeWithAbortRace` | Instance override calls = `0`; native listener detached on all 4 exits; pending call cancels on genuine abort; sync throw & spoofed `AbortError` → `operation_error` | Yes | No | Tamper-resistant abort race & zero listener leak |
| **AT-63** | `gateway integration` | `tests/phase5-authority-runtime.test.mjs`: `AT-63: runtime replacement invalidates old facade and handles with new policyVersion` | **Immutable Runtime Replacement (`R10-C4`)** | Construct `hostV1` (`policyVersion: "policy_v1"`), mint handle `h1`; swap atomically to `hostV2` (`policyVersion: "policy_v2"`) and call `hostV1.invalidate()`; also test failed replacement construction | Call old facade, release `h1`, call new facade & release `h2`, simulate failed swap | Old facade rejected; `h1` release → `rejected: "runtime_invalidated"`; `h2` releases cleanly under `policy_v2`; failed replacement fails closed (never reverts to stale runtime) | Per case | `h2` only | Generation invalidation; no false live revocation |
| **AT-64** | `classifier/policy unit` | `tests/safety-policy-v1-1.test.mjs`: `phase5 AT-64: episodes and streams apply moreRestrictiveTrust between metadata and target` | **Metadata + Target Trust Posture Matrix (`A1`)** | (a) `metadata=unknown, target=standard`; (b) `metadata=standard, target=unknown`; (c) `metadata=standard, target=verified_adult` (with target auth + positive parent evidence, NO metadata `ALLOW`); (d) `metadata` approval alone with `target` unapproved | Evaluate `episodes` / `streams` | (a) & (b) → `UNKNOWN` (`untrusted_source_posture`); (c) → `ALLOW`; (d) → `UNKNOWN` (no transfer) | Pre-meta per case | (c) only | `moreRestrictiveTrust` without metadata `ALLOW` prerequisite |
| **AT-65** | `pure helper` | `tests/phase5-authority-runtime.test.mjs`: `AT-65: validateFinalStreamUrl enforces HTTPS default, explicit HTTP allowlist, and authority/control checks` | **Final Post-ALLOW Stream URL Validation (`A2`)** | Valid `https://cdn.example/v.m3u8` (PASS); `http://cdn.example/v.m3u8` without allowlist (REJECT), with explicit `allowedHttpHosts` (PASS); `javascript:`, `data:`, `file:`, `ftp:`, `rtmp:` (REJECT); literal control chars `\x00`/`\r`/`\n` (REJECT); empty / `2_049` chars (REJECT); userinfo `https://u:p@cdn.example/v.m3u8` (REJECT); spy logger confirms rejected URL never logged | `validateFinalStreamUrl()` + post-ALLOW stream test | Valid cases PASS & normalize; invalid cases fail closed with zero URL leakage; raw URLs remain opaque pre-ALLOW | N/A | Valid only | Safe final stream URL normalization |
| **AT-66** | `classifier/policy unit` | `tests/providers.test.mjs`: `phase5 AT-66: DEFAULT_PROVIDER_TRUST_POLICY carries DEFAULT_POLICY_VERSION and custom versions validate` | **Default & Custom Policy Version (`A3`)** | Inspect `DEFAULT_PROVIDER_TRUST_POLICY.policyVersion`; construct policy with missing/empty/whitespace/control-char/overlong `policyVersion`; construct with valid custom `"policy_custom_v2"` and verify propagation into sealed proof | Policy construction + proof mint/verify | Default equals `"policy_default_v1"`; malformed versions throw `ValidationError`; custom version propagates; mismatch → `policy_version_mismatch` | Per case | Valid match only | Explicit versioned policy baseline |
| **AT-67** | `pure helper` | `tests/phase5-authority-runtime.test.mjs`: `AT-67: isAllowedPhaseOperationBoundary enforces exact 1-to-1 phase, operation, and boundary` | **Exact Phase/Operation/Boundary Mapping (`A5`)** | All 5 valid triples (`catalog_item→catalog→catalog`, `search_item→search→search`, `metadata→metadata→metadata`, `episode_item→episodes→episodes`, `stream_item→streams→streams`) plus cross-phase/cross-op/cross-boundary mismatches and unknown strings | `isAllowedPhaseOperationBoundary()` | Exact 5 triples return `true`; every mismatch returns `false` (`context_mismatch` in Phase B) | N/A | **No** | Strict 1-to-1 phase/op/boundary binding |

---

## 14. Exact File/Function-Level Phase 5 Implementation Checklist (Dependency-Ordered)

Executed in dependency order after independent re-audit cleared Revision 11 and implementation was explicitly authorized (verified under Revision 11 final audit).

### Wave 0 — Layer 0 Shared Leaf Modules & Contracts
- **`src/utils/audit-ref.ts` (NEW — closes `S-1`, `U-2`):** Export `MAX_SOURCE_SCOPE_REF_LENGTH = 70`, `OPAQUE_AUDIT_REF_REGEX`, and `isValidOpaqueAuditRef(value: unknown): value is string`.
- **`src/utils/canonical-json.ts` (NEW — closes `P1-2`, `AT-34`):** Export RFC 8785 subset canonicalizer, domain-separated SHA-256 helpers (`lw:canon:v1:*`), overflow-safe bounds (`MAX_CANON_DEPTH = 16`, `MAX_CANON_ITEMS = 1_024`, `MAX_CANON_STRING_CHARS = 8_000`, `MAX_CANON_TOTAL_BYTES = 1_572_864`), and `CanonicalizationError`.
- **`src/utils/safety-boundary.ts` (EDIT — closes `S-2`, `S-3`, `U-3`, `U-4`, `U-8`, `P2-8`):**
  - Export Layer 0 primitive unions: `LogicalOperation`, `EligibilityBasis`, `EvidenceOrigin`.
  - Add `readonly operation: LogicalOperation` to `SafetySourceScopeEvidence` and `SafetyDirectEvidenceApproval`.
  - Change `SafetySourceScopeEvidence.categoryId` from `string` to `string | null`.
  - Leave public `SafetyEvaluationResult` unchanged for M3 test backwards compatibility.

### Wave 1 — Layer 1 Safety Core & Test-Only Isolation
- **`src/safety/classifier.ts` (EDIT — closes `S-1`, `S-2`, `S-3`, `U-2`, `U-3`, `U-4`, `U-8`, `T-2`, `P2-D`, `P3-6`):**
  - Replace `isValidExactScopeToken(auditRef)` with `isValidOpaqueAuditRef(auditRef)` inside `parseSourceScopeShape` and `parseDirectEvidenceApprovalShape` (`endpointId`/`categoryId` keep `MAX_SCOPE_TOKEN_LENGTH = 128`).
  - Update `AuditedSourceScopeResolver` to `(providerCode: string, operation: LogicalOperation, endpointId: string, categoryId: string | null)`.
  - Update `DirectEvidenceApprovalResolver` to `(providerCode: string, operation: LogicalOperation, endpointId: string)`.
  - Add `readonly operation: LogicalOperation` to `HostOperationContext` and change `categoryId?: string` to `categoryId?: string | null` (normalizing omitted `undefined` → `null` in `parseHostOperationContext`).
  - Update `resolveHostBoundEvidence` to invoke resolvers with `hostContext.operation` and `hostContext.categoryId` (always checking `audited_source_scope` even when `categoryId === null`!).
  - Expose internal L1 host-context evaluator factory returning `HostBoundEvaluationOutcome` (`{ readonly result: SafetyEvaluationResult; readonly provenance: HostEvaluationProvenance | null }`) for `authority-runtime.ts`.
- **`src/safety/classifier-test-authority.ts` (NEW — closes `P2-10`, `P3-6`, `AT-47`):** Test-only entry point exposing `createSafetyGateWithHostAuthority` for the 6 test files in §12. Never imported by production barrels (`src/safety/index.ts`, `src/providers/index.ts`, `src/index.ts`) or `src/providers/authority-runtime.ts`.
- **`src/safety/enforcers.ts` (EDIT — documentation/type check only):** Preserve raw return types (`SafeEpisodesResult`, `StreamItem[]`) for M1–M3 route compatibility. Ensure zero `providers/*` imports (`AT-39`).

### Wave 2 — Layer 3 Provider Pure Helpers & Contracts
- **`src/providers/provenance.ts` (EDIT — closes `S-1`, `U-2`, `U-6`, `P2-F`):**
  - Re-export/import `isValidOpaqueAuditRef` and `MAX_SOURCE_SCOPE_REF_LENGTH` from `../utils/audit-ref.js`.
  - Add `readonly approvalRef: null` to `ProvenanceRecord` (always `null` from public `createProvenanceRecord()`).
- **`src/providers/trust-policy.ts` (EDIT — closes `S-1`, `S-2`, `S-3`, `U-2`, `U-3`, `U-4`, `U-8`, `P2-A`, `A3`):**
  - Import `isValidOpaqueAuditRef` from `../utils/audit-ref.js`; replace `assertValidExactScopeToken(record.auditRef, ...)` inside `parseAuditedSourceScope` and `parseDirectEvidenceApproval`.
  - Export `DEFAULT_POLICY_VERSION = "policy_default_v1" as const`; add `assertValidPolicyVersion()`, require `readonly policyVersion: string` on `ProviderTrustPolicyOptions` and `ProviderTrustPolicy`, and migrate `DEFAULT_PROVIDER_TRUST_POLICY` (`:468–470`) to include `policyVersion: DEFAULT_POLICY_VERSION` (`AT-66`).
  - Require `operation: LogicalOperation` in `parseAuditedSourceScope`, `parseDirectEvidenceApproval`, internal `Map` keys, `resolveAuditedSourceScope(providerCode, operation, endpointId, categoryId)`, and `resolveDirectEvidenceApproval(providerCode, operation, endpointId)`.
  - Accept `categoryId: string | null` using collision-free `NULL_CATEGORY_KEY` symbol sentinel in `scopeMap` (strict `null === null`, never matching `"null"` or wildcard).
  - Keep `PolicyEntry` capability-level (`enabled`, `trustTier`).
- **`src/providers/trusted-registry.ts` (EDIT — closes `S-8`, `U-1`, `A4`):**
  - Change `createTrustedProviderRegistry(registrations: readonly TrustedProviderRegistration[])` to validate/snapshot/freeze all entries at construction time and return **only** `{ resolveTrustedProviderContext }` (remove `registerTrustedProvider`).
- **`src/providers/index.ts` (EDIT — closes `R10-C2`):**
  - Update `MetadataProvider.fetchMetadata` request parameter type from `SeriesSubjectRequest` to distinct `InternalMetadataFetchRequest` (leave `createEmptyProviderRegistry()` untouched).
- **`src/providers/contracts.ts` (EDIT — closes `S-6`, `U-5`, `P2-G`, `P2-J`, `P3-2`, `R10-C1`, `R10-C2`):**
  - Export `InternalMetadataFetchRequest extends SeriesSubjectRequest { readonly cacheBypass?: true }` (gateway-internal postflight hint only).
  - Make `RawEpisodeItem.season` and `.episode` **mandatory** `number` fields; update `validateRawEpisodeItem` to require own enumerable data properties and bounded safe integers (`0..MAX_SEASON_NUMBER` / `0..MAX_EPISODE_NUMBER`), rejecting missing, `undefined`, `null`, fractional, unsafe, negative, non-number, and out-of-range values (`AT-35`).
  - Make `providerCode` and `nativeSeriesKey` mandatory on `RawMetadataEnvelope` and `RawEpisodesEnvelope` (types + `validateEnvelopeIdentity`).
  - Make `providerCode`, `nativeSeriesKey`, `season`, and `episode` mandatory on `RawStreamsEnvelope` (type + `validateRawStreamsResult`).
  - Add closed request DTO validators (`validateCatalogRequest`, `validateSearchRequest`, `validateSeriesSubjectRequest`, `validateStreamsSubjectRequest` with mandatory bounded `season`/`episode` and explicit rejection of caller-supplied `cacheBypass`).
  - Reject adapter-returned `cacheBypass` inside response envelopes (`AT-48`).
  - Add `readonly parentSeriesId: string` to `NormalizedStream` and tighten `season`/`episode` to required `number`.

### Wave 3 — Layer 4 Authority Runtime Kernel & Layer 5 Gateway Facade
- **`src/providers/authority-runtime.ts` (NEW — closes `U-6`, `U-7`, `P2-B`, `P2-C`, `P2-D`, `P2-E`, `P1-R9-1`, `P1-R9-2`, `P2-R9-3`, `R10-C3`, `R10-C4`, `A2`, `A5`):**
  - Private closure / `#private` storage (`sealedStore`, `linkageStore`, `active` generation flag + `invalidate()`), ambient `unique symbol` handle types (`SealedPayloadHandle<T>`, `ParentLinkageHandle`), load-time built-in captures (incl. `Reflect.apply`, `URL`, `EventTarget.prototype.addEventListener`, `EventTarget.prototype.removeEventListener`, `AbortSignal.prototype.aborted` getter), `DEFAULT_PROOF_TTL_MS = 30_000`.
  - Atomic replacement contract: new policy requires a new runtime instance with new `policyVersion`; invalidated old facades reject calls and old handles return `rejected: "runtime_invalidated"` (`AT-63`).
  - Dedicated closed `HostEndpointBinding` table (atomic lookup per §8.1).
  - Pass `trustPolicy.defaultTrustLevel()` as the single authoritative `defaultSourceTrust` into the L1 host-context evaluator factory.
  - Pure stateless helpers (directly unit-testable with zero production `WeakMap` hooks): `isAllowedEvidenceOriginTuple()`, `isAllowedPhaseOperationBoundary()` (`A5`), `validateParentChildLinkage()`, `validateRawStreamBindingMetadata()`, `validateFinalStreamUrl()` (`A2`).
  - Option B per-stream sealing + streaming `rawBatchDigest` + `deepFreezeClone()`.
  - Phase A + trap-free synchronous Phase B `releaseAuthorizedPayload()`.
- **`src/providers/gateway.ts` (EDIT — closes `S-4`, `S-5`, `S-6`, `S-7`, `S-9`, `P2-G`–`P2-L`, `R10-C1`–`R10-C3`, `A1`, `A2`):**
  - Replace `private readonly` collaborator fields with closure facade delegated to `authority-runtime.ts`.
  - **`executeOperation` outer boundary (`P2-L`):** Catch all throws (incl. Proxy traps, `buildSeriesId`, repo, clock) into closed `GatewayResult`.
  - **`resolveOperation` (`S-9`):** For `episodes` / `streams`, additionally require enabled `metadata` capability, adapter, policy entry, and exact `metadataBinding`.
  - **`callCapability` → `invokeWithAbortRace` (`S-5`, `R10-C3`):** Use module-load-captured `EventTarget.prototype.addEventListener`/`removeEventListener` via `Reflect.apply`, clean up on all 4 exits, race pending adapter promises, and return `"cancellation"` iff `readGenuineAborted(signal) === true`.
  - **`resolveIdentity` (`P2-K`):** Pass `normalizedNativeKey` (not raw `nativeKey`) into `idMappingRepository.getByProviderAndNativeKey`.
  - **`buildCatalogSpecs` & `getMetadata` (`S-7`):** Forward full `tags`, `categories`, `synopsis`, `alternateTitles`, `contentFlags.isAdult`, and `contentFlags.ageRating` into safety signals/DTOs.
  - **`getCatalog` / `getSearch` / `getEpisodes` (`P2-H`, `R10-C1`):** Reject entire batch (`denied: invalid_response`) on duplicate `canonicalId` / `(season, episode)` / `episodeId`; remove `video.season ?? 0` / `video.episode ?? 0` fallbacks in `getEpisodes`.
  - **`getMetadata` / `getEpisodes` / `getStreams` (`S-6`):** Remove `!== undefined` skips; unconditionally verify mandatory envelope identity fields.
  - **`getEpisodes` (`P2-I`, `A1`):** Return `denied: m3_rejected` when `safeResult.allowed === false` (zero safe episodes); compute effective trust via `moreRestrictiveTrust(metadataTrust, targetTrust)`.
  - **`getStreams` (`S-4`, `P2-J`, `A1`, `A2`):** Require bounded `season` & `episode`, compute `episodeId = buildEpisodeId(op.trustedCode, record.nativeKey, request.season, request.episode)`, pass `episodeId` to `evaluateStreamAccess()` with `moreRestrictiveTrust(metadataTrust, targetTrust)`, run `validateFinalStreamUrl()` only after final postflight `ALLOW`, and set `NormalizedStream.canonicalId = episodeId` + `parentSeriesId = record.id`.
  - **Postflight metadata fetch (`P3-2`, `R10-C2`, `AT-48`):** Construct `InternalMetadataFetchRequest` with `cacheBypass: true` **only** on postflight `fetchMetadata` (never on preflight).

### Wave 4 — Test Migration & New Phase 5 Suites
- Update all 6 existing test files per §12 (incl. all 9 `createTrustedProviderRegistry` tests and `DEFAULT_PROVIDER_TRUST_POLICY` tests in `tests/providers.test.mjs`).
- Create `tests/phase5-authority-runtime.test.mjs` and `tests/phase5-canonical-json.test.mjs` covering `AT-18`–`AT-28`, `AT-34`, `AT-39`, `AT-40`, `AT-43`–`AT-45`, `AT-47`, `AT-51`–`AT-67`.
- **Mandatory build/type verification (completed under Revision 11 verification):** `npm run typecheck` (`tsc --noEmit`) + `npm run build` (`declaration: true`, `verbatimModuleSyntax: true`) + full test suite — all passed (204/204 tests passing across 20 test files).

- **Read-only / Untouched dependencies referenced by DAG:** `src/search/index.ts`, `src/catalog/index.ts`, `src/metadata/index.ts`, `src/episodes/index.ts`, `src/streams/index.ts`, `src/db/*`.
- **Out-of-Scope:** Real providers, network/scraping, fixtures/mocks in `src/`, manga/doujin/gallery, new dependencies, DB migrations, proxy/SSRF, router/server/`src/index.ts` wiring (deferred to M5/M6 gate), serialized cross-process tokens + SQLite `jti` replay cache, OS/worker sandboxing, M1/M2/M3 history rewrites, and all 6 scratch scripts.

---

## 15. Verified Audit Disposition Matrix (Revision 10 & DeepSeek Reviews) & Revision 5–9 History

### 15.0 Revision 10 Independent Re-Audit Findings (`R10-C1`–`R10-C5`, `A1`–`A5`)

| Finding | Disposition | Verified Source / Test Evidence | Plan Sections & Tests |
| :--- | :---: | :--- | :--- |
| **R10-C1** | **FIXED** | `contracts.ts:104–111, 650–695` (`season?`/`episode?` optional); `gateway.ts:710–711` (`?? 0` fallback) | §10.5, §13 `AT-35`, §14 Wave 2–3 |
| **R10-C2** | **FIXED** | `providers/index.ts:24–26` (`fetchMetadata(SeriesSubjectRequest, signal)` lacks `cacheBypass` field) | §8.2, §10.1, §10.5–10.6, §13 `AT-48`, §14 Wave 2–3 |
| **R10-C3** | **FIXED** | `gateway.ts:270–291` (`callCapability` lacks native `EventTarget.prototype.addEventListener`/`removeEventListener` capture & cleanup) | §5.2, §8.2, §11, §13 `AT-32`, `AT-62`, §14 Wave 3 |
| **R10-C4** | **FIXED** | Immutable policy/bindings/approvals cannot support live revocation without replacement runtime & invalidation | §5.1, §6.3, §10.2–10.6, §13 `AT-63`, §14 Wave 3 |
| **R10-C5** | **FIXED** | `AT-30` previously conflated `getEpisodes` batch and `getStreams` individual episode calls | §13 `AT-30` |
| **A1** | **FIXED** | `classifier.ts:63–68, 99–104, 2001–2013` (`moreRestrictiveTrust` verified) | §10.1, §10.5–10.6, §13 `AT-64`, §14 Wave 3 |
| **A2** | **FIXED** | `docs/ARCHITECTURE.md:212` (HTTPS-only default; `http:` explicit allowlist only); `contracts.ts:716` (unparsed raw URL) | §9.1, §10.6, §13 `AT-41`, `AT-65`, §14 Wave 3 |
| **A3** | **FIXED** | `trust-policy.ts:468–470` (`DEFAULT_PROVIDER_TRUST_POLICY` has no `policyVersion`) | §8.1, §13 `AT-66`, §14 Wave 2 |
| **A4** | **FIXED** | Verified all 9 `createTrustedProviderRegistry` tests + 1 `createEmptyProviderRegistry` test in `tests/providers.test.mjs` (`:246–286, :306, :777, :1342, :1627`) | §12, §13 `AT-16`, §14 Wave 2 & 4 |
| **A5** | **FIXED** | Added exact 1-to-1 `phase → operation → boundary` enforcement at mint & Phase B | §6.3, §13 `AT-67`, §14 Wave 3 |

### 15.1 DeepSeek Combined Review — Source-Verified Disposition (`S-1`–`S-9`, `T-1`–`T-7`, `P2-A`–`P2-M`, `U-1`–`U-8`)

| Finding | Verdict | Verified Source / Test Evidence | Concrete Resolution in Rev 10 |
| :--- | :---: | :--- | :--- |
| **S-1** | **CONFIRMED** | `provenance.ts:11–13, 55–63` (70-char regex) vs. `classifier.ts:74–82, 1007, 1045` & `trust-policy.ts:198–213, 255–258, 283–286` (128-char `isValidExactScopeToken`) | §7, §14 Wave 0–2 (`src/utils/audit-ref.ts` substituted on all 4 `auditRef` parse sites) |
| **S-2** | **CONFIRMED** | `safety-boundary.ts:55–72` (DeepSeek cited `:61–76`), `trust-policy.ts:34–43, 391–414` (cited `:47–54`), `classifier.ts:121–129, 144–148` — zero `operation` field/param | §7, §14 Wave 0–2 — **Option (a)**: explicit `operation: LogicalOperation` everywhere |
| **S-3** | **CONFIRMED** | `safety-boundary.ts:58`, `classifier.ts:121–125, 147, 222–228, 1005, 1125`, `trust-policy.ts:37, 247, 394, 400` (cited `:227, 322`) — `null` rejected/unsupported | §7, §14 Wave 0–2 (`categoryId: string | null`, `NULL_CATEGORY_KEY` sentinel, omit → `null`) |
| **S-4** | **CONFIRMED** | `gateway.ts:793–798, 845–850` passes `record.id` (series ID); `enforcers.ts:415–423` rejects non-episode IDs; `contracts.ts:48–51` optional `season`/`episode` | §10.6, §14 Wave 3 (`buildEpisodeId` + mandatory `season`/`episode`) |
| **S-5** | **CONFIRMED** | `gateway.ts:132–138` (`isAbortName`), `270–291` (`callCapability`) — no abort race, spoofable `AbortError` | §8.2, §11, §14 Wave 3 (`invokeWithAbortRace` + `readGenuineAborted`) |
| **S-6** | **CONFIRMED** | `contracts.ts:80–83, 113–116, 138–143, 549–567, 745–782` optional envelopes; `gateway.ts:539–550, 651–662, 815–840` skip when `undefined` | §10.4–10.6, §14 Wave 2–3 (mandatory validators + remove skips) |
| **S-7** | **CONFIRMED** | `gateway.ts:348–389` (`buildCatalogSpecs`) and `:552–572` (`getMetadata`) omit `tags`, `categories`, `synopsis`, `alternateTitles`, `contentFlags.isAdult`, `contentFlags.ageRating` | §14 Wave 3 (forward full validated evidence to signals & DTOs) |
| **S-8** | **CONFIRMED** | `trusted-registry.ts:19–22, 294–370` exposes mutable `registerTrustedProvider` | §5.1, §14 Wave 2 — **Option (a)**: construction-time-only immutable registry |
| **S-9** | **CONFIRMED** | `gateway.ts:207–246` (`resolveOperation`) checks only requested capability; no `metadata` capability/policy/binding check for `episodes`/`streams` | §8.1, §14 Wave 3 (require enabled `metadata` cap/adapter/policy/binding) |
| **T-1** | **CONFIRMED** | All 6 test files use operation-less resolver signatures and `forOperation` calls (§12 exact line inventory) | §12 migration table updated for all 6 files |
| **T-2** | **CONFIRMED** | `safety-boundary.ts:138–145` (`SafetyEvaluationResult`) lacks provenance fields | §7 (`HostBoundEvaluationOutcome` + `AuthorizedItemProvenance`), §12, §13 |
| **T-3** | **CONFIRMED** | Zero `categoryId: null` tests across `tests/*.test.mjs` (`safety-policy-v1-1.test.mjs:260–272` tests omitted `categoryId` expecting `UNKNOWN`) | §12, §13 (`AT-04`, `AT-05`, `AT-53`) |
| **T-4** | **CONFIRMED** | Zero `validateParentChildLinkage` / `AT-51`–`AT-58` tests in `tests/` | §13 (`AT-51`–`AT-58` assigned to `tests/phase5-authority-runtime.test.mjs`) |
| **T-5** | **CONFIRMED** | Zero sealed-proof lifecycle tests (`SealedPayloadHandle`, `releaseAuthorizedPayload`, `ParentLinkageHandle`, `validateRawStreamBindingMetadata`) | §13 (`AT-18`–`AT-28`, `AT-43`–`AT-45` assigned to `tests/phase5-authority-runtime.test.mjs`) |
| **T-6** | **PARTIALLY CONFIRMED** | `tests/providers.test.mjs:718–738` **already tests** direct approval without positive adult evidence on `metadata` (`noEvidence.decision === "UNKNOWN"`). Genuinely missing: reason-code specificity (`missing_adult_signal`) and target-op (`episodes`/`streams`) coverage | §13 (`AT-42c` updated to note partial existing test + require reason code & target ops) |
| **T-7** | **CONFIRMED** | Zero tests verify metadata-endpoint authority cannot authorize `episodes`/`streams` (blocked on `S-2`) | §13 (`AT-42b` assigned to `tests/safety-policy-v1-1.test.mjs`) |
| **P2-A** | **CONFIRMED** | `trust-policy.ts:29–45` has no `policyVersion` or `blocklistVersion` | §8.1, §14 Wave 2 (`policyVersion` on `ProviderTrustPolicy`), §13 (`AT-61`) |
| **P2-B** | **CONFIRMED** | `trust-policy.ts:29–45` exposes split resolvers, not unified atomic binding | §8.1, §14 Wave 3 (`HostEndpointBinding` table in `authority-runtime.ts`) |
| **P2-C** | **CONFIRMED** | `trust-policy.ts:11–14` (`PolicyEntry` has `enabled`, `trustTier` only) | §8.1 (`PolicyEntry` stays capability-level; `HostEndpointBinding` holds endpoint/category) |
| **P2-D** | **CONFIRMED** | `trust-policy.ts:44` (`defaultTrustLevel`) vs. `classifier.ts:135, 1642, 2000` (`defaultSourceTrust`) | §5.1, §14 Wave 3 (`ProviderTrustPolicy.defaultTrustLevel()` is sole authoritative default) |
| **P2-E** | **CONFIRMED** | `provenance.ts:30–40` (9-field `ProvenanceRecord`) vs. §6.2 `InternalSealedRecord<T>` | §7, §14 Wave 2–3 (explicit two-layer provenance model) |
| **P2-F** | **CONFIRMED** | `provenance.ts:30–40` lacks `approvalRef` | §7, §14 Wave 2 (add `readonly approvalRef: null` to `ProvenanceRecord`) |
| **P2-G** | **CONFIRMED** | `gateway.ts` / `contracts.ts` lack request DTO validators, `cacheBypass` rejection, and `readGenuineAborted` | §8.2, §14 Wave 2–3 (`AT-11`, `AT-48`) |
| **P2-H** | **CONFIRMED** | `gateway.ts` lacks duplicate `canonicalId`/`episodeId` whole-batch rejection | §10.2–10.5, §14 Wave 3 (`AT-35`) |
| **P2-I** | **CONFIRMED** | `gateway.ts:689–714` ignores `safeResult.allowed === false` when 0 safe episodes pass | §10.5, §14 Wave 3 (`denied: m3_rejected`) |
| **P2-J** | **CONFIRMED** | `contracts.ts:207–216` & `gateway.ts:852–862` (`NormalizedStream.canonicalId` uses series ID, lacks `parentSeriesId`) | §10.6, §14 Wave 2–3 (`canonicalId: episodeId`, add `parentSeriesId`) |
| **P2-K** | **CONFIRMED** | `gateway.ts:307–310` looks up raw `nativeKey`, compares normalized at `:314` | §14 Wave 3 (use `normalizedNativeKey` for lookup) |
| **P2-L** | **CONFIRMED** | `gateway.ts` has no outer `executeOperation` boundary (`resolveIdentity:327` rethrows; `this.now()` & `buildSeriesId()` unguarded) | §11, §14 Wave 3 (`AT-33`) |
| **P2-M** | **PARTIALLY CONFIRMED** | True that Phase 5 ATs are mostly unimplemented (Phase 5 has not begun). Exact "~2/60" figure was not re-scored test-by-test in this doc-only pass; baseline has 155 existing M1–M3/Phase 4 tests covering partial unit layers (`AT-37` partial in `providers.test.mjs:1281–1330`, `AT-42c` partial on `metadata` at `:718–738`, etc.) | §13 concrete file/test assignments across all 61 ATs |
| **U-1** | **CONFIRMED** | Contradiction: §5.1 immutable vs. `trusted-registry.ts:294–370` mutable | Resolved: Option (a) construction-time-only registry |
| **U-2** | **CONFIRMED** | Contradiction: §7 regex vs. `classifier.ts` / `trust-policy.ts` token check | Resolved: shared `src/utils/audit-ref.ts` on all 4 `auditRef` sites |
| **U-3** | **CONFIRMED** | Contradiction: `categoryId: string | null` vs. non-nullable `string` | Resolved: `string | null` + `NULL_CATEGORY_KEY` sentinel + omit → `null` |
| **U-4** | **CONFIRMED** | Contradiction: no metadata→target transfer vs. operation-less resolvers | Resolved: Option (a) explicit `operation: LogicalOperation` |
| **U-5** | **CONFIRMED** | Contradiction: mandatory envelopes vs. optional `contracts.ts` + skips | Resolved: mandatory validators + remove `!== undefined` skips |
| **U-6** | **CONFIRMED** | Gap: `InternalSealedRecord<T>` vs. 9-field `ProvenanceRecord` | Resolved: explicit two-layer model (+ `approvalRef: null` on public record) |
| **U-7** | **CONFIRMED** | Gap: unified atomic binding vs. split resolvers / minimal `PolicyEntry` | Resolved: dedicated closed `HostEndpointBinding` table |
| **U-8** | **CONFIRMED** | Contradiction: `(providerCode, operation, endpointId, boundary)` vs. `(providerCode, endpointId)` | Resolved: Option (a) explicit `operation: LogicalOperation` |

### 15.2 Preserved Revision 5 → Revision 6 → Revision 7 → Revision 8 → Revision 9 Traceability Matrix

| Finding ID | Orig. Sec. | Rev 9 Sec. | Correction Summary | Acceptance Test | Remaining Risk | Status |
| :--- | :---: | :---: | :--- | :--- | :--- | :---: |
| **P1-R9-1 (Rev 8)** | §6.2, §6.3, §7 | §6.2, §6.3, §7, §10.5–10.6 | Bound exact target-context `approvalRef` in `InternalParentLinkage`; enforced nullability & mutual exclusivity with `sourceScopeRef`; kept `host_audited_scope` separate (`approvalRef: null`); forbade child replacement; approval alone never establishes eligibility | AT-42a, AT-51, AT-56, AT-60 | None (plan-only; pending impl & Codex audit) | **corrected** |
| **P1-R9-2 (Rev 8)** | §6.2, §6.3 | §6.2, §6.3, §10.5–10.6 | Enforced full parent/child equality (4 instance IDs, `providerCode`, `operation`, `endpointId`, strict `categoryId`, `policyVersion`/`blocklistVersion`, `eligibilityBasis`, `evidenceOrigin`, applicable ref, parent subject/`nativeKey`) plus exact episode coords (`episodeId`, `parentSeriesId`, `season`, `episode`) | AT-51–AT-58 | None (pure helper tested; no production `WeakMap` hook) | **corrected** |
| **P2-R9-1 (Rev 8)** | AT-01–05, AT-42a, AT-46 | §6.3, §13 | Explicitly specified `trustTier: "standard"` or `"verified_adult"` separate from adult eligibility evidence; default/unknown trust tier never treated as positive | AT-01–AT-05, AT-42a, AT-46 | None | **corrected** |
| **P2-R9-2 (Rev 8)** | §13 | §10.2–10.3, §13 | Added separate positive direct-evidence tests for `catalog` (`catalog_response`) and `search` (`search_response`) with exact `approvalRef` and `sourceScopeRef: null` | AT-49, AT-50 | None | **corrected** |
| **P2-R9-3 (Rev 8)** | §6.3, §7 | §6.2, §6.3, §7, §10 | Replaced negative-only origin checks with closed runtime `(operation, eligibilityBasis, evidenceOrigin, sourceScopeRef, approvalRef)` allowlist; clarified `parent_series_evidence` binding; rejected unknown/malformed/cross-op/metadata-transfer/inconsistent tuples | AT-40, AT-59, AT-60 | None | **corrected** |
| **P3-R9-1 (Rev 8)** | §6.2, §9.2 | §6.2, §9.2 | Corrected stale `"Revision 7 choice"` wording; described 60 s as Nuvio configured fanout budget (not verified adapter HTTP timeout); removed unmeasured `"< 10 ms"` latency claim from TTL rationale | Review | None | **corrected** |
| **N-1 (Rev 7)** | AT-41 | §13 AT-41 | Removed `nativeKey` control chars (respects `normalizeNativeKey()` rejection of `[\x00-\x1f\x7f]`); kept `name`/`url` control chars and header HTAB/BMP/`"`/`\` | AT-41 | None | **corrected** |
| **N-2 (Rev 7)** | AT-42a, AT-46 | §13 AT-42a, AT-46 | Clarified both tests include valid metadata capability, binding, and enabled policy—with zero metadata-endpoint scope/approval—keeping target authority mandatory and exact | AT-42a, AT-46 | None | **corrected** |
| **N-3 (Rev 7)** | AT-48 | §13 AT-48 | Added positive assertions: postflight `fetchMetadata` receives `cacheBypass: true`, preflight does not; hint-only caveat kept | AT-48 | Adapters may ignore hint | **corrected** |
| **N-4 (Rev 7)** | §6.2, AT-28 | §6.2, §13 AT-28 | Clarified pure stateless unit test vs. legitimate Phase B coverage (`AT-05`/`AT-41` + inspection); zero production white-box mutation hook | AT-28, AT-05, AT-41 | None | **corrected** |
| **N-5 (Rev 7)** | §6.2–6.3 | §6.2–6.3, §11 | Explicitly preserved: **no** Phase A denylist DB re-check; Phase B performs no DB read; residual window bounded by 30 s TTL | AT-22, AT-44 | Up to 30 s release window after mid-release denylist add | **accepted (preserved)** |
| **N-6 (Rev 7)** | §4.1 | §4.1 | Corrected `src/catalog/index.ts → ../manifest.js` citation to **type-only** (`AddonManifest`); runtime DAG unchanged | Review | None | **corrected** |
| **P1-N1 (Rev 6)** | §10.5.1, §10.6.1 | §3.2, §10.1, §10.5, §10.6 | Removed extra metadata-endpoint `ALLOW` requirement; parent evidence evaluated under target host context requiring target's own scope or direct approval | AT-42a–d, AT-46 | None (restores exact v1.1 policy) | **corrected** |
| **P3-1 (Rev 6)** | §6.1 | §6.1, §16 | Exported ambient `export declare const ...: unique symbol;` (zero runtime JS) + `tsc --noEmit` / declaration check requirement | §16 check (pending impl) | Not compiled yet (plan-only) | **corrected** |
| **P3-2 (Rev 6)** | §10.1, §8.2 | §8.2, §10.1, §10.5–10.6 | `cacheBypass` strictly gateway-internal; caller-supplied value rejected; hint only | AT-48 | Adapters may ignore hint | **corrected** |
| **P3-3 (Rev 6)** | AT-45 | AT-45 | Precise 2-step setup: separate `getMetadata` release first, then target non-consumable `ParentLinkageHandle` + child release | AT-45 | None | **corrected** |
| **P3-4 (Rev 6)** | AT-28 | §6.2, AT-28 | Pure stateless `validateRawStreamBindingMetadata()` seam; zero live `WeakMap` mutation API | AT-28 | None | **corrected** |
| **P3-5 (Rev 6)** | §4.1–4.2 | §4.1–4.2 | Documented type-only `safety/enforcers.ts -.->` handler edges separately from acyclic runtime DAG | AT-39 | None | **corrected** |
| **P3-6 (Rev 6)** | §4.2, §12 | §4.2, §12, §14 | Host-context evaluator factory remains in L1 production module; `authority-runtime.ts` never imports test-only module; production barrels exclude test entry | AT-47 | Guarded by static import check | **corrected** |
| **P3-7 (Rev 6)** | §6.2–6.3 | §6.2–6.3, §11 | Explicitly documented no DB read in Phase B; residual denylist window bounded by 30 s TTL (not instantaneous revocation) | AT-22, AT-44 | Up to 30 s release window after mid-release denylist add | **accepted** |
| **P1-1 (Rev 5)** | §3.2, §7, §10.4–10.5 | §3.2, §7, §10.5–10.6 | Restored target direct-evidence path (`parent_series_evidence` + target's own approval); metadata authority still never transfers | AT-42a–d, AT-09, AT-46 | Current Episode/Stream DTOs still lack item-level adult flags | **corrected** |
| **P1-2 (Rev 5)** | §9.1 | §6.2, §9.2 | Option B per-stream sealing + streaming `rawBatchDigest` + unified DTO-derived 1.5 MiB / 1,024-item limits | AT-41 (ctrl chars ext.), AT-34 | High memory if a caller holds all 256 released streams simultaneously | **corrected** |
| **P2-1 (Rev 5)** | §6.3 | §6.3 | Caller-controlled ops moved to Phase A; trap-free synchronous Phase B critical section | AT-43, AT-23 | Same-process monkey-patch before module load | **corrected** |
| **P2-2 (Rev 5)** | §6.2–6.3 | §6.2–6.3 | Raw digests explicitly classified as mint-time evidence; `rawStreamCount` defined | AT-28 | No release-time re-hash of discarded raw bytes | **corrected** |
| **P2-3 (Rev 5)** | §6.2.2 vs §6.3 | §6.3 | Removed authoritative caller-supplied `expectedContext`; optional `nonAuthoritativeHint` only | AT-21, AT-25 | None | **corrected** |
| **P2-4 (Rev 5)** | §5.1 | §5.1 | Separated Phase 5 instance immutability from M5/M6 exclusive composition gate | Gate in §5.1 | Live app wiring not yet present | **deferred** (to M5/M6) |
| **P2-5 (Rev 5)** | §6.1, §6.3 | §6.2–6.3 | Dedicated non-consumable `ParentLinkageHandle` (`consumable: false`) | AT-45 | None | **corrected** |
| **P2-6 (Rev 5)** | §6.1, §6.3 | §6.2–6.3 | `DEFAULT_PROOF_TTL_MS = 30_000`, inclusive bounds, distinct `clock_skew` | AT-44, AT-22 | Injected clock remains trusted executable dep | **corrected** |
| **P2-7 (Rev 5)** | §10.4–10.5 | §10.1 | `cacheBypass: true` internal hint, explicit threat model, 2× cost, stale-cache caveat | AT-31, AT-48 | Adapters may ignore `cacheBypass` | **accepted** |
| **P2-8 (Rev 5)** | §6.1 | §6.1 | Exported ambient `unique symbol` type brand + Layer 0 shared unions | §16 check, AT-39 | Requires build check on implementation | **corrected** |
| **P2-9 (Rev 5)** | §10.4 | §10.5 | Series-level preflight under target Episodes context; exact ep ID post-response | AT-04, AT-09 | None | **corrected** |
| **P2-10 (Rev 5)** | §5.4, §13 | §12, §14 | Option 1 + all 6 test files inventoried (incl. 8 calling test blocks in `safety-gate.test.mjs`) | Existing 155 tests | Test-only file must stay banned from prod barrels | **corrected** |
| **P3-1 (Rev 5)** | Multiple | §2.2, all | Prefer file + symbol + section citations | Review | Minor line drift only | **corrected** |
| **P3-2 (Rev 5)** | §4.1–4.2, §13 | §4.1–4.2, §14 | Added `src/search/index.ts` and `contracts.ts → catalog → search` path | AT-39 | None | **corrected** |
| **P3-3 (Rev 5)** | §8.2 | §8.2 | Native `AbortSignal.prototype.aborted` getter brand check | AT-11 | Pre-load prototype patch | **corrected** |
| **P3-4 (Rev 5)** | §8.2, §11 | §8.2, §11 | Proxy traps inside DTO validation caught by outer boundary | AT-33 | None | **corrected** |
| **P3-5 (Rev 5)** | AT-31 | AT-31 | Test harness mutates denylist; adapter never receives repo reference | AT-31 | None | **corrected** |
| **P3-6 (Rev 5)** | §6.2, §10.5 | §6.2, §10.6 | Explicit Option B per-stream handle justification | AT-41 | None | **corrected** |
| **Accepted Tier 2** | §5.4 | §5.2 | Arbitrary same-process JS code is outside JS/WeakMap trust boundary | N/A | Process/worker isolation out of scope | **accepted** |
| **Accepted ESM dup** | §5.4 | §5.2 | Duplicate module URLs yield disjoint `WeakMap`s (fail-closed) | N/A | Canonical imports required | **accepted** |

---

## 16. Remaining Risks, Unresolved Assumptions & Independent Review Status

### 16.1 Remaining Risks & Unresolved Assumptions

1. **Pre-existing source defects (historical plan-only entry — RESOLVED):** At Revision 11 planning time, all confirmed findings (`S-1`–`S-9`, `P2-A`–`P2-L`) were present in the working tree pending implementation. Phase 5 implementation and remediation are now complete; `npm run typecheck` and `npm run build` passed, **204/204 tests passed across 20 test files**, and the independent final audit verdict is **PASS WITH FINDINGS** with **no P1/P2 findings remaining**.
2. **Episode/Stream item-level adult flags:** Current Episode and Stream raw DTOs do not carry item-level `contentFlags`; target direct-basis authorization therefore relies on fresh postflight parent-series positive adult evidence under the target operation's own `directEvidenceApproval`.
3. **Host composition gate deferred to M5/M6:** Because `src/index.ts` and route handlers remain untouched in Phase 5, exclusive production authority wiring is verified at the M5/M6 gate (§5.1).
4. **Release-time denylist TTL window (`ACCEPTED LIMITATION`):** Phase B performs zero DB read; a denylist mutation between postflight minting and handle release has a residual window bounded by `DEFAULT_PROOF_TTL_MS` (`30_000 ms`).
5. **Upstream `cacheBypass` compliance (`ACCEPTED LIMITATION`):** Internal `cacheBypass: true` on postflight `fetchMetadata` is a hint only; real provider/CDN behavior must be audited per provider during M5/M6.
6. **Same-process JS trust boundary (`ACCEPTED LIMITATION`):** `WeakMap`/closures protect against accidental mutation and API misuse, not hostile arbitrary JS code running in the same V8 isolate.
7. **Ambient `unique symbol` compilation (historical plan-only entry — VERIFIED):** `export declare const ...: unique symbol;` in §6.1 passed `npm run typecheck` (`tsc --noEmit`) and `npm run build` (`declaration: true`, `verbatimModuleSyntax: true`) build checks — confirmed during Revision 11 verification.
8. **Host `policyVersion` lifecycle assumption:** Phase 5 assumes the composition root supplies a monotonic or versioned `policyVersion` string whenever host policy rules change; automatic hashing of policy entries is not mandated here.
9. **Memory ceiling if caller holds all 256 released streams simultaneously:** Option B keeps canonicalization peak `< 1.5 MiB` per item, though retaining all 256 released `NormalizedStream` objects simultaneously scales linearly with caller retention.

### 16.2 Independent Review — Completed Status (Final Audit)

The independent review described by the Revision 11 readiness checklist is complete; the final independent audit verdict is **PASS WITH FINDINGS**. Every readiness item was verified during Revision 11 verification:

- **`R10-C1`–`R10-C5`:** Verified — mandatory episode coordinates, internal metadata postflight request, native `AbortSignal` listener capture/cleanup, immutable runtime replacement, corrected `AT-30` Streams semantics.
- **`A1`–`A5`:** Verified — `moreRestrictiveTrust` without metadata-context `ALLOW` prerequisite, post-ALLOW stream URL validation, default policy version, complete registry test migration inventory, exact phase→operation→boundary mapping.
- **`S-1`–`S-9`, `T-1`–`T-7`, `P2-A`–`P2-M`, `U-1`–`U-8`:** Verified against actual source/test lines (`T-6` and `P2-M` as **PARTIALLY CONFIRMED**).
- **`P1-R9-1`, `P1-R9-2`, `P2-R9-1`–`P2-R9-3`, `P3-R9-1`:** Verified — parent-linkage invariants, trust-tier positive tests, closed runtime allowlist, stale wording fixed.
- **`N-1`–`N-6`, `P1-N1`:** Verified — `AT-41` control-char handling, metadata authority non-transfer, postflight `cacheBypass` hint-only, pure stateless helpers, no Phase A denylist DB re-check, type-only manifest import, extra metadata `ALLOW` removed.
- **`P3-1`:** Verified — exported ambient `unique symbol` brands passed `npm run typecheck` (`tsc --noEmit`) and `npm run build` (`declaration: true`, `verbatimModuleSyntax: true`).
- **P1–P2:** No findings remain.
- **P3:** Four P3 findings remain open and non-blocking; P3-5 (documentation status drift) is resolved by this Revision 11 documentation revision (§13 / header).
- **Working tree:** Only `docs/architecture/PHASE-5-IMPLEMENTATION-PLAN.md` was modified by this documentation revision; all source files, test files, configs, `B1-B2-IMPLEMENTATION-PLAN.md`, and all 6 scratch scripts remain untouched except Phase 5 implementation edits already present in the working tree prior to this documentation task.

---

**Document End — Phase 5 Plan Revision 11 (`2027-01-01`).**
**Implementation Gate: OPEN (AUTHORIZED). Phase 5 implementation and independent review completed — final verdict: PASS WITH FINDINGS, with no P1/P2 blockers. Four P3 findings remain open/non-blocking; P3-5 is resolved by this Revision 11 documentation revision.**
