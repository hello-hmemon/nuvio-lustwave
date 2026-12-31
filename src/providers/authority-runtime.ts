import { createHash, randomUUID } from "node:crypto";
import type {
  IdMappingRecord,
  IdMappingRepository,
  SaveMappingInput,
} from "../db/id-mapping-repository.js";
import type { SafetyDenylistRepository } from "../db/safety-denylist-repository.js";
import { BLOCKLIST_VERSION } from "../safety/blocklists.js";
import {
  createHostBoundSafetyAuthority,
  type HostBoundSafetyEvaluator,
  type HostEvaluationProvenance,
} from "../safety/classifier.js";
import { isValidOpaqueAuditRef } from "../utils/audit-ref.js";
import {
  CANONICAL_DOMAIN_TAGS,
  CanonicalizationError,
  sha256DomainTagHex,
} from "../utils/canonical-json.js";
import { DatabaseError, ValidationError } from "../utils/errors.js";
import {
  MAX_EPISODE_NUMBER,
  MAX_SEASON_NUMBER,
  buildEpisodeId,
  buildSeriesId,
  normalizeNativeKey,
  normalizeProviderCode,
} from "../utils/id-codec.js";
import type { Logger } from "../utils/logger.js";
import type {
  EligibilityBasis,
  EvidenceOrigin,
  LogicalOperation,
  SafetyBoundary,
  SafetyEpisodeInput,
  SafetyEvaluationInput,
  SafetySeriesSignals,
  SourceTrustLevel,
} from "../utils/safety-boundary.js";
import { validateSearchQuery } from "../search/index.js";
import {
  MAX_RAW_STREAMS_COUNT,
  MAX_RAW_URL_LENGTH,
  validateCatalogRequest,
  validateRawCatalogResult,
  validateRawEpisodesResult,
  validateRawMetadataResult,
  validateRawSearchResult,
  validateRawStreamsResult,
  validateSearchRequest,
  validateSeriesSubjectRequest,
  validateStreamsSubjectRequest,
  type CatalogRequest,
  type InternalMetadataFetchRequest,
  type NormalizedCatalogItem,
  type NormalizedEpisode,
  type NormalizedMetadata,
  type NormalizedStream,
  type RawCatalogItem,
  type RawCatalogResult,
  type RawContentFlags,
  type RawEpisodesResult,
  type RawMetadataResult,
  type RawSearchResult,
  type RawStreamsResult,
  type SearchRequest,
  type SeriesSubjectRequest,
  type StreamsSubjectRequest,
} from "./contracts.js";
import type { ProviderAdapter } from "./index.js";
import type { ProviderTrustPolicy } from "./trust-policy.js";
import { assertValidPolicyVersion } from "./trust-policy.js";
import type {
  TrustedProviderContext,
  TrustedProviderRegistry,
} from "./trusted-registry.js";

// =============================================================================
// Module-load built-in captures (defense-in-depth, §5.2, R10-C3, A2)
// =============================================================================

const nativeFreeze = Object.freeze;
const nativeDefineProperty = Object.defineProperty;
const nativeGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const nativeGetPrototypeOf = Object.getPrototypeOf;
const nativeOwnKeys = Reflect.ownKeys;
const nativeHasOwn = Object.hasOwn;
const nativeReflectApply = Reflect.apply;
const nativeWeakMapGet = WeakMap.prototype.get;
const nativeWeakMapSet = WeakMap.prototype.set;
const nativeWeakSetHas = WeakSet.prototype.has;
const nativeWeakSetAdd = WeakSet.prototype.add;
const nativeMapGet = Map.prototype.get;
const nativeMapSet = Map.prototype.set;
const nativeMapHas = Map.prototype.has;
const nativeIsArray = Array.isArray;
const nativeIsSafeInteger = Number.isSafeInteger;
const nativeIsFinite = Number.isFinite;
const nativeDateGetTime = Date.prototype.getTime;
const nativePromiseRace = Promise.race.bind(Promise);
const nativePromiseThen = Promise.prototype.then;
const nativeURL = URL;
const nativeAbortedGetter = nativeGetOwnPropertyDescriptor(
  AbortSignal.prototype,
  "aborted",
)?.get;
const nativeAddEventListener = EventTarget.prototype.addEventListener;
const nativeRemoveEventListener = EventTarget.prototype.removeEventListener;
const nativeObjectPrototype = Object.prototype;
const nativeArrayPrototype = Array.prototype;

// =============================================================================
// Constants & Exported Ambient Opaque Handle Types (§6.1, §6.2)
// =============================================================================

export const DEFAULT_PROOF_TTL_MS = 30_000;

export declare const sealedPayloadBrand: unique symbol;
export interface SealedPayloadHandle<T> {
  readonly [sealedPayloadBrand]: T;
}

export declare const parentLinkageBrand: unique symbol;
export interface ParentLinkageHandle {
  readonly [parentLinkageBrand]: "parent_linkage";
}

// Module-private handle classes — NEVER exported.
class InternalSealedHandle {
  readonly #opaque = true;
  constructor() {
    nativeFreeze(this);
    void this.#opaque;
  }
}

class InternalParentLinkageHandle {
  readonly #opaque = true;
  constructor() {
    nativeFreeze(this);
    void this.#opaque;
  }
}

export type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer U)[]
    ? readonly DeepReadonly<U>[]
    : T extends object
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T;

export type SealingPhase =
  | "catalog_item"
  | "search_item"
  | "metadata"
  | "episode_item"
  | "stream_item";

export type GatewayDenialReason =
  | "invalid_request"
  | "runtime_invalidated"
  | "missing_endpoint_binding"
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
  | "repository_error"
  | "clock_error"
  | "internal_error";

export type ReleaseRejectionReason =
  | "unknown_or_forged_handle"
  | "runtime_invalidated"
  | "cross_instance_handle"
  | "already_consumed"
  | "clock_skew"
  | "expired"
  | "clock_error"
  | "invalid_hint"
  | "hint_mismatch"
  | "context_mismatch"
  | "policy_version_mismatch"
  | "coordinates_mismatch"
  | "digest_mismatch"
  | "raw_digest_mismatch"
  | "parent_linkage_invalid"
  | "invalid_evidence_origin"
  | "metadata_transfer_forbidden"
  | "batch_summary_non_authorizing";

export interface AuthorizedItemProvenance {
  readonly providerCode: string;
  readonly operation: LogicalOperation;
  readonly boundary: SafetyBoundary;
  readonly phase: SealingPhase;
  readonly endpointId: string;
  readonly categoryId: string | null;
  readonly subjectCanonicalId: string;
  readonly parentCanonicalId: string | null;
  readonly season: number | null;
  readonly episode: number | null;
  readonly policyVersion: string;
  readonly blocklistVersion: string;
  readonly eligibilityBasis: EligibilityBasis;
  readonly evidenceOrigin: EvidenceOrigin;
  readonly sourceScopeRef: string | null;
  readonly approvalRef: string | null;
  readonly trustLevelSnapshot: SourceTrustLevel;
  readonly freshPostflight: boolean;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
}

export interface AuthorizedItemEnvelope<T> {
  readonly handle: SealedPayloadHandle<T>;
  readonly provenance: AuthorizedItemProvenance;
}

export interface BatchSummaryProvenance {
  readonly authorizing: false;
  readonly providerCode: string;
  readonly operation: LogicalOperation;
  readonly acceptedCount: number;
  readonly rejectedCount: number;
  readonly policyVersion: string;
  readonly blocklistVersion: string;
}

export interface GatewayCompletedBatch<T> {
  readonly status: "completed";
  readonly items: readonly AuthorizedItemEnvelope<T>[];
  readonly batchSummary: BatchSummaryProvenance;
}

export interface GatewayCompletedItem<T> {
  readonly status: "completed";
  readonly item: AuthorizedItemEnvelope<T>;
  readonly batchSummary: BatchSummaryProvenance;
}

export interface GatewayDenied {
  readonly status: "denied";
  readonly reason: GatewayDenialReason;
}

export interface GatewayFailed {
  readonly status: "failed";
  readonly reason: GatewayFailureReason;
}

export type GatewayResult<T> = T | GatewayDenied | GatewayFailed;

export interface ReleaseSucceeded<T> {
  readonly status: "released";
  readonly payload: DeepReadonly<T>;
  readonly provenance: AuthorizedItemProvenance;
}

export interface ReleaseRejected {
  readonly status: "rejected";
  readonly reason: ReleaseRejectionReason;
}

export type ReleaseOutcome<T> = ReleaseSucceeded<T> | ReleaseRejected;

export interface StreamUrlPolicy {
  readonly allowedHttpHosts?: readonly string[];
}

export type HostEndpointBinding =
  | {
      readonly operation: "catalog" | "search";
      readonly type: string;
      readonly catalogId: string;
      readonly providerCode: string;
      readonly endpointId: string;
      readonly categoryId: string | null;
    }
  | {
      readonly operation: "metadata";
      readonly providerKey: string;
      readonly providerCode: string;
      readonly endpointId: string;
      readonly categoryId: string | null;
    }
  | {
      readonly operation: "episodes" | "streams";
      readonly providerKey: string;
      readonly providerCode: string;
      readonly endpointId: string;
      readonly categoryId: string | null;
      readonly metadataEndpointId: string;
      readonly metadataCategoryId: string | null;
    };

export interface AppAuthorityHostOptions {
  readonly registry: TrustedProviderRegistry;
  readonly trustPolicy: ProviderTrustPolicy;
  readonly idMappingRepository: IdMappingRepository;
  readonly denylistRepository: SafetyDenylistRepository;
  readonly bindings: readonly HostEndpointBinding[];
  readonly logger?: Logger;
  readonly clock?: () => Date;
  readonly proofTtlMs?: number;
  readonly streamUrlPolicy?: StreamUrlPolicy;
}

export interface ProviderGatewayFacade {
  getCatalog(
    request: CatalogRequest,
    signal: AbortSignal,
  ): Promise<GatewayResult<GatewayCompletedBatch<NormalizedCatalogItem>>>;
  getSearch(
    request: SearchRequest,
    signal: AbortSignal,
  ): Promise<GatewayResult<GatewayCompletedBatch<NormalizedCatalogItem>>>;
  getMetadata(
    request: SeriesSubjectRequest,
    signal: AbortSignal,
  ): Promise<GatewayResult<GatewayCompletedItem<NormalizedMetadata>>>;
  getEpisodes(
    request: SeriesSubjectRequest,
    signal: AbortSignal,
  ): Promise<GatewayResult<GatewayCompletedBatch<NormalizedEpisode>>>;
  getStreams(
    request: StreamsSubjectRequest,
    signal: AbortSignal,
  ): Promise<GatewayResult<GatewayCompletedBatch<NormalizedStream>>>;
  releaseAuthorizedPayload<T>(
    handle: SealedPayloadHandle<T>,
    nonAuthoritativeHint?: unknown,
  ): ReleaseOutcome<T>;
}

export interface AppAuthorityHost {
  readonly policyVersion: string;
  readonly gateway: ProviderGatewayFacade;
  invalidate(): void;
  isActive(): boolean;
}

// =============================================================================
// Internal Record Interfaces (Module-Private, Stored Only in Closure WeakMaps)
// =============================================================================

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
  readonly subjectCanonicalId: string;
  readonly nativeKey: string;
  readonly decision: "ALLOW";
  readonly eligibilityBasis: EligibilityBasis;
  readonly sourceScopeRef: string | null;
  readonly approvalRef: string | null;
  readonly evidenceOrigin: "host_audited_scope" | "parent_series_evidence";
  readonly freshPostflight: boolean;
  readonly metadataDigest: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly consumable: false;
}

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
  readonly phase: SealingPhase;
  readonly endpointId: string;
  readonly categoryId: string | null;
  readonly subjectCanonicalId: string;
  readonly parentCanonicalId: string | null;
  readonly nativeKey: string;
  readonly season: number | null;
  readonly episode: number | null;
  readonly decision: "ALLOW";
  readonly eligibilityBasis: EligibilityBasis;
  readonly sourceScopeRef: string | null;
  readonly approvalRef: string | null;
  readonly evidenceOrigin: EvidenceOrigin;
  readonly trustLevelSnapshot: SourceTrustLevel;
  readonly freshPostflight: boolean;
  readonly parentLinkageHandle: ParentLinkageHandle | null;
  readonly rawItemDigest: string | null;
  readonly rawBatchDigest: string | null;
  readonly streamIndex: number | null;
  readonly rawStreamCount: number | null;
  readonly finalNormalizedDigest: string;
  readonly frozenPayload: DeepReadonly<T>;
  readonly provenance: AuthorizedItemProvenance;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  consumed: boolean;
}

// =============================================================================
// Pure Stateless Helpers (Directly Unit-Testable, Zero WeakMap Hooks)
// =============================================================================

const HEX_SHA256_REGEX = /^[0-9a-f]{64}$/;
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const MAX_SCOPE_TOKEN_LENGTH = 128;

const TRUST_RANK: Readonly<Record<SourceTrustLevel, number>> = nativeFreeze({
  untrusted: 0,
  unknown: 1,
  standard: 2,
  verified_adult: 3,
});

function moreRestrictiveTrust(
  a: SourceTrustLevel,
  b: SourceTrustLevel,
): SourceTrustLevel {
  return TRUST_RANK[a] <= TRUST_RANK[b] ? a : b;
}

function isValidScopeToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_SCOPE_TOKEN_LENGTH &&
    value === value.trim() &&
    !CONTROL_CHAR_REGEX.test(value)
  );
}

const VALID_OPERATIONS: ReadonlySet<string> = new Set([
  "catalog",
  "search",
  "metadata",
  "episodes",
  "streams",
]);

const VALID_ELIGIBILITY_BASES: ReadonlySet<string> = new Set([
  "audited_source_scope",
  "direct_item",
]);

const VALID_EVIDENCE_ORIGINS: ReadonlySet<string> = new Set([
  "host_audited_scope",
  "catalog_response",
  "search_response",
  "metadata_response",
  "parent_series_evidence",
]);

export interface EvidenceOriginTupleInput {
  readonly operation: unknown;
  readonly eligibilityBasis: unknown;
  readonly evidenceOrigin: unknown;
  readonly sourceScopeRef: unknown;
  readonly approvalRef: unknown;
}

export type EvidenceOriginCheckResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "invalid_evidence_origin" | "metadata_transfer_forbidden";
    };

