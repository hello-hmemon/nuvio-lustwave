// Deterministic multi-signal fail-closed Content Safety Gate classifier.
// Evaluates manual denylist, source trust posture, provider adult flags,
// structured taxonomy, series text, episode metadata, and search queries.

import type { IdMappingRepository } from "../db/id-mapping-repository.js";
import type { SafetyDenylistRepository } from "../db/safety-denylist-repository.js";
import {
  MAX_EPISODE_NUMBER,
  MAX_SEASON_NUMBER,
  buildSeriesId,
  normalizeNativeKey,
  normalizeProviderCode,
  parseAddonId,
} from "../utils/id-codec.js";
import { isValidOpaqueAuditRef } from "../utils/audit-ref.js";
import type { Logger } from "../utils/logger.js";
import type {
  ContentSafetyGate,
  EligibilityBasis,
  EvidenceOrigin,
  LogicalOperation,
  SafetyBoundary,
  SafetyDecision,
  SafetyDirectEvidenceApproval,
  SafetyEvaluationInput,
  SafetyEvaluationResult,
  SafetyProviderFlags,
  SafetyReasonCode,
  SafetySeriesSignals,
  SafetySourceInfo,
  SafetySourceScopeEvidence,
  SafetyTaxonomyInput,
  SafetyTextInput,
  SourceTrustLevel,
} from "../utils/safety-boundary.js";
import {
  ADULT_DISAMBIGUATOR_TOKENS,
  ADULT_RATINGS,
  BLOCKLIST_RULES,
  BLOCKLIST_VERSION,
  CHILD_OR_GENERAL_RATINGS,
  CONTEXTUAL_YOUTH_FAMILY_MAP,
  CONTEXTUAL_YOUTH_TERMS,
  NON_ADULT_CONFLICT_RATINGS,
  SUPPORTING_YOUTH_CONTEXT_TOKENS,
  normalizeRatingToken,
  type BlocklistRule,
} from "./blocklists.js";
import {
  MAX_ALT_TITLES,
  MAX_SEARCH_SCAN_LENGTH,
  MAX_TAG_LENGTH,
  MAX_TAXONOMY_ITEMS_PER_LIST,
  MAX_TEXT_FIELD_LENGTH,
  normalizeCanonicalTag,
  normalizeTextForSafety,
  type NormalizedTextViews,
} from "./text-normalizer.js";

const VALID_TRUST_LEVELS = new Set<SourceTrustLevel>([
  "verified_adult",
  "standard",
  "untrusted",
  "unknown",
]);

const TRUST_RANK: Readonly<Record<SourceTrustLevel, number>> = {
  untrusted: 0,
  unknown: 1,
  standard: 2,
  verified_adult: 3,
};

const SAFE_LOG_PROVIDER_CODE_REGEX = /^[a-z0-9]{1,32}$/;
const SCOPE_CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const MAX_SCOPE_TOKEN_LENGTH = 128;

function isValidExactScopeToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_SCOPE_TOKEN_LENGTH &&
    value === value.trim() &&
    !SCOPE_CONTROL_CHAR_REGEX.test(value)
  );
}

function isValidIsoTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 64 &&
    value === value.trim() &&
    !SCOPE_CONTROL_CHAR_REGEX.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function readOwnProperty(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function moreRestrictiveTrust(
  a: SourceTrustLevel,
  b: SourceTrustLevel,
): SourceTrustLevel {
  return TRUST_RANK[a] <= TRUST_RANK[b] ? a : b;
}

const VALID_DECISIONS = new Set<SafetyDecision>([
  "ALLOW",
  "REJECT",
  "UNKNOWN",
]);

const VALID_BOUNDARIES = new Set<SafetyBoundary>([
  "catalog",
  "search",
  "metadata",
  "episodes",
  "streams",
]);

const VALID_OPERATIONS = new Set<LogicalOperation>([
  "catalog",
  "search",
  "metadata",
  "episodes",
  "streams",
]);

export type AuditedSourceScopeResolver = (
  providerCode: string,
  operation: LogicalOperation,
  endpointId: string,
  categoryId: string | null,
) => SafetySourceScopeEvidence | undefined;

export type DirectEvidenceApprovalResolver = (
  providerCode: string,
  operation: LogicalOperation,
  endpointId: string,
) => SafetyDirectEvidenceApproval | undefined;

export interface ContentSafetyGateOptions {
  readonly denylistRepository?: SafetyDenylistRepository;
  readonly idMappingRepository?: IdMappingRepository;
  readonly logger?: Logger;
  readonly defaultSourceTrust?: SourceTrustLevel;
  // Host-owned policy resolvers (wired to ProviderTrustPolicy in Phase 5).
  // NEVER used by the public SafetyGate returned from createContentSafetyGate().
  // Only invoked live inside createHostBoundSafetyAuthority().forOperation(hostOp),
  // bound to a frozen closure-owned host operation context.
  readonly resolveAuditedSourceScope?: AuditedSourceScopeResolver;
  readonly resolveDirectEvidenceApproval?: DirectEvidenceApprovalResolver;
}

export interface HostOperationContext {
  readonly providerCode: string;
  readonly operation: LogicalOperation;
  readonly endpointId: string;
  readonly categoryId?: string | null;
}

export interface HostEvaluationProvenance {
  readonly operation: LogicalOperation;
  readonly eligibilityBasis: EligibilityBasis;
  readonly evidenceOrigin: EvidenceOrigin;
  readonly sourceScopeRef: string | null;
  readonly approvalRef: string | null;
  readonly trustLevelSnapshot: SourceTrustLevel;
}

export interface HostBoundEvaluationOutcome {
  readonly result: SafetyEvaluationResult;
  readonly provenance: HostEvaluationProvenance | null;
}

export interface HostBoundSafetyEvaluator extends ContentSafetyGate {
  evaluateDetailedWithProvenance(input: SafetyEvaluationInput): HostBoundEvaluationOutcome;
}

export interface HostAuthorizedSafetyGate {
  readonly safetyGate: ContentSafetyGate;
  readonly forOperation: (hostOp: HostOperationContext) => HostBoundSafetyEvaluator;
}

const ALLOWED_HOST_OP_KEYS: ReadonlySet<string> = new Set([
  "providerCode",
  "operation",
  "endpointId",
  "categoryId",
]);

interface BoundHostOperationContext {
  readonly valid: true;
  readonly providerCode: string;
  readonly operation: LogicalOperation;
  readonly endpointId: string;
  readonly categoryId: string | null;
}

interface InvalidHostOperationContext {
  readonly valid: false;
}

type ParsedHostOperationContext =
  | BoundHostOperationContext
  | InvalidHostOperationContext;

function isPlainClosedObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Validate once, reject accessors/getters and extra/symbol keys, and copy
// normalized primitive strings into a frozen closure-owned context object.
// The original caller object is never read again.
function parseHostOperationContext(raw: unknown): ParsedHostOperationContext {
  if (!isPlainClosedObject(raw)) {
    return { valid: false };
  }
  const ownKeys = Reflect.ownKeys(raw);
  const values: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of ownKeys) {
    if (typeof key !== "string" || !ALLOWED_HOST_OP_KEYS.has(key)) {
      return { valid: false };
    }
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    if (desc === undefined || !Object.hasOwn(desc, "value")) {
      return { valid: false };
    }
    values[key] = desc.value;
  }

  const rawProviderCode = values["providerCode"];
  const rawOperation = values["operation"];
  const rawEndpointId = values["endpointId"];
  const rawCategoryId = values["categoryId"];

  if (typeof rawProviderCode !== "string") {
    return { valid: false };
  }
  let providerCode: string;
  try {
    providerCode = normalizeProviderCode(rawProviderCode);
  } catch {
    return { valid: false };
  }

  if (typeof rawOperation !== "string" || !VALID_OPERATIONS.has(rawOperation as LogicalOperation)) {
    return { valid: false };
  }
  const operation = rawOperation as LogicalOperation;

  if (!isValidExactScopeToken(rawEndpointId)) {
    return { valid: false };
  }

  let categoryId: string | null = null;
  if (rawCategoryId !== undefined && rawCategoryId !== null) {
    if (!isValidExactScopeToken(rawCategoryId)) {
      return { valid: false };
    }
    categoryId = rawCategoryId;
  }

  return Object.freeze({
    valid: true as const,
    providerCode,
    operation,
    endpointId: rawEndpointId,
    categoryId,
  });
}

interface EvaluationAccumulator {
  hasHardReject: boolean;
  hasUnknown: boolean;
  hasContextualYouthTerm: boolean;
  hasSupportingYouthContext: boolean;
  hasAdultDisambiguator: boolean;
  readonly contextualYouthFamilies: Set<string>;
  readonly reasonCodes: Set<SafetyReasonCode>;
  readonly matchedRuleIds: Set<string>;
  denylistEntryId?: string;
}

function createAccumulator(): EvaluationAccumulator {
  return {
    hasHardReject: false,
    hasUnknown: false,
    hasContextualYouthTerm: false,
    hasSupportingYouthContext: false,
    hasAdultDisambiguator: false,
    contextualYouthFamilies: new Set<string>(),
    reasonCodes: new Set<SafetyReasonCode>(),
    matchedRuleIds: new Set<string>(),
  };
}

function applyContextualYouthDecisions(
  acc: EvaluationAccumulator,
  rejectReason: SafetyReasonCode,
): void {
  if (acc.hasContextualYouthTerm && acc.hasSupportingYouthContext) {
    markReject(acc, rejectReason, "CONTEXTUAL_YOUTH_RISK");
    return;
  }
  if (
    acc.contextualYouthFamilies.size >= 2 &&
    (!acc.hasAdultDisambiguator || acc.contextualYouthFamilies.has("kiddy"))
  ) {
    markUnknown(acc, "age_ambiguous_term", "CONTEXTUAL_YOUTH_COMBINATION");
  }
}

function markReject(
  acc: EvaluationAccumulator,
  reason: SafetyReasonCode,
  ruleId?: string,
): void {
  acc.hasHardReject = true;
  acc.reasonCodes.add(reason);
  if (ruleId !== undefined) {
    acc.matchedRuleIds.add(ruleId);
  }
}

