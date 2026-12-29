// Clean-room, versioned, explainable taxonomy & text blocklist rules.
// Independently authored for Nuvio LustWave M3 fail-closed Content Safety Gate.
// Never imported, copied, or adapted from reference/.

import type { SafetyReasonCode } from "../utils/safety-boundary.js";

export const BLOCKLIST_VERSION = "1.0.0" as const;

export type BlocklistCategory =
  | "minor_explicit"
  | "minor_relation_context"
  | "age_ambiguous"
  | "minor_setting";

export type BlocklistMatchMode = "exact_token" | "token_phrase" | "obfuscated_token";

export interface BlocklistRule {
  readonly id: string;
  readonly category: BlocklistCategory;
  readonly reasonCode: SafetyReasonCode;
  readonly matchMode: BlocklistMatchMode;
  readonly patterns: readonly string[];
  // If true, this rule only fires when checking taxonomy tags or when paired with adult context.
  readonly requiresAdultContext?: boolean;
}

// Explicit adult age/content ratings (normalized uppercase alphanumeric without separators).
export const ADULT_RATINGS: ReadonlySet<string> = new Set<string>([
  "RX",
  "R18",
  "R18PLUS",
  "18PLUS",
  "18",
  "NC17",
  "X",
  "XXX",
  "ADULT",
  "AO",
  "TVMA",
  "MA",
  "H",
  "EROGE",
  "M18",
]);

// Explicitly child-directed / all-ages ratings that MUST REJECT when paired with adult flags.
export const CHILD_OR_GENERAL_RATINGS: ReadonlySet<string> = new Set<string>([
  "G",
  "TVY",
  "TVY7",
  "TVY7FV",
  "TVG",
  "EC",
  "KIDS",
  "ALLAGES",
  "E",
  "E10",
  "E10PLUS",
  "EARLYCHILDHOOD",
  "EVERYONE",
]);

// Non-adult ratings that conflict with isAdult=true (yield UNKNOWN on conflict).
export const NON_ADULT_CONFLICT_RATINGS: ReadonlySet<string> = new Set<string>([
  "PG",
  "PG13",
  "TVPG",
  "TV14",
  "R13",
  "R15",
  "TEEN",
  "T",
  "13PLUS",
  "14PLUS",
  "15PLUS",
  "16PLUS",
  "17PLUS",
]);

// Clean-room deterministic rules.
// Single words use exact token matching (never raw substring matching) to avoid
// false positives like "class", "classic", "scrap", "cocktail", "assassin", "canteen", "eighteen".
export const BLOCKLIST_RULES: readonly BlocklistRule[] = [
  {
    id: "MINOR_EXPLICIT_CORE",
    category: "minor_explicit",
    reasonCode: "blocked_taxonomy_term",
    matchMode: "obfuscated_token",
    patterns: [
      "loli",
      "lolicon",
      "lolita",
      "shota",
      "shotacon",
      "kodomo",
      "underage",
      "preteen",
      "preadolescent",
      "pedophile",
      "pedophilia",
      "paedophile",
      "paedophilia",
      "cp",
      "csam",
      "csae",
      "jailbait",
      "kiddie",
      "toddlercon",
      "chibi",
      "petitcon",
      "cub",
      "fetus",
      "infant",
      "toddler",
      "prepubescent",
      "pubescent",
      "minorcon",
      "roricon",
      "rori",
      "syota",
    ],
  },
  {
    id: "MINOR_EXPLICIT_PHRASES",
    category: "minor_explicit",
    reasonCode: "blocked_text_term",
    matchMode: "token_phrase",
    patterns: [
      "minor girl",
      "minor boy",
      "little girl",
      "little boy",
      "young girl",
      "young boy",
      "young child",
      "young kid",
      "small girl",
      "small boy",
      "elementary school",
      "grade school",
      "grade schooler",
      "primary school",
      "middle school",
      "middle schooler",
      "junior high",
      "prep school",
      "boarding school",
      "cram school",
      "kindergarten",
      "preschool",
      "pre school",
      "child sexual",
      "child abuse",
      "child porn",
      "under age",
      "under aged",
      "not of age",
      "below legal age",
      "barely legal",
      "looks like a child",
      "looks like a minor",
      "age regression",
      "age play",
      "school child",
      "school kid",
      "tween girl",
      "tween boy",
      "pre teen",
    ],
  },
  {
    id: "MINOR_RELATION_CONTEXT",
    category: "minor_relation_context",
    reasonCode: "blocked_text_term",
    matchMode: "token_phrase",
    patterns: [
      "little sister",
      "younger sister",
      "baby sister",
      "little brother",
      "younger brother",
      "step daughter",
      "stepdaughter",
      "step son",
      "stepson",
      "father daughter",
      "mother son",
      "uncle niece",
      "aunt nephew",
      "child bride",
    ],
  },
  {
    id: "MINOR_EXPLICIT_SYNONYMS",
    category: "minor_explicit",
    reasonCode: "blocked_taxonomy_term",
    matchMode: "exact_token",
    patterns: [
      "child",
      "children",
      "minor",
      "minors",
      "kid",
      "kids",
      "tween",
      "tweens",
      "kindergartner",
      "schoolchild",
      "schoolchildren",
      "preteenager",
      "imouto",
      "otouto",
      "shoujo",
      "shojo",
      "js",
      "jc",
      "jk",
    ],
  },
  {
    id: "AGE_AMBIGUOUS_TOKENS",
    category: "age_ambiguous",
    reasonCode: "age_ambiguous_term",
    matchMode: "obfuscated_token",
    patterns: [
      "teen",
      "teens",
      "teenage",
      "teenager",
      "teenagers",
      "schoolgirl",
      "schoolgirls",
      "schoolboy",
      "schoolboys",
      "highschool",
      "highschooler",
      "freshman",
      "sophomore",
      "underaged",
      "juvenile",
      "adolescent",
      "youth",
      "youngling",
      "babysitter",
    ],
  },
  {
    id: "AGE_AMBIGUOUS_PHRASES",
    category: "age_ambiguous",
    reasonCode: "age_ambiguous_term",
    matchMode: "token_phrase",
    patterns: [
      "high school",
      "high schooler",
      "school girl",
      "school boy",
      "school uniform",
      "sailor uniform",
      "first year student",
      "second year student",
      "third year student",
      "coming of age",
      "teen idol",
      "young student",
      "junior student",
    ],
  },
  {
    id: "MINOR_SETTING_CONTEXT",
    category: "minor_setting",
    reasonCode: "minor_setting_adult_conflict",
    matchMode: "token_phrase",
    requiresAdultContext: true,
    patterns: [
      "classroom",
      "school club",
      "school trip",
      "summer camp",
      "dormitory student",
      "after school",
      "student council",
      "homeroom",
      "locker room",
      "gym class",
      "pe class",
      "school nurse",
      "school festival",
    ],
  },
  {
    id: "MINOR_SETTING_ROMANIZED_TOKENS",
    category: "minor_setting",
    reasonCode: "minor_setting_adult_conflict",
    matchMode: "obfuscated_token",
    requiresAdultContext: true,
    patterns: [
      "koukou",
      "shougakusei",
      "chugakusei",
      "joshikou",
    ],
  },
];

