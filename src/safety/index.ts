export {
  BLOCKLIST_VERSION,
  BLOCKLIST_RULES,
  ADULT_RATINGS,
  CHILD_OR_GENERAL_RATINGS,
  NON_ADULT_CONFLICT_RATINGS,
  normalizeRatingToken,
  type BlocklistCategory,
  type BlocklistMatchMode,
  type BlocklistRule,
} from "./blocklists.js";

export {
  createContentSafetyGate,
  type ContentSafetyGateOptions,
} from "./classifier.js";

export {
  checkSearchPreflight,
  evaluateMetadataItem,
  evaluateSearchQuery,
  evaluateStreamAccess,
  filterCatalogItems,
  filterSafeEpisodes,
  filterSearchItems,
  filterStreams,
  type SafeEpisodesResult,
  type SafetyItemCandidate,
  type SearchPreflightResult,
  type StreamAccessResult,
} from "./enforcers.js";

export {
  MAX_ALT_TITLES,
  MAX_SEARCH_SCAN_LENGTH,
  MAX_TAG_LENGTH,
  MAX_TAXONOMY_ITEMS_PER_LIST,
  MAX_TEXT_FIELD_LENGTH,
  extractNumericAgeSignals,
  normalizeCanonicalTag,
  normalizeTextForSafety,
  type NormalizeTextResult,
  type NormalizedTextError,
  type NormalizedTextViews,
  type NumericAgeSignals,
} from "./text-normalizer.js";