/**
 * Closed runtime allowlist (§7, AT-40, AT-59, AT-60).
 * Accepts ONLY the exact 10 valid (operation, eligibilityBasis, evidenceOrigin,
 * sourceScopeRef, approvalRef) tuples with strict nullability and mutual exclusivity.
 */
export function isAllowedEvidenceOriginTuple(
  tuple: EvidenceOriginTupleInput,
): EvidenceOriginCheckResult {
  if (tuple === null || typeof tuple !== "object") {
    return { ok: false, reason: "invalid_evidence_origin" };
  }
  const { operation, eligibilityBasis, evidenceOrigin, sourceScopeRef, approvalRef } = tuple;

  if (typeof operation !== "string" || !VALID_OPERATIONS.has(operation)) {
    return { ok: false, reason: "invalid_evidence_origin" };
  }
  if (typeof eligibilityBasis !== "string" || !VALID_ELIGIBILITY_BASES.has(eligibilityBasis)) {
    return { ok: false, reason: "invalid_evidence_origin" };
  }
  if (typeof evidenceOrigin !== "string" || !VALID_EVIDENCE_ORIGINS.has(evidenceOrigin)) {
    return { ok: false, reason: "invalid_evidence_origin" };
  }

  // Metadata-response evidence must NEVER transfer into target operations.
  if (
    evidenceOrigin === "metadata_response" &&
    (operation === "episodes" || operation === "streams")
  ) {
    return { ok: false, reason: "metadata_transfer_forbidden" };
  }

  if (eligibilityBasis === "audited_source_scope") {
    if (
      evidenceOrigin !== "host_audited_scope" ||
      approvalRef !== null ||
      !isValidOpaqueAuditRef(sourceScopeRef)
    ) {
      return { ok: false, reason: "invalid_evidence_origin" };
    }
    return { ok: true };
  }

  // eligibilityBasis === "direct_item"
  if (sourceScopeRef !== null || !isValidOpaqueAuditRef(approvalRef)) {
    return { ok: false, reason: "invalid_evidence_origin" };
  }

  switch (operation) {
    case "catalog":
      return evidenceOrigin === "catalog_response"
        ? { ok: true }
        : { ok: false, reason: "invalid_evidence_origin" };
    case "search":
      return evidenceOrigin === "search_response"
        ? { ok: true }
        : { ok: false, reason: "invalid_evidence_origin" };
    case "metadata":
      return evidenceOrigin === "metadata_response"
        ? { ok: true }
        : { ok: false, reason: "invalid_evidence_origin" };
    case "episodes":
    case "streams":
      return evidenceOrigin === "parent_series_evidence"
        ? { ok: true }
        : { ok: false, reason: "invalid_evidence_origin" };
    default:
      return { ok: false, reason: "invalid_evidence_origin" };
  }
}

/**
 * Exact 1-to-1 phase -> operation -> boundary mapping (A5, AT-67).
 */
export function isAllowedPhaseOperationBoundary(
  phase: unknown,
  operation: unknown,
  boundary: unknown,
): boolean {
  switch (phase) {
    case "catalog_item":
      return operation === "catalog" && boundary === "catalog";
    case "search_item":
      return operation === "search" && boundary === "search";
    case "metadata":
      return operation === "metadata" && boundary === "metadata";
    case "episode_item":
      return operation === "episodes" && boundary === "episodes";
    case "stream_item":
      return operation === "streams" && boundary === "streams";
    default:
      return false;
  }
}

export interface ParentLinkageValidationInput {
  readonly runtimeInstanceId: string;
  readonly gatewayInstanceId: string;
  readonly policyInstanceId: string;
  readonly registryInstanceId: string;
  readonly policyVersion: string;
  readonly blocklistVersion: string;
  readonly providerCode: string;
  readonly operation: unknown;
  readonly endpointId: string;
  readonly categoryId: string | null;
  readonly subjectCanonicalId: string;
  readonly nativeKey: string;
  readonly decision: unknown;
  readonly eligibilityBasis: unknown;
  readonly sourceScopeRef: unknown;
  readonly approvalRef: unknown;
  readonly evidenceOrigin: unknown;
  readonly freshPostflight: boolean;
  readonly consumable: unknown;
}

export interface ChildLinkageValidationInput {
  readonly runtimeInstanceId: string;
  readonly gatewayInstanceId: string;
  readonly policyInstanceId: string;
  readonly registryInstanceId: string;
  readonly policyVersion: string;
  readonly blocklistVersion: string;
  readonly providerCode: string;
  readonly operation: unknown;
  readonly phase: unknown;
  readonly endpointId: string;
  readonly categoryId: string | null;
  readonly subjectCanonicalId: string;
  readonly parentCanonicalId: string | null;
  readonly nativeKey: string;
  readonly season: number | null;
  readonly episode: number | null;
  readonly eligibilityBasis: unknown;
  readonly sourceScopeRef: unknown;
  readonly approvalRef: unknown;
  readonly evidenceOrigin: unknown;
  readonly freshPostflight: boolean;
}

export interface AuthorityIds {
  readonly runtimeInstanceId: string;
  readonly gatewayInstanceId: string;
  readonly policyInstanceId: string;
  readonly registryInstanceId: string;
}

export interface ExpectedVersions {
  readonly policyVersion: string;
  readonly blocklistVersion: string;
}

export type ParentChildLinkageResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason:
        | "cross_instance_handle"
        | "policy_version_mismatch"
        | "parent_linkage_invalid"
        | "invalid_evidence_origin"
        | "metadata_transfer_forbidden"
        | "coordinates_mismatch";
    };

/**
 * Pure stateless parent/child linkage validator (P1-R9-1, P1-R9-2, AT-51..AT-58, AT-61).
 */
export function validateParentChildLinkage(
  linkage: ParentLinkageValidationInput,
  child: ChildLinkageValidationInput,
  authorityIds: AuthorityIds,
  expectedVersions: ExpectedVersions,
): ParentChildLinkageResult {
  // 1. All 4 runtime/authority instance IDs
  if (
    linkage.runtimeInstanceId !== authorityIds.runtimeInstanceId ||
    child.runtimeInstanceId !== authorityIds.runtimeInstanceId ||
    linkage.gatewayInstanceId !== authorityIds.gatewayInstanceId ||
    child.gatewayInstanceId !== authorityIds.gatewayInstanceId ||
    linkage.policyInstanceId !== authorityIds.policyInstanceId ||
    child.policyInstanceId !== authorityIds.policyInstanceId ||
    linkage.registryInstanceId !== authorityIds.registryInstanceId ||
    child.registryInstanceId !== authorityIds.registryInstanceId
  ) {
    return { ok: false, reason: "cross_instance_handle" };
  }

  // 2. Policy & blocklist versions
  if (
    linkage.policyVersion !== expectedVersions.policyVersion ||
    child.policyVersion !== expectedVersions.policyVersion ||
    linkage.blocklistVersion !== expectedVersions.blocklistVersion ||
    child.blocklistVersion !== expectedVersions.blocklistVersion
  ) {
    return { ok: false, reason: "policy_version_mismatch" };
  }

  // 3. Non-consumable ALLOW postflight flags
  if (
    linkage.consumable !== false ||
    linkage.decision !== "ALLOW" ||
    linkage.freshPostflight !== true ||
    child.freshPostflight !== true
  ) {
    return { ok: false, reason: "parent_linkage_invalid" };
  }

  // 4. Target operation only
  if (
    (linkage.operation !== "episodes" && linkage.operation !== "streams") ||
    linkage.operation !== child.operation
  ) {
    return { ok: false, reason: "parent_linkage_invalid" };
  }

  // 5. Closed origin allowlist on both parent and child (checks nullability, mutual exclusivity, metadata transfer)
  const parentOriginCheck = isAllowedEvidenceOriginTuple({
    operation: linkage.operation,
    eligibilityBasis: linkage.eligibilityBasis,
    evidenceOrigin: linkage.evidenceOrigin,
    sourceScopeRef: linkage.sourceScopeRef,
    approvalRef: linkage.approvalRef,
  });
  if (!parentOriginCheck.ok) {
    return parentOriginCheck;
  }
  const childOriginCheck = isAllowedEvidenceOriginTuple({
    operation: child.operation,
    eligibilityBasis: child.eligibilityBasis,
    evidenceOrigin: child.evidenceOrigin,
    sourceScopeRef: child.sourceScopeRef,
    approvalRef: child.approvalRef,
  });
  if (!childOriginCheck.ok) {
    return childOriginCheck;
  }

  // 6. Host binding equality (strict categoryId === incl. null === null)
  if (
    linkage.providerCode !== child.providerCode ||
    linkage.endpointId !== child.endpointId ||
    linkage.categoryId !== child.categoryId
  ) {
    return { ok: false, reason: "parent_linkage_invalid" };
  }

  // 7. Eligibility basis, evidence origin, and exact authorization reference equality
  if (
    linkage.eligibilityBasis !== child.eligibilityBasis ||
    linkage.evidenceOrigin !== child.evidenceOrigin ||
    linkage.sourceScopeRef !== child.sourceScopeRef ||
    linkage.approvalRef !== child.approvalRef
  ) {
    return { ok: false, reason: "parent_linkage_invalid" };
  }

  // 8. Parent series subject identity equality
  if (
    typeof child.parentCanonicalId !== "string" ||
    child.parentCanonicalId.length === 0 ||
    linkage.subjectCanonicalId !== child.parentCanonicalId ||
    linkage.nativeKey !== child.nativeKey
  ) {
    return { ok: false, reason: "parent_linkage_invalid" };
  }

  // 9. Exact child episode phase & coordinates
  if (child.phase !== "episode_item" && child.phase !== "stream_item") {
    return { ok: false, reason: "coordinates_mismatch" };
  }
  if (
    typeof child.season !== "number" ||
    !nativeIsSafeInteger(child.season) ||
    child.season < 0 ||
    child.season > MAX_SEASON_NUMBER ||
    typeof child.episode !== "number" ||
    !nativeIsSafeInteger(child.episode) ||
    child.episode < 0 ||
    child.episode > MAX_EPISODE_NUMBER
  ) {
    return { ok: false, reason: "coordinates_mismatch" };
  }

  let expectedSeriesId: string;
  let expectedEpisodeId: string;
  try {
    expectedSeriesId = buildSeriesId(child.providerCode, child.nativeKey);
    expectedEpisodeId = buildEpisodeId(
      child.providerCode,
      child.nativeKey,
      child.season,
      child.episode,
    );
  } catch {
    return { ok: false, reason: "coordinates_mismatch" };
  }

  if (
    child.parentCanonicalId !== expectedSeriesId ||
    child.subjectCanonicalId !== expectedEpisodeId ||
    child.subjectCanonicalId === child.parentCanonicalId
  ) {
    return { ok: false, reason: "coordinates_mismatch" };
  }

  return { ok: true };
}

/**
 * Pure stateless validator for mint-time raw stream binding metadata (AT-28, P3-4, N-4).
 */
export function validateRawStreamBindingMetadata(meta: {
  readonly rawItemDigest: string | null;
  readonly rawBatchDigest: string | null;
  readonly streamIndex: number | null;
  readonly rawStreamCount: number | null;
}): boolean {
  if (meta === null || typeof meta !== "object") {
    return false;
  }
  const { rawItemDigest, rawBatchDigest, streamIndex, rawStreamCount } = meta;
  if (typeof rawItemDigest !== "string" || !HEX_SHA256_REGEX.test(rawItemDigest)) {
    return false;
  }
  if (typeof rawBatchDigest !== "string" || !HEX_SHA256_REGEX.test(rawBatchDigest)) {
    return false;
  }
  if (
    typeof rawStreamCount !== "number" ||
    !nativeIsSafeInteger(rawStreamCount) ||
    rawStreamCount < 1 ||
    rawStreamCount > MAX_RAW_STREAMS_COUNT
  ) {
    return false;
  }
  if (
    typeof streamIndex !== "number" ||
    !nativeIsSafeInteger(streamIndex) ||
    streamIndex < 0 ||
    streamIndex >= rawStreamCount
  ) {
    return false;
  }
  return true;
}

export type StreamUrlValidationResult =
  | { readonly ok: true; readonly normalizedUrl: string }
  | { readonly ok: false };

/**
 * Post-ALLOW final stream URL validation & normalization (A2, AT-65).
 * HTTPS allowed by default; HTTP only via explicit host-configured allowedHttpHosts.
 * Rejects unsupported schemes, literal control chars, empty/oversized URLs, and userinfo.
 * Never logs or echoes raw URL strings.
 */
export function validateFinalStreamUrl(
  rawUrl: unknown,
  urlPolicy?: StreamUrlPolicy,
): StreamUrlValidationResult {
  if (typeof rawUrl !== "string") {
    return { ok: false };
  }
  if (
    rawUrl.length === 0 ||
    rawUrl.length > MAX_RAW_URL_LENGTH ||
    rawUrl.trim().length === 0 ||
    CONTROL_CHAR_REGEX.test(rawUrl)
  ) {
    return { ok: false };
  }

  let parsed: URL;
  try {
    parsed = new nativeURL(rawUrl);
  } catch {
    return { ok: false };
  }

  if (parsed.hostname.length === 0) {
    return { ok: false };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false };
  }

  if (parsed.protocol === "https:") {
    return { ok: true, normalizedUrl: parsed.href };
  }

  if (parsed.protocol === "http:") {
    const allowedHosts = urlPolicy?.allowedHttpHosts;
    if (allowedHosts !== undefined && allowedHosts.length > 0) {
      const hostnameLower = parsed.hostname.toLowerCase();
      for (const allowed of allowedHosts) {
        if (typeof allowed === "string" && allowed.toLowerCase() === hostnameLower) {
          return { ok: true, normalizedUrl: parsed.href };
        }
      }
    }
    return { ok: false };
  }

  return { ok: false };
}

/**
 * Native AbortSignal brand check using module-load-captured getter (R10-C3, §8.2).
 */
export function readGenuineAborted(signal: unknown): boolean | null {
  if (
    nativeAbortedGetter === undefined ||
    signal === null ||
    typeof signal !== "object"
  ) {
    return null;
  }
  try {
    const value: unknown = nativeReflectApply(nativeAbortedGetter, signal, []);
    return typeof value === "boolean" ? value : null;
  } catch {
    return null;
  }
}

export type AbortRaceResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly reason: "invalid_request" | "cancellation" | "operation_error";
    };

/**
 * Races an async adapter call against a genuine host AbortSignal using ONLY
 * module-load-captured EventTarget.prototype.addEventListener/removeEventListener
 * via Reflect.apply (R10-C3, AT-32, AT-62). Cleans up on fulfillment, rejection,
 * abort, and synchronous throw.
 */
