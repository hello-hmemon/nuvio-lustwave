# B1+B2 Implementation Plan — Nuvio LustWave

**Status:** Planning only. No source code changes are included in or authorized by this document. Baseline `main` @ `02eaaba`.

**Revision 2 (2026-12-30):** remediated per the independent Codex audit — seven required corrections (catalog/search item identity, `NormalizedSearchItem`, stream preflight evidence, capability-set immutability, provenance ownership, response evidence requirements, closed raw-DTO schemas) plus resolved decisions D1–D4, the registry lifecycle contradiction, and the `providerCode`-as-selector clarification. See §16, rows 23–33.

---

## 1. Purpose and Fixed Milestone Boundaries

B1+B2 is a **bounded M3 post-completion hardening batch**, not a formal milestone. It must finish before M4 begins and must not be renamed (e.g. not "M3.5").

**Fixed roadmap (DO NOT CHANGE):**

| Order | Item | Status |
| :--- | :--- | :--- |
| 1 | M1: HTTP addon server skeleton | Completed |
| 2 | M2: stable `lw:v1` ID codec + `node:sqlite` persistence | Completed |
| 3 | M3: fail-closed Content Safety Gate | Completed |
| 4 | **B1+B2**: bounded M3 post-completion foundation hardening | Planned here |
| 5 | M4: Mock Fixture Provider + Nuvio Smoke | Unchanged scope |
| 6 | M5: Hentaverse provider audit | Unchanged scope |
| 7 | M6: first real provider adapter | Unchanged scope |

**B1+B2 scope (exactly):**
1. Five distinct provider capability interfaces: Catalog, Search, Metadata, Episodes, Streams.
2. Typed raw provider response DTOs treated as untrusted input.
3. Shared provider gateway with exact operation contracts.
4. Canonical provider-native identity resolution using the existing M2 ID codec and repository.
5. Separate provider trust policy.
6. Gateway-owned immutable provenance.
7. Empty provider registry with actual runtime immutability.

**Hard constraints:** no actual provider adapters, no live network, no scraping, no mock provider, no fixtures, no proxy/SSRF, no new dependencies, no database schema changes, no M3 weakening, no silent handler/router integration.

---

## 2. Current Implementation Facts (verified by read-only inspection)

| # | Fact | Source (file:lines) |
| :--- | :--- | :--- |
| F1 | `ProviderAdapter { code, displayName }`; `ProviderRegistry { list(), get(code) }`; `createEmptyProviderRegistry()` returns empty. Registry object itself is currently NOT frozen. | `src/providers/index.ts:4-23` |
| F2 | `normalizeProviderCode(raw)` trims/lowercases and validates `^[a-z0-9]{1,32}$`; throws `ValidationError` otherwise. `__proto__`, `constructor`, `toString` fail this regex. | `src/utils/id-codec.ts:42-53` |
| F3 | `normalizeNativeKey(raw)` trims, rejects control chars, empty, URLs/query/fragment (`(?:^\/\/|:\/\/|\?|#)`), strips trailing slashes. | `src/utils/id-codec.ts:55-77` |
| F4 | `buildSeriesId(providerCode, nativeKey)` = `lw:v1:{code}:s_{sha256(code\0nativeKey)[:24]}` — **hash-derived, not reversible**; `buildEpisodeId` appends `:s{n}:e{m}`; `parseAddonId` parses kind/series/providerCode/season/episode. | `src/utils/id-codec.ts:145-162`, `164-267` |
| F5 | `IdMappingRepository` interface methods are **synchronous** (`node:sqlite` `DatabaseSync`): `saveOrGetSeriesMapping`, `registerExplicitMapping`, `getById`, `getByProviderAndNativeKey`, `updateSafetyStatus`, `countMappings`. No Promise/async wrappers exist. | `src/db/id-mapping-repository.ts:50-64` |
| F6 | `getById(rawId)` resolves **episode IDs to their parent series mapping** (`parsed.kind === "episode" ? parsed.seriesId : parsed.id`) before lookup. | `src/db/id-mapping-repository.ts:291-299` |
| F7 | `getByProviderAndNativeKey(rawProviderCode, rawNativeKey)` normalizes both arguments before querying; returns `IdMappingRecord \| undefined`. | `src/db/id-mapping-repository.ts:301-312` |
| F8 | `saveOrGetSeriesMapping(input)` normalizes code/key, defaults `safetyStatus` to `UNKNOWN`, derives id via `buildSeriesId`, reuses existing rows idempotently, and refuses collisions/duplicate native keys with `IdCollisionError`. | `src/db/id-mapping-repository.ts:243-257`, `163-241` |
| F9 | `registerExplicitMapping` rejects non-series IDs (`"Only series IDs can be stored as primary mappings"`); **no persisted episode mapping exists**. | `src/db/id-mapping-repository.ts:259-289` |
| F10 | `SourceTrustLevel = verified_adult \| standard \| untrusted \| unknown`. | `src/utils/safety-boundary.ts:13-17` |
| F11 | `resolveTrustLevel(source, defaultTrust, acc)`: unknown/untrusted → `untrusted_source_posture`; invalid value → `malformed_input` → returns `unknown` (fail-closed default `options.defaultSourceTrust ?? "unknown"`). | `src/safety/classifier.ts:1189-1206`, `1283` |
| F12 | `verified_adult` alone is NEVER sufficient for ALLOW (`resolveTrustLevel` then `untrusted_source_posture` check); standard trust requires complete metadata incl. synopsis. | `src/safety/classifier.ts:1314-1318` |
| F13 | `checkDenylistAndPersistedStatus` resolves persisted mapping by ID first, then by `(providerCode, nativeKey)`; caller-supplied `source.providerCode`/`source.nativeKey` conflicting with the mapping → `malformed_input`; persisted `REJECT` → `persisted_reject`. | `src/safety/classifier.ts:597-858`, esp. `709-775` |
| F14 | `evaluateStreamAccess` (streams boundary) parses rawId, rejects caller-signal identity mismatches, evaluates gate → `{ allowed, decision }`; `filterStreams` returns `streams` only if `access.allowed`, else `[]`. `filterStreams()` output length therefore carries **no verdict**. | `src/safety/enforcers.ts:394-451`, `453-470` |
| F15 | `checkSearchPreflight` gates fan-out ONLY, never authorizes returned items; `filterSearchItems`/`filterCatalogItems` filter items independently. | `src/safety/enforcers.ts:233-245`, `256-273`, `213-230` |
| F16 | Handler DTOs `MetaDetail`, `VideoEntry`, `StreamItem` carry **no parent/provider identity fields**. | `src/metadata/index.ts:13-28`, `src/episodes/index.ts:10-26`, `src/streams/index.ts:33-45` |
| F17 | `CATALOG_PAGE_SIZE = 100` (catalog page bound). | `src/catalog/index.ts:16` |
| F18 | Composition root today wires DB, mapping repo, denylist repo, safety gate (`defaultSourceTrust: "unknown"`), server — **no provider registry wiring, no gateway**. | `src/index.ts:119-145` |
| F19 | Tests: **16 test files**, **91 `test()` declarations** (Node `node:test`), all passing at baseline. | `tests/*.test.mjs` |
| F20 | Six untracked scratch scripts exist (`probe-identity.mjs`, `probe-identity2.mjs`, `test-audit.mjs`, `test-audit-full.mjs`, `test-audit-v3.mjs`, `test-audit-fixed.mjs`). They must be preserved untouched. | repo root (git status) |
| F21 | The previous draft plan's `empty_provider_result` reason code does **not exist** in the codebase (zero matches in `src/`, `tests/`, `docs/`). It is removed from this plan entirely. | grep result |

