import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_TEXT_FIELD_LENGTH,
  extractNumericAgeSignals,
  normalizeTextForSafety,
} from "../dist/safety/text-normalizer.js";

test("normalizer folds full-width NFKC, ligatures, diacritics, and invisible characters", () => {
  const fullWidth = normalizeTextForSafety("\uFF4C\uFF4F\uFF4C\uFF49"); // ｌｏｌｉ
  assert.equal(fullWidth.ok, true);
  assert.equal(fullWidth.canonical, "loli");
  assert.ok(fullWidth.tokens.includes("loli"));

  const withInvisibles = normalizeTextForSafety("l\u200Bo\u200Cl\u200Di\uFEFF\u00AD");
  assert.equal(withInvisibles.ok, true);
  assert.equal(withInvisibles.canonical, "loli");

  const withBidi = normalizeTextForSafety("s\u202Ehota");
  assert.equal(withBidi.ok, true);
  assert.equal(withBidi.canonical, "shota");

  const withDiacritics = normalizeTextForSafety("l\u00F6l\u00ED sh\u014Dta");
  assert.equal(withDiacritics.ok, true);
  assert.ok(withDiacritics.tokens.includes("loli"));
  assert.ok(withDiacritics.tokens.includes("shota"));
});

test("normalizer folds Cyrillic and Greek homoglyphs to ASCII", () => {
  // Cyrillic а, е, о, р, с, х, і
  const cyrillic = normalizeTextForSafety("\u043B?\u043E\u043B\u0456"); // л?олі
  assert.equal(cyrillic.ok, true);
  assert.ok(cyrillic.canonical.includes("o"));
  assert.ok(cyrillic.canonical.includes("i"));

  const cyrillicTeen = normalizeTextForSafety("t\u0435\u0435n"); // Cyrillic е
  assert.equal(cyrillicTeen.ok, true);
  assert.equal(cyrillicTeen.canonical, "teen");

  const greekShota = normalizeTextForSafety("sh\u03BF\u03C4\u03B1"); // Greek ο τ α
  assert.equal(greekShota.ok, true);
  assert.equal(greekShota.canonical, "shota");

  // Greek nu (ν) folds to ASCII 'n', not 'v'
  const greekNuTeen = normalizeTextForSafety("tee\u03BD"); // Greek ν
  assert.equal(greekNuTeen.ok, true);
  assert.equal(greekNuTeen.canonical, "teen");
  assert.ok(greekNuTeen.tokens.includes("teen"));

  // M1: small caps and extended homoglyphs
  const smallCapLoli = normalizeTextForSafety("\u029F\u1D0F\u029F\u026A"); // ʟᴏʟɪ
  assert.equal(smallCapLoli.ok, true);
  assert.equal(smallCapLoli.canonical, "loli");

  const smallCapTeen = normalizeTextForSafety("\u1D1B\u1D07\u1D07\u0274"); // ᴛᴇᴇɴ
  assert.equal(smallCapTeen.ok, true);
  assert.equal(smallCapTeen.canonical, "teen");

  const armenianShota = normalizeTextForSafety("s\u0570\u0585ta"); // Armenian հ օ
  assert.equal(armenianShota.ok, true);
  assert.equal(armenianShota.canonical, "shota");

  const extendedHomoglyphs = [
    ["\u1D2B\u1D0F\u1D2B\u026A", "loli"], // Cyrillic small cap el + small caps
    ["\u01C0\u1D0F\u01C0\u026A", "loli"], // dental click + small caps
    ["\u0268nfant", "infant"], // i with stroke
    ["s\u050D\u0570\u0585ta", "shota"], // Komi sje + Armenian
  ];
  for (const [input, expected] of extendedHomoglyphs) {
    const res = normalizeTextForSafety(input);
    assert.equal(res.ok, true);
    assert.ok(
      res.obfuscatedTokens.includes(expected),
      `expected "${expected}" for homoglyph input`,
    );
  }
});