export async function invokeWithAbortRace<T>(
  signal: AbortSignal,
  invoke: () => Promise<T>,
): Promise<AbortRaceResult<T>> {
  const initialAborted = readGenuineAborted(signal);
  if (initialAborted === null) {
    return { ok: false, reason: "invalid_request" };
  }
  if (initialAborted === true) {
    return { ok: false, reason: "cancellation" };
  }

  let onAbort: (() => void) | undefined;
  let listenerAttached = false;

  try {
    let abortResolve!: (value: { readonly __aborted: true }) => void;
    const abortPromise = new Promise<{ readonly __aborted: true }>((resolve) => {
      abortResolve = resolve;
    });

    onAbort = () => {
      abortResolve({ __aborted: true });
    };

    nativeReflectApply(nativeAddEventListener, signal, [
      "abort",
      onAbort,
      { once: true },
    ]);
    listenerAttached = true;

    // Re-check aborted immediately after attaching to close any micro-window race.
    if (readGenuineAborted(signal) === true) {
      return { ok: false, reason: "cancellation" };
    }

    let rawPromise: Promise<T>;
    try {
      rawPromise = invoke();
    } catch {
      return readGenuineAborted(signal) === true
        ? { ok: false, reason: "cancellation" }
        : { ok: false, reason: "operation_error" };
    }

    const wrappedPromise = nativeReflectApply(nativePromiseThen, rawPromise, [
      (value: T) => ({ __aborted: false as const, value }),
      () => ({
        __aborted: false as const,
        __rejected: true as const,
      }),
    ]) as Promise<
      | { readonly __aborted: false; readonly value: T }
      | { readonly __aborted: false; readonly __rejected: true }
    >;

    const winner = await nativePromiseRace([abortPromise, wrappedPromise]);

    if (winner.__aborted) {
      return readGenuineAborted(signal) === true
        ? { ok: false, reason: "cancellation" }
        : { ok: false, reason: "operation_error" };
    }

    if ("__rejected" in winner) {
      return readGenuineAborted(signal) === true
        ? { ok: false, reason: "cancellation" }
        : { ok: false, reason: "operation_error" };
    }

    if (readGenuineAborted(signal) === true) {
      return { ok: false, reason: "cancellation" };
    }

    return { ok: true, value: winner.value };
  } catch {
    return readGenuineAborted(signal) === true
      ? { ok: false, reason: "cancellation" }
      : { ok: false, reason: "operation_error" };
  } finally {
    if (listenerAttached && onAbort !== undefined) {
      try {
        nativeReflectApply(nativeRemoveEventListener, signal, ["abort", onAbort]);
      } catch {
        // Ignore cleanup errors from hostile targets.
      }
    }
  }
}

/**
 * Produces a deeply frozen null-prototype plain clone containing only own
 * enumerable data properties (guarantees trap-free Phase B hashing).
 */
export function deepFreezeClone<T>(value: T): DeepReadonly<T> {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    (typeof value === "number" && nativeIsFinite(value))
  ) {
    return value as DeepReadonly<T>;
  }
  if (typeof value !== "object") {
    throw new CanonicalizationError(
      "Unsupported value type in deepFreezeClone",
      "unsupported_type",
    );
  }
  if (nativeIsArray(value)) {
    if (nativeGetPrototypeOf(value) !== nativeArrayPrototype) {
      throw new CanonicalizationError("Non-plain array rejected", "unsupported_type");
    }
    const len = value.length;
    const out: unknown[] = new Array(len);
    for (let i = 0; i < len; i += 1) {
      const desc = nativeGetOwnPropertyDescriptor(value, String(i));
      if (desc === undefined || !nativeHasOwn(desc, "value") || desc.enumerable !== true) {
        throw new CanonicalizationError("Sparse or non-data array element rejected", "sparse_array");
      }
      out[i] = deepFreezeClone(desc.value);
    }
    return nativeFreeze(out) as DeepReadonly<T>;
  }
  const proto: unknown = nativeGetPrototypeOf(value);
  if (proto !== nativeObjectPrototype && proto !== null) {
    throw new CanonicalizationError("Non-plain object rejected", "unsupported_type");
  }
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of nativeOwnKeys(value)) {
    if (typeof key !== "string") {
      throw new CanonicalizationError("Symbol key rejected", "symbol_key");
    }
    const desc = nativeGetOwnPropertyDescriptor(value, key);
    if (desc === undefined || !nativeHasOwn(desc, "value") || desc.enumerable !== true) {
      throw new CanonicalizationError("Accessor or non-enumerable property rejected", "non_enumerable");
    }
    nativeDefineProperty(out, key, {
      value: deepFreezeClone(desc.value),
      enumerable: true,
      writable: false,
      configurable: false,
    });
  }
  return nativeFreeze(out) as DeepReadonly<T>;
}

function domainTagForPhase(phase: SealingPhase): string {
  switch (phase) {
    case "catalog_item":
      return CANONICAL_DOMAIN_TAGS.catalogItem;
    case "search_item":
      return CANONICAL_DOMAIN_TAGS.searchItem;
    case "metadata":
      return CANONICAL_DOMAIN_TAGS.metadata;
    case "episode_item":
      return CANONICAL_DOMAIN_TAGS.episodeItem;
    case "stream_item":
      return CANONICAL_DOMAIN_TAGS.streamFinalItem;
  }
}

function canonicalDigestForPhase(phase: SealingPhase, payload: unknown): string {
  return sha256DomainTagHex(domainTagForPhase(phase), payload);
}

// =============================================================================
// Internal Binding Table & Request / Hint Helpers
// =============================================================================

interface NormalizedBinding {
  readonly operation: LogicalOperation;
  readonly providerCode: string;
  readonly endpointId: string;
  readonly categoryId: string | null;
  readonly metadataEndpointId: string | null;
  readonly metadataCategoryId: string | null;
}

const CATALOG_BINDING_KEYS: ReadonlySet<string> = new Set([
  "operation",
  "type",
  "catalogId",
  "providerCode",
  "endpointId",
  "categoryId",
]);

const METADATA_BINDING_KEYS: ReadonlySet<string> = new Set([
  "operation",
  "providerKey",
  "providerCode",
  "endpointId",
  "categoryId",
]);

const TARGET_BINDING_KEYS: ReadonlySet<string> = new Set([
  "operation",
  "providerKey",
  "providerCode",
  "endpointId",
  "categoryId",
  "metadataEndpointId",
  "metadataCategoryId",
]);

const NULL_CATEGORY_KEY = Symbol("null_category");
type CategoryMapKey = string | typeof NULL_CATEGORY_KEY;

function toCategoryKey(categoryId: string | null): CategoryMapKey {
  return categoryId === null ? NULL_CATEGORY_KEY : categoryId;
}

function extractClosedBindingRecord(
  raw: unknown,
  allowedKeys: ReadonlySet<string>,
  label: string,
): Record<string, unknown> {
  if (raw === null || typeof raw !== "object" || nativeIsArray(raw)) {
    throw new ValidationError(`${label} must be a plain object.`);
  }
  const proto: unknown = nativeGetPrototypeOf(raw);
  if (proto !== nativeObjectPrototype && proto !== null) {
    throw new ValidationError(`${label} must be a plain object.`);
  }
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of nativeOwnKeys(raw)) {
    if (typeof key !== "string" || !allowedKeys.has(key)) {
      throw new ValidationError(`${label} contains unexpected key.`);
    }
    const desc = nativeGetOwnPropertyDescriptor(raw, key);
    if (desc === undefined || !nativeHasOwn(desc, "value") || desc.enumerable !== true) {
      throw new ValidationError(`${label} property must be own enumerable data.`);
    }
    out[key] = desc.value;
  }
  return out;
}

function assertExactNormalizedProviderCode(raw: unknown, label: string): string {
  if (typeof raw !== "string" || raw.length === 0 || raw !== raw.trim()) {
    throw new ValidationError(`${label} must be a normalized provider code.`);
  }
  const normalized = normalizeProviderCode(raw);
  if (raw !== normalized) {
    throw new ValidationError(`${label} must already be normalized lowercase ASCII.`);
  }
  return normalized;
}

function validateAndIndexBindings(rawBindings: readonly HostEndpointBinding[]) {
  if (!nativeIsArray(rawBindings) || nativeGetPrototypeOf(rawBindings) !== nativeArrayPrototype) {
    throw new ValidationError("Host endpoint bindings must be a plain array.");
  }

  // Catalog/Search lookup: operation -> type -> catalogId -> NormalizedBinding
  const listBindings = new Map<string, NormalizedBinding>();
  // Metadata/Episodes/Streams lookup: operation -> providerKey -> NormalizedBinding
  const subjectBindings = new Map<string, NormalizedBinding>();
  // Verifier lookup: exact (providerCode, operation, endpointId, categoryId)
  const verifierBindingIndex = new Map<
    string,
    Map<CategoryMapKey, true>
  >();
  // Collected Episodes/Streams target bindings for order-independent
  // correspondence validation against the complete Metadata binding set.
  const targetBindings: Array<{ readonly index: number; readonly binding: NormalizedBinding }> = [];

  function recordVerifierBinding(
    providerCode: string,
    operation: LogicalOperation,
    endpointId: string,
    categoryId: string | null,
  ): void {
    const key = `${providerCode}\0${operation}\0${endpointId}`;
    let catSet = nativeReflectApply(nativeMapGet, verifierBindingIndex, [key]) as
      | Map<CategoryMapKey, true>
      | undefined;
    if (catSet === undefined) {
      catSet = new Map<CategoryMapKey, true>();
      nativeReflectApply(nativeMapSet, verifierBindingIndex, [key, catSet]);
    }
    nativeReflectApply(nativeMapSet, catSet, [toCategoryKey(categoryId), true]);
  }

  const len = rawBindings.length;
  for (let i = 0; i < len; i += 1) {
    const desc = nativeGetOwnPropertyDescriptor(rawBindings, String(i));
    if (desc === undefined || !nativeHasOwn(desc, "value") || desc.enumerable !== true) {
      throw new ValidationError(`Binding element ${i} must be an own enumerable data property.`);
    }
    const raw = desc.value as Record<string, unknown>;
    if (raw === null || typeof raw !== "object" || nativeIsArray(raw)) {
      throw new ValidationError(`Binding element ${i} must be a plain object.`);
    }
    const opDesc = nativeGetOwnPropertyDescriptor(raw, "operation");
    if (opDesc === undefined || !nativeHasOwn(opDesc, "value") || typeof opDesc.value !== "string") {
      throw new ValidationError(`Binding element ${i} requires string operation.`);
    }
    const op = opDesc.value;

    if (op === "catalog" || op === "search") {
      const rec = extractClosedBindingRecord(raw, CATALOG_BINDING_KEYS, `Binding[${i}]`);
      const type = rec.type;
      const catalogId = rec.catalogId;
      if (!isValidScopeToken(type) || !isValidScopeToken(catalogId)) {
        throw new ValidationError(`Binding[${i}] type and catalogId must be valid tokens.`);
      }
      const providerCode = assertExactNormalizedProviderCode(rec.providerCode, `Binding[${i}].providerCode`);
      if (!isValidScopeToken(rec.endpointId)) {
        throw new ValidationError(`Binding[${i}].endpointId must be a valid token.`);
      }
      const categoryId = rec.categoryId === null ? null : isValidScopeToken(rec.categoryId) ? rec.categoryId : undefined;
      if (categoryId === undefined) {
        throw new ValidationError(`Binding[${i}].categoryId must be string or null.`);
      }
      const mapKey = `${op}\0${type}\0${catalogId}`;
      if (listBindings.has(mapKey)) {
        throw new ValidationError(`Duplicate binding for (${op}, ${type}, ${catalogId}).`);
      }
      const frozenBinding: NormalizedBinding = nativeFreeze({
        operation: op,
        providerCode,
        endpointId: rec.endpointId,
        categoryId,
        metadataEndpointId: null,
        metadataCategoryId: null,
      });
      listBindings.set(mapKey, frozenBinding);
      recordVerifierBinding(providerCode, op, frozenBinding.endpointId, frozenBinding.categoryId);
    } else if (op === "metadata") {
      const rec = extractClosedBindingRecord(raw, METADATA_BINDING_KEYS, `Binding[${i}]`);
      const providerKey = assertExactNormalizedProviderCode(rec.providerKey, `Binding[${i}].providerKey`);
      const providerCode = assertExactNormalizedProviderCode(rec.providerCode, `Binding[${i}].providerCode`);
      if (providerKey !== providerCode) {
        throw new ValidationError(`Binding[${i}] providerKey must match providerCode.`);
      }
      if (!isValidScopeToken(rec.endpointId)) {
        throw new ValidationError(`Binding[${i}].endpointId must be a valid token.`);
      }
      const categoryId = rec.categoryId === null ? null : isValidScopeToken(rec.categoryId) ? rec.categoryId : undefined;
      if (categoryId === undefined) {
        throw new ValidationError(`Binding[${i}].categoryId must be string or null.`);
      }
      const mapKey = `${op}\0${providerKey}`;
      if (subjectBindings.has(mapKey)) {
        throw new ValidationError(`Duplicate binding for (${op}, ${providerKey}).`);
      }
      const frozenBinding: NormalizedBinding = nativeFreeze({
        operation: op,
        providerCode,
        endpointId: rec.endpointId,
        categoryId,
        metadataEndpointId: null,
        metadataCategoryId: null,
      });
      subjectBindings.set(mapKey, frozenBinding);
      recordVerifierBinding(providerCode, op, frozenBinding.endpointId, frozenBinding.categoryId);
    } else if (op === "episodes" || op === "streams") {
      const rec = extractClosedBindingRecord(raw, TARGET_BINDING_KEYS, `Binding[${i}]`);
      const providerKey = assertExactNormalizedProviderCode(rec.providerKey, `Binding[${i}].providerKey`);
      const providerCode = assertExactNormalizedProviderCode(rec.providerCode, `Binding[${i}].providerCode`);
      if (providerKey !== providerCode) {
        throw new ValidationError(`Binding[${i}] providerKey must match providerCode.`);
      }
      if (!isValidScopeToken(rec.endpointId) || !isValidScopeToken(rec.metadataEndpointId)) {
        throw new ValidationError(`Binding[${i}] endpoint IDs must be valid tokens.`);
      }
      const categoryId = rec.categoryId === null ? null : isValidScopeToken(rec.categoryId) ? rec.categoryId : undefined;
      const metadataCategoryId =
        rec.metadataCategoryId === null
          ? null
          : isValidScopeToken(rec.metadataCategoryId)
            ? rec.metadataCategoryId
            : undefined;
      if (categoryId === undefined || metadataCategoryId === undefined) {
        throw new ValidationError(`Binding[${i}] category IDs must be string or null.`);
      }
      const mapKey = `${op}\0${providerKey}`;
      if (subjectBindings.has(mapKey)) {
        throw new ValidationError(`Duplicate binding for (${op}, ${providerKey}).`);
      }
      const frozenBinding: NormalizedBinding = nativeFreeze({
        operation: op,
        providerCode,
        endpointId: rec.endpointId,
        categoryId,
        metadataEndpointId: rec.metadataEndpointId,
        metadataCategoryId,
      });
      subjectBindings.set(mapKey, frozenBinding);
      targetBindings.push({ index: i, binding: frozenBinding });
      recordVerifierBinding(providerCode, op, frozenBinding.endpointId, frozenBinding.categoryId);
    } else {
      throw new ValidationError(`Binding[${i}] has invalid operation.`);
    }
  }

  // Order-independent correspondence validation: every Episodes/Streams target
  // binding must have a registered Metadata binding for the same provider
  // with exactly matching endpoint and category (null matches null only).
  for (const target of targetBindings) {
    const metadataMapKey = `metadata\0${target.binding.providerCode}`;
    const metadataBinding = nativeReflectApply(nativeMapGet, subjectBindings, [metadataMapKey]) as
      | NormalizedBinding
      | undefined;
    if (metadataBinding === undefined) {
      throw new ValidationError(
        `Binding[${target.index}] requires a registered Metadata binding for providerKey "${target.binding.providerCode}".`
      );
    }
    if (
      metadataBinding.endpointId !== target.binding.metadataEndpointId ||
      metadataBinding.categoryId !== target.binding.metadataCategoryId
    ) {
      throw new ValidationError(
        `Binding[${target.index}] metadataEndpointId/metadataCategoryId must exactly match the registered Metadata binding for providerKey "${target.binding.providerCode}".`
      );
    }
  }

  return {
    lookupListBinding(op: "catalog" | "search", type: string, catalogId: string): NormalizedBinding | undefined {
      return nativeReflectApply(nativeMapGet, listBindings, [`${op}\0${type}\0${catalogId}`]) as
        | NormalizedBinding
        | undefined;
    },
    lookupSubjectBinding(
      op: "metadata" | "episodes" | "streams",
      providerKey: string,
    ): NormalizedBinding | undefined {
      return nativeReflectApply(nativeMapGet, subjectBindings, [`${op}\0${providerKey}`]) as
        | NormalizedBinding
        | undefined;
    },
    hasVerifierBinding(
      providerCode: string,
      operation: LogicalOperation,
      endpointId: string,
      categoryId: string | null,
    ): boolean {
      const catSet = nativeReflectApply(nativeMapGet, verifierBindingIndex, [
        `${providerCode}\0${operation}\0${endpointId}`,
      ]) as Map<CategoryMapKey, true> | undefined;
      if (catSet === undefined) {
        return false;
      }
      return nativeReflectApply(nativeMapHas, catSet, [toCategoryKey(categoryId)]) as boolean;
    },
  };
}