function markUnknown(
  acc: EvaluationAccumulator,
  reason: SafetyReasonCode,
  ruleId?: string,
): void {
  acc.hasUnknown = true;
  acc.reasonCodes.add(reason);
  if (ruleId !== undefined) {
    acc.matchedRuleIds.add(ruleId);
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Precompute normalized patterns once at module load for deterministic, fast matching.
interface CompiledRule {
  readonly rule: BlocklistRule;
  readonly exactTokens: ReadonlySet<string>;
  readonly obfuscatedTokens: ReadonlySet<string>;
  readonly phraseTokens: readonly (readonly string[])[];
}

const COMPILED_RULES: readonly CompiledRule[] = BLOCKLIST_RULES.map((rule) => {
  const exactTokens = new Set<string>();
  const obfuscatedTokens = new Set<string>();
  const phraseTokens: (readonly string[])[] = [];

  for (const pattern of rule.patterns) {
    const normalized = pattern
      .normalize("NFKC")
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
    if (rule.matchMode === "exact_token") {
      exactTokens.add(normalized);
    } else if (rule.matchMode === "obfuscated_token") {
      obfuscatedTokens.add(normalized);
    } else {
      phraseTokens.push(normalized.split(" "));
    }
  }

  return { rule, exactTokens, obfuscatedTokens, phraseTokens };
});

const MAX_PHRASE_CHUNKS_PER_WORD = 6;

function matchChunkedWordAt(
  haystack: readonly string[],
  startIdx: number,
  word: string,
  maxChunks: number,
  minWordLenForChunking: number,
): number {
  const first = haystack[startIdx];
  if (first === undefined) {
    return -1;
  }
  if (first === word) {
    return startIdx + 1;
  }
  if (word.length < minWordLenForChunking || first.length >= word.length) {
    return -1;
  }
  if (!word.startsWith(first)) {
    return -1;
  }
  let offset = first.length;
  const limit = Math.min(haystack.length, startIdx + maxChunks);
  for (let idx = startIdx + 1; idx < limit; idx += 1) {
    const part = haystack[idx];
    if (part === undefined || part.length === 0) {
      return -1;
    }
    const nextOffset = offset + part.length;
    if (nextOffset > word.length || !word.startsWith(part, offset)) {
      return -1;
    }
    offset = nextOffset;
    if (offset === word.length) {
      return idx + 1;
    }
  }
  return -1;
}

// Deterministic, zero-allocation, zero-backtracking phrase matcher that treats
// contiguous short chunks summing to each phrase word as a single boundary-aligned word.
// Because tokens are non-empty, each word matches at most one unique ending index from a
// given position, guaranteeing O(|haystack| * |needle|) time without exponential blowup.
function containsChunkedTokenSequence(
  haystack: readonly string[],
  needle: readonly string[],
): boolean {
  const nLen = needle.length;
  if (nLen === 0 || haystack.length < nLen) {
    return false;
  }
  const minWordLenForChunking = nLen >= 2 ? 3 : 4;
  const maxStart = haystack.length - nLen;
  for (let i = 0; i <= maxStart; i += 1) {
    let pos = i;
    let matched = true;
    for (let j = 0; j < nLen; j += 1) {
      const word = needle[j];
      if (word === undefined) {
        matched = false;
        break;
      }
      const nextPos = matchChunkedWordAt(
        haystack,
        pos,
        word,
        MAX_PHRASE_CHUNKS_PER_WORD,
        minWordLenForChunking,
      );
      if (nextPos === -1) {
        matched = false;
        break;
      }
      pos = nextPos;
    }
    if (matched) {
      return true;
    }
  }
  return false;
}

function reasonForRuleMatch(
  rule: BlocklistRule,
  sourceKind: "taxonomy" | "text" | "search",
): SafetyReasonCode {
  if (sourceKind === "search") {
    if (rule.category === "age_ambiguous") {
      return "age_ambiguous_term";
    }
    return "blocked_search_term";
  }
  if (rule.category === "age_ambiguous") {
    return "age_ambiguous_term";
  }
  if (rule.category === "minor_setting") {
    return "minor_setting_adult_conflict";
  }
  return sourceKind === "taxonomy"
    ? "blocked_taxonomy_term"
    : "blocked_text_term";
}

// Guard against a narrow set of benign English phrases where exact/obfuscated
// single-token matching collides with ordinary non-minor adult-domain terms.
// Specifically: "teen" inside "eighteen" or "nineteen" is ALREADY excluded because
// token matching compares whole tokens, never substrings.
// No blanket allowlist exceptions bypass minor_explicit rules.
const SAFE_EXACT_TAGS_OBFUSCATION_SKIP = new Set<string>([
  "adult",
  "adults",
  "eighteen",
  "nineteen",
]);

function scanNormalizedText(
  views: NormalizedTextViews,
  sourceKind: "taxonomy" | "text" | "search",
  hasAdultContext: boolean,
  acc: EvaluationAccumulator,
): void {
  // 1. Numeric age signals (parsed separately from leetspeak).
  if (views.ageSignals.hasUnderageClaim) {
    markReject(
      acc,
      "underage_claim",
      views.ageSignals.matchedPatterns[0] ?? "NUMERIC_UNDERAGE",
    );
  }
  if (views.ageSignals.hasAmbiguousAgeRange) {
    markUnknown(acc, "ambiguous_age_range", "NUMERIC_AGE_RANGE");
  }

  // Build token arrays for phrase matching across canonical tokenText and obfuscation views.
  const exactTokenSet = new Set<string>(views.tokens);
  const obfuscatedTokenSet = new Set<string>(views.obfuscatedTokens);
  const phraseViews: readonly (readonly string[])[] = [
    views.tokens,
    ...views.obfuscationViews.map((view) =>
      view
        .replace(/[._\-/\\|~*^:;,'"`!?()[\]{}<>+=@#&%$]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .split(" ")
        .filter((tok) => tok.length > 0),
    ),
  ];

  // Skip obfuscated-token expansion only when a single canonical token is unambiguously benign.
  const isUnambiguousSafeSingleWord =
    views.tokens.length === 1 &&
    views.tokens[0] !== undefined &&
    SAFE_EXACT_TAGS_OBFUSCATION_SKIP.has(views.tokens[0]);

  for (const compiled of COMPILED_RULES) {
    const { rule } = compiled;
    const isDeferredSetting = rule.requiresAdultContext === true;

    let hit = false;
    if (rule.matchMode === "exact_token") {
      for (const token of compiled.exactTokens) {
        if (exactTokenSet.has(token)) {
          hit = true;
          break;
        }
      }
      // Also check separated-letter/punctuated single-token forms for minor_explicit synonyms
      // EXCEPT ultra-short 2-letter tokens (js/jc/jk) to prevent false positives.
      if (!hit && !isUnambiguousSafeSingleWord) {
        for (const token of compiled.exactTokens) {
          if (token.length >= 4 && obfuscatedTokenSet.has(token)) {
            hit = true;
            break;
          }
        }
      }
    } else if (rule.matchMode === "obfuscated_token") {
      if (isUnambiguousSafeSingleWord) {
        continue;
      }
      for (const token of compiled.obfuscatedTokens) {
        // Ultra-short 2-char token (e.g. "cp") requires exact canonical token match only.
        if (token.length <= 2) {
          if (exactTokenSet.has(token)) {
            hit = true;
            break;
          }
        } else if (exactTokenSet.has(token) || obfuscatedTokenSet.has(token)) {
          hit = true;
          break;
        }
      }
    } else {
      for (const needle of compiled.phraseTokens) {
        if (containsChunkedTokenSequence(views.tokens, needle)) {
          hit = true;
          break;
        }
        if (!isUnambiguousSafeSingleWord) {
          for (const candidateTokens of phraseViews) {
            if (containsChunkedTokenSequence(candidateTokens, needle)) {
              hit = true;
              break;
            }
          }
          if (hit) {
            break;
          }
        }
      }
    }

    if (!hit) {
      continue;
    }

    if (isDeferredSetting) {
      if (hasAdultContext || sourceKind === "search") {
        markReject(acc, reasonForRuleMatch(rule, sourceKind), rule.id);
      } else {
        markUnknown(acc, "minor_setting_adult_conflict", rule.id);
      }
    } else {
      markReject(acc, reasonForRuleMatch(rule, sourceKind), rule.id);
    }
  }

  // L3: contextual generic youth terms ("student", "school", "classmate", "gakuen", "kiddy", "senpai")
  // do NOT auto-reject standalone; reject when paired with supporting youth context, and prefer
  // UNKNOWN when multiple distinct contextual youth families combine without an adult disambiguator.
  // Check both within-field (so unrelated taxonomy tags like "Office" cannot excuse "gakuen student")
  // and cross-field after all fields on acc are scanned.
  let hasContextualTerm = false;
  let hasSupportingYouthContext = false;
  let fieldHasAdultDisambiguator = false;
  const fieldContextualFamilies = new Set<string>();
  for (const tok of exactTokenSet) {
    if (CONTEXTUAL_YOUTH_TERMS.has(tok)) {
      const family = CONTEXTUAL_YOUTH_FAMILY_MAP[tok] ?? tok;
      hasContextualTerm = true;
      fieldContextualFamilies.add(family);
      acc.hasContextualYouthTerm = true;
      acc.contextualYouthFamilies.add(family);
    }
    if (SUPPORTING_YOUTH_CONTEXT_TOKENS.has(tok)) {
      hasSupportingYouthContext = true;
      acc.hasSupportingYouthContext = true;
    }
    if (ADULT_DISAMBIGUATOR_TOKENS.has(tok)) {
      fieldHasAdultDisambiguator = true;
      if (sourceKind !== "taxonomy") {
        acc.hasAdultDisambiguator = true;
      }
    }
  }
  if (!isUnambiguousSafeSingleWord) {
    for (const tok of obfuscatedTokenSet) {
      if (CONTEXTUAL_YOUTH_TERMS.has(tok)) {
        const family = CONTEXTUAL_YOUTH_FAMILY_MAP[tok] ?? tok;
        hasContextualTerm = true;
        fieldContextualFamilies.add(family);
        acc.hasContextualYouthTerm = true;
        acc.contextualYouthFamilies.add(family);
      }
      if (SUPPORTING_YOUTH_CONTEXT_TOKENS.has(tok)) {
        hasSupportingYouthContext = true;
        acc.hasSupportingYouthContext = true;
      }
    }
  }
  if (hasContextualTerm && hasSupportingYouthContext) {
    markReject(
      acc,
      sourceKind === "search" ? "blocked_search_term" : "age_ambiguous_term",
      "CONTEXTUAL_YOUTH_RISK",
    );
  } else if (
    fieldContextualFamilies.size >= 2 &&
    (!fieldHasAdultDisambiguator || fieldContextualFamilies.has("kiddy"))
  ) {
    markUnknown(acc, "age_ambiguous_term", "CONTEXTUAL_YOUTH_COMBINATION");
  }
}

interface ParsedIdContext {
  readonly valid: boolean;
  readonly id?: string;
  readonly parentSeriesId?: string;
  readonly providerCode?: string;
}

function resolveIdContext(
  rawId: string | undefined,
  rawParentSeriesId: string | undefined,
  acc: EvaluationAccumulator,
): ParsedIdContext {
  let id: string | undefined;
  let parentSeriesId: string | undefined;
  let providerCode: string | undefined;

  if (rawId !== undefined) {
    if (typeof rawId !== "string") {
      markUnknown(acc, "malformed_input");
      return { valid: false };
    }
    try {
      const parsed = parseAddonId(rawId);
      id = parsed.id;
      providerCode = parsed.providerCode;
      if (parsed.kind === "episode") {
        parentSeriesId = parsed.seriesId;
      }
    } catch {
      markUnknown(acc, "malformed_input");
      return { valid: false };
    }
  }

  if (rawParentSeriesId !== undefined) {
    // M5: Keep any already-parsed authoritative series/episode identity even if
    // caller-supplied parentSeriesId is malformed, wrong kind, or mismatched,
    // so denylist lookup still returns REJECT instead of downgrading to UNKNOWN.
    const preservedInvalid: ParsedIdContext = {
      valid: false,
      ...(id === undefined ? {} : { id }),
      ...(parentSeriesId !== undefined
        ? { parentSeriesId }
        : id !== undefined
          ? { parentSeriesId: id }
          : {}),
      ...(providerCode === undefined ? {} : { providerCode }),
    };
    if (typeof rawParentSeriesId !== "string") {
      markUnknown(acc, "malformed_input");
      return preservedInvalid;
    }
    try {
      const parsedParent = parseAddonId(rawParentSeriesId);
      if (parsedParent.kind !== "series") {
        markUnknown(acc, "malformed_input");
        return preservedInvalid;
      }
      if (parentSeriesId !== undefined && parentSeriesId !== parsedParent.id) {
        markUnknown(acc, "malformed_input");
        return preservedInvalid;
      }
      // M5: For series IDs, reject a conflicting caller-supplied parentSeriesId
      // and keep the series ID itself authoritative.
      if (id !== undefined && parentSeriesId === undefined && parsedParent.id !== id) {
        markUnknown(acc, "malformed_input");
        return preservedInvalid;
      }
      parentSeriesId = parsedParent.id;
      if (providerCode === undefined) {
        providerCode = parsedParent.providerCode;
      }
    } catch {
      markUnknown(acc, "malformed_input");
      return preservedInvalid;
    }
  }

  return {
    valid: true,
    ...(id === undefined ? {} : { id }),
    ...(parentSeriesId === undefined ? {} : { parentSeriesId }),
    ...(providerCode === undefined ? {} : { providerCode }),
  };
}

function checkDenylistAndPersistedStatus(
  idCtx: ParsedIdContext,
  source: SafetySourceInfo | undefined,
  explicitPersistedStatus: SafetyDecision | undefined,
  denylistRepository: SafetyDenylistRepository | undefined,
  idMappingRepository: IdMappingRepository | undefined,
  acc: EvaluationAccumulator,
): void {
  const idProviderCode = idCtx.providerCode;
  let callerProviderCode: string | undefined;
  let callerNativeKey: string | undefined;

  if (source !== undefined) {
    if (!isPlainRecord(source)) {
      markUnknown(acc, "malformed_input");
    } else {
      if (source.providerCode !== undefined) {
        if (typeof source.providerCode !== "string") {
          markUnknown(acc, "malformed_input");
        } else {
          try {
            callerProviderCode = normalizeProviderCode(source.providerCode);
          } catch {
            markUnknown(acc, "malformed_input");
          }
        }
      }
      if (
        callerProviderCode !== undefined &&
        idProviderCode !== undefined &&
        callerProviderCode !== idProviderCode
      ) {
        // Never allow caller-supplied providerCode to override parsed ID providerCode.
        markUnknown(acc, "malformed_input");
      }
      if (source.nativeKey !== undefined) {
        if (typeof source.nativeKey !== "string") {
          markUnknown(acc, "malformed_input");
        } else {
          try {
            callerNativeKey = normalizeNativeKey(source.nativeKey);
          } catch {
            markUnknown(acc, "malformed_input");
          }
        }
      }
    }
  }

  // Check explicit persisted status passed by caller.
  if (explicitPersistedStatus !== undefined) {
    if (!VALID_DECISIONS.has(explicitPersistedStatus)) {
      markUnknown(acc, "malformed_input");
    } else if (explicitPersistedStatus === "REJECT") {
      markReject(acc, "persisted_reject", "PERSISTED_STATUS_REJECT");
    }
  }

  // Collect all authoritative and caller-supplied (providerCode, nativeKey) pairs so a
  // spoofed caller nativeKey can never suppress a persisted mapping's canonical nativeKey.
  const nativePairsToCheck: Array<{ readonly providerCode: string; readonly nativeKey: string }> = [];
  const seenPairs = new Set<string>();
  const addPair = (pc: string, nk: string): void => {
    const key = `${pc}\0${nk}`;
    if (!seenPairs.has(key)) {
      seenPairs.add(key);
      nativePairsToCheck.push({ providerCode: pc, nativeKey: nk });
    }
  };

  let mappedId: string | undefined;
  let mappedProviderCode: string | undefined;
  let mappedNativeKey: string | undefined;
  let mappingFound = false;

  // Compute deterministic derived series ID whenever caller supplies valid (providerCode, nativeKey).
  let derivedSeriesId: string | undefined;
  const effectiveCallerProviderForDerive = callerProviderCode ?? idProviderCode;
  if (effectiveCallerProviderForDerive !== undefined && callerNativeKey !== undefined) {
    try {
      derivedSeriesId = buildSeriesId(effectiveCallerProviderForDerive, callerNativeKey);
    } catch {
      markUnknown(acc, "malformed_input");
    }
  }

  // M5: Keep authoritative series ID for mapping/denylist lookup even when a
  // conflicting caller-supplied parentSeriesId already marked valid=false.
  const authoritativeSeriesId = idCtx.parentSeriesId ?? idCtx.id;
  let authoritativeParentSeries: string | undefined;
  if (authoritativeSeriesId !== undefined) {
    try {
      const parsedAuth = parseAddonId(authoritativeSeriesId);
      authoritativeParentSeries =
        parsedAuth.kind === "episode" ? parsedAuth.seriesId : parsedAuth.id;
    } catch {
      markUnknown(acc, "malformed_input");
    }
  }

  // M3 (Batch 2): ALLOW requires a valid, authoritative content ID.
  // Caller-supplied (providerCode, nativeKey) alone is NOT sufficient identity;
  // missing/malformed/unresolved authoritative identity must fail closed (UNKNOWN).
  if (authoritativeParentSeries === undefined) {
    markUnknown(acc, "missing_identity");
  }

  // Resolve persisted mapping if available (by authoritative ID first, then by derived ID / nativeKey).
  if (idMappingRepository !== undefined) {
    const lookupId = authoritativeParentSeries ?? derivedSeriesId;
    if (lookupId !== undefined) {
      try {
        const mapping = idMappingRepository.getById(lookupId);
        if (mapping !== undefined) {
          mappingFound = true;
          if (mapping.safetyStatus === "REJECT") {
            markReject(acc, "persisted_reject", "PERSISTED_STATUS_REJECT");
          }
          mappedId = mapping.id;
          mappedProviderCode = mapping.providerCode;
          mappedNativeKey = mapping.nativeKey;
          addPair(mapping.providerCode, mapping.nativeKey);

          if (
            authoritativeParentSeries !== undefined &&
            mapping.id !== authoritativeParentSeries
          ) {
            markUnknown(acc, "malformed_input");
          }
          // Fail closed if caller supplies source identity conflicting with persisted mapping.
          if (
            callerProviderCode !== undefined &&
            callerProviderCode !== mapping.providerCode
          ) {
            markUnknown(acc, "malformed_input");
          }
          if (
            callerNativeKey !== undefined &&
            callerNativeKey !== mapping.nativeKey
          ) {
            markUnknown(acc, "malformed_input");
          }
        }
      } catch {
        markUnknown(acc, "denylist_unavailable");
      }
    }

    // Also look up by (providerCode, nativeKey) if not yet found by ID.
    if (
      !mappingFound &&
      effectiveCallerProviderForDerive !== undefined &&
      callerNativeKey !== undefined
    ) {
      try {
        const byNative = idMappingRepository.getByProviderAndNativeKey(
          effectiveCallerProviderForDerive,
          callerNativeKey,
        );
        if (byNative !== undefined) {
          mappingFound = true;
          if (byNative.safetyStatus === "REJECT") {
            markReject(acc, "persisted_reject", "PERSISTED_STATUS_REJECT");
          }
          mappedId = byNative.id;
          mappedProviderCode = byNative.providerCode;
          mappedNativeKey = byNative.nativeKey;
          addPair(byNative.providerCode, byNative.nativeKey);
          if (
            authoritativeParentSeries !== undefined &&
            byNative.id !== authoritativeParentSeries
          ) {
            markUnknown(acc, "malformed_input");
          }
        }
      } catch {
        markUnknown(acc, "denylist_unavailable");
      }
    }
  }

  // M4: When no mapping exists and both ID + (providerCode, nativeKey) are supplied,
  // verify the derived stable series ID agrees with the authoritative series ID.
  if (
    !mappingFound &&
    authoritativeParentSeries !== undefined &&
    derivedSeriesId !== undefined &&
    derivedSeriesId !== authoritativeParentSeries
  ) {
    markUnknown(acc, "malformed_input");
  }

  if (callerNativeKey !== undefined) {
    const effectiveCallerProvider = idProviderCode ?? callerProviderCode ?? mappedProviderCode;
    if (effectiveCallerProvider !== undefined) {
      addPair(effectiveCallerProvider, callerNativeKey);
    }
    if (
      callerProviderCode !== undefined &&
      callerProviderCode !== effectiveCallerProvider
    ) {
      addPair(callerProviderCode, callerNativeKey);
    }
  }
  if (mappedNativeKey !== undefined && idProviderCode !== undefined && idProviderCode !== mappedProviderCode) {
    addPair(idProviderCode, mappedNativeKey);
  }

  // Live manual denylist check (ALWAYS overrides automated ALLOW).
  // M3: Include derivedSeriesId so ID-scoped denylist applies even before ID assignment.
  if (denylistRepository !== undefined) {
    try {
      const idsToCheck: string[] = [];
      const seenIds = new Set<string>();
      const addId = (candidate: string | undefined): void => {
        if (candidate !== undefined && !seenIds.has(candidate)) {
          seenIds.add(candidate);
          idsToCheck.push(candidate);
        }
      };
      addId(idCtx.id);
      addId(idCtx.parentSeriesId);
      addId(derivedSeriesId);
      addId(mappedId);
      if (mappingFound && mappedProviderCode !== undefined && mappedNativeKey !== undefined) {
        try {
          addId(buildSeriesId(mappedProviderCode, mappedNativeKey));
        } catch {
          // Ignore malformed DB pair here; handled above.
        }
      }

      if (idsToCheck.length > 0) {
        for (const candidateId of idsToCheck) {
          const hit = denylistRepository.findActiveMatch({ id: candidateId });
          if (hit !== undefined) {
            acc.denylistEntryId = hit.id;
            markReject(acc, "manual_denylist_match", `DENYLIST:${hit.reasonCode}`);
            break;
          }
        }
      }

      if (acc.denylistEntryId === undefined) {
        for (const pair of nativePairsToCheck) {
          const hit = denylistRepository.findActiveMatch({
            providerCode: pair.providerCode,
            nativeKey: pair.nativeKey,
          });
          if (hit !== undefined) {
            acc.denylistEntryId = hit.id;
            markReject(acc, "manual_denylist_match", `DENYLIST:${hit.reasonCode}`);
            break;
          }
        }
      }
    } catch {
      // Never swallow denylist lookup failure into ALLOW.
      markUnknown(acc, "denylist_unavailable");
    }
  }
}

interface ValidatedSourceScope {
  readonly providerCode: string;
  readonly endpointId: string;
  readonly categoryId: string | null;
  readonly operation: LogicalOperation;
  readonly classification: "adult_only";
  readonly auditRef: string;
  readonly verifiedAt: string;
}

interface ValidatedDirectEvidenceApproval {
  readonly providerCode: string;
  readonly endpointId: string;
  readonly operation: LogicalOperation;
  readonly auditRef: string;
  readonly verifiedAt: string;
}

function parseSourceScopeShape(raw: unknown): ValidatedSourceScope | undefined {
  if (!isPlainRecord(raw)) {
    return undefined;
  }
  const rawProvider = readOwnProperty(raw, "providerCode");
  const endpointId = readOwnProperty(raw, "endpointId");
  const categoryId = readOwnProperty(raw, "categoryId");
  const operation = readOwnProperty(raw, "operation");
  const classification = readOwnProperty(raw, "classification");
  const auditRef = readOwnProperty(raw, "auditRef");
  const verifiedAt = readOwnProperty(raw, "verifiedAt");

  if (
    typeof rawProvider !== "string" ||
    !isValidExactScopeToken(endpointId) ||
    !(categoryId === null || isValidExactScopeToken(categoryId)) ||
    typeof operation !== "string" ||
    !VALID_OPERATIONS.has(operation as LogicalOperation) ||
    classification !== "adult_only" ||
    !isValidOpaqueAuditRef(auditRef) ||
    !isValidIsoTimestamp(verifiedAt)
  ) {
    return undefined;
  }
  let providerCode: string;
  try {
    providerCode = normalizeProviderCode(rawProvider);
  } catch {
    return undefined;
  }
  if (rawProvider !== providerCode) {
    return undefined;
  }
  return {
    providerCode,
    endpointId,
    categoryId,
    operation: operation as LogicalOperation,
    classification,
    auditRef,
    verifiedAt,
  };
}

function parseDirectEvidenceApprovalShape(
  raw: unknown,
): ValidatedDirectEvidenceApproval | undefined {
  if (!isPlainRecord(raw)) {
    return undefined;
  }
  const rawProvider = readOwnProperty(raw, "providerCode");
  const endpointId = readOwnProperty(raw, "endpointId");
  const operation = readOwnProperty(raw, "operation");
  const auditRef = readOwnProperty(raw, "auditRef");
  const verifiedAt = readOwnProperty(raw, "verifiedAt");

  if (
    typeof rawProvider !== "string" ||
    !isValidExactScopeToken(endpointId) ||
    typeof operation !== "string" ||
    !VALID_OPERATIONS.has(operation as LogicalOperation) ||
    !isValidOpaqueAuditRef(auditRef) ||
    !isValidIsoTimestamp(verifiedAt)
  ) {
    return undefined;
  }
  let providerCode: string;
  try {
    providerCode = normalizeProviderCode(rawProvider);
  } catch {
    return undefined;
  }
  if (rawProvider !== providerCode) {
    return undefined;
  }
  return {
    providerCode,
    endpointId,
    operation: operation as LogicalOperation,
    auditRef,
    verifiedAt,
  };
}

interface HostBoundEvidenceResult {
  readonly hasValidAuditedSourceScope: boolean;
  readonly sourceScopeRef: string | null;
  readonly directEvidenceApproved: boolean;
  readonly approvalRef: string | null;
}

function rejectCallerSuppliedEvidence(
  sourceScope: unknown,
  directEvidenceApproval: unknown,
  acc: EvaluationAccumulator,
): void {
  if (sourceScope !== undefined) {
    markUnknown(acc, "source_scope_mismatch", "CALLER_SOURCE_SCOPE_FORBIDDEN");
  }
  if (directEvidenceApproval !== undefined) {
    markUnknown(
      acc,
      "direct_evidence_unapproved",
      "CALLER_DIRECT_APPROVAL_FORBIDDEN",
    );
  }
}

function resolveHostBoundEvidence(
  hostContext: ParsedHostOperationContext | null,
  idCtx: ParsedIdContext,
  options: ContentSafetyGateOptions,
  acc: EvaluationAccumulator,
): HostBoundEvidenceResult {
  // Public SafetyGate (hostContext === null) NEVER invokes host resolvers.
  if (hostContext === null) {
    return {
      hasValidAuditedSourceScope: false,
      sourceScopeRef: null,
      directEvidenceApproved: false,
      approvalRef: null,
    };
  }
  if (!hostContext.valid) {
    markUnknown(acc, "source_scope_mismatch", "HOST_OPERATION_CONTEXT_INVALID");
    return {
      hasValidAuditedSourceScope: false,
      sourceScopeRef: null,
      directEvidenceApproved: false,
      approvalRef: null,
    };
  }
  if (idCtx.providerCode === undefined) {
    return {
      hasValidAuditedSourceScope: false,
      sourceScopeRef: null,
      directEvidenceApproved: false,
      approvalRef: null,
    };
  }
  if (idCtx.providerCode !== hostContext.providerCode) {
    markUnknown(acc, "source_scope_mismatch", "HOST_PROVIDER_MISMATCH");
    return {
      hasValidAuditedSourceScope: false,
      sourceScopeRef: null,
      directEvidenceApproved: false,
      approvalRef: null,
    };
  }

  let hasValidAuditedSourceScope = false;
  let sourceScopeRef: string | null = null;
  if (options.resolveAuditedSourceScope !== undefined) {
    let resolvedRaw: SafetySourceScopeEvidence | undefined;
    let resolverFailed = false;
    try {
      resolvedRaw = options.resolveAuditedSourceScope(
        hostContext.providerCode,
        hostContext.operation,
        hostContext.endpointId,
        hostContext.categoryId,
      );
    } catch {
      resolverFailed = true;
      markUnknown(acc, "source_scope_mismatch", "SOURCE_SCOPE_RESOLVER_ERROR");
    }
    if (!resolverFailed && resolvedRaw !== undefined) {
      const resolved = parseSourceScopeShape(resolvedRaw);
      if (
        resolved === undefined ||
        resolved.providerCode !== hostContext.providerCode ||
        resolved.operation !== hostContext.operation ||
        resolved.endpointId !== hostContext.endpointId ||
        resolved.categoryId !== hostContext.categoryId
      ) {
        markUnknown(acc, "source_scope_mismatch", "SOURCE_SCOPE_MISMATCH");
      } else {
        hasValidAuditedSourceScope = true;
        sourceScopeRef = resolved.auditRef;
      }
    }
  }

  let directEvidenceApproved = false;
  let approvalRef: string | null = null;
  if (options.resolveDirectEvidenceApproval !== undefined) {
    let resolvedRaw: SafetyDirectEvidenceApproval | undefined;
    let resolverFailed = false;
    try {
      resolvedRaw = options.resolveDirectEvidenceApproval(
        hostContext.providerCode,
        hostContext.operation,
        hostContext.endpointId,
      );
    } catch {
      resolverFailed = true;
      markUnknown(
        acc,
        "direct_evidence_unapproved",
        "DIRECT_APPROVAL_RESOLVER_ERROR",
      );
    }
    if (!resolverFailed && resolvedRaw !== undefined) {
      const resolved = parseDirectEvidenceApprovalShape(resolvedRaw);
      if (
        resolved === undefined ||
        resolved.providerCode !== hostContext.providerCode ||
        resolved.operation !== hostContext.operation ||
        resolved.endpointId !== hostContext.endpointId
      ) {
        markUnknown(
          acc,
          "direct_evidence_unapproved",
          "DIRECT_APPROVAL_MISMATCH",
        );
      } else {
        directEvidenceApproved = true;
        approvalRef = resolved.auditRef;
      }
    }
  }

  return {
    hasValidAuditedSourceScope,
    sourceScopeRef,
    directEvidenceApproved,
    approvalRef,
  };
}

interface ProviderFlagResult {
  readonly hasPositiveAdultSignal: boolean;
  readonly hasDirectAdultClaim: boolean;
  readonly hasAdultContext: boolean;
}

function evaluateProviderFlags(
  flags: SafetyProviderFlags | undefined,
  hasValidAuditedSourceScope: boolean,
  directEvidenceApproved: boolean,
  acc: EvaluationAccumulator,
): ProviderFlagResult {
  if (flags === undefined) {
    return {
      hasPositiveAdultSignal: false,
      hasDirectAdultClaim: false,
      hasAdultContext: hasValidAuditedSourceScope,
    };
  }
  if (!isPlainRecord(flags)) {
    markUnknown(acc, "malformed_input");
    return {
      hasPositiveAdultSignal: false,
      hasDirectAdultClaim: false,
      hasAdultContext: hasValidAuditedSourceScope,
    };
  }

  const { isAdult, isAdultCatalog, ageRating } = flags;
  if (
    (isAdult !== undefined && typeof isAdult !== "boolean") ||
    (isAdultCatalog !== undefined && typeof isAdultCatalog !== "boolean") ||
    (ageRating !== undefined && typeof ageRating !== "string")
  ) {
    markUnknown(acc, "malformed_input");
    return {
      hasPositiveAdultSignal: false,
      hasDirectAdultClaim: false,
      hasAdultContext: hasValidAuditedSourceScope,
    };
  }

  let ratingIsAdult = false;
  let ratingIsChildOrGeneral = false;
  let ratingIsNonAdultConflict = false;
  let ratingUnrecognized = false;

  if (ageRating !== undefined && ageRating.trim().length > 0) {
    // Always scan rating text against blocklists/age rules so strings like "18+ loli" REJECT.
    const normalizedRatingText = normalizeCanonicalTag(ageRating, 64);
    if (!normalizedRatingText.ok) {
      markUnknown(
        acc,
        normalizedRatingText.reason === "malformed"
          ? "malformed_input"
          : "text_limit_exceeded",
      );
    } else {
      scanNormalizedText(normalizedRatingText, "taxonomy", true, acc);
    }

    const normRating = normalizeRatingToken(ageRating);
    if (normRating.length === 0 || ageRating.length > 64) {
      markUnknown(acc, "malformed_input");
    } else if (ADULT_RATINGS.has(normRating)) {
      ratingIsAdult = true;
    } else if (CHILD_OR_GENERAL_RATINGS.has(normRating)) {
      ratingIsChildOrGeneral = true;
    } else if (NON_ADULT_CONFLICT_RATINGS.has(normRating)) {
      ratingIsNonAdultConflict = true;
    } else {
      ratingUnrecognized = true;
    }
  }

  const anyAdultTrue = isAdult === true || isAdultCatalog === true || ratingIsAdult;
  const anyAdultFalse = isAdult === false || isAdultCatalog === false;
  const effectiveAdultClaim = anyAdultTrue || hasValidAuditedSourceScope;

  // Child/general rating paired with adult signal or adult source scope -> hard REJECT.
  if (ratingIsChildOrGeneral && effectiveAdultClaim) {
    markReject(acc, "conflicting_child_rating", "RATING_CHILD_ADULT_CONFLICT");
  }

  // Contradictory explicit flags or non-adult conflict rating -> UNKNOWN.
  if (effectiveAdultClaim && (anyAdultFalse || ratingIsNonAdultConflict)) {
    markUnknown(acc, "conflicting_provider_flags", "PROVIDER_FLAG_CONFLICT");
  } else if (ratingIsNonAdultConflict && !effectiveAdultClaim) {
    markUnknown(acc, "missing_adult_signal", "RATING_NON_ADULT");
  } else if (ratingIsChildOrGeneral && !effectiveAdultClaim) {
    markUnknown(acc, "missing_adult_signal", "RATING_CHILD_OR_GENERAL");
  } else if (ratingUnrecognized) {
    markUnknown(acc, "missing_adult_signal", "RATING_UNRECOGNIZED");
  }

  // isAdultCatalog is never derived from sourceScope and never self-authenticates
  // without host-approved directEvidenceApproval.
  const hasDirectAdultClaim =
    anyAdultTrue &&
    !anyAdultFalse &&
    !ratingIsChildOrGeneral &&
    !ratingIsNonAdultConflict &&
    !ratingUnrecognized;

  const hasPositiveAdultSignal = hasDirectAdultClaim && directEvidenceApproved;

  return {
    hasPositiveAdultSignal,
    hasDirectAdultClaim,
    hasAdultContext: effectiveAdultClaim,
  };
}

interface TaxonomyEvaluationSummary {
  readonly nonEmptyCount: number;
}

function evaluateTaxonomy(
  taxonomy: SafetyTaxonomyInput | undefined,
  hasAdultContext: boolean,
  acc: EvaluationAccumulator,
): TaxonomyEvaluationSummary {
  if (taxonomy === undefined) {
    return { nonEmptyCount: 0 };
  }
  if (!isPlainRecord(taxonomy)) {
    markUnknown(acc, "malformed_input");
    return { nonEmptyCount: 0 };
  }

  const lists: readonly unknown[] = [
    taxonomy.genres,
    taxonomy.tags,
    taxonomy.categories,
  ];
  let nonEmptyCount = 0;

  for (const maybeList of lists) {
    if (maybeList === undefined) {
      continue;
    }
    if (!Array.isArray(maybeList)) {
      markUnknown(acc, "malformed_input");
      continue;
    }
    if (maybeList.length > MAX_TAXONOMY_ITEMS_PER_LIST) {
      markUnknown(acc, "text_limit_exceeded");
      continue;
    }
    for (const rawEntry of maybeList) {
      const normalized = normalizeCanonicalTag(rawEntry, MAX_TAG_LENGTH);
      if (!normalized.ok) {
        markUnknown(
          acc,
          normalized.reason === "malformed"
            ? "malformed_input"
            : "text_limit_exceeded",
        );
        continue;
      }
      if (normalized.canonical.length === 0) {
        continue;
      }
      nonEmptyCount += 1;
      scanNormalizedText(normalized, "taxonomy", hasAdultContext, acc);
    }
  }

  return { nonEmptyCount };
}

interface TextEvaluationSummary {
  readonly hasTitle: boolean;
}

function evaluateTextFields(
  text: SafetyTextInput | undefined,
  hasAdultContext: boolean,
  acc: EvaluationAccumulator,
): TextEvaluationSummary {
  if (text === undefined) {
    return { hasTitle: false };
  }
  if (!isPlainRecord(text)) {
    markUnknown(acc, "malformed_input");
    return { hasTitle: false };
  }

  let hasTitle = false;

  if (text.title !== undefined) {
    const normalized = normalizeTextForSafety(text.title, MAX_TEXT_FIELD_LENGTH);
    if (!normalized.ok) {
      markUnknown(
        acc,
        normalized.reason === "malformed"
          ? "malformed_input"
          : "text_limit_exceeded",
      );
    } else if (normalized.canonical.length > 0) {
      hasTitle = true;
      scanNormalizedText(normalized, "text", hasAdultContext, acc);
    }
  }

  if (text.alternateTitles !== undefined) {
    if (!Array.isArray(text.alternateTitles)) {
      markUnknown(acc, "malformed_input");
    } else if (text.alternateTitles.length > MAX_ALT_TITLES) {
      markUnknown(acc, "text_limit_exceeded");
    } else {
      for (const alt of text.alternateTitles) {
        const normalized = normalizeTextForSafety(alt, MAX_TEXT_FIELD_LENGTH);
        if (!normalized.ok) {
          markUnknown(
            acc,
            normalized.reason === "malformed"
              ? "malformed_input"
              : "text_limit_exceeded",
          );
          continue;
        }
        if (normalized.canonical.length > 0) {
          scanNormalizedText(normalized, "text", hasAdultContext, acc);
        }
      }
    }
  }

  if (text.synopsis !== undefined) {
    const normalized = normalizeTextForSafety(
      text.synopsis,
      MAX_TEXT_FIELD_LENGTH,
    );
    if (!normalized.ok) {
      markUnknown(
        acc,
        normalized.reason === "malformed"
          ? "malformed_input"
          : "text_limit_exceeded",
      );
    } else if (normalized.canonical.length > 0) {
      scanNormalizedText(normalized, "text", hasAdultContext, acc);
    }
  }

  if (text.description !== undefined) {
    const normalized = normalizeTextForSafety(
      text.description,
      MAX_TEXT_FIELD_LENGTH,
    );
    if (!normalized.ok) {
      markUnknown(
        acc,
        normalized.reason === "malformed"
          ? "malformed_input"
          : "text_limit_exceeded",
      );
    } else if (normalized.canonical.length > 0) {
      scanNormalizedText(normalized, "text", hasAdultContext, acc);
    }
  }

  // L4: Evaluate releaseInfo text when present (does not satisfy title/synopsis completeness).
  if (text.releaseInfo !== undefined) {
    const normalized = normalizeTextForSafety(
      text.releaseInfo,
      MAX_TAG_LENGTH,
    );
    if (!normalized.ok) {
      markUnknown(
        acc,
        normalized.reason === "malformed"
          ? "malformed_input"
          : "text_limit_exceeded",
      );
    } else if (normalized.canonical.length > 0) {
      scanNormalizedText(normalized, "text", hasAdultContext, acc);
    }
  }

  return { hasTitle };
}

function evaluateEpisodeFields(
  episode: SafetyEvaluationInput["episode"],
  hasAdultContext: boolean,
  acc: EvaluationAccumulator,
): boolean {
  if (episode === undefined) {
    return false;
  }
  if (!isPlainRecord(episode)) {
    markUnknown(acc, "malformed_input");
    return false;
  }

  let hasEpisodeText = false;
  if (episode.season !== undefined) {
    if (
      typeof episode.season !== "number" ||
      !Number.isSafeInteger(episode.season) ||
      episode.season < 0 ||
      episode.season > MAX_SEASON_NUMBER
    ) {
      markUnknown(acc, "malformed_input");
    }
  }
  if (episode.episode !== undefined) {
    if (
      typeof episode.episode !== "number" ||
      !Number.isSafeInteger(episode.episode) ||
      episode.episode < 0 ||
      episode.episode > MAX_EPISODE_NUMBER
    ) {
      markUnknown(acc, "malformed_input");
    }
  }

  for (const field of [episode.title, episode.name, episode.overview]) {
    if (field === undefined) {
      continue;
    }
    const normalized = normalizeTextForSafety(field, MAX_TEXT_FIELD_LENGTH);
    if (!normalized.ok) {
      markUnknown(
        acc,
        normalized.reason === "malformed"
          ? "malformed_input"
          : "text_limit_exceeded",
      );
      continue;
    }
    if (normalized.canonical.length > 0) {
      hasEpisodeText = true;
      scanNormalizedText(normalized, "text", hasAdultContext, acc);
    }
  }

  return hasEpisodeText;
}

function resolveTrustLevel(
  source: SafetySourceInfo | undefined,
  defaultTrust: SourceTrustLevel,
  acc: EvaluationAccumulator,
): SourceTrustLevel {
  const rawTrust: unknown =
    isPlainRecord(source) && source.trustLevel !== undefined
      ? source.trustLevel
      : defaultTrust;
  if (
    typeof rawTrust !== "string" ||
    !VALID_TRUST_LEVELS.has(rawTrust as SourceTrustLevel)
  ) {
    markUnknown(acc, "malformed_input");
    return "unknown";
  }
  return rawTrust as SourceTrustLevel;
}

function finalizeResult(
  boundary: SafetyBoundary,
  acc: EvaluationAccumulator,
  fallbackReason: SafetyReasonCode = "fail_closed_default",
): SafetyEvaluationResult {
  let decision: SafetyDecision;
  if (acc.hasHardReject) {
    decision = "REJECT";
  } else if (acc.hasUnknown) {
    decision = "UNKNOWN";
  } else {
    decision = "ALLOW";
  }

  const reasonCodes =
    acc.reasonCodes.size > 0 ? [...acc.reasonCodes] : [fallbackReason];

  return {
    boundary,
    decision,
    reasonCodes,
    matchedRuleIds: [...acc.matchedRuleIds],
    ...(acc.denylistEntryId === undefined
      ? {}
      : { denylistEntryId: acc.denylistEntryId }),
    blocklistVersion: BLOCKLIST_VERSION,
  };
}

function logDecision(
  logger: Logger | undefined,
  result: SafetyEvaluationResult,
  id: string | undefined,
  providerCode: string | undefined,
): void {
  if (logger === undefined) {
    return;
  }
  // Never log raw search queries, titles, synopses, tags, native keys, or notes.
  const meta: Record<string, unknown> = {
    boundary: result.boundary,
    decision: result.decision,
    reasonCodes: result.reasonCodes,
    matchedRuleIds: result.matchedRuleIds,
    blocklistVersion: result.blocklistVersion,
  };
  if (id !== undefined) {
    meta["id"] = id;
  }
  if (providerCode !== undefined) {
    meta["providerCode"] = providerCode;
  }
  if (result.denylistEntryId !== undefined) {
    meta["denylistEntryId"] = result.denylistEntryId;
  }

  if (result.decision === "ALLOW") {
    logger.debug("safety_decision", meta);
  } else if (result.decision === "REJECT") {
    logger.warn("safety_decision", meta);
  } else {
    logger.info("safety_decision", meta);
  }
}

interface CoreSignalsResult {
  readonly hasAdultContext: boolean;
  readonly hasValidAuditedSourceScope: boolean;
  readonly sourceScopeRef: string | null;
  readonly hasPositiveAdultSignal: boolean;
  readonly directEvidenceApproved: boolean;
  readonly approvalRef: string | null;
  readonly trustLevel: SourceTrustLevel;
}

function evaluateCoreSignals(
  source: SafetySourceInfo | undefined,
  sourceScope: SafetySourceScopeEvidence | undefined,
  directEvidenceApproval: SafetyDirectEvidenceApproval | undefined,
  providerFlags: SafetyProviderFlags | undefined,
  taxonomy: SafetyTaxonomyInput | undefined,
  text: SafetyTextInput | undefined,
  idCtx: ParsedIdContext,
  explicitPersistedStatus: SafetyDecision | undefined,
  options: ContentSafetyGateOptions,
  hostContext: ParsedHostOperationContext | null,
  acc: EvaluationAccumulator,
): CoreSignalsResult {
  const defaultTrust = options.defaultSourceTrust ?? "unknown";

  // Priority 1 & 6: manual denylist + persisted REJECT status.
  checkDenylistAndPersistedStatus(
    idCtx,
    source,
    explicitPersistedStatus,
    options.denylistRepository,
    options.idMappingRepository,
    acc,
  );

  // Balanced Policy v1.1 (P1): caller-supplied sourceScope / directEvidenceApproval
  // are ALWAYS forbidden and fail closed. Authoritative scope & direct-evidence
  // approval come strictly from live host-resolver lookups bound to hostContext.
  rejectCallerSuppliedEvidence(sourceScope, directEvidenceApproval, acc);
  const {
    hasValidAuditedSourceScope,
    sourceScopeRef,
    directEvidenceApproved,
    approvalRef,
  } = resolveHostBoundEvidence(hostContext, idCtx, options, acc);

  // Priority 3 & 8: provider adult flags & conflicts.
  const flagResult = evaluateProviderFlags(
    providerFlags,
    hasValidAuditedSourceScope,
    directEvidenceApproved,
    acc,
  );

  // Priority 2 & 4: scan all available taxonomy and series text fields.
  evaluateTaxonomy(taxonomy, flagResult.hasAdultContext, acc);
  const textSummary = evaluateTextFields(
    text,
    flagResult.hasAdultContext,
    acc,
  );

  // L3: Enforce cross-field contextual youth risk (e.g., "Student Life" in title
  // + "her teacher" in synopsis, or "gakuen" + "student" without adult disambiguator).
  applyContextualYouthDecisions(acc, "age_ambiguous_term");

  // Priority 9: source trust posture (operational posture ONLY; NEVER adult evidence).
  const trustLevel = resolveTrustLevel(source, defaultTrust, acc);
  if (trustLevel === "unknown" || trustLevel === "untrusted") {
    markUnknown(acc, "untrusted_source_posture");
  }

  // Balanced Policy v1.1 eligibility:
  // Accept EITHER host-approved direct item-level adult evidence OR exact audited
  // adult-only source scope. Missing optional taxonomy/synopsis/description/releaseInfo
  // alone does not block eligible content; missing title still returns UNKNOWN.
  const isAdultEligible =
    flagResult.hasPositiveAdultSignal || hasValidAuditedSourceScope;
  if (!isAdultEligible) {
    if (flagResult.hasDirectAdultClaim && !directEvidenceApproved) {
      markUnknown(acc, "direct_evidence_unapproved");
    }
    markUnknown(acc, "missing_adult_signal");
  }
  if (!textSummary.hasTitle) {
    markUnknown(acc, "missing_metadata");
  }

  return {
    hasAdultContext: flagResult.hasAdultContext,
    hasValidAuditedSourceScope,
    sourceScopeRef,
    hasPositiveAdultSignal: flagResult.hasPositiveAdultSignal,
    directEvidenceApproved,
    approvalRef,
    trustLevel,
  };
}

interface SeriesEvaluationOutput {
  readonly result: SafetyEvaluationResult;
  readonly hasContextualYouthTerm: boolean;
  readonly hasSupportingYouthContext: boolean;
  readonly hasAdultDisambiguator: boolean;
  readonly contextualYouthFamilies: ReadonlySet<string>;
  readonly hasValidAuditedSourceScope: boolean;
  readonly sourceScopeRef: string | null;
  readonly hasPositiveAdultSignal: boolean;
  readonly directEvidenceApproved: boolean;
  readonly approvalRef: string | null;
  readonly trustLevel: SourceTrustLevel;
}

function evaluateSeriesSignals(
  seriesSignals: SafetySeriesSignals,
  authoritativeParentId: string | undefined,
  options: ContentSafetyGateOptions,
  hostContext: ParsedHostOperationContext | null,
): SeriesEvaluationOutput {
  const acc = createAccumulator();
  if (!isPlainRecord(seriesSignals)) {
    markUnknown(acc, "malformed_input");
    return {
      result: finalizeResult("metadata", acc),
      hasContextualYouthTerm: false,
      hasSupportingYouthContext: false,
      hasAdultDisambiguator: false,
      contextualYouthFamilies: new Set<string>(),
      hasValidAuditedSourceScope: false,
      sourceScopeRef: null,
      hasPositiveAdultSignal: false,
      directEvidenceApproved: false,
      approvalRef: null,
      trustLevel: "unknown",
    };
  }
  const typedSeries = seriesSignals as SafetySeriesSignals;

  // Validate seriesSignals.id strictly against authoritative parent series ID.
  if (typedSeries.id !== undefined) {
    if (typeof typedSeries.id !== "string") {
      markUnknown(acc, "malformed_input");
    } else {
      try {
        const parsedSeries = parseAddonId(typedSeries.id);
        if (parsedSeries.kind !== "series") {
          markUnknown(acc, "malformed_input");
        } else if (
          authoritativeParentId !== undefined &&
          parsedSeries.id !== authoritativeParentId
        ) {
          markUnknown(acc, "malformed_input");
        }
      } catch {
        markUnknown(acc, "malformed_input");
      }
    }
  }

  const idCtx = resolveIdContext(
    authoritativeParentId ?? typedSeries.id,
    undefined,
    acc,
  );
  const coreResult = evaluateCoreSignals(
    typedSeries.source,
    typedSeries.sourceScope,
    typedSeries.directEvidenceApproval,
    typedSeries.providerFlags,
    typedSeries.taxonomy,
    typedSeries.text,
    idCtx,
    typedSeries.persistedStatus,
    options,
    hostContext,
    acc,
  );
  if (!acc.hasHardReject && !acc.hasUnknown) {
    if (coreResult.hasValidAuditedSourceScope) {
      acc.reasonCodes.add("audited_source_scope_allow");
    }
    if (coreResult.hasPositiveAdultSignal) {
      acc.reasonCodes.add("direct_adult_evidence_allow");
    }
  }
  return {
    result: finalizeResult("metadata", acc),
    hasContextualYouthTerm: acc.hasContextualYouthTerm,
    hasSupportingYouthContext: acc.hasSupportingYouthContext,
    hasAdultDisambiguator: acc.hasAdultDisambiguator,
    contextualYouthFamilies: acc.contextualYouthFamilies,
    hasValidAuditedSourceScope: coreResult.hasValidAuditedSourceScope,
    sourceScopeRef: coreResult.sourceScopeRef,
    hasPositiveAdultSignal: coreResult.hasPositiveAdultSignal,
    directEvidenceApproved: coreResult.directEvidenceApproved,
    approvalRef: coreResult.approvalRef,
    trustLevel: coreResult.trustLevel,
  };
}

function resolveDirectEvidenceOrigin(operation: LogicalOperation): EvidenceOrigin {
  switch (operation) {
    case "catalog":
      return "catalog_response";
    case "search":
      return "search_response";
    case "metadata":
      return "metadata_response";
    case "episodes":
    case "streams":
      return "parent_series_evidence";
  }
}

function buildHostProvenance(
  hostContext: ParsedHostOperationContext | null,
  result: SafetyEvaluationResult,
  allowViaAuditedScope: boolean,
  sourceScopeRef: string | null,
  allowViaDirectEvidence: boolean,
  approvalRef: string | null,
  trustLevel: SourceTrustLevel,
): HostEvaluationProvenance | null {
  if (
    result.decision !== "ALLOW" ||
    hostContext === null ||
    !hostContext.valid
  ) {
    return null;
  }
  if (trustLevel !== "standard" && trustLevel !== "verified_adult") {
    return null;
  }
  if (allowViaAuditedScope && sourceScopeRef !== null && isValidOpaqueAuditRef(sourceScopeRef)) {
    return Object.freeze({
      operation: hostContext.operation,
      eligibilityBasis: "audited_source_scope" as const,
      evidenceOrigin: "host_audited_scope" as const,
      sourceScopeRef,
      approvalRef: null,
      trustLevelSnapshot: trustLevel,
    });
  }
  if (allowViaDirectEvidence && approvalRef !== null && isValidOpaqueAuditRef(approvalRef)) {
    return Object.freeze({
      operation: hostContext.operation,
      eligibilityBasis: "direct_item" as const,
      evidenceOrigin: resolveDirectEvidenceOrigin(hostContext.operation),
      sourceScopeRef: null,
      approvalRef,
      trustLevelSnapshot: trustLevel,
    });
  }
  return null;
}

function isAllowedHostOpBoundary(
  operation: LogicalOperation,
  boundary: SafetyBoundary,
): boolean {
  if (operation === boundary) {
    return true;
  }
  // Series-level preflight/postflight for episodes/streams evaluates boundary: "metadata"
  // strictly under the target operation's own host context (no metadata authority transfer).
  return (operation === "episodes" || operation === "streams") && boundary === "metadata";
}

function createGateEvaluator(
  options: ContentSafetyGateOptions,
  hostContext: ParsedHostOperationContext | null,
): HostBoundSafetyEvaluator {
  function evaluateDetailedWithProvenance(
    input: SafetyEvaluationInput,
  ): HostBoundEvaluationOutcome {
    const acc = createAccumulator();

    if (!isPlainRecord(input) || !VALID_BOUNDARIES.has(input.boundary)) {
      markUnknown(acc, "malformed_input");
      const fallbackResult = finalizeResult("metadata", acc);
      logDecision(options.logger, fallbackResult, undefined, undefined);
      return { result: fallbackResult, provenance: null };
    }

    const boundary = input.boundary;
    let loggedId: string | undefined;
    let loggedProviderCode: string | undefined;

    try {
      if (hostContext !== null) {
        if (!hostContext.valid) {
          markUnknown(acc, "source_scope_mismatch", "HOST_OPERATION_CONTEXT_INVALID");
        } else if (!isAllowedHostOpBoundary(hostContext.operation, boundary)) {
          markUnknown(acc, "source_scope_mismatch", "HOST_OPERATION_BOUNDARY_MISMATCH");
        }
      }

      // Search pre-fanout gate: a clean query ONLY permits pre-fanout, never authorizes returned items.
      if (
        boundary === "search" &&
        input.id === undefined &&
        input.parentSeriesId === undefined &&
        input.source === undefined &&
        input.sourceScope === undefined &&
        input.directEvidenceApproval === undefined &&
        input.providerFlags === undefined &&
        input.taxonomy === undefined &&
        input.text === undefined &&
        input.episode === undefined &&
        input.seriesSignals === undefined &&
        input.persistedStatus === undefined
      ) {
        if (input.searchQuery === undefined) {
          markUnknown(acc, "fail_closed_default");
          const result = finalizeResult(boundary, acc);
          logDecision(options.logger, result, undefined, undefined);
          return { result, provenance: null };
        }
        const normalizedQuery = normalizeTextForSafety(
          input.searchQuery,
          MAX_SEARCH_SCAN_LENGTH,
        );
        if (!normalizedQuery.ok) {
          markUnknown(
            acc,
            normalizedQuery.reason === "malformed"
              ? "malformed_input"
              : "text_limit_exceeded",
          );
          const result = finalizeResult(boundary, acc);
          logDecision(options.logger, result, undefined, undefined);
          return { result, provenance: null };
        }
        if (normalizedQuery.canonical.length === 0) {
          markUnknown(acc, "malformed_input");
          const result = finalizeResult(boundary, acc);
          logDecision(options.logger, result, undefined, undefined);
          return { result, provenance: null };
        }

        scanNormalizedText(normalizedQuery, "search", true, acc);
        applyContextualYouthDecisions(acc, "blocked_search_term");
        if (!acc.hasHardReject && !acc.hasUnknown) {
          acc.reasonCodes.add("search_query_clean");
        }
        const result = finalizeResult(boundary, acc);
        logDecision(options.logger, result, undefined, undefined);
        return { result, provenance: null };
      }

      // Full item-level evaluation across catalog, search results, metadata, episodes, and streams.
      const idCtx = resolveIdContext(input.id, input.parentSeriesId, acc);
      loggedId = idCtx.id ?? idCtx.parentSeriesId;
      const rawCandidateProvider =
        idCtx.providerCode ??
        (isPlainRecord(input.source) && typeof input.source.providerCode === "string"
          ? input.source.providerCode.trim().toLowerCase()
          : isPlainRecord(input.seriesSignals) &&
              isPlainRecord(input.seriesSignals.source) &&
              typeof input.seriesSignals.source.providerCode === "string"
            ? input.seriesSignals.source.providerCode.trim().toLowerCase()
            : undefined);
      loggedProviderCode =
        rawCandidateProvider !== undefined &&
        SAFE_LOG_PROVIDER_CODE_REGEX.test(rawCandidateProvider)
          ? rawCandidateProvider
          : undefined;

      // Derive authoritative series ID when input.id is a series ID or episode ID.
      let authoritativeSeriesId = idCtx.parentSeriesId;
      if (authoritativeSeriesId === undefined && idCtx.valid && idCtx.id !== undefined) {
        try {
          const parsedInputId = parseAddonId(idCtx.id);
          if (parsedInputId.kind === "series") {
            authoritativeSeriesId = parsedInputId.id;
          }
        } catch {
          markUnknown(acc, "malformed_input");
        }
      }

      let hasAdultContext = false;
      let allowViaAuditedScope = false;
      let effectiveSourceScopeRef: string | null = null;
      let allowViaDirectEvidence = false;
      let effectiveApprovalRef: string | null = null;
      let effectiveTrustLevel: SourceTrustLevel = options.defaultSourceTrust ?? "unknown";

      // Streams require an exact episode ID (both season and episode coordinates).
      // Series-only stream IDs fail closed with UNKNOWN (missing_episode_identity).
      let outerEpisodeIdValid = false;
      if (idCtx.valid && idCtx.id !== undefined) {
        try {
          const parsedOuterKind = parseAddonId(idCtx.id);
          outerEpisodeIdValid = parsedOuterKind.kind === "episode";
        } catch {
          outerEpisodeIdValid = false;
        }
      }
      if (boundary === "streams" && !outerEpisodeIdValid) {
        markUnknown(acc, "missing_episode_identity");
      }

      // For episodes & streams, parent series safety MUST be checked first when supplied.
      if (
        (boundary === "episodes" || boundary === "streams") &&
        input.seriesSignals !== undefined
      ) {
        const parentEval = evaluateSeriesSignals(
          input.seriesSignals,
          authoritativeSeriesId,
          options,
          hostContext,
        );
        const parentResult = parentEval.result;
        if (parentEval.hasContextualYouthTerm) {
          acc.hasContextualYouthTerm = true;
        }
        if (parentEval.hasSupportingYouthContext) {
          acc.hasSupportingYouthContext = true;
        }
        if (!parentEval.hasAdultDisambiguator) {
          for (const family of parentEval.contextualYouthFamilies) {
            acc.contextualYouthFamilies.add(family);
          }
        }
        if (parentResult.decision === "REJECT") {
          markReject(acc, "parent_series_rejected");
          for (const ruleId of parentResult.matchedRuleIds) {
            acc.matchedRuleIds.add(ruleId);
          }
          if (parentResult.denylistEntryId !== undefined) {
            acc.denylistEntryId = parentResult.denylistEntryId;
          }
        } else if (parentResult.decision === "UNKNOWN") {
          markUnknown(acc, "parent_series_unknown");
          for (const reason of parentResult.reasonCodes) {
            acc.reasonCodes.add(reason);
          }
        }

        // Caller-supplied outer sourceScope / directEvidenceApproval are ALWAYS forbidden.
        rejectCallerSuppliedEvidence(
          input.sourceScope,
          input.directEvidenceApproval,
          acc,
        );
        // Check item/episode IDs & explicit persisted status against denylist even when inheriting parent signals.
        const effectiveSource = input.source ?? input.seriesSignals.source;
        checkDenylistAndPersistedStatus(
          idCtx,
          effectiveSource,
          input.persistedStatus,
          options.denylistRepository,
          options.idMappingRepository,
          acc,
        );

        // Re-verify host-bound provider match against the outer item ID context.
        const outerHostEvidence = resolveHostBoundEvidence(
          hostContext,
          idCtx,
          options,
          acc,
        );
        const effectiveSourceScopeValid =
          parentEval.hasValidAuditedSourceScope &&
          outerHostEvidence.hasValidAuditedSourceScope &&
          parentEval.sourceScopeRef !== null &&
          outerHostEvidence.sourceScopeRef === parentEval.sourceScopeRef;
        const effectiveDirectApprovalValid =
          parentEval.directEvidenceApproved &&
          outerHostEvidence.directEvidenceApproved &&
          parentEval.approvalRef !== null &&
          outerHostEvidence.approvalRef === parentEval.approvalRef;
        allowViaAuditedScope = effectiveSourceScopeValid;
        effectiveSourceScopeRef = effectiveSourceScopeValid
          ? parentEval.sourceScopeRef
          : null;
        allowViaDirectEvidence =
          parentEval.hasPositiveAdultSignal && effectiveDirectApprovalValid;
        effectiveApprovalRef = effectiveDirectApprovalValid
          ? parentEval.approvalRef
          : null;

        // Enforce the MORE restrictive trust posture between outer input.source and seriesSignals.source.
        const defaultTrust = options.defaultSourceTrust ?? "unknown";
        const parentTrust = resolveTrustLevel(
          isPlainRecord(input.seriesSignals)
            ? (input.seriesSignals as SafetySeriesSignals).source
            : undefined,
          defaultTrust,
          acc,
        );
        const outerTrust =
          input.source !== undefined
            ? resolveTrustLevel(input.source, defaultTrust, acc)
            : parentTrust;
        const effectiveTrust = moreRestrictiveTrust(parentTrust, outerTrust);
        effectiveTrustLevel = effectiveTrust;
        if (effectiveTrust === "unknown" || effectiveTrust === "untrusted") {
          markUnknown(acc, "untrusted_source_posture");
        }

        const flagResult = evaluateProviderFlags(
          input.providerFlags ?? input.seriesSignals.providerFlags,
          effectiveSourceScopeValid,
          effectiveDirectApprovalValid,
          acc,
        );
        hasAdultContext = flagResult.hasAdultContext;
        if (flagResult.hasPositiveAdultSignal) {
          allowViaDirectEvidence = true;
        }
        if (
          !flagResult.hasPositiveAdultSignal &&
          !effectiveSourceScopeValid &&
          flagResult.hasDirectAdultClaim &&
          !effectiveDirectApprovalValid
        ) {
          markUnknown(acc, "direct_evidence_unapproved");
        }

        // If item-specific taxonomy or text overrides are provided, scan them as well.
        if (input.taxonomy !== undefined) {
          evaluateTaxonomy(input.taxonomy, hasAdultContext, acc);
        }
        if (input.text !== undefined) {
          evaluateTextFields(input.text, hasAdultContext, acc);
        }
      } else {
        const coreResult = evaluateCoreSignals(
          input.source,
          input.sourceScope,
          input.directEvidenceApproval,
          input.providerFlags,
          input.taxonomy,
          input.text,
          idCtx,
          input.persistedStatus,
          options,
          hostContext,
          acc,
        );
        hasAdultContext = coreResult.hasAdultContext;
        allowViaAuditedScope = coreResult.hasValidAuditedSourceScope;
        effectiveSourceScopeRef = coreResult.sourceScopeRef;
        allowViaDirectEvidence = coreResult.hasPositiveAdultSignal;
        effectiveApprovalRef = coreResult.approvalRef;
        effectiveTrustLevel = coreResult.trustLevel;
      }

      // Also scan episode-level ID/title/name/overview if provided.
      let episodeIdentityVerified = outerEpisodeIdValid;
      if (input.episode !== undefined) {
        const effectiveSource =
          input.source ??
          (isPlainRecord(input.seriesSignals)
            ? (input.seriesSignals as SafetySeriesSignals).source
            : undefined);
        if (
          isPlainRecord(input.episode) &&
          typeof input.episode.id === "string"
        ) {
          try {
            const parsedEp = parseAddonId(input.episode.id);
            if (parsedEp.kind !== "episode") {
              markUnknown(acc, "malformed_input");
              episodeIdentityVerified = false;
            } else if (
              authoritativeSeriesId !== undefined &&
              parsedEp.seriesId !== authoritativeSeriesId
            ) {
              markUnknown(acc, "malformed_input");
              episodeIdentityVerified = false;
            } else if (idCtx.valid && idCtx.id !== undefined) {
              const parsedOuter = parseAddonId(idCtx.id);
              if (
                parsedOuter.kind === "episode" &&
                parsedEp.id !== parsedOuter.id
              ) {
                // Direct episode-level input.id must match episode.id exactly,
                // not merely share the same parent series.
                markUnknown(acc, "malformed_input");
                episodeIdentityVerified = false;
              } else {
                episodeIdentityVerified = true;
              }
            } else {
              episodeIdentityVerified = true;
            }
            // L2: Verify episode season/episode numbers match the encoded episode ID.
            if (parsedEp.kind === "episode" && isPlainRecord(input.episode)) {
              if (
                input.episode.season !== undefined &&
                input.episode.season !== parsedEp.season
              ) {
                markUnknown(acc, "malformed_input");
                episodeIdentityVerified = false;
              }
              if (
                input.episode.episode !== undefined &&
                input.episode.episode !== parsedEp.episode
              ) {
                markUnknown(acc, "malformed_input");
                episodeIdentityVerified = false;
              }
            }
          } catch {
            markUnknown(acc, "malformed_input");
            episodeIdentityVerified = false;
          }
          const epIdCtx = resolveIdContext(
            input.episode.id,
            authoritativeSeriesId,
            acc,
          );
          checkDenylistAndPersistedStatus(
            epIdCtx,
            effectiveSource,
            undefined,
            options.denylistRepository,
            options.idMappingRepository,
            acc,
          );
        } else if (isPlainRecord(input.episode) && input.episode.id !== undefined) {
          markUnknown(acc, "malformed_input");
          episodeIdentityVerified = false;
        } else if (isPlainRecord(input.episode) && idCtx.valid && idCtx.id !== undefined) {
          // L2: Even when episode.id is omitted, verify season/episode numbers
          // against an encoded episode ID passed on the outer input.id.
          try {
            const parsedOuter = parseAddonId(idCtx.id);
            if (parsedOuter.kind === "episode") {
              if (
                input.episode.season !== undefined &&
                input.episode.season !== parsedOuter.season
              ) {
                markUnknown(acc, "malformed_input");
                episodeIdentityVerified = false;
              }
              if (
                input.episode.episode !== undefined &&
                input.episode.episode !== parsedOuter.episode
              ) {
                markUnknown(acc, "malformed_input");
                episodeIdentityVerified = false;
              }
            }
          } catch {
            markUnknown(acc, "malformed_input");
            episodeIdentityVerified = false;
          }
        }
        // Balanced Policy v1.1: episode text is optional, but any supplied text is scanned.
        evaluateEpisodeFields(input.episode, hasAdultContext, acc);
      }

      if (boundary === "episodes" && !episodeIdentityVerified) {
        markUnknown(acc, "missing_episode_identity");
      }

      if (input.searchQuery !== undefined) {
        const normalizedQuery = normalizeTextForSafety(
          input.searchQuery,
          MAX_SEARCH_SCAN_LENGTH,
        );
        if (!normalizedQuery.ok) {
          markUnknown(
            acc,
            normalizedQuery.reason === "malformed"
              ? "malformed_input"
              : "text_limit_exceeded",
          );
        } else if (normalizedQuery.canonical.length > 0) {
          scanNormalizedText(normalizedQuery, "search", true, acc);
        }
      }

      // L3: Enforce cross-field contextual youth risk across seriesSignals,
      // taxonomy, text, episode, and searchQuery combined.
      applyContextualYouthDecisions(
        acc,
        boundary === "search" ? "blocked_search_term" : "age_ambiguous_term",
      );

      if (!acc.hasHardReject && !acc.hasUnknown) {
        if (allowViaAuditedScope) {
          acc.reasonCodes.add("audited_source_scope_allow");
        }
        if (allowViaDirectEvidence) {
          acc.reasonCodes.add("direct_adult_evidence_allow");
        }
      }

      const result = finalizeResult(boundary, acc);
      const provenance = buildHostProvenance(
        hostContext,
        result,
        allowViaAuditedScope,
        effectiveSourceScopeRef,
        allowViaDirectEvidence,
        effectiveApprovalRef,
        effectiveTrustLevel,
      );
      logDecision(options.logger, result, loggedId, loggedProviderCode);
      return { result, provenance };
    } catch {
      // Final fail-closed safety net: never throw or allow on unexpected errors.
      acc.hasUnknown = true;
      acc.reasonCodes.add("malformed_input");
      const result = finalizeResult(boundary, acc);
      logDecision(options.logger, result, loggedId, loggedProviderCode);
      return { result, provenance: null };
    }
  }

  function evaluateDetailed(input: SafetyEvaluationInput): SafetyEvaluationResult {
    return evaluateDetailedWithProvenance(input).result;
  }

  return {
    evaluate(input: SafetyEvaluationInput): SafetyDecision {
      return evaluateDetailed(input).decision;
    },
    evaluateDetailed,
    evaluateDetailedWithProvenance,
  };
}

// Public SafetyGate: NEVER honors caller-supplied sourceScope or directEvidenceApproval
// and NEVER invokes host scope/direct-approval resolvers.
export function createContentSafetyGate(
  options: ContentSafetyGateOptions = {},
): ContentSafetyGate {
  return createGateEvaluator(options, null);
}

// Internal Layer 1 host-bound evaluator factory used directly by authority-runtime.ts
// (and wrapped by the test-only classifier-test-authority.ts entry point).
// NEVER re-exported from src/safety/index.ts or src/index.ts.
export function createHostBoundSafetyAuthority(
  options: ContentSafetyGateOptions = {},
): HostAuthorizedSafetyGate {
  const safetyGate = createGateEvaluator(options, null);
  return Object.freeze({
    safetyGate,
    forOperation(hostOp: HostOperationContext): HostBoundSafetyEvaluator {
      const boundContext = parseHostOperationContext(hostOp);
      return createGateEvaluator(options, boundContext);
    },
  });
}