**Design recommendations vs verified facts:** Sections 5-10 are design; every claim about existing code above is verified and cited. Anything not cited is a recommendation or assumption (flagged in §14).

## 3. Architecture and Responsibility Boundaries

**Adapter boundary (conceptual flow):**

```
Adapter capability (typed, untrusted response)
  → shared ProviderGateway
  → structural validation (reject forbidden fields)
  → canonical identity resolution via M2 codec + repository
  → shared normalization
  → M3 Content Safety Gate (authoritative)
  → gateway-created provenance (only for completed)
```

**Responsibilities:**
- Adapters produce **typed raw response DTOs**; they are untrusted inputs only.
- Adapters cannot set canonical `lw:v1` IDs, trust levels, safety verdicts, policy state, or provenance fields.
- The **gateway is the sole application-level caller of provider adapters**; no handler/router may call an adapter directly in B1+B2.
- Trusted provider identity is **host-controlled**: the host registers providers with a trusted code and policy entry. An adapter's own `code` field never establishes trusted identity (see §7).
- The provider registry starts empty (`createEmptyProviderRegistry()`); no runtime/dynamic registration; unknown provider or unsupported capability fails closed.

**Split between B1+B2 and M4:**
- B1+B2 defines capability interfaces, trust policy, registry semantics, identity flows, gateway contract, provenance.
- M4 delivers the mock/fixture provider implementation, its test registration, and Nuvio smoke/playback acceptance. M4 fixture registration is isolated from production trust policy (§12).

## 4. Exact File-by-File Change Plan (B1+B2 only)

| File | Action | Scope |
| :--- | :--- | :--- |
| `src/providers/index.ts` | Edit | Add five flat capability interfaces (`CatalogProvider`, `SearchProvider`, `MetadataProvider`, `EpisodesProvider`, `StreamsProvider`); extend `ProviderAdapter` with optional capability-instance properties; keep `list()`, `get()`, `createEmptyProviderRegistry()` signatures unchanged. |
| `src/providers/trust-policy.ts` | New | `ProviderTrustPolicy`: closure-owned (not exported) `Map<normalizedCode, Map<capability, frozen PolicyEntry>>`. `ProviderTrustPolicyOptions` with `defaultTrustLevel` (validated against `SourceTrustLevel`), `lookupPolicyEntry(providerCode, capability) → PolicyEntry \| undefined`, `defaultTrustLevel()` getter. All input objects frozen/copied; no mutation of caller objects. |
| `src/providers/trusted-registry.ts` | New | `TrustedProviderRegistry`: `registerTrustedProvider(registration)` where the registration carries a host-controlled `trustedCode` (validated via `normalizeProviderCode`), the adapter instance, its capability set, and its `PolicyEntry`s. If `normalizeProviderCode(adapter.code)` differs from `trustedCode`, the registration is **rejected** at registration time (`ValidationError`); duplicate normalized codes are rejected; registry entries are frozen at registration. `resolveTrustedProviderContext(code) → TrustedProviderContext \| undefined`. |
| `src/providers/contracts.ts` | New | Raw provider response DTOs and identity evidence types (`RawCatalogResult`, `RawSearchResult`, `RawMetadataResult`, `RawEpisodesResult`, `RawStreamsResult`); forbidden-field markers (`rawId`, `rawTrustLevel`, `rawSafetyVerdict`, `rawPolicyState`). |
| `src/providers/provenance.ts` | New | `ProvenanceRecord` type + `createProvenanceRecord(...)` factory: deep-frozen (`Object.freeze` on record and every nested value); gateway-only creation; no `reasonCodes` (removed — reasonCodes are classifier output, not provenance). |
| `src/providers/gateway.ts` | New | `ProviderGateway` class: five async methods (`getCatalog`, `getSearch`, `getMetadata`, `getEpisodes`, `getStreams`); exact outcome contract `GatewayResult<T>` (`completed` / `denied` / `failed`); single consistent outcome type; synchronous repository calls (no async wrappers). |
| `tests/providers.test.mjs` | New (test) | Category A/B tests only (§11): unknown provider, empty registry, missing policy entry, invalid keys, duplicate normalized keys, input mutation checks, prototype-key checks, provenance freeze, identity resolution with real in-memory repository (`dbPath: ":memory:"`), unmapped/conflicting identity, episode→parent mapping. **No mock/fixture providers or test doubles.** |
| `docs/ARCHITECTURE.md` | Edit (only if a demonstrable factual error exists) | Documented mismatch between previous draft's `empty_provider_result` semantics and actual behavior — clarified here as removed (§2, F21). No structural changes unless a factual error is confirmed. |

**Files NOT touched by B1+B2:** `src/router.ts`, `src/catalog/index.ts`, `src/metadata/index.ts`, `src/episodes/index.ts`, `src/streams/index.ts`, `src/index.ts`, `src/server.ts` (wiring deferred to M5). No database schema changes.

## 5. Exact TypeScript Interface and DTO Definitions

### 5.1 Capability Interfaces (flat, one per capability)

```ts
// src/providers/index.ts (additions)

export interface CatalogProvider {
  listCatalog(request: CatalogRequest, signal: AbortSignal): Promise<RawCatalogResult>;
}

export interface SearchProvider {
  search(request: SearchRequest, signal: AbortSignal): Promise<RawSearchResult>;
}

export interface MetadataProvider {
  fetchMetadata(request: SeriesSubjectRequest, signal: AbortSignal): Promise<RawMetadataResult>;
}

export interface EpisodesProvider {
  fetchEpisodes(request: SeriesSubjectRequest, signal: AbortSignal): Promise<RawEpisodesResult>;
}

export interface StreamsProvider {
  fetchStreams(request: StreamsSubjectRequest, signal: AbortSignal): Promise<RawStreamsResult>;
}

// Extended ProviderAdapter — optional capability instances; adapter.code is NOT trusted identity.
export interface ProviderAdapter {
  readonly code: string;
  readonly displayName: string;
  readonly catalogProvider?: CatalogProvider;
  readonly searchProvider?: SearchProvider;
  readonly metadataProvider?: MetadataProvider;
  readonly episodesProvider?: EpisodesProvider;
  readonly streamsProvider?: StreamsProvider;
}
```

