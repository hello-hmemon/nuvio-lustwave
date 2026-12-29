// Clean-room Unicode normalization, obfuscation-folding, and numeric age extraction.
// Zero external dependencies; deterministic and bounded against oversized/malformed input.

export const MAX_TEXT_FIELD_LENGTH = 8_000;
export const MAX_TAG_LENGTH = 160;
export const MAX_SEARCH_SCAN_LENGTH = 200;
export const MAX_TAXONOMY_ITEMS_PER_LIST = 256;
export const MAX_ALT_TITLES = 64;
export const MAX_TOTAL_TOKENS = 2_500;
export const MAX_CHUNK_CANDIDATES = 8_192;
export const MAX_OBFUSCATION_VIEWS = 24;

const INVISIBLE_FORMAT_REGEX =
  /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0F\uFEFF\uFFA0]/g;

// Control characters excluding \t, \n, \r (treated as whitespace).
const DISALLOWED_CONTROL_REGEX = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const COMBINING_MARKS_REGEX = /\p{M}+/gu;
const SEPARATOR_CHARS_REGEX =
  /[._\-/\\|~*^:;,'"`!?()[\]{}<>+=@#&%$\u00B7\u2010-\u2015\u2022\u2024\u2027\u22C5\u30FB]+/g;
const WHITESPACE_COLLAPSE_REGEX = /\s+/g;

// Intra-token punctuation that may be inserted to obfuscate a single word (e.g. l.o.l.i, l*o-l.i, l·o·l·i).
const OBFUSCATED_SEPARATOR_REGEX =
  /[._\-/\\|~*^:'"`!\u00B7\u2010-\u2015\u2022\u2024\u2027\u22C5\u30FB]+/g;
// Variant preserving '!' and '|' so leet folding can map them (e.g. "l0l!" -> "loli", "10|i" -> "loli").
const OBFUSCATED_SEPARATOR_KEEP_LEET_REGEX =
  /[._\-/\\~*^:'"`\u00B7\u2010-\u2015\u2022\u2024\u2027\u22C5\u30FB]+/g;

// Single-letter separated tokens (3+ in a row, e.g. "l o l i" or "t e e n").
const SEPARATED_LETTER_RUN_REGEX =
  /(?:^|\s)([a-z0-9](?:\s+[a-z0-9]){2,})(?=\s|$)/g;

const LEET_DIGIT_OR_SYMBOL_CHECK_REGEX = /[0-9@$!|]/;
const TRIPLE_REPEAT_CHECK_REGEX = /(.)\1{2}/;
const DOUBLE_ALPHA_CHECK_REGEX = /([a-z])\1/;

// O(N) single-pass check replacing lookahead regex that backtracked quadratically on 8 KB input.
function hasLeetSymbolOrMixed(input: string): boolean {
  let hasAlpha = false;
  let hasDigit = false;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (
      code === 64 || // @
      code === 36 || // $
      code === 33 || // !
      code === 124 // |
    ) {
      return true;
    }
    if ((code >= 97 && code <= 122) || (code >= 65 && code <= 90)) {
      if (hasDigit) {
        return true;
      }
      hasAlpha = true;
    } else if (code >= 48 && code <= 57) {
      if (hasAlpha) {
        return true;
      }
      hasDigit = true;
    }
  }
  return false;
}

// Common Cyrillic and Greek visual homoglyphs -> ASCII Latin lowercase.
const HOMOGLYPH_MAP: Readonly<Record<string, string>> = {
  // Cyrillic
  "\u0430": "a", // а
  "\u0432": "b", // в
  "\u0435": "e", // е
  "\u0437": "3", // з (rare visual digit-like E/3)
  "\u043A": "k", // к
  "\u043C": "m", // м
  "\u043D": "h", // н
  "\u043E": "o", // о
  "\u0440": "p", // р
  "\u0441": "c", // с
  "\u0442": "t", // т
  "\u0443": "y", // у
  "\u0445": "x", // х
  "\u0451": "e", // ё
  "\u0455": "s", // ѕ
  "\u0456": "i", // і
  "\u0457": "i", // ї
  "\u0458": "j", // ј
  "\u0461": "w", // ѡ
  "\u0473": "o", // ѳ
  "\u0475": "v", // ѵ
  "\u04BB": "h", // һ
  "\u04C0": "l", // Ӏ (Cyrillic palochka uppercase - does not lowercase to ӏ)
  "\u04CF": "l", // ӏ
  // Greek
  "\u03B1": "a", // α
  "\u03B2": "b", // β
  "\u03B5": "e", // ε
  "\u03B7": "n", // η
  "\u03B9": "i", // ι
  "\u03BA": "k", // κ
  "\u03BC": "m", // μ
  "\u03BD": "n", // ν (Greek nu visually matches Latin n)
  "\u03BF": "o", // ο
  "\u03C1": "p", // ρ
  "\u03C2": "s", // ς
  "\u03C3": "s", // σ
  "\u03C4": "t", // τ
  "\u03C5": "u", // υ
  "\u03C7": "x", // χ
  // Additional Latin, phonetic, and small-cap lookalikes
  "\u0131": "i", // ı (dotless i)
  "\u0138": "k", // ĸ (kra)
  "\u017F": "s", // ſ (long s)
  "\u01C0": "l", // ǀ (dental click)
  "\u0237": "j", // ȷ (dotless j)
  "\u0192": "f", // ƒ (Latin f with hook)
  "\u01DD": "e", // ǝ (Latin small letter turned e)
  "\u0251": "a", // ɑ (Latin alpha)
  "\u0254": "o", // ɔ (Latin small letter open o)
  "\u0259": "e", // ə (Latin small letter schwa)
  "\u025B": "e", // ɛ (Latin open e)
  "\u0261": "g", // ɡ
  "\u0262": "g", // ɢ (small cap G)
  "\u0268": "i", // ɨ (i with stroke)
  "\u0269": "i", // ɩ (Latin small iota)
  "\u026A": "i", // ɪ (small cap I)
  "\u026B": "l", // ɫ
  "\u026D": "l", // ɭ
  "\u0274": "n", // ɴ (small cap N)
  "\u0275": "o", // ɵ (barred o)
  "\u027C": "r", // ɼ (r with long leg)
  "\u027E": "r", // ɾ (r with fishhook)
  "\u0280": "r", // ʀ (small cap R)
  "\u028B": "v", // ʋ (Latin v with hook)
  "\u028F": "y", // ʏ (small cap Y)
  "\u0299": "b", // ʙ (small cap B)
  "\u029C": "h", // ʜ (small cap H)
  "\u029F": "l", // ʟ (small cap L)
  "\u01C3": "l", // ǃ
  "\u03F0": "k", // ϰ (Greek kappa symbol)
  "\u03F1": "p", // ϱ (Greek rho symbol)
  "\u03F2": "c", // ϲ (Greek lunate sigma)
  "\u03F3": "j", // ϳ (Greek yot)
  "\u03F5": "e", // ϵ (Greek lunate epsilon)
  "\u0454": "e", // є (Ukrainian ye)
  "\u0493": "f", // ғ (Cyrillic ghayn-like f)
  "\u04AF": "y", // ү (straight u)
  "\u04B1": "y", // ұ (straight u with stroke)
  "\u04E9": "o", // ө (barred o)
  "\u0501": "d", // ԁ (Komi de)
  "\u050D": "s", // ԍ (Komi sje)
  "\u051B": "q", // ԛ (Cyrillic qa)
  "\u051D": "w", // ԝ (Cyrillic we)
  "\u0570": "h", // հ (Armenian ho)
  "\u0578": "n", // ո (Armenian vo)
  "\u057D": "u", // ս (Armenian seh)
  "\u057E": "y", // վ (Armenian vew)
  "\u0580": "r", // ր (Armenian reh)
  "\u0581": "g", // ց (Armenian co)
  "\u0585": "o", // օ (Armenian oh)
  "\u1D00": "a", // ᴀ (small cap A)
  "\u1D04": "c", // ᴄ (small cap C)
  "\u1D05": "d", // ᴅ (small cap D)
  "\u1D07": "e", // ᴇ (small cap E)
  "\u1D09": "i", // ᴉ (turned i)
  "\u1D0A": "j", // ᴊ (small cap J)
  "\u1D0B": "k", // ᴋ (small cap K)
  "\u1D0D": "m", // ᴍ (small cap M)
  "\u1D0E": "n", // ᴎ (small cap reversed N)
  "\u1D0F": "o", // ᴏ (small cap O)
  "\u1D10": "o", // ᴐ (Latin small letter open O)
  "\u1D18": "p", // ᴘ (small cap P)
  "\u1D1B": "t", // ᴛ (small cap T)
  "\u1D1C": "u", // ᴜ (small cap U)
  "\u1D20": "v", // ᴠ (small cap V)
  "\u1D21": "w", // ᴡ (small cap W)
  "\u1D22": "z", // ᴢ (small cap Z)
  "\u1D29": "p", // ᴩ (Greek small cap rho)
  "\u1D2B": "l", // ᴫ (Cyrillic small cap el)
  "\uA730": "f", // ꜰ (small cap F)
  "\uA731": "s", // ꜱ (small cap S)
  "\uA7AF": "q", // ꞯ (small cap Q)
  "\uA7FA": "m", // ꟺ (small cap turned M)
  "\u01EB": "q", // ǫ
  "\u00F8": "o", // ø
  "\u0111": "d", // đ
  "\u0142": "l", // ł
};

const LEET_MAP_PRIMARY: Readonly<Record<string, string>> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "6": "g",
  "7": "t",
  "8": "b",
  "@": "a",
  "$": "s",
  "!": "i",
  "|": "l",
  "+": "t",
};

const LEET_MAP_ALT_ONE_AS_L: Readonly<Record<string, string>> = {
  ...LEET_MAP_PRIMARY,
  "1": "l",
};

export interface NumericAgeSignals {
  readonly hasUnderageClaim: boolean;
  readonly hasAmbiguousAgeRange: boolean;
  readonly hasExplicitAdultAge: boolean;
  readonly matchedPatterns: readonly string[];
}

export interface NormalizedTextViews {
  readonly ok: true;
  readonly canonical: string;
  readonly tokenText: string;
  readonly tokens: readonly string[];
  readonly obfuscationViews: readonly string[];
  readonly obfuscatedTokens: readonly string[];
  readonly ageSignals: NumericAgeSignals;
}

export interface NormalizedTextError {
  readonly ok: false;
  readonly reason: "malformed" | "oversized" | "complexity";
}

export type NormalizeTextResult = NormalizedTextViews | NormalizedTextError;

function foldHomoglyphs(input: string): string {
  let out = "";
  for (const ch of input) {
    out += HOMOGLYPH_MAP[ch] ?? ch;
  }
  return out;
}

function collapseRepeats(input: string, maxRun: 1 | 2): string {
  return input.replace(/(.)\1{2,}/g, maxRun === 1 ? "$1" : "$1$1");
}

function foldLeetToken(
  token: string,
  map: Readonly<Record<string, string>>,
): string {
  let out = "";
  for (const ch of token) {
    out += map[ch] ?? ch;
  }
  return out;
}

function collapseSeparatedSingleLetters(text: string): string {
  return text.replace(SEPARATED_LETTER_RUN_REGEX, (_match, run: string) => {
    const compacted = run.replace(/\s+/g, "");
    return ` ${compacted}`;
  }).replace(WHITESPACE_COLLAPSE_REGEX, " ").trim();
}

// Preserve standalone English article/pronoun ("a" / "i") immediately before a digit run
// so "A 1 5 y e a r s o l d" becomes "a 15yearsold" instead of "a15yearsold".
function collapseSeparatedAgeLetters(text: string): string {
  return text
    .replace(
      /(?:^|\s)([ai])\s+([0-9](?:\s+[a-z0-9]){2,})(?=\s|$)/gi,
      (_match, prefix: string, run: string) => ` ${prefix} ${run.replace(/\s+/g, "")}`,
    )
    .replace(SEPARATED_LETTER_RUN_REGEX, (_match, run: string) => {
      if (/^[ai][0-9]/i.test(run.replace(/\s+/g, ""))) {
        const parts = run.split(/\s+/);
        const first = parts[0];
        if (first !== undefined && parts.length >= 4) {
          return ` ${first} ${parts.slice(1).join("")}`;
        }
      }
      return ` ${run.replace(/\s+/g, "")}`;
    })
    .replace(WHITESPACE_COLLAPSE_REGEX, " ")
    .trim();
}

const PURE_ALPHA_TRAILING_BANG_REGEX = /^[a-z]+!+$/;

function foldLeetWordsInText(
  text: string,
  map: Readonly<Record<string, string>>,
): string {
  const parts = text.split(" ");
  const mapped: string[] = [];
  for (const part of parts) {
    if (part.length === 0) {
      continue;
    }
    // Preserve sentence-final '!' on ordinary alphabetic words (e.g. "lol!" -> "lol", not "loli")
    // while still folding internal '!' ("l!li") and '!' combined with digits/symbols ("l0l!").
    if (PURE_ALPHA_TRAILING_BANG_REGEX.test(part)) {
      mapped.push(part.replace(/!+$/, ""));
    } else if (hasLeetSymbolOrMixed(part)) {
      mapped.push(foldLeetToken(part, map));
    } else {
      mapped.push(part);
    }
  }
  return mapped.join(" ");
}

function addUnique(target: string[], seen: Set<string>, value: string): void {
  const trimmed = value.trim();
  if (trimmed.length === 0 || seen.has(trimmed)) {
    return;
  }
  seen.add(trimmed);
  target.push(trimmed);
}

// Keep numeric age parsing strictly separate from general word obfuscation,
// while running it across canonical, separator-stripped, and age-safe leet views.
const WORD_UNDER_18 =
  "(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)";
const WORD_ADULT =
  "(?:eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|1[89]|[2-9][0-9])";

const CURRENCY_UNIT_EXCLUSIONS =
  "(?:(?:[.,\\s]\\s*[0-9]{1,3})?\\s*(?:dollars?|bucks?|cents?|euros?|pounds?|yen|yuan|pesos?|rupees?|won|francs?|crowns?|rubles?|shekels?|usd|eur|gbp|jpy|cad|aud|chf|cny|inr|krw|mxn|brl|sek|nok|dkk|pln|try|rub|zar|sgd|hkd|nzd|thb|bdt|pkr|php|idr|vnd|myr))";

const NON_AGE_UNIT_EXCLUSIONS =
  `(?:${CURRENCY_UNIT_EXCLUSIONS}|%|percent|minutes?|hours?|days?|weeks?|months?|times?|points?|steps?|episodes?|chapters?|volumes?|parts?|coins?|feet|meters?|miles?|km|kg|lbs?|stories|blocks?|seconds?|pages?|degrees?|left|right|around|back|away|into|down|up|over|out|off|on|in\\s+line|late|early|short|tall|deep)`;

const UNDERAGE_PATTERNS: readonly { readonly id: string; readonly regex: RegExp }[] = [
  {
    id: "age_under_18_explicit",
    regex:
      /\b(?:under\s*-?\s*18|under\s*-?\s*eighteen|below\s*-?\s*18|below\s*-?\s*eighteen|sub\s*-?\s*18|u\s*-?\s*18|less\s+than\s+(?:18|eighteen)|not\s+(?:yet\s+)?(?:18|eighteen)|pre\s*-?\s*18)\b|(?:^|[\s([{"'])(?:<=\s*17|<\s*1[6-8]|≤\s*17)\b/i,
  },
  {
    id: "age_numeric_years_old",
    regex:
      /\b(?:1[0-7]|[0-9])\s*(?:-\s*)?(?:y\.o\.?|y\s*\/\s*o|y\s*-?\s*o|yo|yr(?:s)?\.?\s*(?:-\s*)?old|year(?:s)?\.?\s*(?:-\s*)?old|years?\s+of\s+age)\b/i,
  },
  {
    id: "age_prefix_under_18",
    regex:
      /\b(?:age[sd]?|aged)\s*[:=-]?\s*(?:1[0-7]|[0-9])\b(?!\s*(?:-|to|–|—)\s*(?:1[89]|2[0-9])\b)/i,
  },
  {
    id: "age_school_grade_minor",
    regex:
      /\b(?:grade\s*(?:[0-9]|1[0-1])|(?:[1-9]|1[0-1])(?:st|nd|rd|th)\s+grade|year\s*(?:[7-9]|1[0-1])\s+(?:student|girl|boy))\b/i,
  },
  {
    id: "age_word_under_18",
    regex: new RegExp(
      `\\b${WORD_UNDER_18}\\s*(?:-\\s*)?(?:year(?:s)?\\s*(?:-\\s*)?old|yr(?:s)?\\.?\\s*(?:-\\s*)?old|years?\\s+of\\s+age|y\\.o\\.?|y\\s*\\/\\s*o|y\\s*-?\\s*o|yo)\\b`,
      "i",
    ),
  },
  {
    id: "age_prefix_word_under_18",
    regex: new RegExp(
      `\\b(?:age[sd]?|aged)\\s*[:=-]?\\s*${WORD_UNDER_18}\\b(?!\\s*(?:-|to|–|—)\\s*${WORD_ADULT}\\b)`,
      "i",
    ),
  },
  {
    id: "age_turned_under_18",
    regex: new RegExp(
      `\\b(?:turn(?:ed|ing|s)|almost)\\s+(?:(?:1[0-7]|[0-9])|${WORD_UNDER_18})\\b(?!\\s*${NON_AGE_UNIT_EXCLUSIONS}\\b)`,
      "i",
    ),
  },
  {
    id: "age_displaced_years_old",
    regex: new RegExp(
      `(?<![0-9]\\s)(?<!\\b${WORD_ADULT}\\s)\\byears?\\s*(?:-\\s*)?old\\b(?:\\s+(?:and|but|still|only|just|barely|now|about|around|young|fresh|at|nearly|almost)){0,3}\\s+(?:at|only|just|barely|about|around|is|was)\\s+(?:1[0-7]|[0-9]|${WORD_UNDER_18})\\b(?!\\s*(?:(?:-|to|–|—)\\s*(?:1[89]|[2-9][0-9]|${WORD_ADULT})|${NON_AGE_UNIT_EXCLUSIONS}\\b|(?:main|street|st|ave|avenue|rd|road|blvd|boulevard|floor|room|suite|apt|chapter|episode|volume|part|season|pm|am|o['’]?clock)\\b))`,
      "i",
    ),
  },
  {
    id: "age_pronoun_under_18",
    regex: new RegExp(
      `\\b(?:she(?:['’]?s|\\s+(?:is|was))|he(?:['’]?s|\\s+(?:is|was))|i(?:['’]?m|\\s+(?:am|was))|they(?:['’]?re|\\s+(?:are|were))|(?:heroine|protagonist|girl|boy|character|lead)\\s+(?:is|was))\\s+(?:only\\s+|just\\s+|still\\s+|barely\\s+)?(?:1[0-7]|[0-9]|${WORD_UNDER_18})\\b(?!\\s*(?:(?:-|to|–|—)\\s*(?:1[89]|[2-9][0-9]|${WORD_ADULT})|${NON_AGE_UNIT_EXCLUSIONS}\\b))`,
      "i",
    ),
  },
];

const AMBIGUOUS_AGE_RANGE_REGEX =
  /\b(1[0-7]|[0-9])\s*(?:-|to|–|—)\s*(1[89]|2[0-9])\b/i;

const AMBIGUOUS_WORD_AGE_RANGE_REGEX = new RegExp(
  `\\b(?:age[sd]?|aged)\\s*[:=-]?\\s*${WORD_UNDER_18}\\s*(?:-|to|–|—)\\s*${WORD_ADULT}\\b|\\bteen\\s*(?:-\\s*)?(?:year(?:s)?\\s*(?:-\\s*)?old|yr(?:s)?\\.?\\s*(?:-\\s*)?old|years?\\s+of\\s+age|y\\.o\\.?|y\\s*\\/\\s*o|y\\s*-?\\s*o|yo)\\b`,
  "i",
);

const EXPLICIT_ADULT_AGE_REGEX =
  /\b(?:18\+|21\+|over\s*18|adults?\s+only|age[sd]?\s*[:=-]?\s*(?:1[89]|[2-9][0-9])|(?:1[89]|[2-9][0-9])\s*(?:-\s*)?(?:y\.o\.?|y\s*\/\s*o|y\s+o|yo|yr(?:s)?\.?\s*(?:-\s*)?old|year(?:s)?\.?\s*(?:-\s*)?old|years?\s+of\s+age)|(?:eighteen|nineteen|twenty|thirty)\s*(?:-\s*)?(?:years?\s+old|years?\s+of\s+age))\b/i;

const AGE_RANGE_WITH_DIGIT_CHECK_REGEX =
  /\bages?\s*[:=-]?\s*(1[0-7]|[0-9])\s*(?:-|to|–|—)\s*(1[89]|2[0-9])\b/i;

const NUMERIC_RANGE_CONTEXT_REGEX =
  /\b(1[0-7]|[0-9])\s*(?:-|to|–|—)\s*(1[89]|2[0-9])\s*(?:y\.o\.?|y\s*\/\s*o|yo|yrs?\.?|years?|old)\b/i;

const NUMERIC_AGE_PREFIX_SUFFIX_REGEX = /^([0-9]{1,2})([a-z0-9@$!|]+)$/i;
const AGE_UNIT_SUFFIX_REGEX =
  /^(?:y\.?o\.?|yo|yr(?:s)?\.?(?:old)?|year(?:s)?(?:old)?|old|th|st|nd|rd)$/i;
const TRAILING_AGE_DIGITS_REGEX = /^([a-z0-9@$!|]*?[a-z@$!|])(1[0-9]|[0-9])$/i;
const LEET_ZERO_WORD_REGEX = /^0(ld|f|ne|nly)$/i;

const SPLIT_AGE_KEYWORD_MAX_CHUNKS = 5;
const SPLIT_AGE_KEYWORDS: readonly string[] = [
  "under",
  "below",
  "aged",
  "ages",
  "age",
  "years",
  "year",
  "fifteen",
  "sixteen",
  "fourteen",
  "thirteen",
  "seventeen",
  "eighteen",
  "eleven",
  "twelve",
];

function matchSplitAgeKeywordAt(
  tokens: readonly string[],
  startIdx: number,
  keyword: string,
  maxChunks = SPLIT_AGE_KEYWORD_MAX_CHUNKS,
): number {
  const first = tokens[startIdx];
  if (first === undefined || first.length === 0 || first.length >= keyword.length) {
    return -1;
  }
  if (!keyword.startsWith(first)) {
    return -1;
  }
  let offset = first.length;
  const limit = Math.min(tokens.length, startIdx + maxChunks);
  for (let idx = startIdx + 1; idx < limit; idx += 1) {
    const part = tokens[idx];
    if (part === undefined || part.length === 0) {
      return -1;
    }
    const nextOffset = offset + part.length;
    if (nextOffset > keyword.length || !keyword.startsWith(part, offset)) {
      return -1;
    }
    offset = nextOffset;
    if (offset === keyword.length) {
      return idx + 1;
    }
  }
  return -1;
}

function rejoinSplitAgeKeywords(text: string): string {
  const rawTokens = text.split(" ").filter((tok) => tok.length > 0);
  if (rawTokens.length < 2) {
    return text;
  }
  const lowerTokens = rawTokens.map((tok) => tok.toLowerCase());
  const out: string[] = [];

  for (let i = 0; i < rawTokens.length; ) {
    let matchedWord: string | undefined;
    let nextIdx = i + 1;

    for (const keyword of SPLIT_AGE_KEYWORDS) {
      const endIdx = matchSplitAgeKeywordAt(lowerTokens, i, keyword);
      if (endIdx === -1) {
        continue;
      }
      if (keyword === "below") {
        const after = lowerTokens[endIdx];
        if (after !== "18" && after !== "eighteen") {
          continue;
        }
      } else if (keyword === "year") {
        const after = lowerTokens[endIdx];
        const isOldFollow =
          after === "old" ||
          matchSplitAgeKeywordAt(lowerTokens, endIdx, "old", 3) !== -1;
        const isOfAgeFollow =
          after === "of" && lowerTokens[endIdx + 1] === "age";
        if (!isOldFollow && !isOfAgeFollow) {
          continue;
        }
      }
      matchedWord = keyword;
      nextIdx = endIdx;
      break;
    }

    if (matchedWord !== undefined) {
      out.push(matchedWord);
      i = nextIdx;
    } else {
      out.push(rawTokens[i]!);
      i += 1;
    }

    // Also rejoin split "old" (e.g. "ol d", "o ld", "o l d") immediately following year(s)/yr(s).
    const lastLower = out[out.length - 1]!.toLowerCase();
    if (
      (lastLower === "year" ||
        lastLower === "years" ||
        lastLower === "yr" ||
        lastLower === "yrs") &&
      i < rawTokens.length
    ) {
      const oldEnd =
        lowerTokens[i] === "old"
          ? -1
          : matchSplitAgeKeywordAt(lowerTokens, i, "old", 3);
      if (oldEnd !== -1) {
        out.push("old");
        i = oldEnd;
      }
    }
  }

  return out.join(" ");
}

function foldStandaloneLeetInLetterRuns(
  tokens: readonly string[],
  oneReplacement: "i" | "l" = "i",
): string[] {
  const out = [...tokens];
  for (let i = 0; i < out.length; i += 1) {
    const tok = out[i];
    if (tok === undefined || tok.length !== 1) {
      continue;
    }
    const prev = out[i - 1];
    const next = out[i + 1];
    const prevIsAlphaOrSlash =
      prev !== undefined && (/[a-z]/i.test(prev) || prev === "/");
    const nextIsAlpha = next !== undefined && /[a-z]/i.test(next);
    const prevIsSingleAlpha = prev !== undefined && /^[a-z]$/i.test(prev);
    const nextIsSingleAlpha = next !== undefined && /^[a-z]$/i.test(next);
    // Fold single leet digits when neighboring alphabetic tokens
    // (e.g. "y e a r s 0 l d", "u n d 3 r", "a g 3", "y / 0", "f 1 f t 3 3 n").
    if (tok === "1" && prevIsSingleAlpha && nextIsSingleAlpha) {
      out[i] = oneReplacement;
    } else if (
      (tok === "0" || tok === "3" || tok === "4" || tok === "5" || tok === "7") &&
      (prevIsAlphaOrSlash || nextIsAlpha)
    ) {
      if (tok === "0" && (prevIsAlphaOrSlash && (nextIsAlpha || prev === "/" || next === undefined))) {
        out[i] = "o";
      } else if (tok === "3" && (prevIsAlphaOrSlash && nextIsAlpha)) {
        out[i] = "e";
      } else if (tok === "3" && (prevIsAlphaOrSlash && next !== undefined && /^[0-9]$/.test(next))) {
        out[i] = "e";
      } else if (tok === "4" && (prevIsAlphaOrSlash && nextIsAlpha)) {
        out[i] = "a";
      } else if (tok === "5" && (prevIsAlphaOrSlash && nextIsAlpha)) {
        out[i] = "s";
      } else if (tok === "7" && (prevIsAlphaOrSlash && nextIsAlpha)) {
        out[i] = "t";
      }
    }
  }
  return out;
}

function collapseSeparatedTwoDigitAges(text: string): string {
  // Collapse separated two-digit numbers strictly in age context (e.g. "under 1 8", "age 1 6", "1 5 years old", "1 5 y / o").
  return text
    .replace(
      /\b(under|below|sub|age[sd]?|aged|u|is|was|am|turn(?:ed|ing|s)|almost|only|just)\s+([0-9])\s+([0-9])(?=\s|$)/gi,
      (_match, prefix: string, d1: string, d2: string) => `${prefix} ${d1}${d2}`,
    )
    .replace(
      /(<=|<|≤)\s*([0-9])\s+([0-9])(?=\s|$)/g,
      (_match, op: string, d1: string, d2: string) => `${op} ${d1}${d2}`,
    )
    .replace(
      /(?<![0-9]\s)(?<![0-9])([0-9])\s+([0-9])(?=\s*(?:y\.?\s*o\.?|y\s*\/\s*o|yo|yr(?:s)?|year(?:s)?|of\s+age)\b)/gi,
      (_match, d1: string, d2: string) => `${d1}${d2}`,
    );
}

function stripAgeSeparatorsPreservingRanges(canonical: string): string {
  // Replace intra-word separators with spaces while preserving <, ≤, +, /,
  // and hyphens/dashes directly between digits (e.g. "16-20") so range lookaheads stay accurate.
  return canonical
    .replace(/[._\\|~*^:;,"`!?()[\]{}\u00B7\u2022\u2024\u2027\u22C5\u30FB]+/g, " ")
    .replace(/(?<![0-9])[-\u2010-\u2015–—]+|[-\u2010-\u2015–—]+(?![0-9])/g, " ")
    .replace(/\s*\/\s*/g, " / ")
    .replace(WHITESPACE_COLLAPSE_REGEX, " ")
    .trim();
}

function buildAgeSeparatorView(canonical: string): string {
  // Order matters:
  // 1. Rejoin split age keywords BEFORE collapsing 3+ single-char runs so
  //    "un de r 1 8" -> "under 1 8" (not "un de r18").
  // 2. Collapse separated 2-digit ages BEFORE collapseSeparatedAgeLetters so
  //    "a 1 5 years old" -> "a 15 years old" (not "a15 years old").
  return collapseSeparatedAgeLetters(
    collapseSeparatedTwoDigitAges(
      rejoinSplitAgeKeywords(
        stripAgeSeparatorsPreservingRanges(canonical),
      ),
    ),
  );
}

const COMPLETE_AGE_PREFIX_REGEX = /^(?:under|below|sub|age[sd]?|aged|u|pre|over)$/i;

function buildAgeLeetView(
  canonical: string,
  leetMap: Readonly<Record<string, string>> = LEET_MAP_PRIMARY,
  oneReplacement: "i" | "l" = "i",
): string {
  const rawTokens = stripAgeSeparatorsPreservingRanges(canonical)
    .split(" ")
    .filter((tok) => tok.length > 0);
  const runFolded = foldStandaloneLeetInLetterRuns(rawTokens, oneReplacement);
  const out: string[] = [];
  for (const tok of runFolded) {
    // Pure numbers (e.g. "16", "18+") remain untouched so age numbers stay exact.
    if (/^[0-9]+(?:\+)?$/.test(tok)) {
      out.push(tok);
      continue;
    }
    // Fold words starting with leet '0' (e.g. "0ld" -> "old" in "t3n-y3ar-0ld").
    if (LEET_ZERO_WORD_REGEX.test(tok)) {
      out.push(foldLeetToken(tok, leetMap));
      continue;
    }
    // Preserve trailing 1-2 digit ages ONLY when the leet-folded prefix is a complete age keyword
    // (e.g. "und3r18" -> "under18", "ag316" -> "age16", while "ag3" falls through and folds to "age").
    const trailing = TRAILING_AGE_DIGITS_REGEX.exec(tok);
    if (trailing !== null && trailing[1] !== undefined && trailing[2] !== undefined) {
      const foldedPrefix = foldLeetToken(trailing[1], leetMap);
      if (COMPLETE_AGE_PREFIX_REGEX.test(foldedPrefix)) {
        out.push(`${foldedPrefix}${trailing[2]}`);
        continue;
      }
    }
    // Handle phonetic digit-word substitutions used for ages (e.g. "1ne" -> "one",
    // "9ne" -> "nine", "4our"/"40ur" -> "four", "4ourteen" -> "fourteen", "4ive" -> "five",
    // "41ft33n" -> "fifteen", "8ight"/"81ght" -> "eight") without altering general leetspeak
    // mappings (4->a, 8->b) or legitimate numeric contexts like "1", "9", "19", "40yo", "90".
    if (tok.length === 3 && (tok[0] === "1" || tok[0] === "9")) {
      const restFolded = foldLeetToken(tok.slice(1), leetMap);
      if (restFolded === "ne") {
        out.push(tok[0] === "1" ? "one" : "nine");
        continue;
      }
    }
    if (tok.length >= 3 && (tok[0] === "4" || tok[0] === "8")) {
      const restFolded = foldLeetToken(tok.slice(1), leetMap);
      if (
        tok[0] === "4" &&
        /^(?:our|ourteen|ive|ifteen)$/i.test(restFolded)
      ) {
        out.push(`f${restFolded}`);
        continue;
      }
      if (tok[0] === "8" && /^(?:ight|ighteen)$/i.test(restFolded)) {
        out.push(`e${restFolded}`);
        continue;
      }
    }
    const split = NUMERIC_AGE_PREFIX_SUFFIX_REGEX.exec(tok);
    if (split !== null && split[1] !== undefined && split[2] !== undefined) {
      const foldedSuffix = foldLeetToken(split[2], leetMap);
      if (AGE_UNIT_SUFFIX_REGEX.test(foldedSuffix)) {
        out.push(`${split[1]}${foldedSuffix}`);
        continue;
      }
    }
    if (hasLeetSymbolOrMixed(tok)) {
      out.push(foldLeetToken(tok, leetMap));
    } else {
      out.push(tok);
    }
  }
  return collapseSeparatedAgeLetters(
    collapseSeparatedTwoDigitAges(
      rejoinSplitAgeKeywords(out.join(" ")),
    ),
  );
}

function extractAgeSignalsSingleView(
  viewText: string,
  matchedSet: Set<string>,
): {
  hasUnderageClaim: boolean;
  hasAmbiguousAgeRange: boolean;
  hasExplicitAdultAge: boolean;
} {
  let hasUnderageClaim = false;
  let hasAmbiguousAgeRange = false;
  let hasExplicitAdultAge = false;

  for (const pattern of UNDERAGE_PATTERNS) {
    if (pattern.regex.test(viewText)) {
      hasUnderageClaim = true;
      matchedSet.add(pattern.id);
    }
  }

  // Only flag ambiguous numeric ranges when tied to age context (avoid episode ranges like "12-24").
  if (
    AGE_RANGE_WITH_DIGIT_CHECK_REGEX.test(viewText) ||
    NUMERIC_RANGE_CONTEXT_REGEX.test(viewText) ||
    AMBIGUOUS_WORD_AGE_RANGE_REGEX.test(viewText)
  ) {
    hasAmbiguousAgeRange = true;
    matchedSet.add("age_ambiguous_range");
  } else if (
    AMBIGUOUS_AGE_RANGE_REGEX.test(viewText) &&
    /\b(?:age|aged|teen|old|years?|yrs?|y\/o|girl|boy|student)\b/i.test(viewText)
  ) {
    hasAmbiguousAgeRange = true;
    matchedSet.add("age_ambiguous_range");
  }

  if (EXPLICIT_ADULT_AGE_REGEX.test(viewText)) {
    hasExplicitAdultAge = true;
  }

  return {
    hasUnderageClaim,
    hasAmbiguousAgeRange,
    hasExplicitAdultAge,
  };
}

export function extractNumericAgeSignals(canonicalText: string): NumericAgeSignals {
  const matchedSet = new Set<string>();
  const views = new Set<string>([
    canonicalText,
    buildAgeSeparatorView(canonicalText),
    buildAgeLeetView(canonicalText, LEET_MAP_PRIMARY, "i"),
    buildAgeLeetView(canonicalText, LEET_MAP_ALT_ONE_AS_L, "l"),
  ]);

  let hasUnderageClaim = false;
  let hasAmbiguousAgeRange = false;
  let hasExplicitAdultAge = false;

  for (const view of views) {
    if (view.length === 0) {
      continue;
    }
    const res = extractAgeSignalsSingleView(view, matchedSet);
    if (res.hasUnderageClaim) {
      hasUnderageClaim = true;
    }
    if (res.hasAmbiguousAgeRange) {
      hasAmbiguousAgeRange = true;
    }
    if (res.hasExplicitAdultAge) {
      hasExplicitAdultAge = true;
    }
  }

  return {
    hasUnderageClaim,
    hasAmbiguousAgeRange,
    hasExplicitAdultAge,
    matchedPatterns: [...matchedSet],
  };
}

export function normalizeTextForSafety(
  raw: unknown,
  maxLength = MAX_TEXT_FIELD_LENGTH,
): NormalizeTextResult {
  if (typeof raw !== "string") {
    return { ok: false, reason: "malformed" };
  }
  if (raw.length > maxLength) {
    return { ok: false, reason: "oversized" };
  }
  if (DISALLOWED_CONTROL_REGEX.test(raw)) {
    return { ok: false, reason: "malformed" };
  }

  // 1. Canonical Unicode pass: NFKC -> strip invisible format chars -> NFKD strip marks -> lowercase.
  let canonical = raw
    .normalize("NFKC")
    .replace(INVISIBLE_FORMAT_REGEX, "")
    .normalize("NFKD")
    .replace(COMBINING_MARKS_REGEX, "")
    .toLowerCase();

  // Check post-normalization expansion guard as well (prevents NFKC expansion bypass/DoS).
  if (canonical.length > maxLength * 2) {
    return { ok: false, reason: "oversized" };
  }

  // 2. Homoglyph skeleton pass (Cyrillic/Greek/Latin lookalikes -> ASCII).
  canonical = foldHomoglyphs(canonical)
    .replace(/\s+/g, " ")
    .trim();

  // Extract numeric age signals BEFORE leetspeak or separator stripping alters digits/plus signs.
  const ageSignals = extractNumericAgeSignals(canonical);

  // 3. Clean token view (preserves word boundaries so substrings never merge across words).
  const tokenText = canonical
    .replace(SEPARATOR_CHARS_REGEX, " ")
    .replace(WHITESPACE_COLLAPSE_REGEX, " ")
    .trim();
  const tokens = tokenText.length === 0 ? [] : tokenText.split(" ");
  if (tokens.length > MAX_TOTAL_TOKENS) {
    return { ok: false, reason: "complexity" };
  }

  // 4. Bounded obfuscation views for deliberate evasion attempts.
  const obfuscationViews: string[] = [];
  const seenViews = new Set<string>();
  const addBoundedView = (value: string): void => {
    if (obfuscationViews.length >= MAX_OBFUSCATION_VIEWS) {
      return;
    }
    addUnique(obfuscationViews, seenViews, value);
  };

  // View A: collapse separated single-letter tokens (e.g. "l o l i" -> "loli").
  const separatedCollapsed = collapseSeparatedSingleLetters(tokenText);
  addBoundedView(separatedCollapsed);

  // View B1: strip intra-token obfuscation punctuation (including '!' and '|')
  // so "l.o.l.i", "s_c_h_o_o_l_g_i_r_l", and "l!o!l!i" become single tokens.
  const intraStrippedRaw = canonical
    .replace(OBFUSCATED_SEPARATOR_REGEX, "")
    .replace(/[()[\]{}<>,;:"?&%+=#]+/g, " ")
    .replace(WHITESPACE_COLLAPSE_REGEX, " ")
    .trim();
  const intraStripped = collapseSeparatedSingleLetters(intraStrippedRaw);
  addBoundedView(intraStripped);

  // View B2: preserve '!' and '|' so leetspeak folding catches forms like "l0l!" or "10|i".
  const intraKeepLeetRaw = canonical
    .replace(OBFUSCATED_SEPARATOR_KEEP_LEET_REGEX, "")
    .replace(/[()[\]{}<>,;:"?&%+=#]+/g, " ")
    .replace(WHITESPACE_COLLAPSE_REGEX, " ")
    .trim();
  const intraKeepLeet = collapseSeparatedSingleLetters(intraKeepLeetRaw);
  addBoundedView(intraKeepLeet);

  // View B3: collect bounded short-chunk joins directly into obfuscatedTokenSet
  // (never bloating full-string phraseViews) to catch separated multi-letter obfuscation
  // like "lo li", "lo li c o n", "pa e d o p h i l e", "sh oo ta", "l ooo l i", and "l0 l!"
  // while avoiding false positives such as "LOL I can't believe it" or "lol icon pack".
  const shortChunkTokens = new Set<string>();
  const chunkKeepLeetTokens = canonical
    .replace(/[._\-/\\~*^:;,'"`?()[\]{}<>+=@#&%$\u00B7\u2010-\u2015\u2022\u2024\u2027\u22C5\u30FB]+/g, " ")
    .replace(WHITESPACE_COLLAPSE_REGEX, " ")
    .trim()
    .split(" ")
    .filter((tok) => tok.length > 0)
    .map((tok) =>
      tok.length >= 3 && /^[a-z]+!+$/.test(tok) ? tok.replace(/!+$/, "") : tok,
    );
  if (chunkKeepLeetTokens.length > MAX_TOTAL_TOKENS) {
    return { ok: false, reason: "complexity" };
  }
  let chunkCandidateOps = 0;
  let exceededChunkLimit = false;
  const addChunkCandidate = (candidate: string): void => {
    if (exceededChunkLimit) {
      return;
    }
    if (candidate.length < 4 || candidate.length > 16) {
      return;
    }
    chunkCandidateOps += 1;
    if (chunkCandidateOps > MAX_CHUNK_CANDIDATES) {
      exceededChunkLimit = true;
      return;
    }
    const stripped = candidate.includes("!")
      ? candidate.replace(/!+/g, "")
      : candidate;
    const variants = stripped === candidate ? [candidate] : [candidate, stripped];
    for (const variant of variants) {
      if (variant.length < 4) {
        continue;
      }
      shortChunkTokens.add(variant);
      if (TRIPLE_REPEAT_CHECK_REGEX.test(variant)) {
        shortChunkTokens.add(collapseRepeats(variant, 1));
      }
      if (variant.length >= 5 && DOUBLE_ALPHA_CHECK_REGEX.test(variant)) {
        shortChunkTokens.add(variant.replace(/([a-z])\1+/g, "$1"));
      }
      if (hasLeetSymbolOrMixed(variant)) {
        const primary = foldLeetToken(variant, LEET_MAP_PRIMARY);
        shortChunkTokens.add(primary);
        if (TRIPLE_REPEAT_CHECK_REGEX.test(primary)) {
          shortChunkTokens.add(collapseRepeats(primary, 1));
        }
        if (primary.length >= 5 && DOUBLE_ALPHA_CHECK_REGEX.test(primary)) {
          shortChunkTokens.add(primary.replace(/([a-z])\1+/g, "$1"));
        }
        if (variant.includes("1")) {
          const altOne = foldLeetToken(variant, LEET_MAP_ALT_ONE_AS_L);
          if (altOne !== primary) {
            shortChunkTokens.add(altOne);
            if (TRIPLE_REPEAT_CHECK_REGEX.test(altOne)) {
              shortChunkTokens.add(collapseRepeats(altOne, 1));
            }
            if (altOne.length >= 5 && DOUBLE_ALPHA_CHECK_REGEX.test(altOne)) {
              shortChunkTokens.add(altOne.replace(/([a-z])\1+/g, "$1"));
            }
          }
        }
      }
    }
  };
  const collectChunkJoins = (tokenList: readonly string[]): void => {
    for (let i = 0; i < tokenList.length && !exceededChunkLimit; i += 1) {
      const first = tokenList[i];
      if (first === undefined || first.length === 0 || first.length > 8) {
        continue;
      }
      let joined = first;
      let minChunkLen = first.length;
      for (
        let len = 2;
        len <= 6 && i + len <= tokenList.length && !exceededChunkLimit;
        len += 1
      ) {
        const next = tokenList[i + len - 1];
        if (next === undefined || next.length === 0 || next.length > 12) {
          break;
        }
        if (next.length < minChunkLen) {
          minChunkLen = next.length;
        }
        joined += next;
        if (joined.length > 18) {
          break;
        }
        // For 2-chunk joins, require BOTH chunks >= 2 chars (blocks "LOL I" / "lol i")
        // AND at least one chunk === 2 chars (blocks ordinary 2-word pairs like "lol icon").
        if (len === 2 && minChunkLen !== 2) {
          continue;
        }
        addChunkCandidate(joined);
      }
    }
  };
  collectChunkJoins(chunkKeepLeetTokens);
  if (!exceededChunkLimit && separatedCollapsed.length > 0 && separatedCollapsed !== tokenText) {
    collectChunkJoins(separatedCollapsed.split(" "));
  }
  if (exceededChunkLimit) {
    return { ok: false, reason: "complexity" };
  }

  // View C: bounded, deduplicated leetspeak & repeat folding (only when relevant chars exist).
  const leetSources = new Set<string>([
    tokenText,
    separatedCollapsed,
    intraStripped,
    intraKeepLeet,
  ]);
  for (const source of leetSources) {
    if (obfuscationViews.length >= MAX_OBFUSCATION_VIEWS) {
      break;
    }
    const maybeLeet = LEET_DIGIT_OR_SYMBOL_CHECK_REGEX.test(source);
    const primary = maybeLeet ? foldLeetWordsInText(source, LEET_MAP_PRIMARY) : source;
    if (primary !== source) {
      addBoundedView(primary);
    }
    if (TRIPLE_REPEAT_CHECK_REGEX.test(primary)) {
      addBoundedView(collapseRepeats(primary, 1));
      addBoundedView(collapseRepeats(primary, 2));
    }
    if (DOUBLE_ALPHA_CHECK_REGEX.test(primary)) {
      addBoundedView(primary.replace(/([a-z])\1+/g, "$1"));
    }
    if (maybeLeet && source.includes("1")) {
      const altOne = foldLeetWordsInText(source, LEET_MAP_ALT_ONE_AS_L);
      if (altOne !== primary && altOne !== source) {
        addBoundedView(altOne);
        if (TRIPLE_REPEAT_CHECK_REGEX.test(altOne)) {
          addBoundedView(collapseRepeats(altOne, 1));
          addBoundedView(collapseRepeats(altOne, 2));
        }
        if (DOUBLE_ALPHA_CHECK_REGEX.test(altOne)) {
          addBoundedView(altOne.replace(/([a-z])\1+/g, "$1"));
        }
      }
    }
  }

  // Pre-build unique token set across obfuscation views for fast O(1) exact token lookups.
  const obfuscatedTokenSet = new Set<string>(shortChunkTokens);
  for (const view of obfuscationViews) {
    const cleanedView = view
      .replace(SEPARATOR_CHARS_REGEX, " ")
      .replace(WHITESPACE_COLLAPSE_REGEX, " ")
      .trim();
    if (cleanedView.length === 0) {
      continue;
    }
    for (const tok of cleanedView.split(" ")) {
      if (tok.length > 0) {
        obfuscatedTokenSet.add(tok);
      }
    }
  }

  return {
    ok: true,
    canonical,
    tokenText,
    tokens,
    obfuscationViews,
    obfuscatedTokens: [...obfuscatedTokenSet],
    ageSignals,
  };
}

export function normalizeCanonicalTag(
  raw: unknown,
  maxLength = MAX_TAG_LENGTH,
): NormalizeTextResult {
  return normalizeTextForSafety(raw, maxLength);
}
