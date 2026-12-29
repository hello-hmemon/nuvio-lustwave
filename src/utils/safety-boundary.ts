// Content Safety Gate core boundary types and fail-closed default stub.
// Preserves full M1/M2 compatibility while supporting M3 multi-signal evaluation.

export type SafetyDecision = "ALLOW" | "REJECT" | "UNKNOWN";

export type SafetyBoundary =
  | "catalog"
  | "search"
  | "metadata"
  | "episodes"
  | "streams";

export type SourceTrustLevel =
  | "verified_adult"
  | "standard"
  | "untrusted"
  | "unknown";

export type SafetyReasonCode =
  | "fail_closed_default"
  | "manual_denylist_match"
  | "persisted_reject"
  | "parent_series_rejected"
  | "parent_series_unknown"
  | "blocked_taxonomy_term"
  | "blocked_text_term"
  | "blocked_search_term"
  | "age_ambiguous_term"
  | "minor_setting_adult_conflict"
  | "underage_claim"
  | "ambiguous_age_range"
  | "conflicting_child_rating"
  | "conflicting_provider_flags"
  | "untrusted_source_posture"
  | "missing_adult_signal"
  | "missing_taxonomy"
  | "missing_metadata"
  | "missing_identity"
  | "malformed_input"
  | "text_limit_exceeded"
  | "denylist_unavailable"
  | "search_query_clean"
  | "verified_adult_allow";

export interface SafetySourceInfo {
  readonly providerCode?: string;
  readonly nativeKey?: string;
  readonly trustLevel?: SourceTrustLevel;
}

export interface SafetyProviderFlags {
  readonly isAdult?: boolean;
  readonly isAdultCatalog?: boolean;
  readonly ageRating?: string;
}

export interface SafetyTaxonomyInput {
  readonly genres?: readonly string[];
  readonly tags?: readonly string[];
  readonly categories?: readonly string[];
}

export interface SafetyTextInput {
  readonly title?: string;
  readonly alternateTitles?: readonly string[];
  readonly synopsis?: string;
  readonly description?: string;
  readonly releaseInfo?: string;
}

export interface SafetyEpisodeInput {
  readonly id?: string;
  readonly title?: string;
  readonly name?: string;
  readonly overview?: string;
  readonly season?: number;
  readonly episode?: number;
}

export interface SafetySeriesSignals {
  readonly id?: string;
  readonly source?: SafetySourceInfo;
  readonly providerFlags?: SafetyProviderFlags;
  readonly taxonomy?: SafetyTaxonomyInput;
  readonly text?: SafetyTextInput;
  readonly persistedStatus?: SafetyDecision;
}

export interface SafetyEvaluationInput {
  readonly boundary: SafetyBoundary;
  readonly id?: string;
  readonly parentSeriesId?: string;
  readonly source?: SafetySourceInfo;
  readonly providerFlags?: SafetyProviderFlags;
  readonly taxonomy?: SafetyTaxonomyInput;
  readonly text?: SafetyTextInput;
  readonly episode?: SafetyEpisodeInput;
  readonly seriesSignals?: SafetySeriesSignals;
  readonly searchQuery?: string;
  readonly persistedStatus?: SafetyDecision;
}

export interface SafetyEvaluationResult {
  readonly boundary: SafetyBoundary;
  readonly decision: SafetyDecision;
  readonly reasonCodes: readonly SafetyReasonCode[];
  readonly matchedRuleIds: readonly string[];
  readonly denylistEntryId?: string;
  readonly blocklistVersion?: string;
}

export interface SafetyGate {
  evaluate(input: SafetyEvaluationInput): SafetyDecision;
}

export interface ContentSafetyGate extends SafetyGate {
  evaluateDetailed(input: SafetyEvaluationInput): SafetyEvaluationResult;
}

export function createFailClosedSafetyGate(): SafetyGate {
  return {
    evaluate(_input: SafetyEvaluationInput): SafetyDecision {
      return "UNKNOWN";
    },
  };
}

export function isSafetyAllowed(decision: SafetyDecision): boolean {
  return decision === "ALLOW";
}