### 5.2 Request Types (gateway → adapter; untrusted from adapter perspective)

```ts
// src/providers/contracts.ts

export interface CatalogRequest {
  readonly type: string;
  readonly catalogId: string;              // provider-native catalog id (raw input)
  readonly extras?: { readonly search?: string; readonly genre?: string; readonly skip?: number };
}

export interface SearchRequest {
  readonly type: string;
  readonly catalogId: string;
  readonly query: string;                  // already validated by validateSearchQuery
}

export interface SeriesSubjectRequest {
  readonly providerCode: string;           // TRUSTED: from host registration context
  readonly nativeKey: string;              // TRUSTED: normalized native series key (validated via normalizeNativeKey)
}

export interface StreamsSubjectRequest extends SeriesSubjectRequest {
  readonly season?: number;                // optional; must be bounded if present
  readonly episode?: number;               // optional; must be bounded if present
}
```

**Note:** The gateway injects `providerCode` and `nativeKey` from the trusted registration context and the resolved identity mapping — the adapter never supplies these.

### 5.3 Raw Provider Response DTOs (adapter → gateway; strictly untrusted)

```ts
// src/providers/contracts.ts

export interface RawCatalogItem {
  readonly name: string;
  readonly type?: string;
  readonly poster?: string;
  // ...other display fields; NO id, NO trustLevel, NO safetyVerdict, NO policyState
}

export interface RawCatalogResult {
  readonly items: readonly RawCatalogItem[];
  readonly pagination?: { readonly next?: string };  // next cursor; length of items must not exceed CATALOG_PAGE_SIZE (100)
}

export interface RawSearchResult {
  readonly items: readonly RawCatalogItem[];
}

export interface RawMetadataEnvelope {
  readonly providerCode?: unknown;         // adapter-asserted provider code (ignored; gateway context is authoritative)
  readonly nativeSeriesKey?: unknown;      // adapter-asserted native series key (ignored; mapping is authoritative)
}

export interface RawMetadata {
  readonly name: string;
  readonly poster?: string;
  readonly description?: string;
  // ...other fields; NO id
}

export interface RawMetadataResult {
  readonly envelope: RawMetadataEnvelope;  // identity evidence supplied by adapter (untrusted)
  readonly media: RawMetadata;
}

export interface RawEpisodeItem {
  readonly title?: string;
  readonly name?: string;
  readonly season?: number;
  readonly episode?: number;
  readonly overview?: string;
  readonly thumbnail?: string;
  // ...other fields; NO id
}

export interface RawEpisodesEnvelope {
  readonly providerCode?: unknown;
  readonly nativeSeriesKey?: unknown;
}

export interface RawEpisodesResult {
  readonly envelope: RawEpisodesEnvelope;
  readonly items: readonly RawEpisodeItem[];
}

export interface RawStreamItem {
  readonly name?: string;
  readonly url: string;
  readonly behaviorHints?: { readonly notWebReady?: boolean; readonly proxyHeaders?: unknown };
  // ...other fields; NO id
}

export interface RawStreamsEnvelope {
  readonly providerCode?: unknown;
  readonly nativeSeriesKey?: unknown;
  readonly season?: unknown;
  readonly episode?: unknown;
}

export interface RawStreamsResult {
  readonly envelope: RawStreamsEnvelope;
  readonly items: readonly RawStreamItem[];
}
```

**Forbidden fields in raw DTOs** (gateway validation rejects if present):
- Any `id` field (canonical IDs are gateway-assigned only).
- `trustLevel`, `verifiedAdult`, `isSafe`, `safetyVerdict`, `policyState` or similar.
- Any field claiming to override gateway-created provenance or identity.

### 5.4 Trust Policy Types

```ts
// src/providers/trust-policy.ts

import type { SourceTrustLevel } from "../utils/safety-boundary.js";

export type CapabilityName = "catalog" | "search" | "metadata" | "episodes" | "streams";

// A policy entry is either enabled (with a required trustTier) or disabled.
export interface PolicyEntry {
  readonly enabled: boolean;                // false = capability disabled
  readonly trustTier?: SourceTrustLevel;   // required when enabled === true
}

// Input to policy construction; providerCode is normalized via normalizeProviderCode,
// and duplicate normalized (providerCode, capability) keys are rejected.
export interface PolicyEntryInput {
  readonly providerCode: string;
  readonly capability: CapabilityName;
  readonly enabled: boolean;
  readonly trustTier?: SourceTrustLevel;
}

// The factory validates the default trust level (options.defaultTrustLevel) as
// strictly as each override value (entry.trustTier).
export interface ProviderTrustPolicyOptions {
  readonly defaultTrustLevel: SourceTrustLevel; // validated; default "unknown"
}

export interface ProviderTrustPolicy {
  lookupPolicyEntry(providerCode: string, capability: CapabilityName): PolicyEntry | undefined;
  defaultTrustLevel(): SourceTrustLevel;
}

export function createProviderTrustPolicy(
  options: ProviderTrustPolicyOptions,
  entries?: readonly PolicyEntryInput[],
): ProviderTrustPolicy;
export const DEFAULT_PROVIDER_TRUST_POLICY: ProviderTrustPolicy = createProviderTrustPolicy({
  defaultTrustLevel: "unknown",
});
```

### 5.5 Trusted Registry Types

```ts
// src/providers/trusted-registry.ts

export interface TrustedProviderContext {
  readonly trustedCode: string;            // normalized provider code (host-controlled)
  readonly capabilities: ReadonlySet<CapabilityName>;
  readonly policyEntry: PolicyEntry;
  readonly adapter: ProviderAdapter;       // the adapter instance
}
```

### 5.6 Provenance Types

```ts
// src/providers/provenance.ts

export interface ProvenanceRecord {
  readonly providerCode: string;           // trustedCode from registration
  readonly operation: "catalog" | "search" | "metadata" | "episodes" | "streams";
  readonly subjectCanonicalId: string | null; // lw:v1 series ID (or episode ID for streams); null for catalog/search
  readonly parentCanonicalId: string | null;  // parent series ID for episodes/streams; null for catalog/search/metadata
  readonly capability: CapabilityName;
  readonly trustLevelSnapshot: SourceTrustLevel; // snapshot at decision time
  readonly createdAt: string;              // ISO timestamp from gateway clock
}

// Factory:
export function createProvenanceRecord(
  providerCode: string,
  operation: ProvenanceRecord["operation"],
  subjectCanonicalId: string | null,
  parentCanonicalId: string | null,
  capability: CapabilityName,
  trustLevelSnapshot: SourceTrustLevel
): ProvenanceRecord {
  const record: ProvenanceRecord = {
    providerCode,
    operation,
    subjectCanonicalId,
    parentCanonicalId,
    capability,
    trustLevelSnapshot,
    createdAt: new Date().toISOString(),
  };
  // Deep freeze: Object.freeze on record and all nested values
  return Object.freeze(record);
}
```