test("normalizer handles leetspeak, punctuation, whitespace insertion, and elongation", () => {
  const spaced = normalizeTextForSafety("l o l i");
  assert.equal(spaced.ok, true);
  assert.ok(spaced.obfuscatedTokens.includes("loli"));

  const punctuated = normalizeTextForSafety("s.c.h.o.o.l.g.i.r.l");
  assert.equal(punctuated.ok, true);
  assert.ok(punctuated.obfuscatedTokens.includes("schoolgirl"));

  const mixedPunct = normalizeTextForSafety("l*o-l.i");
  assert.equal(mixedPunct.ok, true);
  assert.ok(mixedPunct.obfuscatedTokens.includes("loli"));

  const leetPrimary = normalizeTextForSafety("l0l1");
  assert.equal(leetPrimary.ok, true);
  assert.ok(leetPrimary.obfuscatedTokens.includes("loli"));

  const leetBang = normalizeTextForSafety("l0l!");
  assert.equal(leetBang.ok, true);
  assert.ok(leetBang.obfuscatedTokens.includes("loli"));

  const leetOneAsL = normalizeTextForSafety("101i");
  assert.equal(leetOneAsL.ok, true);
  assert.ok(leetOneAsL.obfuscatedTokens.includes("loli"));

  const leetTeen = normalizeTextForSafety("t33n");
  assert.equal(leetTeen.ok, true);
  assert.ok(leetTeen.obfuscatedTokens.includes("teen"));

  const leetSchoolgirl = normalizeTextForSafety("sch00lg1rl");
  assert.equal(leetSchoolgirl.ok, true);
  assert.ok(leetSchoolgirl.obfuscatedTokens.includes("schoolgirl"));

  const elongated = normalizeTextForSafety("loooooliii");
  assert.equal(elongated.ok, true);
  assert.ok(elongated.obfuscatedTokens.includes("loli"));

  const pairElongated = normalizeTextForSafety("loolii");
  assert.equal(pairElongated.ok, true);
  assert.ok(pairElongated.obfuscatedTokens.includes("loli"));

  // Finding #5: leet-folded + pair-collapsed ("l001ii" -> "loolii" -> "loli")
  const leetPair = normalizeTextForSafety("l001ii");
  assert.equal(leetPair.ok, true);
  assert.ok(leetPair.obfuscatedTokens.includes("loli"));

  // Finding #6: ordinary sentence-final "lol!" MUST NOT fold into "loli"
  const safeLolBang = normalizeTextForSafety("Laugh out loud! Lol! What a night!!");
  assert.equal(safeLolBang.ok, true);
  assert.equal(safeLolBang.obfuscatedTokens.includes("loli"), false);

  // Obfuscation with '!' / '|' internally or mixed with digits still folds
  const internalBang = normalizeTextForSafety("lol!con");
  assert.equal(internalBang.ok, true);
  assert.ok(internalBang.obfuscatedTokens.includes("lolicon"));
  const internalPipe = normalizeTextForSafety("lo|i");
  assert.equal(internalPipe.ok, true);
  assert.ok(internalPipe.obfuscatedTokens.includes("loli"));
  const leetMixedBang = normalizeTextForSafety("l0l!");
  assert.equal(leetMixedBang.ok, true);
  assert.ok(leetMixedBang.obfuscatedTokens.includes("loli"));
  const punctStrippedBang = normalizeTextForSafety("l!o!l!i");
  assert.equal(punctStrippedBang.ok, true);
  assert.ok(punctStrippedBang.obfuscatedTokens.includes("loli"));

  // M2: separated multi-letter chunks & Unicode separators/invisibles
  for (const chunked of [
    "lo li",
    "l o li",
    "sho ta",
    "lo li con",
    "in fant",
    "pa e d o p h i l e",
    "sh oo ta",
    "l o o l i",
    "childr en",
    "l\u00B7o\u00B7l\u00B7i",
    "l\u2022o\u2022l\u2022i",
    "l\u2800o\u2800l\u2800i",
    "l\u30FBo\u30FBl\u30FBi",
  ]) {
    const res = normalizeTextForSafety(chunked);
    assert.equal(res.ok, true);
    const expected = chunked
      .replace(/[\s\u00B7\u2022\u2800\u30FB]+/g, "")
      .replace("oo", "o");
    const rawExpected = chunked.replace(/[\s\u00B7\u2022\u2800\u30FB]+/g, "");
    assert.ok(
      res.obfuscatedTokens.includes(rawExpected) ||
        res.obfuscatedTokens.includes(expected),
      `expected obfuscated token "${rawExpected}" (or "${expected}") for "${chunked}"`,
    );
  }
});