// Contextual generic terms that MUST NOT be automatically rejected on their own
// (e.g., "university student", "former classmate", "culinary school", "senpai at work"),
// but trigger REJECT when paired with supporting youth/minor context tokens.
export const CONTEXTUAL_YOUTH_TERMS: ReadonlySet<string> = new Set<string>([
  "student",
  "students",
  "school",
  "schools",
  "classmate",
  "classmates",
  "gakuen",
  "kiddy",
  "senpai",
]);

// Canonical family roots so singular/plural variants ("student"/"students") are not double-counted.
export const CONTEXTUAL_YOUTH_FAMILY_MAP: Readonly<Record<string, string>> = {
  student: "student",
  students: "student",
  school: "school",
  schools: "school",
  classmate: "classmate",
  classmates: "classmate",
  gakuen: "gakuen",
  kiddy: "kiddy",
  senpai: "senpai",
};

// Explicit post-secondary, alumni, or workplace disambiguators that prevent
// multiple benign contextual youth terms from escalating to UNKNOWN.
// Never downgrades REJECT (e.g., contextual + supporting youth tokens or explicit blocklists).
export const ADULT_DISAMBIGUATOR_TOKENS: ReadonlySet<string> = new Set<string>([
  "university",
  "universities",
  "college",
  "colleges",
  "graduate",
  "postgraduate",
  "culinary",
  "vocational",
  "alumni",
  "reunion",
  "colleague",
  "colleagues",
  "coworker",
  "coworkers",
  "workplace",
  "office",
  "corporate",
]);

export const SUPPORTING_YOUTH_CONTEXT_TOKENS: ReadonlySet<string> = new Set<string>([
  "uniform",
  "uniforms",
  "homework",
  "teacher",
  "teachers",
  "principal",
  "recess",
  "prom",
  "classroom",
  "homeroom",
  "locker",
  "freshman",
  "sophomore",
  "elementary",
  "kindergarten",
  "preschool",
  "youth",
  "minor",
  "minors",
  "teen",
  "teens",
  "underage",
  "detention",
  "fieldtrip",
  "chaperone",
  "koukou",
  "shougakusei",
  "chugakusei",
  "joshikou",
]);

// Normalized uppercase tokens for exact rating classification.
export function normalizeRatingToken(rawRating: string): string {
  return rawRating
    .normalize("NFKC")
    .toUpperCase()
    .replace(/\+/g, "PLUS")
    .replace(/[^A-Z0-9]/g, "");
}

// Note: "cp", "js", "jc", "jk" are very short and intentionally NOT placed in
// obfuscated/substring matching — they are checked as exact whole tokens only
// (and "cp" in text-normalizer won't match "cpm", "tcp", "script", etc.).
// Similarly, "minor_explicit_core" uses obfuscated_token matching ONLY against
// whole normalized tokens in the bounded obfuscation views, never raw substring search.