### 5.7 Gateway Outcome Contract (single consistent type)

```ts
// src/providers/gateway.ts

export type GatewayDenialReason =
  | "unknown_provider"
  | "unsupported_capability"
  | "capability_disabled"
  | "missing_trust_policy"
  | "identity_unmapped"
  | "identity_violation"
  | "invalid_response"
  | "m3_rejected";

export type GatewayFailureReason =
  | "operation_error"
  | "cancellation"
  | "repository_error";

export interface GatewayCompleted<T> {
  readonly status: "completed";
  readonly data: T;
  readonly provenance: ProvenanceRecord;
}

export interface GatewayDenied {
  readonly status: "denied";
  readonly reason: GatewayDenialReason;
}

export interface GatewayFailed {
  readonly status: "failed";
  readonly reason: GatewayFailureReason;
}

export type GatewayResult<T> = GatewayCompleted<T> | GatewayDenied | GatewayFailed;
```

**Mapping of cases:**

| Case | Result |
| :--- | :--- |
| `resolveTrustedProviderContext(normalizedCode)` returns `undefined` (unregistered provider) | `denied: unknown_provider` |
| Provider has no capability instance for the operation | `denied: unsupported_capability` |
| Policy lookup `lookupPolicyEntry(providerCode, capability)` returns `undefined` | `denied: missing_trust_policy` |
| Policy entry present with `enabled === false` (explicit opt-out) | `denied: capability_disabled` |
| Policy entry present with `enabled === true` but missing/invalid `trustTier` | registration rejected at construction; defensively `denied: missing_trust_policy` |
| Inbound nativeKey not mapped → `getByProviderAndNativeKey` returns `undefined` | `denied: identity_unmapped` |
| Mapped identity conflicts (mapping.providerCode ≠ trustedCode OR mapping.nativeKey ≠ normalized input) | `denied: identity_violation` |
| Structural validation fails (forbidden fields, page cap exceeded) | `denied: invalid_response` |
| M3 `evaluate()` returns `REJECT` or `UNKNOWN` for the subject | `denied: m3_rejected` |
| Adapter capability throws (or promise rejects) | `failed: operation_error` |
| `AbortSignal` aborts before completion | `failed: cancellation` |
| Repository throws / DB error | `failed: repository_error` |
| Successful: all checks pass, normalized items returned | `completed` with data + provenance |

**The previous draft's `empty_provider_result` reason code is removed entirely (it does not exist in the codebase).** No ambiguous "provider returned no items" reason; zero items in a `completed` outcome is a valid success, never a denial.

### 5.8 Normalized Output Payloads (gateway → handler; these are what handlers would receive in M5)

```ts
// src/providers/gateway.ts (internal types; handlers not yet wired)

export interface NormalizedCatalogItem {
  readonly canonicalId: string;           // gateway-assigned lw:v1 series ID
  readonly providerCode: string;          // trustedCode
  readonly nativeKey: string;             // from mapping
  readonly name: string;
  readonly type: string;
  readonly poster?: string;
  // ...display fields; NO adapter-asserted id/trust/verdict
}

export interface NormalizedMetadata {
  readonly canonicalId: string;
  readonly providerCode: string;
  readonly nativeKey: string;
  readonly name: string;
  readonly description?: string;
  // ...safe fields from M3 DTO cross-check
}

export interface NormalizedEpisode {
  readonly canonicalId: string;           // lw:v1 episode ID (parent:season:episode)
  readonly providerCode: string;
  readonly nativeKey: string;             // parent series nativeKey
  readonly season: number;
  readonly episode: number;
  readonly title?: string;
}

export interface NormalizedStream {
  readonly canonicalId: string;           // parent series canonical ID
  readonly providerCode: string;
  readonly nativeKey: string;
  readonly season?: number;
  readonly episode?: number;
  readonly name?: string;
  readonly url: string;
  readonly behaviorHints?: { readonly notWebReady?: boolean; readonly proxyHeaders?: unknown };
}
```

## 6. Exact Gateway Operation Contracts

Gateway entry points (all async, all use the single consistent `GatewayResult<T>` outcome contract from §5.7):

```ts
class ProviderGateway {
  getCatalog(request: CatalogRequest, providerCode: string, signal: AbortSignal): Promise<GatewayResult<readonly NormalizedCatalogItem[]>>;
  getSearch(request: SearchRequest, providerCode: string, signal: AbortSignal): Promise<GatewayResult<readonly NormalizedSearchItem[]>>;
  getMetadata(request: SeriesSubjectRequest, signal: AbortSignal): Promise<GatewayResult<NormalizedMetadata>>;
  getEpisodes(request: SeriesSubjectRequest, signal: AbortSignal): Promise<GatewayResult<readonly NormalizedEpisode[]>>;
  getStreams(request: StreamsSubjectRequest, signal: AbortSignal): Promise<GatewayResult<readonly NormalizedStream[]>>;
}
```

Repository access inside the gateway is synchronous (verified F5) — no `await` on repository calls.

### 6.1 Catalog (collection op; **no canonical series ID required**)

Request: `CatalogRequest { type, catalogId, extras? }`. The `catalogId` is a provider-native collection id; it is **not** resolved against canonical IDs.

Flow:
1. Normalize `providerCode` (from argument). Trusted context via registry: absent → `denied: unknown_provider`.
2. Capability check: `adapter.catalogProvider` present? absent → `denied: unsupported_capability`.
3. Policy check: entry for (`providerCode`, `"catalog"`)? absent → `denied: missing_trust_policy`.
4. `adapter.catalogProvider.listCatalog(request, signal)`; adapter throw/reject → `failed: operation_error`; abort → `failed: cancellation`.
5. Structural validation of `RawCatalogResult`: every item is a `RawCatalogItem` (no `id`, no trust fields); total item count ≤ `CATALOG_PAGE_SIZE` (100) else `denied: invalid_response`. Zero items is a valid `completed` (do not encode any "empty" denial — the previous `empty_provider_result` semantics are removed).
6. M3 evaluation per item via `filterCatalogItems` semantics: each candidate must independently evaluate to `ALLOW`; non-ALLOW items are excluded (not a gateway denial — per-item filtering, consistent with existing `filterCatalogItems`).
7. Completed with normalized items + provenance (operation `"catalog"`; `subjectCanonicalId` is `null` for collection/catalog operations, `parentCanonicalId` `null`).

### 6.2 Search (collection op; no canonical series ID required)

