import { isValidOpaqueAuditRef } from "../utils/audit-ref.js";
import type {
  LogicalOperation,
  SafetyDirectEvidenceApproval,
  SafetySourceScopeEvidence,
  SourceTrustLevel,
} from "../utils/safety-boundary.js";
import { ValidationError } from "../utils/errors.js";
import { normalizeProviderCode } from "../utils/id-codec.js";

export type CapabilityName = LogicalOperation;

export const DEFAULT_POLICY_VERSION = "policy_default_v1" as const;

export interface PolicyEntry {
  readonly enabled: boolean;
  readonly trustTier?: SourceTrustLevel;
}

export interface PolicyEntryInput {
  readonly providerCode: string;
  readonly capability: CapabilityName;
  readonly enabled: boolean;
  readonly trustTier?: SourceTrustLevel;
}

export interface ProviderTrustPolicyOptions {
  readonly policyVersion: string;
  readonly defaultTrustLevel: SourceTrustLevel;
  readonly auditedSourceScopes?: readonly SafetySourceScopeEvidence[];
  readonly directEvidenceApprovals?: readonly SafetyDirectEvidenceApproval[];
}

export interface ProviderTrustPolicy {
  readonly policyVersion: string;
  readonly lookupPolicyEntry: (
    providerCode: string,
    capability: CapabilityName,
  ) => PolicyEntry | undefined;
  readonly resolveAuditedSourceScope: (
    providerCode: string,
    operation: LogicalOperation,
    endpointId: string,
    categoryId: string | null,
  ) => SafetySourceScopeEvidence | undefined;
  readonly resolveDirectEvidenceApproval: (
    providerCode: string,
    operation: LogicalOperation,
    endpointId: string,
  ) => SafetyDirectEvidenceApproval | undefined;
  readonly defaultTrustLevel: () => SourceTrustLevel;
}

// Collision-free non-string key sentinel so categoryId === null and literal "null" never collide.
const NULL_CATEGORY_KEY = Symbol("null_category");
type CategoryMapKey = string | typeof NULL_CATEGORY_KEY;

const VALID_SOURCE_TRUST_LEVELS: ReadonlySet<SourceTrustLevel> = new Set([
  "verified_adult",
  "standard",
  "untrusted",
  "unknown",
]);

const VALID_CAPABILITIES: ReadonlySet<CapabilityName> = new Set([
  "catalog",
  "search",
  "metadata",
  "episodes",
  "streams",
]);

const POLICY_OPTIONS_KEYS: ReadonlySet<string> = new Set([
  "policyVersion",
  "defaultTrustLevel",
  "auditedSourceScopes",
  "directEvidenceApprovals",
]);

const POLICY_ENTRY_KEYS: ReadonlySet<string> = new Set([
  "providerCode",
  "capability",
  "enabled",
  "trustTier",
]);

const SOURCE_SCOPE_KEYS: ReadonlySet<string> = new Set([
  "providerCode",
  "operation",
  "endpointId",
  "categoryId",
  "classification",
  "auditRef",
  "verifiedAt",
]);

const DIRECT_APPROVAL_KEYS: ReadonlySet<string> = new Set([
  "providerCode",
  "operation",
  "endpointId",
  "auditRef",
  "verifiedAt",
]);

const SCOPE_CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const POLICY_VERSION_REGEX = /^[\x21-\x7e]{1,64}$/;
const ARRAY_INDEX_REGEX = /^(?:0|[1-9][0-9]*)$/;
const MAX_SCOPE_TOKEN_LENGTH = 128;
const MAX_TIMESTAMP_LENGTH = 64;

function isPlainClosedObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function extractClosedOwnDataRecord(
  raw: unknown,
  allowedKeys: ReadonlySet<string>,
  label: string,
): Record<string, unknown> {
  if (!isPlainClosedObject(raw)) {
    throw new ValidationError(`${label} must be a plain object.`);
  }
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== "string") {
      throw new ValidationError(`${label} must not contain symbol keys.`);
    }
    if (!allowedKeys.has(key)) {
      throw new ValidationError(`${label} contains unexpected property "${key}".`);
    }
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    if (desc === undefined || !Object.hasOwn(desc, "value") || desc.enumerable !== true) {
      throw new ValidationError(`${label} property "${key}" must be an own enumerable data property.`);
    }
    out[key] = desc.value;
  }
  return out;
}

