import assert from "node:assert/strict";
import test from "node:test";
import {
  CANONICAL_DOMAIN_TAGS,
  CanonicalizationError,
  MAX_CANON_DEPTH,
  MAX_CANON_ITEMS,
  MAX_CANON_STRING_CHARS,
  MAX_CANON_TOTAL_BYTES,
  canonicalize,
  sha256DomainTagHex,
} from "../dist/utils/canonical-json.js";

function assertThrowsCanon(fn, expectedCode, label) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof CanonicalizationError, `${label}: expected CanonicalizationError`);
    if (expectedCode !== undefined) {
      assert.equal(err.code, expectedCode, `${label}: unexpected error code`);
    }
    return;
  }
  assert.fail(`${label}: expected CanonicalizationError`);
}

test("AT-34: RFC 8785 subset rules and overflow-safe DTO bounds", () => {
  // UTF-16 code-unit lexicographic key ordering
  assert.equal(canonicalize({ b: 1, a: 2, Z: 3, "\u00e9": 4, "\u0065\u0301": 5 }), '{"Z":3,"a":2,"b":1,"e\u0301":5,"\u00e9":4}');

  // -0 == +0
  assert.equal(canonicalize(-0), "0");
  assert.equal(canonicalize(0), "0");
  assert.equal(canonicalize({ x: -0 }), '{"x":0}');

  // missing != null; explicit undefined rejected
  assert.notEqual(canonicalize({}), canonicalize({ a: null }));
  assert.equal(canonicalize({ a: null }), '{"a":null}');
  assertThrowsCanon(() => canonicalize({ k: undefined }), "unsupported_type", "explicit undefined");

  // NFC != NFD (no implicit Unicode normalization)
  const nfc = "\u00e9";
  const nfd = "e\u0301";
  assert.notEqual(canonicalize(nfc), canonicalize(nfd));
  assert.notEqual(
    sha256DomainTagHex(CANONICAL_DOMAIN_TAGS.metadata, { t: nfc }),
    sha256DomainTagHex(CANONICAL_DOMAIN_TAGS.metadata, { t: nfd }),
  );

  // Domain separation produces distinct digests for identical payloads
  assert.notEqual(
    sha256DomainTagHex(CANONICAL_DOMAIN_TAGS.catalogItem, { a: 1 }),
    sha256DomainTagHex(CANONICAL_DOMAIN_TAGS.searchItem, { a: 1 }),
  );

  // Control char escaping per RFC 8785 (short escapes + lowercase \u00xx)
  assert.equal(
    canonicalize("\u0000\b\t\n\f\r\u001f\"\\"),
    '"\\u0000\\b\\t\\n\\f\\r\\u001f\\"\\\\"',
  );

  // Valid surrogate pair accepted; lone surrogates rejected
  assert.equal(canonicalize("ok\uD83D\uDE00"), '"ok\uD83D\uDE00"');
  assertThrowsCanon(() => canonicalize("bad\uD800"), "invalid_unicode", "lone high surrogate at end");
  assertThrowsCanon(() => canonicalize("bad\uD800a"), "invalid_unicode", "lone high surrogate before ASCII");
  assertThrowsCanon(() => canonicalize("bad\uDC00"), "invalid_unicode", "lone low surrogate");

  // Non-finite numbers rejected
  for (const badNum of [NaN, Infinity, -Infinity]) {
    assertThrowsCanon(() => canonicalize(badNum), "invalid_number", `non-finite ${String(badNum)}`);
  }

  // Sparse arrays, extra array props, symbols, accessors, non-plain prototypes rejected
  // eslint-disable-next-line no-sparse-arrays
  const sparse = [1, , 3];
  assertThrowsCanon(() => canonicalize(sparse), "sparse_array", "sparse array");

  const extraArr = [1];
  extraArr.extra = true;
  assertThrowsCanon(() => canonicalize(extraArr), "extra_array_property", "extra array prop");

  const symObj = { [Symbol("x")]: 1 };
  assertThrowsCanon(() => canonicalize(symObj), "symbol_key", "symbol key on object");

  const symArr = [1];
  symArr[Symbol("x")] = 1;
  assertThrowsCanon(() => canonicalize(symArr), "symbol_key", "symbol key on array");

  let getterCalls = 0;
  const getterObj = {};
  Object.defineProperty(getterObj, "a", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return 1;
    },
  });
  assertThrowsCanon(() => canonicalize(getterObj), "non_enumerable", "getter property");
  assert.equal(getterCalls, 0);

  const nonEnumObj = {};
  Object.defineProperty(nonEnumObj, "hidden", { enumerable: false, value: 1 });
  assertThrowsCanon(() => canonicalize(nonEnumObj), "non_enumerable", "non-enumerable property");

  for (const badObj of [new Date(), new Map(), new Set(), /abc/, () => 1, 123n]) {
    assertThrowsCanon(() => canonicalize(badObj), "unsupported_type", "unsupported type");
  }

  // Valid MAX_CANON_STRING_CHARS (8,000) PASS; 8,001 REJECT
  assert.equal(canonicalize("a".repeat(MAX_CANON_STRING_CHARS)).length, MAX_CANON_STRING_CHARS + 2);
  assertThrowsCanon(
    () => canonicalize("a".repeat(MAX_CANON_STRING_CHARS + 1)),
    "string_length_exceeded",
    "string 8001 chars",
  );

  // Depth 16 PASS; depth 17 REJECT
  let nested16 = 1;
  for (let i = 0; i < MAX_CANON_DEPTH; i += 1) {
    nested16 = { n: nested16 };
  }
  assert.ok(canonicalize(nested16).length > 0);
  const nested17 = { n: nested16 };
  assertThrowsCanon(() => canonicalize(nested17), "depth_exceeded", "depth 17");

  // Items 1,024 PASS; items 1,025 REJECT
  const items1024 = new Array(MAX_CANON_ITEMS).fill(1);
  assert.ok(canonicalize(items1024).length > 0);
  const items1025 = new Array(MAX_CANON_ITEMS + 1).fill(1);
  assertThrowsCanon(() => canonicalize(items1025), "items_exceeded", "items 1025");

  // Bytes: MAX_CANON_TOTAL_BYTES (1,572,864) PASS; 1,572,865 REJECT
  const chunkCount = 200;
  const chunkLen = 7_865;
  const fullChunks = [];
  // Total = 2 (brackets) + (chunkCount - 1) commas + 199 * (chunkLen + 2) + (remainingExact + 2)
  const remainingExact = MAX_CANON_TOTAL_BYTES - (2 + (chunkCount - 1) + 199 * (chunkLen + 2)) - 2;
  assert.ok(remainingExact > 0 && remainingExact <= MAX_CANON_STRING_CHARS);
  for (let i = 0; i < 199; i += 1) {
    fullChunks.push("a".repeat(chunkLen));
  }
  fullChunks.push("a".repeat(remainingExact));
  const exactCanon = canonicalize(fullChunks);
  assert.equal(Buffer.byteLength(exactCanon, "utf8"), MAX_CANON_TOTAL_BYTES);

  const overChunks = [...fullChunks.slice(0, 199), "a".repeat(remainingExact + 1)];
  assertThrowsCanon(() => canonicalize(overChunks), "bytes_exceeded", "bytes MAX+1");
});