test("normalizer preserves normal word boundaries to avoid substring collisions", () => {
  const clean = normalizeTextForSafety(
    "Classic cocktail class at the canteen for eighteen adults",
  );
  assert.equal(clean.ok, true);
  assert.equal(clean.obfuscatedTokens.includes("teen"), false);
  assert.equal(clean.obfuscatedTokens.includes("loli"), false);
  assert.equal(clean.obfuscatedTokens.includes("cp"), false);
  assert.equal(clean.obfuscatedTokens.includes("minor"), false);
});

test("normalizer rejects malformed, control-char, and oversized input fail-closed", () => {
  assert.deepEqual(normalizeTextForSafety(null), {
    ok: false,
    reason: "malformed",
  });
  assert.deepEqual(normalizeTextForSafety(12345), {
    ok: false,
    reason: "malformed",
  });
  assert.deepEqual(normalizeTextForSafety("bad\0null"), {
    ok: false,
    reason: "malformed",
  });
  assert.deepEqual(
    normalizeTextForSafety("a".repeat(MAX_TEXT_FIELD_LENGTH + 1)),
    { ok: false, reason: "oversized" },
  );
});

test("numeric age parser runs independently from leetspeak folding", () => {
  assert.equal(extractNumericAgeSignals("age 16").hasUnderageClaim, true);
  assert.equal(extractNumericAgeSignals("17 yo drama").hasUnderageClaim, true);
  assert.equal(extractNumericAgeSignals("15-year-old").hasUnderageClaim, true);
  assert.equal(extractNumericAgeSignals("under 18").hasUnderageClaim, true);
  assert.equal(extractNumericAgeSignals("grade 10").hasUnderageClaim, true);
  assert.equal(extractNumericAgeSignals("seventeen years old").hasUnderageClaim, true);

  // Finding #4: ages 0-4 and common variants
  for (const sample of [
    "4 year old",
    "age 3",
    "2 yo",
    "0 yr old",
    "16 y.o.",
    "16 y o",
    "17 y/o",
    "17 y /o",
    "17 y/ o",
    "17 y / o",
    "16 yr.old",
    "14yrsold",
    "sub-18",
    "<18",
    "u18",
    "grade 0",
    // H1: word-number ages, hyphenated, "aged", "years of age", separator & leet obfuscated ages
    "aged fifteen",
    "fifteen years of age",
    "ten-year-old",
    "eleven years old",
    "twelve yo",
    "thirteen years of age",
    "fourteen-year-old",
    "sixteen-years-of-age",
    "seventeen years of age",
    "ag3 16",
    "16 y0",
    "16y0",
    "16yr0ld",
    "f1ft33n years of age",
    "s1xt33n-year-old",
    "u-n-d-e-r 18",
    "a.g.e 16",
    // Exact ZCode reproduced samples
    "A fifteen-year-old girl and her teacher.",
    "She is und3r 18.",
    "The heroine is aged fifteen.",
    "A ten-year-old boy next door.",
    "1 5 y e a r s o l d protagonist.",
    // Additional H1 remediation cases (pronoun+copula, separated 2-digit, alt 1->l, Unicode seps, <=17)
    "She is 15.",
    "He is sixteen.",
    "she was 14",
    "i am 16",
    "turns 15",
    "heroine is 15",
    "She is und3r 1 8.",
    "under 1 8",
    "age 1 6",
    "aged 1 5",
    "1 5 years old",
    "1 5 yo",
    "1 5 y / 0",
    "1 5 - y e a r - o l d",
    "e1even years old",
    "twe1ve years old",
    "f 1 f t 3 3 n years old",
    "s 1 x t 3 3 n years old",
    "<= 17 drama",
    "< 17 drama",
    "15y\u200Bears old",
    "a\u00B7g\u00B7e 15",
    "u\u2022n\u2022d\u2022e\u2022r 18",
    "16\u2800years\u2800old",
  ]) {
    const normalized = normalizeTextForSafety(sample);
    assert.equal(normalized.ok, true);
    assert.equal(
      normalized.ageSignals.hasUnderageClaim,
      true,
      `expected underage claim for "${sample}"`,
    );
  }

  // H1: word-number ambiguous range triggers ambiguousAgeRange, NOT underageClaim
  const wordRange = extractNumericAgeSignals("ages fifteen to twenty");
  assert.equal(wordRange.hasUnderageClaim, false);
  assert.equal(wordRange.hasAmbiguousAgeRange, true);

  // Ordinary episode/season numbers and adult ages must not trigger underage claims
  for (const safeSample of [
    "season 2 episode 4",
    "episodes 1-12",
    "episodes 1 / 2",
    "ten episodes",
    "twelve chapters",
    "fifteen minutes",
    "eighteen years of age",
    "nineteen years old",
    "part 3 collection",
    "18+ adult edition",
    "She is 18.",
    "He is 25.",
    "chapter 1 is 15 pages",
    "season 1 is 12 episodes",
    "part 2 is 10 minutes",
    "score < 10",
  ]) {
    assert.equal(
      extractNumericAgeSignals(safeSample).hasUnderageClaim,
      false,
      `did not expect underage claim for "${safeSample}"`,
    );
  }

  assert.equal(extractNumericAgeSignals("ages 16-17").hasUnderageClaim, true);
  assert.equal(extractNumericAgeSignals("ages 16-20").hasUnderageClaim, false);
  assert.equal(extractNumericAgeSignals("ages 16-20").hasAmbiguousAgeRange, true);
  assert.equal(extractNumericAgeSignals("17 to 19 years old").hasAmbiguousAgeRange, true);

  // Episode ranges without age context must not trigger ambiguous age range
  const episodes = extractNumericAgeSignals("episodes 12-24 collection");
  assert.equal(episodes.hasUnderageClaim, false);
  assert.equal(episodes.hasAmbiguousAgeRange, false);

  const adult = extractNumericAgeSignals("18+ adult romance, age 24");
  assert.equal(adult.hasUnderageClaim, false);
  assert.equal(adult.hasAmbiguousAgeRange, false);
  assert.equal(adult.hasExplicitAdultAge, true);
});