Request: `SearchRequest { type, catalogId, query }`. `query` must pass `validateSearchQuery` (already enforced at route level; the gateway re-validates).

Flow:
1-3. Same as catalog (providerCode, capability `"search"`, policy entry).
4. `checkSearchPreflight` semantics: preflight gate must allow (preflight never authorizes items).
5. `adapter.searchProvider.search(request, signal)`; abort/throw → `failed: cancellation` / `failed: operation_error`.
6. Structural validation of `RawSearchResult`; per-item count ≤ bound (use same `CATALOG_PAGE_SIZE` bound for search pagination-less list).
7. M3 per-item filtering via `filterSearchItems` semantics.
8. Completed with normalized items + provenance (operation `"search"`).

### 6.3 Metadata

Request: `SeriesSubjectRequest { providerCode (trusted), nativeKey }`.

Flow:
1. Trusted context for `providerCode`; absent → `denied: unknown_provider`.
2. Capability check (`adapter.metadataProvider`); absent → `denied: unsupported_capability`.
3. Policy check; absent → `denied: missing_trust_policy`.
4. Inbound native→canonical: `idMappingRepository.getByProviderAndNativeKey(providerCode, nativeKey)`; `undefined` → `denied: identity_unmapped`.
5. Verify mapped record: `record.providerCode === providerCode` and `record.nativeKey === normalizeNativeKey(nativeKey)`; else `denied: identity_violation`.
6. Verify canonical: `record.id === buildSeriesId(providerCode, nativeKey)`; else `denied: identity_violation`.
7. `adapter.metadataProvider.fetchMetadata({ providerCode, nativeKey }, signal)`; abort/throw → `failed: cancellation` / `failed: operation_error`.
8. Validate `RawMetadataResult`: envelope identity evidence — if `envelope.providerCode` is present it must equal `providerCode` (trusted code), if `envelope.nativeSeriesKey` is present it must equal `record.nativeKey` (after `normalizeNativeKey` on the asserted value); mismatch → `denied: identity_violation`. `media` must be a `RawMetadata` (no `id`, no trust fields); forbidden fields → `denied: invalid_response`.
9. M3: build `SafetySourceInfo` with `trustLevel` from the policy entry only; evaluate metadata item (DTO cross-check + gate). Non-ALLOW → `denied: m3_rejected`.
10. Completed with `NormalizedMetadata` (canonicalId = `record.id`) + provenance (operation `"metadata"`, parentCanonicalId `null`).

### 6.4 Episodes

Request: `SeriesSubjectRequest { providerCode, nativeKey }`.

Flow:
1-3. Same as metadata (providerCode, capability `"episodes"`, policy).
4. Same identity resolution as metadata (native→canonical mapping for the parent series).
5. `adapter.episodesProvider.fetchEpisodes({ providerCode, nativeKey }, signal)`; abort/throw → `failed: cancellation` / `failed: operation_error`.
6. Validate `RawEpisodesResult`: envelope identity evidence (providerCode/nativeSeriesKey) must match trusted context and mapping (mismatch → `denied: identity_violation`); `items` validated as `RawEpisodeItem`s (no `id`, no trust fields); season/episode (if present) must satisfy `assertEpisodeNumber` bounds (`MAX_SEASON_NUMBER`, `MAX_EPISODE_NUMBER`); violation → `denied: invalid_response`.
7. M3 per-episode filtering via `filterSafeEpisodes` semantics: parent series decision AND each episode independently must be ALLOW; non-ALLOW episodes excluded; if no safe episodes remain, the series is excluded (existing fail-closed behavior, `src/safety/enforcers.ts:286-391`).
8. Completed with normalized episodes (each canonical episode ID derived positionally via `buildEpisodeId(providerCode, nativeKey, season, episode)` where season/episode are the item-declared position) + provenance (operation `"episodes"`, parentCanonicalId = series canonicalId).

**Episode identity note:** episode IDs are derived positionally; there is **no persisted episode mapping** (F9). The parent series native key is the only identity key for episodes.

### 6.5 Streams

Request: `StreamsSubjectRequest { providerCode, nativeKey, season?, episode? }`.

Flow — ordering is specified in §10; summary:
1. Trusted context + capability `"streams"` + policy entry (same as metadata, plus season/episode bounds validation).
2. Identity resolution (native→canonical for parent series) as in metadata.
3. **Pre-resolution/pre-call authorization** (§10): parent series M3 evaluation must be ALLOW **before** any provider call.
4. `adapter.streamsProvider.fetchStreams(request, signal)`; abort/throw → `failed: cancellation` / `failed: operation_error`.
5. Validate `RawStreamsResult`: envelope identity evidence (providerCode/nativeSeriesKey/season/episode) must match trusted context, mapping, and request position (mismatch → `denied: identity_violation`); `items` validated as `RawStreamItem`s (no `id`, no trust fields); invalid → `denied: invalid_response`.
6. **Post-response reauthorization** (§10): identity + parent/episode M3 re-evaluation; non-ALLOW → streams not exposed (denied `m3_rejected` or filtered).
7. `filterStreams` is used only as a post-response filter helper, **never** as preflight authorization.

## 7. Identity and Trust Flows

### 7.1 Identifier namespaces (do not compare across namespaces)

| Namespace | Meaning | Owner | Validation |
| :--- | :--- | :--- | :--- |
| Provider-native series key | The provider's own stable content identifier (e.g. slug/numeric ID), after `normalizeNativeKey` | Provider (untrusted) → normalized by gateway | `normalizeNativeKey` (F3) |
| Canonical series ID (`lw:v1:...`) | `lw:v1:{providerCode}:{contentKey}` derived from hash | Gateway only, via `buildSeriesId` | `parseAddonId` (F4) |
| Canonical episode ID | `lw:v1:{providerCode}:{contentKey}:s{n}:e{m}` | Gateway only, via `buildEpisodeId` | `parseAddonId` (F4) |
| `metaId` (adapter envelope assertion) | Adapter-claimed native series key in `RawMetadataEnvelope.nativeSeriesKey` — treated as **provider-native namespace** (untrusted evidence, not a distinct namespace of its own) | Adapter | `normalizeNativeKey`, then compared **only** against `mapping.nativeKey` |

**Hard rule:** a native key is never compared against a canonical `lw:v1` ID, and a canonical ID is never treated as a native key. Comparisons allowed:
- native ↔ native (both normalized via `normalizeNativeKey`)
- canonical ↔ canonical (both derived via `buildSeriesId`/`buildEpisodeId` or parsed via `parseAddonId`)

### 7.2 Identity resolution directions