const ALLOWED_HINT_KEYS: ReadonlySet<string> = new Set([
  "providerCode",
  "operation",
  "endpointId",
  "categoryId",
  "subjectCanonicalId",
  "parentCanonicalId",
  "season",
  "episode",
  "policyVersion",
  "blocklistVersion",
  "eligibilityBasis",
  "evidenceOrigin",
  "sourceScopeRef",
  "approvalRef",
]);

interface ExtractedHint {
  readonly entries: readonly (readonly [string, unknown])[];
}

function extractNonAuthoritativeHint(raw: unknown): ExtractedHint | null {
  if (raw === null || typeof raw !== "object" || nativeIsArray(raw)) {
    return null;
  }
  const proto: unknown = nativeGetPrototypeOf(raw);
  if (proto !== nativeObjectPrototype && proto !== null) {
    return null;
  }
  const entries: Array<readonly [string, unknown]> = [];
  for (const key of nativeOwnKeys(raw)) {
    if (typeof key !== "string" || !ALLOWED_HINT_KEYS.has(key)) {
      return null;
    }
    const desc = nativeGetOwnPropertyDescriptor(raw, key);
    if (desc === undefined || !nativeHasOwn(desc, "value") || desc.enumerable !== true) {
      return null;
    }
    const v: unknown = desc.value;
    if (
      v !== null &&
      typeof v !== "string" &&
      typeof v !== "number" &&
      typeof v !== "boolean"
    ) {
      return null;
    }
    entries.push([key, v]);
  }
  return { entries };
}

function validateFiniteTimestampMs(clock: () => Date): number | null {
  try {
    const rawDate = clock();
    if (!(rawDate instanceof Date)) {
      return null;
    }
    const ms = nativeReflectApply(nativeDateGetTime, rawDate, []) as unknown;
    if (typeof ms !== "number" || !nativeIsFinite(ms) || !nativeIsSafeInteger(Math.trunc(ms))) {
      return null;
    }
    return ms;
  } catch {
    return null;
  }
}

function hasCapabilityAdapter(
  adapter: ProviderAdapter,
  capability: LogicalOperation,
): boolean {
  switch (capability) {
    case "catalog":
      return adapter.catalogProvider !== undefined;
    case "search":
      return adapter.searchProvider !== undefined;
    case "metadata":
      return adapter.metadataProvider !== undefined;
    case "episodes":
      return adapter.episodesProvider !== undefined;
    case "streams":
      return adapter.streamsProvider !== undefined;
  }
}

function envelopeProviderCodeMatches(raw: unknown, expected: string): boolean {
  if (typeof raw !== "string") {
    return false;
  }
  try {
    return normalizeProviderCode(raw) === expected;
  } catch {
    return false;
  }
}

function envelopeNativeSeriesKeyMatches(raw: unknown, expected: string): boolean {
  if (typeof raw !== "string") {
    return false;
  }
  try {
    return normalizeNativeKey(raw) === expected;
  } catch {
    return false;
  }
}

function buildProviderFlagsFromRaw(
  contentFlags: RawContentFlags | undefined,
): { readonly isAdult?: boolean; readonly ageRating?: string } | undefined {
  if (contentFlags === undefined) {
    return undefined;
  }
  return {
    ...(contentFlags.isAdult !== undefined ? { isAdult: contentFlags.isAdult } : {}),
    ...(contentFlags.ageRating !== undefined ? { ageRating: contentFlags.ageRating } : {}),
  };
}

function buildTaxonomyFromRaw(item: {
  readonly genres?: readonly string[];
  readonly tags?: readonly string[];
  readonly categories?: readonly string[];
}): { readonly genres?: readonly string[]; readonly tags?: readonly string[]; readonly categories?: readonly string[] } | undefined {
  if (
    item.genres === undefined &&
    item.tags === undefined &&
    item.categories === undefined
  ) {
    return undefined;
  }
  return {
    ...(item.genres !== undefined ? { genres: item.genres } : {}),
    ...(item.tags !== undefined ? { tags: item.tags } : {}),
    ...(item.categories !== undefined ? { categories: item.categories } : {}),
  };
}

function buildTextFromRaw(item: {
  readonly name: string;
  readonly alternateTitles?: readonly string[];
  readonly synopsis?: string;
  readonly description?: string;
  readonly releaseInfo?: string;
}): {
  readonly title: string;
  readonly alternateTitles?: readonly string[];
  readonly synopsis?: string;
  readonly description?: string;
  readonly releaseInfo?: string;
} {
  return {
    title: item.name,
    ...(item.alternateTitles !== undefined ? { alternateTitles: item.alternateTitles } : {}),
    ...(item.synopsis !== undefined ? { synopsis: item.synopsis } : {}),
    ...(item.description !== undefined ? { description: item.description } : {}),
    ...(item.releaseInfo !== undefined ? { releaseInfo: item.releaseInfo } : {}),
  };
}

function buildNormalizedCatalogItem(
  canonicalId: string,
  providerCode: string,
  item: RawCatalogItem,
): NormalizedCatalogItem {
  return {
    canonicalId,
    providerCode,
    nativeKey: item.nativeKey,
    name: item.name,
    ...(item.type !== undefined ? { type: item.type } : {}),
    ...(item.poster !== undefined ? { poster: item.poster } : {}),
    ...(item.description !== undefined ? { description: item.description } : {}),
    ...(item.releaseInfo !== undefined ? { releaseInfo: item.releaseInfo } : {}),
    ...(item.genres !== undefined ? { genres: item.genres } : {}),
    ...(item.tags !== undefined ? { tags: item.tags } : {}),
    ...(item.categories !== undefined ? { categories: item.categories } : {}),
    ...(item.synopsis !== undefined ? { synopsis: item.synopsis } : {}),
    ...(item.alternateTitles !== undefined ? { alternateTitles: item.alternateTitles } : {}),
  };
}

function validateStreamUrlPolicy(rawPolicy?: StreamUrlPolicy): StreamUrlPolicy | undefined {
  if (rawPolicy === undefined) {
    return undefined;
  }
  if (rawPolicy === null || typeof rawPolicy !== "object" || nativeIsArray(rawPolicy)) {
    throw new ValidationError("streamUrlPolicy must be a plain object.");
  }
  const allowed = rawPolicy.allowedHttpHosts;
  if (allowed === undefined) {
    return nativeFreeze({});
  }
  if (!nativeIsArray(allowed)) {
    throw new ValidationError("streamUrlPolicy.allowedHttpHosts must be an array.");
  }
  const copy: string[] = [];
  for (let i = 0; i < allowed.length; i += 1) {
    const host = allowed[i];
    if (
      typeof host !== "string" ||
      host.length === 0 ||
      host !== host.trim() ||
      CONTROL_CHAR_REGEX.test(host)
    ) {
      throw new ValidationError("streamUrlPolicy.allowedHttpHosts entries must be valid hostnames.");
    }
    copy.push(host.toLowerCase());
  }
  return nativeFreeze({ allowedHttpHosts: nativeFreeze(copy) });
}

// =============================================================================
// Authority Runtime Factory (§5.1, §6.2, §6.3, R10-C4)
// =============================================================================