function readOwnArrayElements(raw: unknown, label: string): unknown[] {
  if (!Array.isArray(raw)) {
    throw new ValidationError(`${label} must be an array.`);
  }
  if (Object.getPrototypeOf(raw) !== Array.prototype) {
    throw new ValidationError(`${label} must be a plain array.`);
  }
  const len = raw.length;
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== "string") {
      throw new ValidationError(`${label} must not contain symbol keys.`);
    }
    if (key === "length") {
      continue;
    }
    if (!ARRAY_INDEX_REGEX.test(key) || Number(key) >= len) {
      throw new ValidationError(`${label} contains unexpected property "${key}".`);
    }
  }
  const out: unknown[] = new Array(len);
  for (let i = 0; i < len; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(raw, String(i));
    if (desc === undefined || !Object.hasOwn(desc, "value") || desc.enumerable !== true) {
      throw new ValidationError(`${label} element ${i} must be an own enumerable data property.`);
    }
    out[i] = desc.value;
  }
  return out;
}

export function assertValidPolicyVersion(value: unknown, label = "policyVersion"): string {
  if (typeof value !== "string" || !POLICY_VERSION_REGEX.test(value)) {
    throw new ValidationError(
      `${label} must be a non-empty trimmed printable ASCII token (max 64 chars, no whitespace or control chars).`,
    );
  }
  return value;
}

function assertValidTrustLevel(value: unknown, label: string): SourceTrustLevel {
  if (typeof value !== "string" || !VALID_SOURCE_TRUST_LEVELS.has(value as SourceTrustLevel)) {
    throw new ValidationError(
      `${label} must be one of: ${Array.from(VALID_SOURCE_TRUST_LEVELS).join(", ")}.`,
    );
  }
  return value as SourceTrustLevel;
}

function assertValidOperation(value: unknown, label: string): LogicalOperation {
  if (typeof value !== "string" || !VALID_CAPABILITIES.has(value as CapabilityName)) {
    throw new ValidationError(
      `${label} must be one of: ${Array.from(VALID_CAPABILITIES).join(", ")}.`,
    );
  }
  return value as LogicalOperation;
}

function assertValidNormalizedProviderCode(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new ValidationError(`${label} must be a primitive string.`);
  }
  if (value.length === 0 || value.trim().length === 0) {
    throw new ValidationError(`${label} must not be empty.`);
  }
  if (value !== value.trim()) {
    throw new ValidationError(`${label} must not have leading or trailing whitespace.`);
  }
  try {
    return normalizeProviderCode(value);
  } catch {
    throw new ValidationError(`${label} is invalid.`);
  }
}

function assertValidExactProviderCode(value: unknown, label: string): string {
  const normalized = assertValidNormalizedProviderCode(value, label);
  if (value !== normalized) {
    throw new ValidationError(`${label} must be already normalized lowercase ASCII.`);
  }
  return normalized;
}

function isValidExactScopeToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_SCOPE_TOKEN_LENGTH &&
    value === value.trim() &&
    !SCOPE_CONTROL_CHAR_REGEX.test(value)
  );
}

function assertValidExactScopeToken(value: unknown, label: string): string {
  if (!isValidExactScopeToken(value)) {
    throw new ValidationError(`${label} must be a valid exact non-empty token.`);
  }
  return value;
}

function assertValidOpaqueAuditRefOrThrow(value: unknown, label: string): string {
  if (!isValidOpaqueAuditRef(value)) {
    throw new ValidationError(`${label} must be a valid opaque audit reference.`);
  }
  return value;
}

function isValidIsoTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_TIMESTAMP_LENGTH &&
    value === value.trim() &&
    !SCOPE_CONTROL_CHAR_REGEX.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function assertValidIsoTimestamp(value: unknown, label: string): string {
  if (!isValidIsoTimestamp(value)) {
    throw new ValidationError(`${label} must be a valid ISO timestamp string.`);
  }
  return value;
}

function isExactNormalizedProviderCode(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value !== value.trim()) {
    return false;
  }
  try {
    return normalizeProviderCode(value) === value;
  } catch {
    return false;
  }
}

function toCategoryKey(categoryId: string | null): CategoryMapKey {
  return categoryId === null ? NULL_CATEGORY_KEY : categoryId;
}