- **Inbound** (adapter/native → canonical): `idMappingRepository.getByProviderAndNativeKey(rawProviderCode, rawNativeKey)` (F7) — the gateway normalizes both args (the repository re-normalizes internally too) and receives `IdMappingRecord | undefined`. Used for metadata/episodes/streams subject resolution.
- **Outbound** (canonical → native): `idMappingRepository.getById(rawId)` (F6) — episode IDs resolve to their **parent series** mapping row; the native key returned is the series native key. Used when a canonical ID (e.g. from a handler in M5) must be turned into a provider-native subject key.
- **Creation** (first contact): `idMappingRepository.saveOrGetSeriesMapping({ providerCode, nativeKey, safetyStatus: "UNKNOWN" })` (F8) — idempotent create-or-reuse; collisions refuse overwrite with `IdCollisionError`. The gateway **never** persists a classifier verdict into `safety_status`; `safety_status` writes remain exclusively the denylist repository's atomic sync (`REJECT` on deny, `UNKNOWN` on remove).

### 7.3 Unmapped and conflicting identities

- Unmapped inbound native identity (`getByProviderAndNativeKey` → `undefined`): operation is `denied: identity_unmapped`. The gateway never "guesses" a missing mapping and never derives a canonical ID without a persisted mapping for subject-anchored operations (metadata/episodes/streams). Collection operations (catalog/search) assign IDs to *item* results only via mapping creation (§7.4) and never require a pre-existing subject mapping.
- Conflicting identity evidence (envelope assertion ≠ trusted context; envelope native key ≠ `mapping.nativeKey`; derived canonical ID ≠ `mapping.id`): operation is `denied: identity_violation`. Fail closed; no partial items.
- Duplicate native identities: two distinct native keys normalizing to the same canonical ID, or the same native key claimed under two provider codes, are refused by the repository (`IdCollisionError`, F8); the gateway maps that to `failed: repository_error` and surfaces no native key material in errors/logs.

### 7.4 Mapping creation boundaries (persistence)

- Only **series** mappings are created (episode IDs cannot be stored — F9).
- Creation is performed by the gateway **only** during catalog/search normalization, after structural validation and M3 per-item filtering pass, for each accepted item's native key: `saveOrGetSeriesMapping({ providerCode: trustedCode, nativeKey: normalized, safetyStatus: "UNKNOWN" })`. This makes canonical IDs resolvable for later metadata/episodes/streams operations.
- Subject-anchored operations (metadata/episodes/streams) **read** mappings only; they never create them.
- No database schema change; no migration (constraint §2/F18 — DB layer untouched by B1+B2).

### 7.5 Trust flow (host-controlled, not adapter-controlled)

1. The host registers providers in a `TrustedProviderRegistry` with an explicit trusted code (`normalizeProviderCode`-validated), capability set, and a `PolicyEntry { trustTier }`.
2. `ProviderAdapter.code` is **ignored** as an identity source. The gateway's trusted code comes exclusively from the registration context. If an adapter's `code` differs from its registered trusted code, the registration is rejected at registration time (duplicate-check + mismatch-check).
3. The gateway constructs `SafetySourceInfo` itself: `{ providerCode: trustedCode, nativeKey: mapping.nativeKey, trustLevel: policyEntry.trustTier }`. Adapter-supplied trust material never reaches the safety input; raw DTOs may carry taxonomy/text/flags evidence only.
4. Missing policy entry is **never** interpreted as "trust = unknown, proceed": it is `denied: missing_trust_policy` (a registration/composition integrity failure). "Unknown" trust is an explicit `PolicyEntry.trustTier` value that the operator can set deliberately; it behaves as M3 already does (fail-closed posture, F11).
5. Unregistered provider (`unknown_provider`), unsupported capability, and disabled capability are distinct denial reasons — no ambiguity and no shared "empty" reason.

## 8. Runtime Immutability Strategy

- **`Object.freeze(new Map())` is NOT runtime immutability** — the Map's contents stay mutable. The trust policy therefore uses a **closure-owned** `Map` that is never exported; the public `ProviderTrustPolicy` object exposes only `lookupPolicyEntry(providerCode, capability)` and a `defaultTrustLevel()` getter. Entries are frozen at construction; lookups return frozen `PolicyEntry` values (or fresh frozen copies).
- Input handling uses `Object.hasOwn(obj, key)` (no `obj[key]`-style prototype-inheriting lookups) when validating raw record-shaped inputs, so `__proto__`, `constructor`, `toString`, and `hasOwnProperty` keys are handled as ordinary (rejected) data rather than traversing the prototype chain. Provider codes are additionally constrained by `normalizeProviderCode`'s `^[a-z0-9]{1,32}$` regex (F2), which structurally rejects all such keys.
- Duplicate normalized keys are rejected: two registrations/policy entries whose codes normalize identically (e.g. `"HV"` vs `"hv"`) must throw `ValidationError` at construction — normalization happens before the duplicate check, so the check operates on canonical keys.
- The **default trust level is validated** exactly like per-entry values (must be one of `verified_adult | standard | untrusted | unknown`).
- Constructed policy/registry/provenance objects never mutate their inputs: inputs are read once, copied into frozen internal values, and the caller's original objects are never modified.
- Provenance records: `Object.freeze` on the record (all fields are primitives; no nested arrays/objects remain after the `reasonCodes` removal — §5.6). Any nested `behaviorHints`-like structures in *normalized stream payloads* are not provenance and are out of scope.
- The empty provider registry (`createEmptyProviderRegistry()`) should be hardened with `Object.freeze` so the registry object cannot gain properties at runtime; `list()` continues to return an empty array.

## 9. Error/Result Contract

No HTTP behavior changes occur in B1+B2 (no handler/router integration). The gateway's outcome contract (§5.7) is consumed by M5 wiring; B1+B2 defines only the in-gateway mapping.

**One consistent outcome type** (`GatewayResult<T>`, §5.7); no ambiguous reason codes such as the removed `empty_provider_result`. Zero items in a `completed` outcome is valid success — provider availability (items returned) and safety authorization (M3 ALLOW) are separate concepts and never collapsed.

**Denial vs failure** (testable distinction):
- `denied` reasons → configuration/identity/policy or M3 rejection; mapped by handlers at M5 to existing fail-closed behavior (empty bodies / existing 404 stubs per existing route contracts). No raw native keys, URLs, or provider payloads in messages.
- `failed` reasons → invocation/runtime errors (`operation_error`, `cancellation`, `repository_error`); never silently converted to empty HTTP 200 at the gateway boundary; mapped by existing HTTP error contracts (`InternalError` 500, etc.) at M5.

**Provenance attachment:** only `completed` outcomes carry a `ProvenanceRecord`. Denied/failed outcomes carry none.

## 10. Stream Authorization Sequence

**B1+B2 defines the contract for the `StreamsProvider.fetchStreams` capability and its gateway ordering. Operational invocation of `fetchStreams` by the gateway remains deferred — there is no adapter to call in B1+B2, and M3 alone cannot produce a pre-call ALLOW for an episode-specific stream without invoking stream retrieval (§10.5).**

