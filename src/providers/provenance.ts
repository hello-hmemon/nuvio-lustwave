import type { CapabilityName } from "./trust-policy.js";
import type {
  EligibilityBasis,
  LogicalOperation,
  SourceTrustLevel,
} from "../utils/safety-boundary.js";
import {
  MAX_SOURCE_SCOPE_REF_LENGTH,
  OPAQUE_AUDIT_REF_REGEX,
  isValidOpaqueAuditRef,
} from "../utils/audit-ref.js";
import { ValidationError } from "../utils/errors.js";
import { normalizeProviderCode, parseAddonId, type ParsedAddonId } from "../utils/id-codec.js";

export type GatewayOperation = LogicalOperation;
export type { EligibilityBasis };
export {
  MAX_SOURCE_SCOPE_REF_LENGTH,
  OPAQUE_AUDIT_REF_REGEX,
  isValidOpaqueAuditRef,
};

const VALID_OPERATIONS: ReadonlySet<GatewayOperation> = new Set([
  "catalog",
  "search",
  "metadata",
  "episodes",
  "streams",
]);

const VALID_TRUST_LEVELS: ReadonlySet<SourceTrustLevel> = new Set([
  "verified_adult",
  "standard",
  "untrusted",
  "unknown",
]);

export interface ProvenanceRecord {
  readonly providerCode: string;
  readonly operation: GatewayOperation;
  readonly subjectCanonicalId: string | null;
  readonly parentCanonicalId: string | null;
  readonly capability: CapabilityName;
  readonly trustLevelSnapshot: SourceTrustLevel;
  readonly eligibilityBasis: EligibilityBasis | null;
  readonly sourceScopeRef: string | null;
  readonly approvalRef: null;
  readonly createdAt: string;
}

function parseCanonicalId(
  value: unknown,
  expectedProviderCode: string,
  requireSeries: boolean,
  label: string,
): ParsedAddonId | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new ValidationError(`${label} must be null or a canonical lw:v1 identifier.`);
  }
  let parsed: ParsedAddonId;
  try {
    parsed = parseAddonId(value);
  } catch {
    throw new ValidationError(`${label} must be a valid canonical lw:v1 identifier.`);
  }
  if (parsed.providerCode !== expectedProviderCode) {
    throw new ValidationError(`${label} providerCode does not match provenance providerCode.`);
  }
  if (requireSeries && parsed.kind !== "series") {
    throw new ValidationError(`${label} must be a canonical lw:v1 series identifier.`);
  }
  return parsed;
}

/**
 * Public provenance record factory.
 *
 * Security invariant (P2-1): public construction MUST NOT assert successful
 * safety eligibility. `eligibilityBasis` and `sourceScopeRef` are always `null`
 * and are never inferred from `trustLevelSnapshot`, `verified_adult`, provider
 * policy membership, or caller arguments. Any extra 8th argument is rejected.
 *
 * Parent-child identity invariant (P3-2):
 * - When `subjectCanonicalId` is an episode ID and `parentCanonicalId` is
 *   provided, `subject.seriesId` must exactly equal `parent.id`.
 * - When `subjectCanonicalId` is a series ID and `parentCanonicalId` is
 *   provided, `parent.id` must exactly equal `subject.id` (matching the
 *   existing gateway model where series operations use `null` or self-parent).
 *
 * Phase 5 integration note: populating non-null eligibility provenance requires
 * a host-internal factory bound directly to an evaluated SafetyEvaluationResult.
 */
export function createProvenanceRecord(
  providerCode: string,
  operation: GatewayOperation,
  subjectCanonicalId: string | null,
  parentCanonicalId: string | null,
  capability: CapabilityName,
  trustLevelSnapshot: SourceTrustLevel,
  now: () => Date = () => new Date(),
  ...extraArgs: readonly unknown[]
): ProvenanceRecord {
  if (extraArgs.length > 0) {
    throw new ValidationError(
      "Public createProvenanceRecord cannot accept caller-supplied eligibility claims.",
    );
  }
  if (
    typeof providerCode !== "string" ||
    providerCode.length === 0 ||
    providerCode !== providerCode.trim()
  ) {
    throw new ValidationError("Provenance providerCode must be a normalized string.");
  }
  let normalizedProviderCode: string;
  try {
    normalizedProviderCode = normalizeProviderCode(providerCode);
  } catch {
    throw new ValidationError("Provenance providerCode is invalid.");
  }
  if (providerCode !== normalizedProviderCode) {
    throw new ValidationError("Provenance providerCode must be already normalized lowercase.");
  }
  if (typeof operation !== "string" || !VALID_OPERATIONS.has(operation)) {
    throw new ValidationError("Provenance operation is invalid.");
  }
  if (typeof capability !== "string" || !VALID_OPERATIONS.has(capability)) {
    throw new ValidationError("Provenance capability is invalid.");
  }
  if (typeof trustLevelSnapshot !== "string" || !VALID_TRUST_LEVELS.has(trustLevelSnapshot)) {
    throw new ValidationError("Provenance trustLevelSnapshot is invalid.");
  }

  const parsedSubject = parseCanonicalId(
    subjectCanonicalId,
    normalizedProviderCode,
    false,
    "subjectCanonicalId",
  );
  const parsedParent = parseCanonicalId(
    parentCanonicalId,
    normalizedProviderCode,
    true,
    "parentCanonicalId",
  );

  if (parsedSubject !== null && parsedParent !== null) {
    if (parsedSubject.kind === "episode" && parsedSubject.seriesId !== parsedParent.id) {
      throw new ValidationError(
        "Episode subjectCanonicalId series does not match parentCanonicalId.",
      );
    }
    if (parsedSubject.kind === "series" && parsedSubject.id !== parsedParent.id) {
      throw new ValidationError(
        "Series subjectCanonicalId parentCanonicalId must be null or match itself.",
      );
    }
  }

  const timestamp = now();
  if (!(timestamp instanceof Date) || Number.isNaN(timestamp.getTime())) {
    throw new ValidationError("Provenance clock must return a valid Date.");
  }

  const record: ProvenanceRecord = {
    providerCode: normalizedProviderCode,
    operation,
    subjectCanonicalId: parsedSubject !== null ? parsedSubject.id : null,
    parentCanonicalId: parsedParent !== null ? parsedParent.id : null,
    capability,
    trustLevelSnapshot,
    eligibilityBasis: null,
    sourceScopeRef: null,
    approvalRef: null,
    createdAt: timestamp.toISOString(),
  };
  return Object.freeze(record);
}