function parseAuditedSourceScope(raw: unknown): SafetySourceScopeEvidence {
  const record = extractClosedOwnDataRecord(raw, SOURCE_SCOPE_KEYS, "Audited source scope");
  const providerCode = assertValidExactProviderCode(
    record.providerCode,
    "Audited source scope providerCode",
  );
  const operation = assertValidOperation(
    record.operation,
    "Audited source scope operation",
  );
  const endpointId = assertValidExactScopeToken(
    record.endpointId,
    "Audited source scope endpointId",
  );
  const rawCategoryId = record.categoryId;
  let categoryId: string | null;
  if (rawCategoryId === null) {
    categoryId = null;
  } else {
    categoryId = assertValidExactScopeToken(
      rawCategoryId,
      "Audited source scope categoryId",
    );
  }
  if (record.classification !== "adult_only") {
    throw new ValidationError('Audited source scope classification must be "adult_only".');
  }
  const auditRef = assertValidOpaqueAuditRefOrThrow(
    record.auditRef,
    "Audited source scope auditRef",
  );
  const verifiedAt = assertValidIsoTimestamp(
    record.verifiedAt,
    "Audited source scope verifiedAt",
  );
  return Object.freeze({
    providerCode,
    operation,
    endpointId,
    categoryId,
    classification: "adult_only",
    auditRef,
    verifiedAt,
  });
}

function parseDirectEvidenceApproval(raw: unknown): SafetyDirectEvidenceApproval {
  const record = extractClosedOwnDataRecord(
    raw,
    DIRECT_APPROVAL_KEYS,
    "Direct evidence approval",
  );
  const providerCode = assertValidExactProviderCode(
    record.providerCode,
    "Direct evidence approval providerCode",
  );
  const operation = assertValidOperation(
    record.operation,
    "Direct evidence approval operation",
  );
  const endpointId = assertValidExactScopeToken(
    record.endpointId,
    "Direct evidence approval endpointId",
  );
  const auditRef = assertValidOpaqueAuditRefOrThrow(
    record.auditRef,
    "Direct evidence approval auditRef",
  );
  const verifiedAt = assertValidIsoTimestamp(
    record.verifiedAt,
    "Direct evidence approval verifiedAt",
  );
  return Object.freeze({
    providerCode,
    operation,
    endpointId,
    auditRef,
    verifiedAt,
  });
}