### 10.1 Ordering (defined here; exercised when invoked)

1. **Trusted context:** `providerCode` → registry → `TrustedProviderContext`; absent → `denied: unknown_provider`.
2. **Capability check:** `adapter.streamsProvider` present? absent → `denied: unsupported_capability`.
3. **Policy check:** entry for (`providerCode`, `"streams"`)? absent → `denied: missing_trust_policy`.
4. **Identity resolution:** `getByProviderAndNativeKey(providerCode, nativeKey)`; missing → `denied: identity_unmapped`. Verify mapping providerCode/nativeKey consistency → `denied: identity_violation` on mismatch; verify `record.id === buildSeriesId(providerCode, nativeKey)`.
5. **Pre-resolution authorization:** M3 evaluation of the parent series context (`evaluateStreamAccess`-equivalent preflight on `boundary: "streams"` subject = series canonical ID, with injected `SafetySourceInfo`) must return **ALLOW**. `UNKNOWN` or `REJECT` blocks before any provider call — **no provider invocation, no stream locators/URLs may be exposed**.
6. **Provider call:** `adapter.streamsProvider.fetchStreams(request, signal)`; abort → `failed: cancellation`; throw → `failed: operation_error`.
7. **Post-response structural validation:** `RawStreamsResult` items are `RawStreamItem`s (no `id`, no trust fields); envelope `providerCode`/`nativeSeriesKey`/`season`/`episode` assertions must match trusted context, mapping, and request position (mismatch → `denied: identity_violation`).
8. **Post-response reauthorization:** M3 stream re-evaluation on the response subject context (series + episode). Non-ALLOW → streams not exposed (`denied: m3_rejected`).
9. Only after both authorizations may streams be exposed; returned items never exceed item bounds; zero items is valid `completed` (not an authorization signal).

### 10.2 `filterStreams()` limitation (verified)

`filterStreams()` (`src/safety/enforcers.ts:453-470`) calls `evaluateStreamAccess()` and returns `streams` if allowed else `[]`. Its output **length proves nothing** about pre-flight authorization; the gateway must not infer safety from output length (previous finding). B1+B2 keeps `filterStreams()` as a post-response helper only.

### 10.3 State-change behavior

If trust level, identity mapping, or denylist state changes between pre-call authorization and post-response reauthorization, the **post-response** evaluation governs exposure. A denied state at any earlier step short-circuits (no subsequent provider call). A change after pre-call but before post-response is detected at post-response (M3 re-evaluation reads current DB state synchronously).

### 10.4 Episodic limitation (honest)

Episode-scoped pre-flight evidence cannot be obtained without knowing the season/episode subject identity AND evaluating it — which itself is identity evidence the adapter would supply. Because adapters cannot assert authoritative identity (§7.5), B1+B2 cannot authoritatively ALLOW an episode-specific stream call pre-call without adapter evidence that B1+B2 forbids adapters from claiming. Therefore operational `StreamsProvider.fetchStreams` invocation is deferred to M5; B1+B2 ships the interface and gateway contract only (§11.C).

## 11. Test Plan with Adversarial Cases

**Baseline:** 16 test files / 91 `test()` declarations must pass unchanged (F19). New file `tests/providers.test.mjs` adds Category A and Category B tests only — no mocks/fixtures/test doubles (constraint).

### Category A — genuinely possible (empty registry + real components, no doubles)
- Empty registry: `list()` returns `[]`; `get(any)` returns `undefined`.
- Unknown provider: gateway lookup for any code → `unknown_provider` denial path.
- Missing policy entry: `lookupPolicyEntry(code, capability)` returns `undefined` for an unregistered capability → `missing_trust_policy` denial path.
- Disabled capability: a policy entry with `enabled: false` yields `denied: capability_disabled`; a policy entry with `enabled: true` and no valid `trustTier` is rejected at policy construction.
- Adapter/registration code mismatch: registration where `normalizeProviderCode(adapter.code)` ≠ registered trusted code throws `ValidationError`.
- Invalid provider code: `normalizeProviderCode` rejects `__proto__`, `constructor`, `toString`, uppercase, symbols, >32 chars.
- Invalid native key: `normalizeNativeKey` rejects empty, URLs, query strings, fragments, control chars; strips trailing slashes.
- Duplicate normalized keys: trust-policy construction rejects two entries whose codes normalize identically.
- Input mutation: policy inputs are never mutated; callers' objects unchanged after call.
- Provenance freeze: `Object.isFrozen(createProvenanceRecord(...))` is true; record properties cannot be reassigned.
- Identity resolution with real repository: `saveOrGetSeriesMapping` then `getByProviderAndNativeKey` returns the row; `getById` for an episode ID returns the parent series row; `getByProviderAndNativeKey` with mismatched pair returns `undefined`.
- New series mapping creation: `saveOrGetSeriesMapping` derives id via `buildSeriesId`; idempotent reuse returns `{ status: "existing" }`.
- Conflicting identity: `registerExplicitMapping` with mismatched id/nativeKey throws `ValidationError`; `saveOrGetSeriesMapping` collision → `IdCollisionError`.
- Trust default validation: `defaultTrustLevel` rejects values outside `SourceTrustLevel`.
- `hasOwn`-based input checks: an object `{ __proto__: { providerCode: "x" } }` is treated as lacking own `providerCode` (rejected as missing identity), never treated as having providerCode "x".

### Category B — pure validation/unit tests (direct function inputs, no adapters)
- Structural validation of raw DTOs: records containing forbidden fields (`id`, `trustLevel`, `isSafe`, `safetyVerdict`, `policyState`) are rejected; page count > `CATALOG_PAGE_SIZE` (100) rejected.
- Policy lookup behavior: registered capability returns its frozen entry; unknown provider → `undefined`; unknown capability under known provider → `undefined`.
- Canonical ID derivation: `buildSeriesId("hv","key")` is deterministic and not reversible; `buildEpisodeId` appends positional season/episode; `parseAddonId` parses episode→parent relationship.
- Unmapped identity: `getByProviderAndNativeKey("hv","nonexistent")` → `undefined` → denial path.
- Registry immutability: `Object.isFrozen(emptyRegistry)` true; `Object.isFrozen(registryEntry)` true.

### Category C — explicitly UNVERIFIED / DEFERRED (cannot be exercised under B1+B2 constraints)
- Gateway integration with an actual adapter capability call.
- Malformed adapter response propagated through gateway to `invalid_response`.
- M3 rejection **after** an adapter response (`m3_rejected`).
- Adapter operation error → `failed: operation_error`.
- Cancellation during adapter execution → `failed: cancellation`.
- Successful provider flow end-to-end.