export function createAppAuthorityHost(
  options: AppAuthorityHostOptions,
): AppAuthorityHost {
  const registry = options.registry;
  const trustPolicy = options.trustPolicy;
  const idMappingRepository = options.idMappingRepository;
  const denylistRepository = options.denylistRepository;
  if (denylistRepository === undefined) {
    throw new ValidationError("denylistRepository is required in AppAuthorityHostOptions.");
  }
  const logger = options.logger;
  const clock: () => Date = options.clock ?? (() => new Date());
  const proofTtlMs = options.proofTtlMs ?? DEFAULT_PROOF_TTL_MS;
  if (
    typeof proofTtlMs !== "number" ||
    !nativeIsSafeInteger(proofTtlMs) ||
    proofTtlMs < 0
  ) {
    throw new ValidationError("proofTtlMs must be a non-negative safe integer.");
  }
  const policyVersion = assertValidPolicyVersion(
    trustPolicy.policyVersion,
    "trustPolicy.policyVersion",
  );
  const blocklistVersion = BLOCKLIST_VERSION;
  const streamUrlPolicy = validateStreamUrlPolicy(options.streamUrlPolicy);
  const bindingStore = validateAndIndexBindings(options.bindings);

  // Per-instance authority UUIDs (disjoint across runtimes)
  const runtimeInstanceId = randomUUID();
  const gatewayInstanceId = randomUUID();
  const policyInstanceId = randomUUID();
  const registryInstanceId = randomUUID();
  const authorityIds: AuthorityIds = nativeFreeze({
    runtimeInstanceId,
    gatewayInstanceId,
    policyInstanceId,
    registryInstanceId,
  });
  const expectedVersions: ExpectedVersions = nativeFreeze({
    policyVersion,
    blocklistVersion,
  });

  // Single authoritative default trust source (P2-D): trustPolicy.defaultTrustLevel()
  const hostAuthority = createHostBoundSafetyAuthority({
    ...(denylistRepository !== undefined ? { denylistRepository } : {}),
    idMappingRepository,
    ...(logger !== undefined ? { logger } : {}),
    defaultSourceTrust: trustPolicy.defaultTrustLevel(),
    resolveAuditedSourceScope: (providerCode, operation, endpointId, categoryId) =>
      trustPolicy.resolveAuditedSourceScope(providerCode, operation, endpointId, categoryId),
    resolveDirectEvidenceApproval: (providerCode, operation, endpointId) =>
      trustPolicy.resolveDirectEvidenceApproval(providerCode, operation, endpointId),
  });

  // Closure-private stores — zero public mutation/inspection API
  const sealedStore = new WeakMap<SealedPayloadHandle<unknown>, InternalSealedRecord<unknown>>();
  const linkageStore = new WeakMap<ParentLinkageHandle, InternalParentLinkage>();
  const batchSummaryMarkers = new WeakSet<object>();
  let active = true;

  function createBatchSummary(
    providerCode: string,
    operation: LogicalOperation,
    acceptedCount: number,
    rejectedCount: number,
  ): BatchSummaryProvenance {
    const summary: BatchSummaryProvenance = nativeFreeze({
      authorizing: false,
      providerCode,
      operation,
      acceptedCount,
      rejectedCount,
      policyVersion,
      blocklistVersion,
    });
    nativeReflectApply(nativeWeakSetAdd, batchSummaryMarkers, [summary]);
    return summary;
  }

  function mintParentLinkage(params: {
    readonly providerCode: string;
    readonly operation: "episodes" | "streams";
    readonly endpointId: string;
    readonly categoryId: string | null;
    readonly subjectCanonicalId: string;
    readonly nativeKey: string;
    readonly provenance: HostEvaluationProvenance;
    readonly metadataDigest: string;
    readonly issuedAtMs: number;
  }): ParentLinkageHandle | null {
    const originCheck = isAllowedEvidenceOriginTuple({
      operation: params.operation,
      eligibilityBasis: params.provenance.eligibilityBasis,
      evidenceOrigin: params.provenance.evidenceOrigin,
      sourceScopeRef: params.provenance.sourceScopeRef,
      approvalRef: params.provenance.approvalRef,
    });
    if (!originCheck.ok) {
      return null;
    }
    const handle = new InternalParentLinkageHandle() as unknown as ParentLinkageHandle;
    const linkage: InternalParentLinkage = nativeFreeze({
      runtimeInstanceId,
      gatewayInstanceId,
      policyInstanceId,
      registryInstanceId,
      policyVersion,
      blocklistVersion,
      providerCode: params.providerCode,
      operation: params.operation,
      endpointId: params.endpointId,
      categoryId: params.categoryId,
      subjectCanonicalId: params.subjectCanonicalId,
      nativeKey: params.nativeKey,
      decision: "ALLOW",
      eligibilityBasis: params.provenance.eligibilityBasis,
      sourceScopeRef: params.provenance.sourceScopeRef,
      approvalRef: params.provenance.approvalRef,
      evidenceOrigin: params.provenance.evidenceOrigin as
        | "host_audited_scope"
        | "parent_series_evidence",
      freshPostflight: true,
      metadataDigest: params.metadataDigest,
      issuedAtMs: params.issuedAtMs,
      expiresAtMs: params.issuedAtMs + proofTtlMs,
      consumable: false,
    });
    nativeReflectApply(nativeWeakMapSet, linkageStore, [handle, linkage]);
    return handle;
  }

  function sealItem<T>(params: {
    readonly providerCode: string;
    readonly operation: LogicalOperation;
    readonly boundary: SafetyBoundary;
    readonly phase: SealingPhase;
    readonly endpointId: string;
    readonly categoryId: string | null;
    readonly subjectCanonicalId: string;
    readonly parentCanonicalId: string | null;
    readonly nativeKey: string;
    readonly season: number | null;
    readonly episode: number | null;
    readonly evalProvenance: HostEvaluationProvenance;
    readonly freshPostflight: boolean;
    readonly parentLinkageHandle: ParentLinkageHandle | null;
    readonly rawItemDigest: string | null;
    readonly rawBatchDigest: string | null;
    readonly streamIndex: number | null;
    readonly rawStreamCount: number | null;
    readonly payload: T;
    readonly issuedAtMs: number;
  }): AuthorizedItemEnvelope<T> | null {
    // Mint-time closed checks
    if (!isAllowedPhaseOperationBoundary(params.phase, params.operation, params.boundary)) {
      return null;
    }
    const originCheck = isAllowedEvidenceOriginTuple({
      operation: params.operation,
      eligibilityBasis: params.evalProvenance.eligibilityBasis,
      evidenceOrigin: params.evalProvenance.evidenceOrigin,
      sourceScopeRef: params.evalProvenance.sourceScopeRef,
      approvalRef: params.evalProvenance.approvalRef,
    });
    if (!originCheck.ok) {
      return null;
    }
    if (
      params.evalProvenance.trustLevelSnapshot !== "standard" &&
      params.evalProvenance.trustLevelSnapshot !== "verified_adult"
    ) {
      return null;
    }
    if (params.operation === "episodes" || params.operation === "streams") {
      if (!params.freshPostflight || params.parentLinkageHandle === null) {
        return null;
      }
      const linkage = nativeReflectApply(nativeWeakMapGet, linkageStore, [
        params.parentLinkageHandle,
      ]) as InternalParentLinkage | undefined;
      if (linkage === undefined) {
        return null;
      }
      const linkCheck = validateParentChildLinkage(
        linkage,
        {
          runtimeInstanceId,
          gatewayInstanceId,
          policyInstanceId,
          registryInstanceId,
          policyVersion,
          blocklistVersion,
          providerCode: params.providerCode,
          operation: params.operation,
          phase: params.phase,
          endpointId: params.endpointId,
          categoryId: params.categoryId,
          subjectCanonicalId: params.subjectCanonicalId,
          parentCanonicalId: params.parentCanonicalId,
          nativeKey: params.nativeKey,
          season: params.season,
          episode: params.episode,
          eligibilityBasis: params.evalProvenance.eligibilityBasis,
          sourceScopeRef: params.evalProvenance.sourceScopeRef,
          approvalRef: params.evalProvenance.approvalRef,
          evidenceOrigin: params.evalProvenance.evidenceOrigin,
          freshPostflight: params.freshPostflight,
        },
        authorityIds,
        expectedVersions,
      );
      if (!linkCheck.ok) {
        return null;
      }
    } else if (
      params.parentLinkageHandle !== null ||
      params.parentCanonicalId !== null ||
      params.season !== null ||
      params.episode !== null
    ) {
      return null;
    }

    if (params.phase === "stream_item") {
      if (
        !validateRawStreamBindingMetadata({
          rawItemDigest: params.rawItemDigest,
          rawBatchDigest: params.rawBatchDigest,
          streamIndex: params.streamIndex,
          rawStreamCount: params.rawStreamCount,
        })
      ) {
        return null;
      }
    }

    const frozenPayload = deepFreezeClone(params.payload);
    const finalNormalizedDigest = canonicalDigestForPhase(params.phase, frozenPayload);
    const expiresAtMs = params.issuedAtMs + proofTtlMs;

    const itemProvenance: AuthorizedItemProvenance = nativeFreeze({
      providerCode: params.providerCode,
      operation: params.operation,
      boundary: params.boundary,
      phase: params.phase,
      endpointId: params.endpointId,
      categoryId: params.categoryId,
      subjectCanonicalId: params.subjectCanonicalId,
      parentCanonicalId: params.parentCanonicalId,
      season: params.season,
      episode: params.episode,
      policyVersion,
      blocklistVersion,
      eligibilityBasis: params.evalProvenance.eligibilityBasis,
      evidenceOrigin: params.evalProvenance.evidenceOrigin,
      sourceScopeRef: params.evalProvenance.sourceScopeRef,
      approvalRef: params.evalProvenance.approvalRef,
      trustLevelSnapshot: params.evalProvenance.trustLevelSnapshot,
      freshPostflight: params.freshPostflight,
      issuedAtMs: params.issuedAtMs,
      expiresAtMs,
    });

    const record: InternalSealedRecord<T> = {
      runtimeInstanceId,
      gatewayInstanceId,
      policyInstanceId,
      registryInstanceId,
      policyVersion,
      blocklistVersion,
      providerCode: params.providerCode,
      operation: params.operation,
      boundary: params.boundary,
      phase: params.phase,
      endpointId: params.endpointId,
      categoryId: params.categoryId,
      subjectCanonicalId: params.subjectCanonicalId,
      parentCanonicalId: params.parentCanonicalId,
      nativeKey: params.nativeKey,
      season: params.season,
      episode: params.episode,
      decision: "ALLOW",
      eligibilityBasis: params.evalProvenance.eligibilityBasis,
      sourceScopeRef: params.evalProvenance.sourceScopeRef,
      approvalRef: params.evalProvenance.approvalRef,
      evidenceOrigin: params.evalProvenance.evidenceOrigin,
      trustLevelSnapshot: params.evalProvenance.trustLevelSnapshot,
      freshPostflight: params.freshPostflight,
      parentLinkageHandle: params.parentLinkageHandle,
      rawItemDigest: params.rawItemDigest,
      rawBatchDigest: params.rawBatchDigest,
      streamIndex: params.streamIndex,
      rawStreamCount: params.rawStreamCount,
      finalNormalizedDigest,
      frozenPayload,
      provenance: itemProvenance,
      issuedAtMs: params.issuedAtMs,
      expiresAtMs,
      consumed: false,
    };

    const handle = new InternalSealedHandle() as unknown as SealedPayloadHandle<T>;
    nativeReflectApply(nativeWeakMapSet, sealedStore, [
      handle as unknown as SealedPayloadHandle<unknown>,
      record as unknown as InternalSealedRecord<unknown>,
    ]);

    return nativeFreeze({
      handle,
      provenance: itemProvenance,
    });
  }

  // Single outer containment boundary (§11, P2-L, AT-33)
  async function executeOperation<T>(
    run: () => Promise<GatewayResult<T>>,
  ): Promise<GatewayResult<T>> {
    if (!active) {
      return { status: "denied", reason: "runtime_invalidated" };
    }
    try {
      return await run();
    } catch (error: unknown) {
      if (error instanceof DatabaseError) {
        return { status: "failed", reason: "repository_error" };
      }
      if (error instanceof CanonicalizationError) {
        return { status: "denied", reason: "invalid_response" };
      }
      return { status: "failed", reason: "internal_error" };
    }
  }

  function resolveProviderAndPolicy(
    providerCode: string,
    capability: LogicalOperation,
  ):
    | { readonly ok: true; readonly context: TrustedProviderContext; readonly trustTier: SourceTrustLevel }
    | { readonly ok: false; readonly denial: GatewayDenied } {
    const context = registry.resolveTrustedProviderContext(providerCode);
    if (context === undefined) {
      return { ok: false, denial: { status: "denied", reason: "unknown_provider" } };
    }
    if (
      !context.capabilities.has(capability) ||
      !hasCapabilityAdapter(context.adapter, capability)
    ) {
      return { ok: false, denial: { status: "denied", reason: "unsupported_capability" } };
    }
    const policyEntry = trustPolicy.lookupPolicyEntry(providerCode, capability);
    if (policyEntry === undefined) {
      return { ok: false, denial: { status: "denied", reason: "missing_trust_policy" } };
    }
    if (!policyEntry.enabled) {
      return { ok: false, denial: { status: "denied", reason: "capability_disabled" } };
    }
    if (policyEntry.trustTier === undefined) {
      return { ok: false, denial: { status: "denied", reason: "missing_trust_policy" } };
    }
    return { ok: true, context, trustTier: policyEntry.trustTier };
  }

  function resolveExistingIdentity(
    trustedCode: string,
    rawNativeKey: string,
  ):
    | { readonly ok: true; readonly record: IdMappingRecord }
    | { readonly ok: false; readonly result: GatewayDenied | GatewayFailed } {
    let normalizedNativeKey: string;
    try {
      normalizedNativeKey = normalizeNativeKey(rawNativeKey);
    } catch {
      return { ok: false, result: { status: "denied", reason: "identity_violation" } };
    }
    let record: IdMappingRecord | undefined;
    try {
      // P2-K: Look up by normalizedNativeKey, never raw nativeKey.
      record = idMappingRepository.getByProviderAndNativeKey(trustedCode, normalizedNativeKey);
    } catch (error: unknown) {
      if (error instanceof DatabaseError) {
        return { ok: false, result: { status: "failed", reason: "repository_error" } };
      }
      if (error instanceof ValidationError) {
        return { ok: false, result: { status: "denied", reason: "identity_violation" } };
      }
      return { ok: false, result: { status: "failed", reason: "repository_error" } };
    }
    if (record === undefined) {
      return { ok: false, result: { status: "denied", reason: "identity_unmapped" } };
    }
    if (record.providerCode !== trustedCode || record.nativeKey !== normalizedNativeKey) {
      return { ok: false, result: { status: "denied", reason: "identity_violation" } };
    }
    let expectedId: string;
    try {
      expectedId = buildSeriesId(trustedCode, normalizedNativeKey);
    } catch {
      return { ok: false, result: { status: "denied", reason: "identity_violation" } };
    }
    if (record.id !== expectedId) {
      return { ok: false, result: { status: "denied", reason: "identity_violation" } };
    }
    return { ok: true, record };
  }

  function persistAcceptedMappings(
    providerCode: string,
    nativeKeys: readonly string[],
  ): boolean {
    try {
      for (const nativeKey of nativeKeys) {
        const input: SaveMappingInput = {
          providerCode,
          nativeKey,
          safetyStatus: "UNKNOWN",
        };
        idMappingRepository.saveOrGetSeriesMapping(input);
      }
      return true;
    } catch {
      return false;
    }
  }

  function evaluateHostForBinding(binding: NormalizedBinding): HostBoundSafetyEvaluator {
    return hostAuthority.forOperation({
      providerCode: binding.providerCode,
      operation: binding.operation,
      endpointId: binding.endpointId,
      categoryId: binding.categoryId,
    });
  }

  // ===========================================================================
  // Phase 5 Gateway Operations (§10.2 - §10.6)
  // ===========================================================================

  async function getCatalog(
    rawRequest: CatalogRequest,
    signal: AbortSignal,
  ): Promise<GatewayResult<GatewayCompletedBatch<NormalizedCatalogItem>>> {
    return executeOperation(async () => {
      const initialAbort = readGenuineAborted(signal);
      if (initialAbort === null) {
        return { status: "denied", reason: "invalid_request" };
      }
      if (initialAbort === true) {
        return { status: "failed", reason: "cancellation" };
      }

      let request: CatalogRequest;
      try {
        request = validateCatalogRequest(rawRequest);
      } catch {
        return { status: "denied", reason: "invalid_request" };
      }

      const binding = bindingStore.lookupListBinding("catalog", request.type, request.catalogId);
      if (binding === undefined) {
        return { status: "denied", reason: "missing_endpoint_binding" };
      }

      const resolved = resolveProviderAndPolicy(binding.providerCode, "catalog");
      if (!resolved.ok) {
        return resolved.denial;
      }
      const provider = resolved.context.adapter.catalogProvider!;

      const invokeResult = await invokeWithAbortRace(signal, () =>
        provider.listCatalog(request, signal),
      );
      if (!invokeResult.ok) {
        return invokeResult.reason === "invalid_request"
          ? { status: "denied", reason: "invalid_request" }
          : { status: "failed", reason: invokeResult.reason };
      }

      let rawResult: RawCatalogResult;
      try {
        rawResult = validateRawCatalogResult(invokeResult.value);
      } catch {
        return { status: "denied", reason: "invalid_response" };
      }

      if (readGenuineAborted(signal) === true) {
        return { status: "failed", reason: "cancellation" };
      }
      if (!active) {
        return { status: "denied", reason: "runtime_invalidated" };
      }

      // Derive canonicalIds and reject entire batch on duplicates (P2-H)
      const seenIds = new Set<string>();
      const prepared: Array<{ canonicalId: string; item: RawCatalogItem }> = [];
      for (const item of rawResult.items) {
        let canonicalId: string;
        try {
          canonicalId = buildSeriesId(binding.providerCode, item.nativeKey);
        } catch {
          return { status: "denied", reason: "invalid_response" };
        }
        if (seenIds.has(canonicalId)) {
          return { status: "denied", reason: "invalid_response" };
        }
        seenIds.add(canonicalId);
        prepared.push({ canonicalId, item });
      }

      const issuedAtMs = validateFiniteTimestampMs(clock);
      if (issuedAtMs === null) {
        return { status: "failed", reason: "clock_error" };
      }

      const evaluator = evaluateHostForBinding(binding);
      const acceptedEnvelopes: AuthorizedItemEnvelope<NormalizedCatalogItem>[] = [];
      const acceptedNativeKeys: string[] = [];
      let rejectedCount = 0;

      for (const { canonicalId, item } of prepared) {
        const providerFlags = buildProviderFlagsFromRaw(item.contentFlags);
        const taxonomy = buildTaxonomyFromRaw(item);
        const evalInput: SafetyEvaluationInput = {
          boundary: "catalog",
          id: canonicalId,
          source: {
            providerCode: binding.providerCode,
            nativeKey: item.nativeKey,
            trustLevel: resolved.trustTier,
          },
          ...(providerFlags !== undefined ? { providerFlags } : {}),
          ...(taxonomy !== undefined ? { taxonomy } : {}),
          text: buildTextFromRaw(item),
        };
        const outcome = evaluator.evaluateDetailedWithProvenance(evalInput);
        if (outcome.result.decision !== "ALLOW" || outcome.provenance === null) {
          rejectedCount += 1;
          continue;
        }
        const normalized = buildNormalizedCatalogItem(canonicalId, binding.providerCode, item);
        const sealed = sealItem({
          providerCode: binding.providerCode,
          operation: "catalog",
          boundary: "catalog",
          phase: "catalog_item",
          endpointId: binding.endpointId,
          categoryId: binding.categoryId,
          subjectCanonicalId: canonicalId,
          parentCanonicalId: null,
          nativeKey: item.nativeKey,
          season: null,
          episode: null,
          evalProvenance: outcome.provenance,
          freshPostflight: false,
          parentLinkageHandle: null,
          rawItemDigest: null,
          rawBatchDigest: null,
          streamIndex: null,
          rawStreamCount: null,
          payload: normalized,
          issuedAtMs,
        });
        if (sealed === null) {
          rejectedCount += 1;
          continue;
        }
        acceptedEnvelopes.push(sealed);
        acceptedNativeKeys.push(item.nativeKey);
      }

      if (!persistAcceptedMappings(binding.providerCode, acceptedNativeKeys)) {
        return { status: "failed", reason: "repository_error" };
      }

      return nativeFreeze({
        status: "completed" as const,
        items: nativeFreeze(acceptedEnvelopes),
        batchSummary: createBatchSummary(
          binding.providerCode,
          "catalog",
          acceptedEnvelopes.length,
          rejectedCount,
        ),
      });
    });
  }

  async function getSearch(
    rawRequest: SearchRequest,
    signal: AbortSignal,
  ): Promise<GatewayResult<GatewayCompletedBatch<NormalizedCatalogItem>>> {
    return executeOperation(async () => {
      const initialAbort = readGenuineAborted(signal);
      if (initialAbort === null) {
        return { status: "denied", reason: "invalid_request" };
      }
      if (initialAbort === true) {
        return { status: "failed", reason: "cancellation" };
      }

      let request: SearchRequest;
      let validatedQuery: string;
      try {
        request = validateSearchRequest(rawRequest);
        validatedQuery = validateSearchQuery(request.query);
      } catch {
        return { status: "denied", reason: "invalid_request" };
      }

      const binding = bindingStore.lookupListBinding("search", request.type, request.catalogId);
      if (binding === undefined) {
        return { status: "denied", reason: "missing_endpoint_binding" };
      }

      const resolved = resolveProviderAndPolicy(binding.providerCode, "search");
      if (!resolved.ok) {
        return resolved.denial;
      }
      const provider = resolved.context.adapter.searchProvider!;

      const evaluator = evaluateHostForBinding(binding);
      const preflight = evaluator.evaluateDetailedWithProvenance({
        boundary: "search",
        searchQuery: validatedQuery,
      });
      if (preflight.result.decision !== "ALLOW") {
        return { status: "denied", reason: "m3_rejected" };
      }

      const invokeResult = await invokeWithAbortRace(signal, () =>
        provider.search(request, signal),
      );
      if (!invokeResult.ok) {
        return invokeResult.reason === "invalid_request"
          ? { status: "denied", reason: "invalid_request" }
          : { status: "failed", reason: invokeResult.reason };
      }

      let rawResult: RawSearchResult;
      try {
        rawResult = validateRawSearchResult(invokeResult.value);
      } catch {
        return { status: "denied", reason: "invalid_response" };
      }

      if (readGenuineAborted(signal) === true) {
        return { status: "failed", reason: "cancellation" };
      }
      if (!active) {
        return { status: "denied", reason: "runtime_invalidated" };
      }

      const seenIds = new Set<string>();
      const prepared: Array<{ canonicalId: string; item: RawCatalogItem }> = [];
      for (const item of rawResult.items) {
        let canonicalId: string;
        try {
          canonicalId = buildSeriesId(binding.providerCode, item.nativeKey);
        } catch {
          return { status: "denied", reason: "invalid_response" };
        }
        if (seenIds.has(canonicalId)) {
          return { status: "denied", reason: "invalid_response" };
        }
        seenIds.add(canonicalId);
        prepared.push({ canonicalId, item });
      }

      const issuedAtMs = validateFiniteTimestampMs(clock);
      if (issuedAtMs === null) {
        return { status: "failed", reason: "clock_error" };
      }

      const acceptedEnvelopes: AuthorizedItemEnvelope<NormalizedCatalogItem>[] = [];
      const acceptedNativeKeys: string[] = [];
      let rejectedCount = 0;

      for (const { canonicalId, item } of prepared) {
        const providerFlags = buildProviderFlagsFromRaw(item.contentFlags);
        const taxonomy = buildTaxonomyFromRaw(item);
        const evalInput: SafetyEvaluationInput = {
          boundary: "search",
          id: canonicalId,
          source: {
            providerCode: binding.providerCode,
            nativeKey: item.nativeKey,
            trustLevel: resolved.trustTier,
          },
          ...(providerFlags !== undefined ? { providerFlags } : {}),
          ...(taxonomy !== undefined ? { taxonomy } : {}),
          text: buildTextFromRaw(item),
        };
        const outcome = evaluator.evaluateDetailedWithProvenance(evalInput);
        if (outcome.result.decision !== "ALLOW" || outcome.provenance === null) {
          rejectedCount += 1;
          continue;
        }
        const normalized = buildNormalizedCatalogItem(canonicalId, binding.providerCode, item);
        const sealed = sealItem({
          providerCode: binding.providerCode,
          operation: "search",
          boundary: "search",
          phase: "search_item",
          endpointId: binding.endpointId,
          categoryId: binding.categoryId,
          subjectCanonicalId: canonicalId,
          parentCanonicalId: null,
          nativeKey: item.nativeKey,
          season: null,
          episode: null,
          evalProvenance: outcome.provenance,
          freshPostflight: false,
          parentLinkageHandle: null,
          rawItemDigest: null,
          rawBatchDigest: null,
          streamIndex: null,
          rawStreamCount: null,
          payload: normalized,
          issuedAtMs,
        });
        if (sealed === null) {
          rejectedCount += 1;
          continue;
        }
        acceptedEnvelopes.push(sealed);
        acceptedNativeKeys.push(item.nativeKey);
      }

      if (!persistAcceptedMappings(binding.providerCode, acceptedNativeKeys)) {
        return { status: "failed", reason: "repository_error" };
      }

      return nativeFreeze({
        status: "completed" as const,
        items: nativeFreeze(acceptedEnvelopes),
        batchSummary: createBatchSummary(
          binding.providerCode,
          "search",
          acceptedEnvelopes.length,
          rejectedCount,
        ),
      });
    });
  }

  async function getMetadata(
    rawRequest: SeriesSubjectRequest,
    signal: AbortSignal,
  ): Promise<GatewayResult<GatewayCompletedItem<NormalizedMetadata>>> {
    return executeOperation(async () => {
      const initialAbort = readGenuineAborted(signal);
      if (initialAbort === null) {
        return { status: "denied", reason: "invalid_request" };
      }
      if (initialAbort === true) {
        return { status: "failed", reason: "cancellation" };
      }

      let request: SeriesSubjectRequest;
      try {
        request = validateSeriesSubjectRequest(rawRequest);
      } catch {
        return { status: "denied", reason: "invalid_request" };
      }

      let providerKey: string;
      try {
        providerKey = normalizeProviderCode(request.providerCode);
      } catch {
        return { status: "denied", reason: "missing_endpoint_binding" };
      }

      const binding = bindingStore.lookupSubjectBinding("metadata", providerKey);
      if (binding === undefined) {
        return { status: "denied", reason: "missing_endpoint_binding" };
      }

      const resolved = resolveProviderAndPolicy(binding.providerCode, "metadata");
      if (!resolved.ok) {
        return resolved.denial;
      }
      const provider = resolved.context.adapter.metadataProvider!;

      const identity = resolveExistingIdentity(binding.providerCode, request.nativeKey);
      if (!identity.ok) {
        return identity.result;
      }
      const record = identity.record;

      const fetchReq: InternalMetadataFetchRequest = nativeFreeze({
        providerCode: binding.providerCode,
        nativeKey: record.nativeKey,
      });

      const invokeResult = await invokeWithAbortRace(signal, () =>
        provider.fetchMetadata(fetchReq, signal),
      );
      if (!invokeResult.ok) {
        return invokeResult.reason === "invalid_request"
          ? { status: "denied", reason: "invalid_request" }
          : { status: "failed", reason: invokeResult.reason };
      }

      let rawResult: RawMetadataResult;
      try {
        rawResult = validateRawMetadataResult(invokeResult.value);
      } catch {
        return { status: "denied", reason: "invalid_response" };
      }

      if (
        !envelopeProviderCodeMatches(rawResult.envelope.providerCode, binding.providerCode) ||
        !envelopeNativeSeriesKeyMatches(rawResult.envelope.nativeSeriesKey, record.nativeKey)
      ) {
        return { status: "denied", reason: "identity_violation" };
      }

      if (readGenuineAborted(signal) === true) {
        return { status: "failed", reason: "cancellation" };
      }
      if (!active) {
        return { status: "denied", reason: "runtime_invalidated" };
      }

      // Fresh DB re-read post-adapter
      const freshIdentity = resolveExistingIdentity(binding.providerCode, record.nativeKey);
      if (!freshIdentity.ok) {
        return freshIdentity.result;
      }

      const issuedAtMs = validateFiniteTimestampMs(clock);
      if (issuedAtMs === null) {
        return { status: "failed", reason: "clock_error" };
      }

      const evaluator = evaluateHostForBinding(binding);
      const providerFlags = buildProviderFlagsFromRaw(rawResult.media.contentFlags);
      const taxonomy = buildTaxonomyFromRaw(rawResult.media);
      const outcome = evaluator.evaluateDetailedWithProvenance({
        boundary: "metadata",
        id: record.id,
        source: {
          providerCode: binding.providerCode,
          nativeKey: record.nativeKey,
          trustLevel: resolved.trustTier,
        },
        ...(providerFlags !== undefined ? { providerFlags } : {}),
        ...(taxonomy !== undefined ? { taxonomy } : {}),
        text: buildTextFromRaw(rawResult.media),
      });

      if (outcome.result.decision !== "ALLOW" || outcome.provenance === null) {
        return { status: "denied", reason: "m3_rejected" };
      }

      const normalized: NormalizedMetadata = {
        canonicalId: record.id,
        providerCode: binding.providerCode,
        nativeKey: record.nativeKey,
        name: rawResult.media.name,
        ...(rawResult.media.poster !== undefined ? { poster: rawResult.media.poster } : {}),
        ...(rawResult.media.description !== undefined
          ? { description: rawResult.media.description }
          : {}),
        ...(rawResult.media.genres !== undefined ? { genres: rawResult.media.genres } : {}),
        ...(rawResult.media.releaseInfo !== undefined
          ? { releaseInfo: rawResult.media.releaseInfo }
          : {}),
        ...(rawResult.media.tags !== undefined ? { tags: rawResult.media.tags } : {}),
        ...(rawResult.media.categories !== undefined
          ? { categories: rawResult.media.categories }
          : {}),
        ...(rawResult.media.synopsis !== undefined ? { synopsis: rawResult.media.synopsis } : {}),
        ...(rawResult.media.alternateTitles !== undefined
          ? { alternateTitles: rawResult.media.alternateTitles }
          : {}),
      };

      const sealed = sealItem({
        providerCode: binding.providerCode,
        operation: "metadata",
        boundary: "metadata",
        phase: "metadata",
        endpointId: binding.endpointId,
        categoryId: binding.categoryId,
        subjectCanonicalId: record.id,
        parentCanonicalId: null,
        nativeKey: record.nativeKey,
        season: null,
        episode: null,
        evalProvenance: outcome.provenance,
        freshPostflight: false,
        parentLinkageHandle: null,
        rawItemDigest: null,
        rawBatchDigest: null,
        streamIndex: null,
        rawStreamCount: null,
        payload: normalized,
        issuedAtMs,
      });
      if (sealed === null) {
        return { status: "denied", reason: "m3_rejected" };
      }

      return nativeFreeze({
        status: "completed" as const,
        item: sealed,
        batchSummary: createBatchSummary(binding.providerCode, "metadata", 1, 0),
      });
    });
  }

  async function fetchAndValidateMetadata(
    binding: NormalizedBinding,
    metadataProvider: NonNullable<ProviderAdapter["metadataProvider"]>,
    record: IdMappingRecord,
    signal: AbortSignal,
    isPostflight: boolean,
  ): Promise<
    | { readonly ok: true; readonly metadata: RawMetadataResult }
    | { readonly ok: false; readonly result: GatewayDenied | GatewayFailed }
  > {
    // R10-C2: ONLY postflight constructs cacheBypass: true. Preflight omits it completely.
    const metaReq: InternalMetadataFetchRequest = isPostflight
      ? nativeFreeze({
          providerCode: binding.providerCode,
          nativeKey: record.nativeKey,
          cacheBypass: true as const,
        })
      : nativeFreeze({
          providerCode: binding.providerCode,
          nativeKey: record.nativeKey,
        });

    const metaInvoke = await invokeWithAbortRace(signal, () =>
      metadataProvider.fetchMetadata(metaReq, signal),
    );
    if (!metaInvoke.ok) {
      return {
        ok: false,
        result:
          metaInvoke.reason === "invalid_request"
            ? { status: "denied", reason: "invalid_request" }
            : { status: "failed", reason: metaInvoke.reason },
      };
    }

    let rawMeta: RawMetadataResult;
    try {
      rawMeta = validateRawMetadataResult(metaInvoke.value);
    } catch {
      return { ok: false, result: { status: "denied", reason: "invalid_response" } };
    }

    if (
      !envelopeProviderCodeMatches(rawMeta.envelope.providerCode, binding.providerCode) ||
      !envelopeNativeSeriesKeyMatches(rawMeta.envelope.nativeSeriesKey, record.nativeKey)
    ) {
      return { ok: false, result: { status: "denied", reason: "identity_violation" } };
    }

    return { ok: true, metadata: rawMeta };
  }

  async function getEpisodes(
    rawRequest: SeriesSubjectRequest,
    signal: AbortSignal,
  ): Promise<GatewayResult<GatewayCompletedBatch<NormalizedEpisode>>> {
    return executeOperation(async () => {
      const initialAbort = readGenuineAborted(signal);
      if (initialAbort === null) {
        return { status: "denied", reason: "invalid_request" };
      }
      if (initialAbort === true) {
        return { status: "failed", reason: "cancellation" };
      }

      let request: SeriesSubjectRequest;
      try {
        request = validateSeriesSubjectRequest(rawRequest);
      } catch {
        return { status: "denied", reason: "invalid_request" };
      }

      let providerKey: string;
      try {
        providerKey = normalizeProviderCode(request.providerCode);
      } catch {
        return { status: "denied", reason: "missing_endpoint_binding" };
      }

      const binding = bindingStore.lookupSubjectBinding("episodes", providerKey);
      if (binding === undefined) {
        return { status: "denied", reason: "missing_endpoint_binding" };
      }

      // S-9: Require enabled episodes AND enabled metadata capability/policy/binding.
      const resolvedTarget = resolveProviderAndPolicy(binding.providerCode, "episodes");
      if (!resolvedTarget.ok) {
        return resolvedTarget.denial;
      }
      const resolvedMeta = resolveProviderAndPolicy(binding.providerCode, "metadata");
      if (!resolvedMeta.ok) {
        return resolvedMeta.denial;
      }
      const episodesProvider = resolvedTarget.context.adapter.episodesProvider!;
      const metadataProvider = resolvedMeta.context.adapter.metadataProvider!;
      // A1: Effective trust is moreRestrictiveTrust(metadataTrust, targetTrust)
      const effectiveTrust = moreRestrictiveTrust(
        resolvedMeta.trustTier,
        resolvedTarget.trustTier,
      );

      const identity = resolveExistingIdentity(binding.providerCode, request.nativeKey);
      if (!identity.ok) {
        return identity.result;
      }
      const record = identity.record;

      // Step 1: Preflight metadata fetch (NO cacheBypass) & target series-level eval
      const preMeta = await fetchAndValidateMetadata(
        binding,
        metadataProvider,
        record,
        signal,
        false,
      );
      if (!preMeta.ok) {
        return preMeta.result;
      }

      const evaluator = evaluateHostForBinding(binding);
      const preFlags = buildProviderFlagsFromRaw(preMeta.metadata.media.contentFlags);
      const preTax = buildTaxonomyFromRaw(preMeta.metadata.media);
      const preSeriesOutcome = evaluator.evaluateDetailedWithProvenance({
        boundary: "metadata",
        id: record.id,
        source: {
          providerCode: binding.providerCode,
          nativeKey: record.nativeKey,
          trustLevel: effectiveTrust,
        },
        ...(preFlags !== undefined ? { providerFlags: preFlags } : {}),
        ...(preTax !== undefined ? { taxonomy: preTax } : {}),
        text: buildTextFromRaw(preMeta.metadata.media),
      });
      if (preSeriesOutcome.result.decision !== "ALLOW" || preSeriesOutcome.provenance === null) {
        return { status: "denied", reason: "m3_rejected" };
      }

      // Step 2: Target episodes adapter call
      const episodesReq: SeriesSubjectRequest = nativeFreeze({
        providerCode: binding.providerCode,
        nativeKey: record.nativeKey,
      });
      const epInvoke = await invokeWithAbortRace(signal, () =>
        episodesProvider.fetchEpisodes(episodesReq, signal),
      );
      if (!epInvoke.ok) {
        return epInvoke.reason === "invalid_request"
          ? { status: "denied", reason: "invalid_request" }
          : { status: "failed", reason: epInvoke.reason };
      }

      // Step 3: Validate episodes DTO (mandatory bounded season/episode, R10-C1)
      let rawEpisodes: RawEpisodesResult;
      try {
        rawEpisodes = validateRawEpisodesResult(epInvoke.value);
      } catch {
        return { status: "denied", reason: "invalid_response" };
      }
      if (
        !envelopeProviderCodeMatches(rawEpisodes.envelope.providerCode, binding.providerCode) ||
        !envelopeNativeSeriesKeyMatches(rawEpisodes.envelope.nativeSeriesKey, record.nativeKey)
      ) {
        return { status: "denied", reason: "identity_violation" };
      }

      // Reject whole batch on duplicate (season, episode) / episodeId (P2-H)
      const seenEpisodeIds = new Set<string>();
      const episodeSpecs: Array<{
        readonly episodeId: string;
        readonly season: number;
        readonly episode: number;
        readonly item: RawEpisodesResult["items"][number];
      }> = [];
      for (const item of rawEpisodes.items) {
        let episodeId: string;
        try {
          episodeId = buildEpisodeId(
            binding.providerCode,
            record.nativeKey,
            item.season,
            item.episode,
          );
        } catch {
          return { status: "denied", reason: "invalid_response" };
        }
        if (seenEpisodeIds.has(episodeId)) {
          return { status: "denied", reason: "invalid_response" };
        }
        seenEpisodeIds.add(episodeId);
        episodeSpecs.push({ episodeId, season: item.season, episode: item.episode, item });
      }

      // Step 4: Postflight second metadata fetch (cacheBypass: true) + fresh DB re-read
      const postMeta = await fetchAndValidateMetadata(
        binding,
        metadataProvider,
        record,
        signal,
        true,
      );
      if (!postMeta.ok) {
        return postMeta.result;
      }

      if (readGenuineAborted(signal) === true) {
        return { status: "failed", reason: "cancellation" };
      }
      if (!active) {
        return { status: "denied", reason: "runtime_invalidated" };
      }

      const freshIdentity = resolveExistingIdentity(binding.providerCode, record.nativeKey);
      if (!freshIdentity.ok) {
        return freshIdentity.result;
      }

      const postFlags = buildProviderFlagsFromRaw(postMeta.metadata.media.contentFlags);
      const postTax = buildTaxonomyFromRaw(postMeta.metadata.media);
      const postText = buildTextFromRaw(postMeta.metadata.media);

      // Postflight series-level eval under target "episodes" host context (no metadata ALLOW prerequisite)
      const postSeriesOutcome = evaluator.evaluateDetailedWithProvenance({
        boundary: "metadata",
        id: record.id,
        source: {
          providerCode: binding.providerCode,
          nativeKey: record.nativeKey,
          trustLevel: effectiveTrust,
        },
        ...(postFlags !== undefined ? { providerFlags: postFlags } : {}),
        ...(postTax !== undefined ? { taxonomy: postTax } : {}),
        text: postText,
      });
      if (postSeriesOutcome.result.decision !== "ALLOW" || postSeriesOutcome.provenance === null) {
        return { status: "denied", reason: "m3_rejected" };
      }

      const issuedAtMs = validateFiniteTimestampMs(clock);
      if (issuedAtMs === null) {
        return { status: "failed", reason: "clock_error" };
      }

      const metadataDigest = sha256DomainTagHex(
        CANONICAL_DOMAIN_TAGS.metadata,
        postMeta.metadata.media,
      );

      // Step 5: Mint non-consumable parent linkage handle & evaluate each episode independently
      const parentLinkageHandle = mintParentLinkage({
        providerCode: binding.providerCode,
        operation: "episodes",
        endpointId: binding.endpointId,
        categoryId: binding.categoryId,
        subjectCanonicalId: record.id,
        nativeKey: record.nativeKey,
        provenance: postSeriesOutcome.provenance,
        metadataDigest,
        issuedAtMs,
      });
      if (parentLinkageHandle === null) {
        return { status: "denied", reason: "m3_rejected" };
      }

      const seriesSignals: SafetySeriesSignals = {
        id: record.id,
        source: {
          providerCode: binding.providerCode,
          nativeKey: record.nativeKey,
          trustLevel: resolvedMeta.trustTier,
        },
        ...(postFlags !== undefined ? { providerFlags: postFlags } : {}),
        ...(postTax !== undefined ? { taxonomy: postTax } : {}),
        text: postText,
      };

      const acceptedEnvelopes: AuthorizedItemEnvelope<NormalizedEpisode>[] = [];
      let rejectedCount = 0;

      for (const spec of episodeSpecs) {
        const episodeInput: SafetyEpisodeInput = {
          id: spec.episodeId,
          season: spec.season,
          episode: spec.episode,
          ...(spec.item.title !== undefined ? { title: spec.item.title } : {}),
          ...(spec.item.name !== undefined ? { name: spec.item.name } : {}),
          ...(spec.item.overview !== undefined ? { overview: spec.item.overview } : {}),
        };
        const epOutcome = evaluator.evaluateDetailedWithProvenance({
          boundary: "episodes",
          id: spec.episodeId,
          parentSeriesId: record.id,
          source: {
            providerCode: binding.providerCode,
            nativeKey: record.nativeKey,
            trustLevel: resolvedTarget.trustTier,
          },
          seriesSignals,
          episode: episodeInput,
        });
        if (epOutcome.result.decision !== "ALLOW" || epOutcome.provenance === null) {
          rejectedCount += 1;
          continue;
        }
        const normalized: NormalizedEpisode = {
          canonicalId: spec.episodeId,
          providerCode: binding.providerCode,
          nativeKey: record.nativeKey,
          season: spec.season,
          episode: spec.episode,
          ...(spec.item.title !== undefined ? { title: spec.item.title } : {}),
          ...(spec.item.name !== undefined ? { name: spec.item.name } : {}),
          ...(spec.item.overview !== undefined ? { overview: spec.item.overview } : {}),
          ...(spec.item.thumbnail !== undefined ? { thumbnail: spec.item.thumbnail } : {}),
        };
        const sealed = sealItem({
          providerCode: binding.providerCode,
          operation: "episodes",
          boundary: "episodes",
          phase: "episode_item",
          endpointId: binding.endpointId,
          categoryId: binding.categoryId,
          subjectCanonicalId: spec.episodeId,
          parentCanonicalId: record.id,
          nativeKey: record.nativeKey,
          season: spec.season,
          episode: spec.episode,
          evalProvenance: epOutcome.provenance,
          freshPostflight: true,
          parentLinkageHandle,
          rawItemDigest: null,
          rawBatchDigest: null,
          streamIndex: null,
          rawStreamCount: null,
          payload: normalized,
          issuedAtMs,
        });
        if (sealed === null) {
          rejectedCount += 1;
          continue;
        }
        acceptedEnvelopes.push(sealed);
      }

      // P2-I: Zero safe episodes returns denied: m3_rejected
      if (acceptedEnvelopes.length === 0) {
        return { status: "denied", reason: "m3_rejected" };
      }

      return nativeFreeze({
        status: "completed" as const,
        items: nativeFreeze(acceptedEnvelopes),
        batchSummary: createBatchSummary(
          binding.providerCode,
          "episodes",
          acceptedEnvelopes.length,
          rejectedCount,
        ),
      });
    });
  }

  async function getStreams(
    rawRequest: StreamsSubjectRequest,
    signal: AbortSignal,
  ): Promise<GatewayResult<GatewayCompletedBatch<NormalizedStream>>> {
    return executeOperation(async () => {
      const initialAbort = readGenuineAborted(signal);
      if (initialAbort === null) {
        return { status: "denied", reason: "invalid_request" };
      }
      if (initialAbort === true) {
        return { status: "failed", reason: "cancellation" };
      }

      let request: StreamsSubjectRequest;
      try {
        request = validateStreamsSubjectRequest(rawRequest);
      } catch {
        return { status: "denied", reason: "invalid_request" };
      }

      let providerKey: string;
      try {
        providerKey = normalizeProviderCode(request.providerCode);
      } catch {
        return { status: "denied", reason: "missing_endpoint_binding" };
      }

      const binding = bindingStore.lookupSubjectBinding("streams", providerKey);
      if (binding === undefined) {
        return { status: "denied", reason: "missing_endpoint_binding" };
      }

      // S-9: Require enabled streams AND enabled metadata capability/policy/binding.
      const resolvedTarget = resolveProviderAndPolicy(binding.providerCode, "streams");
      if (!resolvedTarget.ok) {
        return resolvedTarget.denial;
      }
      const resolvedMeta = resolveProviderAndPolicy(binding.providerCode, "metadata");
      if (!resolvedMeta.ok) {
        return resolvedMeta.denial;
      }
      const streamsProvider = resolvedTarget.context.adapter.streamsProvider!;
      const metadataProvider = resolvedMeta.context.adapter.metadataProvider!;

      const identity = resolveExistingIdentity(binding.providerCode, request.nativeKey);
      if (!identity.ok) {
        return identity.result;
      }
      const record = identity.record;

      let episodeId: string;
      try {
        episodeId = buildEpisodeId(
          binding.providerCode,
          record.nativeKey,
          request.season,
          request.episode,
        );
      } catch {
        return { status: "denied", reason: "invalid_request" };
      }

      // Step 1: Preflight metadata fetch (NO cacheBypass) + target stream preflight with exact episodeId
      const preMeta = await fetchAndValidateMetadata(
        binding,
        metadataProvider,
        record,
        signal,
        false,
      );
      if (!preMeta.ok) {
        return preMeta.result;
      }

      const evaluator = evaluateHostForBinding(binding);
      const preFlags = buildProviderFlagsFromRaw(preMeta.metadata.media.contentFlags);
      const preTax = buildTaxonomyFromRaw(preMeta.metadata.media);
      const preSeriesSignals: SafetySeriesSignals = {
        id: record.id,
        source: {
          providerCode: binding.providerCode,
          nativeKey: record.nativeKey,
          trustLevel: resolvedMeta.trustTier,
        },
        ...(preFlags !== undefined ? { providerFlags: preFlags } : {}),
        ...(preTax !== undefined ? { taxonomy: preTax } : {}),
        text: buildTextFromRaw(preMeta.metadata.media),
      };
      const preEpisodeSignals: SafetyEpisodeInput = {
        id: episodeId,
        season: request.season,
        episode: request.episode,
      };
      const preOutcome = evaluator.evaluateDetailedWithProvenance({
        boundary: "streams",
        id: episodeId,
        parentSeriesId: record.id,
        source: {
          providerCode: binding.providerCode,
          nativeKey: record.nativeKey,
          trustLevel: resolvedTarget.trustTier,
        },
        seriesSignals: preSeriesSignals,
        episode: preEpisodeSignals,
      });
      if (preOutcome.result.decision !== "ALLOW" || preOutcome.provenance === null) {
        return { status: "denied", reason: "m3_rejected" };
      }

      // Step 2: Target streams adapter call
      const streamsReq: StreamsSubjectRequest = nativeFreeze({
        providerCode: binding.providerCode,
        nativeKey: record.nativeKey,
        season: request.season,
        episode: request.episode,
      });
      const streamInvoke = await invokeWithAbortRace(signal, () =>
        streamsProvider.fetchStreams(streamsReq, signal),
      );
      if (!streamInvoke.ok) {
        return streamInvoke.reason === "invalid_request"
          ? { status: "denied", reason: "invalid_request" }
          : { status: "failed", reason: streamInvoke.reason };
      }

      // Step 3: URL-opaque DTO validation + streaming raw digests (zero URL parsing/logging)
      let rawStreams: RawStreamsResult;
      try {
        rawStreams = validateRawStreamsResult(streamInvoke.value);
      } catch {
        return { status: "denied", reason: "invalid_response" };
      }

      if (
        !envelopeProviderCodeMatches(rawStreams.envelope.providerCode, binding.providerCode) ||
        !envelopeNativeSeriesKeyMatches(rawStreams.envelope.nativeSeriesKey, record.nativeKey) ||
        rawStreams.envelope.season !== request.season ||
        rawStreams.envelope.episode !== request.episode
      ) {
        return { status: "denied", reason: "identity_violation" };
      }

      const rawStreamCount = rawStreams.items.length;
      const rawEnvDigest = sha256DomainTagHex(
        CANONICAL_DOMAIN_TAGS.streamRawEnvelope,
        rawStreams.envelope,
      );
      const rawItemDigests: string[] = new Array(rawStreamCount);
      const batchHash = createHash("sha256");
      batchHash.update(`${CANONICAL_DOMAIN_TAGS.streamRawBatch}\0`);
      batchHash.update(`${rawEnvDigest}\0`);
      batchHash.update(`${String(rawStreamCount)}\0`);
      for (let i = 0; i < rawStreamCount; i += 1) {
        const itemDigest = sha256DomainTagHex(
          CANONICAL_DOMAIN_TAGS.streamRawItem,
          rawStreams.items[i],
        );
        rawItemDigests[i] = itemDigest;
        batchHash.update(`${itemDigest}\0`);
      }
      const rawBatchDigest = batchHash.digest("hex");

      // Step 4: Postflight second metadata fetch (cacheBypass: true) + fresh DB re-read
      const postMeta = await fetchAndValidateMetadata(
        binding,
        metadataProvider,
        record,
        signal,
        true,
      );
      if (!postMeta.ok) {
        return postMeta.result;
      }

      if (readGenuineAborted(signal) === true) {
        return { status: "failed", reason: "cancellation" };
      }
      if (!active) {
        return { status: "denied", reason: "runtime_invalidated" };
      }

      const freshIdentity = resolveExistingIdentity(binding.providerCode, record.nativeKey);
      if (!freshIdentity.ok) {
        return freshIdentity.result;
      }

      const postFlags = buildProviderFlagsFromRaw(postMeta.metadata.media.contentFlags);
      const postTax = buildTaxonomyFromRaw(postMeta.metadata.media);
      const postSeriesSignals: SafetySeriesSignals = {
        id: record.id,
        source: {
          providerCode: binding.providerCode,
          nativeKey: record.nativeKey,
          trustLevel: resolvedMeta.trustTier,
        },
        ...(postFlags !== undefined ? { providerFlags: postFlags } : {}),
        ...(postTax !== undefined ? { taxonomy: postTax } : {}),
        text: buildTextFromRaw(postMeta.metadata.media),
      };
      const postOutcome = evaluator.evaluateDetailedWithProvenance({
        boundary: "streams",
        id: episodeId,
        parentSeriesId: record.id,
        source: {
          providerCode: binding.providerCode,
          nativeKey: record.nativeKey,
          trustLevel: resolvedTarget.trustTier,
        },
        seriesSignals: postSeriesSignals,
        episode: preEpisodeSignals,
      });
      if (postOutcome.result.decision !== "ALLOW" || postOutcome.provenance === null) {
        // Raw response dropped immediately without URL exposure/logging.
        return { status: "denied", reason: "m3_rejected" };
      }

      const issuedAtMs = validateFiniteTimestampMs(clock);
      if (issuedAtMs === null) {
        return { status: "failed", reason: "clock_error" };
      }

      const metadataDigest = sha256DomainTagHex(
        CANONICAL_DOMAIN_TAGS.metadata,
        postMeta.metadata.media,
      );

      const parentLinkageHandle = mintParentLinkage({
        providerCode: binding.providerCode,
        operation: "streams",
        endpointId: binding.endpointId,
        categoryId: binding.categoryId,
        subjectCanonicalId: record.id,
        nativeKey: record.nativeKey,
        provenance: postOutcome.provenance,
        metadataDigest,
        issuedAtMs,
      });
      if (parentLinkageHandle === null) {
        return { status: "denied", reason: "m3_rejected" };
      }

      // Step 5: Post-ALLOW final stream URL validation (A2) & Option B per-stream sealing
      const acceptedEnvelopes: AuthorizedItemEnvelope<NormalizedStream>[] = [];
      let rejectedCount = 0;

      for (let i = 0; i < rawStreamCount; i += 1) {
        const stream = rawStreams.items[i]!;
        const urlCheck = validateFinalStreamUrl(stream.url, streamUrlPolicy);
        if (!urlCheck.ok) {
          rejectedCount += 1;
          continue;
        }
        const normalized: NormalizedStream = {
          canonicalId: episodeId,
          parentSeriesId: record.id,
          providerCode: binding.providerCode,
          nativeKey: record.nativeKey,
          season: request.season,
          episode: request.episode,
          url: urlCheck.normalizedUrl,
          ...(stream.name !== undefined ? { name: stream.name } : {}),
          ...(stream.behaviorHints !== undefined ? { behaviorHints: stream.behaviorHints } : {}),
        };
        const sealed = sealItem({
          providerCode: binding.providerCode,
          operation: "streams",
          boundary: "streams",
          phase: "stream_item",
          endpointId: binding.endpointId,
          categoryId: binding.categoryId,
          subjectCanonicalId: episodeId,
          parentCanonicalId: record.id,
          nativeKey: record.nativeKey,
          season: request.season,
          episode: request.episode,
          evalProvenance: postOutcome.provenance,
          freshPostflight: true,
          parentLinkageHandle,
          rawItemDigest: rawItemDigests[i]!,
          rawBatchDigest,
          streamIndex: i,
          rawStreamCount,
          payload: normalized,
          issuedAtMs,
        });
        if (sealed === null) {
          rejectedCount += 1;
          continue;
        }
        acceptedEnvelopes.push(sealed);
      }

      return nativeFreeze({
        status: "completed" as const,
        items: nativeFreeze(acceptedEnvelopes),
        batchSummary: createBatchSummary(
          binding.providerCode,
          "streams",
          acceptedEnvelopes.length,
          rejectedCount,
        ),
      });
    });
  }

  // ===========================================================================
  // Phase A + Trap-Free Synchronous Phase B Release (§6.3)
  // ===========================================================================

  function releaseAuthorizedPayload<T>(
    handle: SealedPayloadHandle<T>,
    nonAuthoritativeHint?: unknown,
  ): ReleaseOutcome<T> {
    // --- PHASE A: Caller-controlled pre-checks ---
    let extractedHint: ExtractedHint | null = null;
    if (nonAuthoritativeHint !== undefined) {
      try {
        extractedHint = extractNonAuthoritativeHint(nonAuthoritativeHint);
      } catch {
        return nativeFreeze({ status: "rejected", reason: "invalid_hint" });
      }
      if (extractedHint === null) {
        return nativeFreeze({ status: "rejected", reason: "invalid_hint" });
      }
    }

    if (handle === null || typeof handle !== "object") {
      return nativeFreeze({ status: "rejected", reason: "unknown_or_forged_handle" });
    }
    if (nativeReflectApply(nativeWeakSetHas, batchSummaryMarkers, [handle]) as boolean) {
      return nativeFreeze({ status: "rejected", reason: "batch_summary_non_authorizing" });
    }

    // P2-2: Clock read after hint extraction and batch-summary checks so expiry
    // validation uses a fresh timestamp (R7-C2).
    const nowMs = validateFiniteTimestampMs(clock);
    if (nowMs === null) {
      return nativeFreeze({ status: "rejected", reason: "clock_error" });
    }

    // --- PHASE B: Trap-free synchronous critical section ---
    // Zero await, zero callbacks, zero getters, zero loggers, zero clock calls,
    // zero DB reads, zero Proxy traps.
    const record = nativeReflectApply(nativeWeakMapGet, sealedStore, [
      handle as unknown as SealedPayloadHandle<unknown>,
    ]) as InternalSealedRecord<T> | undefined;
    if (record === undefined) {
      return nativeFreeze({ status: "rejected", reason: "unknown_or_forged_handle" });
    }

    if (!active) {
      return nativeFreeze({ status: "rejected", reason: "runtime_invalidated" });
    }

    if (
      record.runtimeInstanceId !== runtimeInstanceId ||
      record.gatewayInstanceId !== gatewayInstanceId ||
      record.policyInstanceId !== policyInstanceId ||
      record.registryInstanceId !== registryInstanceId
    ) {
      return nativeFreeze({ status: "rejected", reason: "cross_instance_handle" });
    }

    if (record.consumed) {
      return nativeFreeze({ status: "rejected", reason: "already_consumed" });
    }
    if (nowMs < record.issuedAtMs) {
      return nativeFreeze({ status: "rejected", reason: "clock_skew" });
    }
    if (nowMs > record.expiresAtMs) {
      return nativeFreeze({ status: "rejected", reason: "expired" });
    }

    if (
      record.policyVersion !== policyVersion ||
      record.blocklistVersion !== blocklistVersion
    ) {
      return nativeFreeze({ status: "rejected", reason: "policy_version_mismatch" });
    }

    const originCheck = isAllowedEvidenceOriginTuple({
      operation: record.operation,
      eligibilityBasis: record.eligibilityBasis,
      evidenceOrigin: record.evidenceOrigin,
      sourceScopeRef: record.sourceScopeRef,
      approvalRef: record.approvalRef,
    });
    if (!originCheck.ok) {
      return nativeFreeze({ status: "rejected", reason: originCheck.reason });
    }

    if (!isAllowedPhaseOperationBoundary(record.phase, record.operation, record.boundary)) {
      return nativeFreeze({ status: "rejected", reason: "context_mismatch" });
    }

    if (
      record.trustLevelSnapshot !== "standard" &&
      record.trustLevelSnapshot !== "verified_adult"
    ) {
      return nativeFreeze({ status: "rejected", reason: "context_mismatch" });
    }

    if (
      !bindingStore.hasVerifierBinding(
        record.providerCode,
        record.operation,
        record.endpointId,
        record.categoryId,
      )
    ) {
      return nativeFreeze({ status: "rejected", reason: "context_mismatch" });
    }

    if (record.phase === "episode_item" || record.phase === "stream_item") {
      if (!record.freshPostflight || record.parentLinkageHandle === null) {
        return nativeFreeze({ status: "rejected", reason: "parent_linkage_invalid" });
      }
      const linkage = nativeReflectApply(nativeWeakMapGet, linkageStore, [
        record.parentLinkageHandle,
      ]) as InternalParentLinkage | undefined;
      if (linkage === undefined) {
        return nativeFreeze({ status: "rejected", reason: "parent_linkage_invalid" });
      }
      if (nowMs < linkage.issuedAtMs) {
        return nativeFreeze({ status: "rejected", reason: "clock_skew" });
      }
      if (nowMs > linkage.expiresAtMs) {
        return nativeFreeze({ status: "rejected", reason: "expired" });
      }
      const linkageCheck = validateParentChildLinkage(
        linkage,
        record,
        authorityIds,
        expectedVersions,
      );
      if (!linkageCheck.ok) {
        return nativeFreeze({ status: "rejected", reason: linkageCheck.reason });
      }
    } else if (
      record.parentLinkageHandle !== null ||
      record.parentCanonicalId !== null ||
      record.season !== null ||
      record.episode !== null
    ) {
      return nativeFreeze({ status: "rejected", reason: "context_mismatch" });
    }

    if (extractedHint !== null) {
      for (const [k, v] of extractedHint.entries) {
        const actual = (record as unknown as Record<string, unknown>)[k];
        if (actual !== v) {
          return nativeFreeze({ status: "rejected", reason: "hint_mismatch" });
        }
      }
    }

    let recomputedDigest: string;
    try {
      recomputedDigest = canonicalDigestForPhase(record.phase, record.frozenPayload);
    } catch {
      return nativeFreeze({ status: "rejected", reason: "digest_mismatch" });
    }
    if (recomputedDigest !== record.finalNormalizedDigest) {
      return nativeFreeze({ status: "rejected", reason: "digest_mismatch" });
    }

    if (record.phase === "stream_item") {
      if (
        !validateRawStreamBindingMetadata({
          rawItemDigest: record.rawItemDigest,
          rawBatchDigest: record.rawBatchDigest,
          streamIndex: record.streamIndex,
          rawStreamCount: record.rawStreamCount,
        })
      ) {
        return nativeFreeze({ status: "rejected", reason: "raw_digest_mismatch" });
      }
    }

    // Step 9: Consume ONLY after all checks pass
    record.consumed = true;

    // Step 10: Release exact deep-frozen payload
    return nativeFreeze({
      status: "released",
      payload: record.frozenPayload,
      provenance: record.provenance,
    });
  }

  const gateway: ProviderGatewayFacade = nativeFreeze({
    getCatalog,
    getSearch,
    getMetadata,
    getEpisodes,
    getStreams,
    releaseAuthorizedPayload,
  });

  return nativeFreeze({
    policyVersion,
    gateway,
    invalidate(): void {
      active = false;
    },
    isActive(): boolean {
      return active;
    },
  });
}