export function createProviderTrustPolicy(
  options: ProviderTrustPolicyOptions,
  entries?: readonly PolicyEntryInput[],
): ProviderTrustPolicy {
  const optionsRecord = extractClosedOwnDataRecord(
    options,
    POLICY_OPTIONS_KEYS,
    "Provider trust policy options",
  );
  const policyVersion = assertValidPolicyVersion(
    optionsRecord.policyVersion,
    "policyVersion",
  );
  const defaultTrustLevel = assertValidTrustLevel(
    optionsRecord.defaultTrustLevel,
    "defaultTrustLevel",
  );

  // Keyed by operation -> providerCode -> endpointId -> (categoryId | NULL_CATEGORY_KEY)
  const scopeMap = new Map<
    LogicalOperation,
    Map<string, Map<string, Map<CategoryMapKey, SafetySourceScopeEvidence>>>
  >();
  if (optionsRecord.auditedSourceScopes !== undefined) {
    const rawScopes = readOwnArrayElements(
      optionsRecord.auditedSourceScopes,
      "auditedSourceScopes",
    );
    for (const rawScope of rawScopes) {
      const scope = parseAuditedSourceScope(rawScope);
      let byProvider = scopeMap.get(scope.operation);
      if (byProvider === undefined) {
        byProvider = new Map<string, Map<string, Map<CategoryMapKey, SafetySourceScopeEvidence>>>();
        scopeMap.set(scope.operation, byProvider);
      }
      let byEndpoint = byProvider.get(scope.providerCode);
      if (byEndpoint === undefined) {
        byEndpoint = new Map<string, Map<CategoryMapKey, SafetySourceScopeEvidence>>();
        byProvider.set(scope.providerCode, byEndpoint);
      }
      let byCategory = byEndpoint.get(scope.endpointId);
      if (byCategory === undefined) {
        byCategory = new Map<CategoryMapKey, SafetySourceScopeEvidence>();
        byEndpoint.set(scope.endpointId, byCategory);
      }
      const categoryKey = toCategoryKey(scope.categoryId);
      if (byCategory.has(categoryKey)) {
        throw new ValidationError(
          `Duplicate audited source scope for (${scope.providerCode}, ${scope.operation}, ${scope.endpointId}, ${String(scope.categoryId)}).`,
        );
      }
      byCategory.set(categoryKey, scope);
    }
  }

  // Keyed by operation -> providerCode -> endpointId
  const directApprovalMap = new Map<
    LogicalOperation,
    Map<string, Map<string, SafetyDirectEvidenceApproval>>
  >();
  if (optionsRecord.directEvidenceApprovals !== undefined) {
    const rawApprovals = readOwnArrayElements(
      optionsRecord.directEvidenceApprovals,
      "directEvidenceApprovals",
    );
    for (const rawApproval of rawApprovals) {
      const approval = parseDirectEvidenceApproval(rawApproval);
      let byProvider = directApprovalMap.get(approval.operation);
      if (byProvider === undefined) {
        byProvider = new Map<string, Map<string, SafetyDirectEvidenceApproval>>();
        directApprovalMap.set(approval.operation, byProvider);
      }
      let byEndpoint = byProvider.get(approval.providerCode);
      if (byEndpoint === undefined) {
        byEndpoint = new Map<string, SafetyDirectEvidenceApproval>();
        byProvider.set(approval.providerCode, byEndpoint);
      }
      if (byEndpoint.has(approval.endpointId)) {
        throw new ValidationError(
          `Duplicate direct evidence approval for (${approval.providerCode}, ${approval.operation}, ${approval.endpointId}).`,
        );
      }
      byEndpoint.set(approval.endpointId, approval);
    }
  }

  const entriesMap = new Map<string, Map<CapabilityName, PolicyEntry>>();
  if (entries !== undefined) {
    const rawEntries = readOwnArrayElements(entries, "Policy entries");
    for (const rawEntry of rawEntries) {
      const record = extractClosedOwnDataRecord(rawEntry, POLICY_ENTRY_KEYS, "Policy entry input");
      const providerCode = assertValidNormalizedProviderCode(
        record.providerCode,
        "Policy entry providerCode",
      );
      const capability = assertValidOperation(record.capability, "Policy entry capability");
      const enabled = record.enabled;
      if (typeof enabled !== "boolean") {
        throw new ValidationError("Policy entry enabled must be a boolean.");
      }

      let trustTier: SourceTrustLevel | undefined;
      if (enabled) {
        trustTier = assertValidTrustLevel(record.trustTier, "trustTier");
      } else if (record.trustTier !== undefined) {
        trustTier = assertValidTrustLevel(record.trustTier, "trustTier");
      }

      let forProvider = entriesMap.get(providerCode);
      if (forProvider === undefined) {
        forProvider = new Map<CapabilityName, PolicyEntry>();
        entriesMap.set(providerCode, forProvider);
      }
      if (forProvider.has(capability)) {
        throw new ValidationError(
          `Duplicate policy entry for provider "${providerCode}" and capability "${capability}".`,
        );
      }
      const entry: PolicyEntry = Object.freeze({
        enabled,
        ...(trustTier !== undefined ? { trustTier } : {}),
      });
      forProvider.set(capability, entry);
    }
  }

  return Object.freeze({
    policyVersion,
    lookupPolicyEntry(
      providerCode: string,
      capability: CapabilityName,
    ): PolicyEntry | undefined {
      if (
        typeof providerCode !== "string" ||
        providerCode.length === 0 ||
        providerCode !== providerCode.trim() ||
        typeof capability !== "string" ||
        !VALID_CAPABILITIES.has(capability as CapabilityName)
      ) {
        return undefined;
      }
      let normalized: string;
      try {
        normalized = normalizeProviderCode(providerCode);
      } catch {
        return undefined;
      }
      const forProvider = entriesMap.get(normalized);
      if (forProvider === undefined) {
        return undefined;
      }
      return forProvider.get(capability);
    },
    resolveAuditedSourceScope(
      providerCode: string,
      operation: LogicalOperation,
      endpointId: string,
      categoryId: string | null,
    ): SafetySourceScopeEvidence | undefined {
      if (
        !isExactNormalizedProviderCode(providerCode) ||
        typeof operation !== "string" ||
        !VALID_CAPABILITIES.has(operation as CapabilityName) ||
        !isValidExactScopeToken(endpointId) ||
        !(categoryId === null || isValidExactScopeToken(categoryId))
      ) {
        return undefined;
      }
      return scopeMap
        .get(operation)
        ?.get(providerCode)
        ?.get(endpointId)
        ?.get(toCategoryKey(categoryId));
    },
    resolveDirectEvidenceApproval(
      providerCode: string,
      operation: LogicalOperation,
      endpointId: string,
    ): SafetyDirectEvidenceApproval | undefined {
      if (
        !isExactNormalizedProviderCode(providerCode) ||
        typeof operation !== "string" ||
        !VALID_CAPABILITIES.has(operation as CapabilityName) ||
        !isValidExactScopeToken(endpointId)
      ) {
        return undefined;
      }
      return directApprovalMap.get(operation)?.get(providerCode)?.get(endpointId);
    },
    defaultTrustLevel(): SourceTrustLevel {
      return defaultTrustLevel;
    },
  });
}

export const DEFAULT_PROVIDER_TRUST_POLICY: ProviderTrustPolicy = createProviderTrustPolicy({
  policyVersion: DEFAULT_POLICY_VERSION,
  defaultTrustLevel: "unknown",
});