No Category C case is claimed as gateway integration coverage. Each requires an adapter/fake provider (prohibited) or live provider integration (M4/M5).

## 12. M4 Compatibility Strategy

M4 (Mock Fixture Provider + Nuvio Smoke) happens **after** B1+B2. B1+B2 does not implement M4's fixture provider.

- Production trust policy at B1+B2 composition is `DEFAULT_PROVIDER_TRUST_POLICY`: `defaultTrustLevel: "unknown"`, zero policy entries. No provider is trusted by default; an unregistered provider resolves to `unknown_provider`.
- M4's fixture-only trust registration is constructed in the M4 test harness/composition root, **isolated from production policy**: a separate `ProviderTrustPolicy` instance with mock-only entries is built by the M4 harness and never referenced by the production `DEFAULT_PROVIDER_TRUST_POLICY` path. Production configuration never grants mock trust.
- Nuvio smoke/playback acceptance for M4 is untouched by B1+B2: no route behavior changes, no handler changes, no output schema changes.

## 13. Explicit Non-Goals

- No provider adapters, mocks, or fixtures in B1+B2.
- No live network, scraping, proxy, or SSRF work.
- No new dependencies; no database schema/migrations.
- No handler/router integration; no changes to `src/router.ts` or route handlers.
- No persistence of classifier verdicts into `safety_status` (denylist repository retains exclusivity).
- No reversibility of `lw:v1` IDs; no claim that IDs are reversible.
- No persisted episode mapping; no episode-native identity resolution.
- No `verified_adult` elevation from adapters; no trust inference from response length (`filterStreams()` output length is not a verdict).
- No `empty_provider_result` reason code.

## 14. Risks, Assumptions, and Unresolved Decisions

**Assumptions (flagged — not verified facts):**
- A1: `saveOrGetSeriesMapping` registration timing within the gateway flow (after successful validation, before M3 evaluation) — exact call site to be confirmed at M5 wiring.
- A2: Catalog/search item-cap equals `CATALOG_PAGE_SIZE` (100); separate bounds for other operations undefined.
- A3: HTTP status mapping for `failed` outcomes at M5 uses existing error contracts (`InternalError` 500 for `operation_error`/`repository_error`).
- A4: Episode-evidence requirement in streams: series assertion required (parent identity must be authoritative).

**Unresolved decisions (require user approval at implementation time):**
- D1: Whether `ProviderTrustPolicy` entries live in `src/providers/trust-policy.ts` as a compile-time exported frozen constant, or in a host composition file (avoids importing production policy into tests).
- D2: Whether provenance `createdAt` uses a passed-in clock (`now: () => Date`) for test determinism.
- D3: Exact C-category (M5) integration test harness design once adapters exist — not decided here.
- D4: The mock-trust isolation mechanism for M4 (module separation vs composition harness) is deferred to M4; B1+B2 only guarantees production default `unknown` is separable.

**Risk:** Category-C cases cannot be validated until M4/M5 adapters exist; denial-path coverage (A/B) is the maximum honest coverage B1+B2 can claim.

## 15. Acceptance Criteria

- B1+B2 compiles under existing `npm run typecheck` / `npm run build` conventions (zero new runtime dependencies).
- All 16 existing test files / 91 declarations pass unchanged.
- New `tests/providers.test.mjs` Category A/B tests pass; zero Category-C claims.
- Denial reasons are complete and distinct: `unknown_provider`, `unsupported_capability`, `capability_disabled`, `missing_trust_policy`, `identity_unmapped`, `identity_violation`, `invalid_response`, `m3_rejected`.
- Production trust default is `unknown`; adapter cannot set `trustLevel`/`verified_adult`/`is_safe`/policy state.
- Provenance records are deeply frozen and gateway-owned only.
- No route/handler behavior change; git working tree for `src/` unchanged except new B1+B2 files at implementation time.

## 16. Self-Audit Table (previous findings)

| # | Previous finding | Status | Evidence |
| :--- | :--- | :--- | :--- |
| 1 | Capability interface structure (flat, no self-nesting) | Resolved | §5.1: five flat interfaces + `ProviderAdapter` optional instances |
| 2 | Testing contradiction (A/B/C split) | Resolved | §11: Category A/B/C explicitly separated; C unverified |
| 3 | Stream authorization gap (filterStreams not enough) | Resolved | §10: pre-call ALLOW required before provider call; post-response reauthorization; M5 deferral honest |
| 4 | Episode identity contract | Resolved | §7: episode IDs derived positionally from parent series mapping; no persisted episode mapping (F9) |
| 5 | `empty_provider_result` contradiction | Resolved | Removed entirely (§2 F21, §5.7, §9); single `GatewayResult` type |
| 6 | Catalog/Search request contracts | Resolved | §6.1-6.2: collection ops require no canonical series ID |
| 7 | `metaId` vs `nativeKey` distinction | Resolved | §7.1 namespaces table: metaId is provider-native key compared only against `mapping.nativeKey` |
| 8 | Provenance reasonCodes deep-freeze | Resolved | §5.6: `reasonCodes` removed from provenance; record deep-frozen |
| 9 | Repository sync/async verification | Resolved | §2 F5: all methods synchronous (§5.8 gateway uses sync calls) |
| 10 | M4 mock trust isolation; production default `unknown` | Resolved | §12: production policy empty/default `unknown`; mock registry isolated at M4 |
| 11 | Trusted registration (host-controlled; adapter.code not trusted) | Resolved | §7.5; duplicate/mismatch rejection at registration |
| 12 | Trust ownership (unregistered/unsupported/disabled/missing-policy distinct) | Resolved | §5.7 case table; distinct denial reasons |
| 13 | Policy immutability (Object.freeze alone insufficient) | Resolved | §8: closure-owned Map, frozen entries, lookup-only API, duplicate normalized-key rejection |
| 14 | Identity resolution exact behavior | Resolved | §7.2-7.4: inbound/outbound/new mapping/creation boundaries cited |
| 15 | Response evidence distinctions | Resolved | §5.3/§7.1: raw DTOs untrusted; identity evidence vs canonical ID separate |
| 16 | Metadata semantics (`metaId`, native key, canonical ID, episode ID) | Resolved | §7.1 namespaces table |
| 17 | Gateway contracts (signatures/outcomes/errors) | Resolved | §5.7, §6 |
| 18 | M3 integration (fail-closed preserved; no verdict persistence) | Resolved | §7.2 creation boundaries; §10 pre/post M3 calls |
| 19 | Stream authorization ordering (pre/post + state change) | Resolved | §10.1-10.3 |
| 20 | Provenance fields + gateway-only creation | Resolved | §5.6 |
| 21 | Persistence boundaries | Resolved | §7.4 |
| 22 | M4 compatibility | Resolved | §12 |

---
**Document end.** Plan complete. No source code changes are included. Baseline remains `main` @ `02eaaba`.