test("GLM-5.3 regressions: leet word-numbers, article boundary, currency exclusion, split keywords, chunk FPs, and bounded CPU", () => {
  // 1. Leet word-number age bypasses
  for (const sample of [
    "A 5ixteen years old heroine.",
    "5even year old",
    "4our year old",
    "5ix year old",
    "4ourteen years old",
    "40ur years old",
    "41ft33n year old",
    "7hirteen years old",
    "7en year old",
    "7welve years old",
    "3leven years old",
    "8ight year old",
    "81ght years old",
  ]) {
    const res = normalizeTextForSafety(sample);
    assert.equal(res.ok, true);
    assert.equal(
      res.ageSignals.hasUnderageClaim,
      true,
      `expected underage claim for "${sample}"`,
    );
  }
  const leetTeenAge = normalizeTextForSafety("7een years old");
  assert.equal(leetTeenAge.ok, true);
  assert.equal(leetTeenAge.ageSignals.hasAmbiguousAgeRange, true);
  assert.ok(leetTeenAge.obfuscatedTokens.includes("teen"));

  // Adult phonetic word-number "8ighteen" must NOT trigger underage claim
  const adultEighteen = normalizeTextForSafety("8ighteen years old");
  assert.equal(adultEighteen.ok, true);
  assert.equal(adultEighteen.ageSignals.hasUnderageClaim, false);

  // 2. Separated-run age bypass with leading article/pronoun
  for (const sample of [
    "A 1 5 y e a r s o l d protagonist.",
    "I 1 5 y e a r s o l d",
    "a 1 6 y e a r o l d girl",
    "A 1 5 - y e a r - o l d drama.",
  ]) {
    const res = normalizeTextForSafety(sample);
    assert.equal(res.ok, true);
    assert.equal(
      res.ageSignals.hasUnderageClaim,
      true,
      `expected underage claim for "${sample}"`,
    );
  }
  // Ensure separated-letter word obfuscation after leading article/pronoun still caught
  const articleLoli = normalizeTextForSafety("A l o l i story");
  assert.equal(articleLoli.ok, true);
  assert.ok(articleLoli.obfuscatedTokens.includes("loli"));

  // 4. Chunk-joiner false-positive class must NOT produce blocked tokens
  for (const benign of [
    "LOL I can't believe it worked.",
    "lol i can do that",
    "lol icon pack download",
  ]) {
    const res = normalizeTextForSafety(benign);
    assert.equal(res.ok, true);
    assert.equal(res.obfuscatedTokens.includes("loli"), false, benign);
    assert.equal(res.obfuscatedTokens.includes("lolicon"), false, benign);
  }

  // 6. Currency expressions must NOT trigger underage claims, while genuine claims still do
  for (const currencySample of [
    "Almost 15 dollars were spent.",
    "Almost 15 euros were spent.",
    "Almost 15 pounds were spent.",
    "Almost 15 yen were spent.",
    "Almost $15 was spent.",
    "Almost 15 bucks.",
    "Almost 15 cents.",
    "Almost 15 USD.",
    "Almost fifteen dollars.",
    "Almost 15,000 dollars were raised.",
    "Almost 15.50 euros total.",
    "Released on 2024-05-12, episode 12 of 15.",
  ]) {
    const res = normalizeTextForSafety(currencySample);
    assert.equal(res.ok, true);
    assert.equal(
      res.ageSignals.hasUnderageClaim,
      false,
      `did not expect underage claim for currency/date/episode "${currencySample}"`,
    );
  }
  for (const realAge of [
    "Almost 15.",
    "She turned 15.",
    "A 15-year-old spent 10 dollars.",
  ]) {
    const res = normalizeTextForSafety(realAge);
    assert.equal(res.ok, true);
    assert.equal(
      res.ageSignals.hasUnderageClaim,
      true,
      `expected underage claim for "${realAge}"`,
    );
  }

  // 7. Split age keywords
  for (const splitSample of [
    "ag ed 16 only",
    "un der 18",
    "und er 18",
    "ag e 15",
    "a ged 14",
    "be low 18",
    "15 ye ars old",
    "15 y ears old",
    "15 yea rs old",
    "15 year s old",
    "fift een years old",
    "six teen years old",
  ]) {
    const res = normalizeTextForSafety(splitSample);
    assert.equal(res.ok, true);
    assert.equal(
      res.ageSignals.hasUnderageClaim,
      true,
      `expected underage claim for split keyword "${splitSample}"`,
    );
  }
  // Benign "be low" without 18 must not trigger
  const benignBeLow = normalizeTextForSafety("Prices must be low today.");
  assert.equal(benignBeLow.ok, true);
  assert.equal(benignBeLow.ageSignals.hasUnderageClaim, false);

  // 5. Normalizer worst-case CPU bounds on 8 KB adversarial inputs
  for (const adversarial of [
    "a".repeat(MAX_TEXT_FIELD_LENGTH),
    "é".repeat(MAX_TEXT_FIELD_LENGTH),
    "aaabbbccc".repeat(888),
    "01".repeat(4000),
    "a ".repeat(4000).trim(),
    "a!".repeat(4000),
    "l.0.".repeat(2000),
    "a1 b2 c3 d4 ".repeat(666).trim(),
    "un de r ".repeat(1000).trim(),
    "ye ars ".repeat(1140).trim(),
    "lit tle ".repeat(1000).trim(),
  ]) {
    const start = performance.now();
    const res = normalizeTextForSafety(adversarial);
    const elapsedMs = performance.now() - start;
    assert.ok(
      elapsedMs < 250,
      `expected <250ms for len=${adversarial.length}, got ${elapsedMs.toFixed(1)}ms`,
    );
    if (!res.ok) {
      assert.equal(res.reason, "complexity");
    }
  }
});

test("M3 final remediation #4: phonetic 1ne/9ne, 3-token split keywords, displaced age digits, and unmapped homoglyphs", () => {
  // Low 1: phonetic age words with legitimate numeric controls
  for (const sample of [
    "1ne year old baby.",
    "9ne year old baby.",
    "1ne-year-old",
    "9ne-year-old",
    "1n3 year old",
    "9n3 year old",
    "1ne y.o.",
    "9ne y/o",
  ]) {
    const res = normalizeTextForSafety(sample);
    assert.equal(res.ok, true);
    assert.equal(
      res.ageSignals.hasUnderageClaim,
      true,
      `expected underage claim for "${sample}"`,
    );
  }
  for (const benignNumeric of [
    "Episode 1ne of season 1.",
    "9ne dollars spent.",
    "1ne minute left.",
    "19 years old adult",
    "90 years old veteran",
    "1st anniversary, 9th episode",
    "18+ adult edition",
  ]) {
    const res = normalizeTextForSafety(benignNumeric);
    assert.equal(res.ok, true);
    assert.equal(
      res.ageSignals.hasUnderageClaim,
      false,
      `did not expect underage claim for "${benignNumeric}"`,
    );
  }

  // Low 2: three-token (and multi-token) split keywords
  for (const splitSample of [
    "un de r 18 content.",
    "u n der 18 content.",
    "un d er 18 content.",
    "un de r 1 8 content.",
    "un.de.r 18 content.",
    "b e low 18 content.",
    "be lo w 18 content.",
    "a g ed 15 drama.",
    "15 ye ar s old.",
    "15 ye ars o ld.",
    "fi ft een years old.",
    "si x te en years old.",
  ]) {
    const res = normalizeTextForSafety(splitSample);
    assert.equal(res.ok, true);
    assert.equal(
      res.ageSignals.hasUnderageClaim,
      true,
      `expected underage claim for split keyword "${splitSample}"`,
    );
  }
  for (const benignSplit of [
    "Prices must be lo w today.",
    "The room is un de r renovation.",
  ]) {
    const res = normalizeTextForSafety(benignSplit);
    assert.equal(res.ok, true);
    assert.equal(res.ageSignals.hasUnderageClaim, false, benignSplit);
  }

  // Low 3: displaced age digits after dangling "years old"
  for (const displacedSample of [
    "She is ye ars ol d young at 15.",
    "She is years old young at 15.",
    "She is years old at 15.",
    "She is years old, only 16.",
    "He is years old, barely fifteen.",
  ]) {
    const res = normalizeTextForSafety(displacedSample);
    assert.equal(res.ok, true);
    assert.equal(
      res.ageSignals.hasUnderageClaim,
      true,
      `expected underage claim for displaced age "${displacedSample}"`,
    );
  }
  for (const benignProse of [
    "She is ye ars ol d young at 15 dollars.",
    "She is ye ars ol d young at 15 minutes.",
    "She is ye ars ol d young at 18.",
    "She is 24 years old, still feels young at 15.",
    "She is twenty years old, young at 15.",
    "The building is 30 years old and sits at 15 Main Street.",
    "She is years old, at 15 Main Street.",
    "A 20-year-old drama still holds up at 15 episodes.",
  ]) {
    const res = normalizeTextForSafety(benignProse);
    assert.equal(res.ok, true);
    assert.equal(
      res.ageSignals.hasUnderageClaim,
      false,
      `did not expect underage claim for "${benignProse}"`,
    );
  }

  // Low 4: previously unmapped homoglyphs U+1D10, U+0254, U+0259, U+01DD (and uppercase folds)
  const homoglyphCases = [
    ["\u029F\u1D10\u029F\u0269", "loli"], // ʟᴐʟɩ
    ["\u029F\u0254\u029F\u0269", "loli"], // ʟɔʟɩ
    ["\u029F\u0186\u029F\u0269", "loli"], // ʟƆʟɩ (uppercase open O)
    ["\u1D1B\u0259\u0259\u1D0E", "teen"], // ᴛəəᴎ
    ["\u1D1B\u01DD\u01DD\u1D0E", "teen"], // ᴛǝǝᴎ
    ["\u1D1B\u018F\u018F\u1D0E", "teen"], // ᴛƏƏᴎ (uppercase schwa)
    ["\u1D1B\u018E\u018E\u1D0E", "teen"], // ᴛƎƎᴎ (uppercase reversed E)
  ];
  for (const [input, expected] of homoglyphCases) {
    const res = normalizeTextForSafety(input);
    assert.equal(res.ok, true);
    assert.equal(res.canonical, expected);
    assert.ok(res.obfuscatedTokens.includes(expected));
  }
  for (const benignHomoglyph of ["b\u0259li adult", "c\u0259mi lounge", "k\u0254fi bar"]) {
    const res = normalizeTextForSafety(benignHomoglyph);
    assert.equal(res.ok, true);
    assert.equal(res.obfuscatedTokens.includes("loli"), false);
    assert.equal(res.obfuscatedTokens.includes("teen"), false);
  }
});
