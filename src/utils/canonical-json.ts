import { createHash } from "node:crypto";

export const MAX_CANON_DEPTH = 16;
export const MAX_CANON_ITEMS = 1_024;
export const MAX_CANON_STRING_CHARS = 8_000;
export const MAX_CANON_TOTAL_BYTES = 1_572_864;

const nativeGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const nativeGetPrototypeOf = Object.getPrototypeOf;
const nativeOwnKeys = Reflect.ownKeys;
const nativeHasOwn = Object.hasOwn;
const nativeIsArray = Array.isArray;
const nativeIsFinite = Number.isFinite;
const nativeIsSafeInteger = Number.isSafeInteger;
const nativeObjectIs = Object.is;
const nativeObjectPrototype = Object.prototype;
const nativeArrayPrototype = Array.prototype;
const utf8Encoder = new TextEncoder();

export class CanonicalizationError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = "CanonicalizationError";
  }
}

interface CanonicalizeContext {
  depth: number;
  totalItems: number;
  totalBytes: number;
}

function addBytes(ctx: CanonicalizeContext, delta: number): void {
  if (!nativeIsSafeInteger(delta) || delta < 0 || delta > MAX_CANON_TOTAL_BYTES - ctx.totalBytes) {
    throw new CanonicalizationError(
      `Maximum canonicalization total bytes ${MAX_CANON_TOTAL_BYTES} exceeded`,
      "bytes_exceeded",
    );
  }
  ctx.totalBytes += delta;
}

function addItems(ctx: CanonicalizeContext, delta: number): void {
  if (!nativeIsSafeInteger(delta) || delta < 0 || delta > MAX_CANON_ITEMS - ctx.totalItems) {
    throw new CanonicalizationError(
      `Maximum canonicalization items ${MAX_CANON_ITEMS} exceeded`,
      "items_exceeded",
    );
  }
  ctx.totalItems += delta;
}

function checkDepth(ctx: CanonicalizeContext, increment: number): void {
  if (!nativeIsSafeInteger(increment) || increment < 0 || increment > MAX_CANON_DEPTH - ctx.depth) {
    throw new CanonicalizationError(
      `Maximum canonicalization depth ${MAX_CANON_DEPTH} exceeded`,
      "depth_exceeded",
    );
  }
}

function escapeAndAccountJsonString(str: string, ctx: CanonicalizeContext): string {
  if (!nativeIsSafeInteger(str.length) || str.length > MAX_CANON_STRING_CHARS) {
    throw new CanonicalizationError(
      `Maximum canonicalization string length ${MAX_CANON_STRING_CHARS} exceeded`,
      "string_length_exceeded",
    );
  }

  // Opening and closing double-quotes
  addBytes(ctx, 2);

  let out = '"';
  let i = 0;
  while (i < str.length) {
    const code = str.charCodeAt(i);

    if (code >= 0xd800 && code <= 0xdbff) {
      // High surrogate: must be followed by a valid low surrogate.
      if (i + 1 >= str.length) {
        throw new CanonicalizationError("Lone high surrogate in string", "invalid_unicode");
      }
      const next = str.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) {
        throw new CanonicalizationError("Lone high surrogate in string", "invalid_unicode");
      }
      addBytes(ctx, 4);
      out += str[i]! + str[i + 1]!;
      i += 2;
      continue;
    }

    if (code >= 0xdc00 && code <= 0xdfff) {
      throw new CanonicalizationError("Lone low surrogate in string", "invalid_unicode");
    }

    if (code === 0x22) {
      addBytes(ctx, 2);
      out += '\\"';
    } else if (code === 0x5c) {
      addBytes(ctx, 2);
      out += "\\\\";
    } else if (code === 0x08) {
      addBytes(ctx, 2);
      out += "\\b";
    } else if (code === 0x09) {
      addBytes(ctx, 2);
      out += "\\t";
    } else if (code === 0x0a) {
      addBytes(ctx, 2);
      out += "\\n";
    } else if (code === 0x0c) {
      addBytes(ctx, 2);
      out += "\\f";
    } else if (code === 0x0d) {
      addBytes(ctx, 2);
      out += "\\r";
    } else if (code <= 0x1f) {
      addBytes(ctx, 6);
      out += `\\u${code.toString(16).padStart(4, "0")}`;
    } else if (code <= 0x7f) {
      addBytes(ctx, 1);
      out += str[i]!;
    } else if (code <= 0x7ff) {
      addBytes(ctx, 2);
      out += str[i]!;
    } else {
      addBytes(ctx, 3);
      out += str[i]!;
    }

    i += 1;
  }

  out += '"';
  return out;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || nativeIsArray(value)) {
    return false;
  }
  const proto: unknown = nativeGetPrototypeOf(value);
  return proto === nativeObjectPrototype || proto === null;
}

function isPlainArray(value: unknown): value is readonly unknown[] {
  if (!nativeIsArray(value)) {
    return false;
  }
  return nativeGetPrototypeOf(value) === nativeArrayPrototype;
}

function serializeNumber(n: number): string {
  if (nativeObjectIs(n, -0)) {
    return "0";
  }
  return String(n);
}

function isCanonicalArrayIndex(key: string, length: number): boolean {
  if (key.length === 0) {
    return false;
  }
  if (key.length > 1 && key.charCodeAt(0) === 0x30) {
    return false;
  }
  const idx = Number(key);
  return nativeIsSafeInteger(idx) && idx >= 0 && idx < length && String(idx) === key;
}

function canonicalizeValue(
  value: unknown,
  ctx: CanonicalizeContext,
): string {
  if (value === null) {
    addBytes(ctx, 4);
    return "null";
  }
  if (typeof value === "boolean") {
    const token = value ? "true" : "false";
    addBytes(ctx, token.length);
    return token;
  }
  if (typeof value === "string") {
    return escapeAndAccountJsonString(value, ctx);
  }
  if (typeof value === "number") {
    if (!nativeIsFinite(value)) {
      throw new CanonicalizationError(
        "Non-finite number not allowed in canonical JSON",
        "invalid_number",
      );
    }
    const token = serializeNumber(value);
    addBytes(ctx, token.length);
    return token;
  }

  if (typeof value !== "object") {
    throw new CanonicalizationError(
      "Unsupported type for canonicalization",
      "unsupported_type",
    );
  }

  checkDepth(ctx, 1);
  ctx.depth += 1;

  try {
    if (isPlainArray(value)) {
      const length = value.length;
      if (!nativeIsSafeInteger(length) || length < 0) {
        throw new CanonicalizationError("Invalid array length", "invalid_array");
      }

      const ownKeys = nativeOwnKeys(value);
      for (const key of ownKeys) {
        if (typeof key !== "string") {
          throw new CanonicalizationError("Symbol key not allowed on array", "symbol_key");
        }
        if (key === "length") {
          continue;
        }
        if (!isCanonicalArrayIndex(key, length)) {
          throw new CanonicalizationError(
            `Extra property on array not allowed: ${key}`,
            "extra_array_property",
          );
        }
      }

      addItems(ctx, length);
      // Opening and closing brackets
      addBytes(ctx, 2);

      const parts: string[] = new Array<string>(length);
      for (let i = 0; i < length; i += 1) {
        const desc = nativeGetOwnPropertyDescriptor(value, String(i));
        if (desc === undefined || !nativeHasOwn(desc, "value") || desc.enumerable !== true) {
          throw new CanonicalizationError(
            `Sparse array or non-data/non-enumerable property at index ${i}`,
            "sparse_array",
          );
        }
        if (i > 0) {
          addBytes(ctx, 1); // comma
        }
        parts[i] = canonicalizeValue(desc.value, ctx);
      }
      return `[${parts.join(",")}]`;
    }

    if (isPlainObject(value)) {
      const rawKeys = nativeOwnKeys(value);
      const entries: Array<{ key: string; value: unknown }> = [];
      for (const key of rawKeys) {
        if (typeof key === "symbol") {
          throw new CanonicalizationError("Symbol keys not allowed", "symbol_key");
        }
        const desc = nativeGetOwnPropertyDescriptor(value, key);
        if (desc === undefined || !nativeHasOwn(desc, "value") || desc.enumerable !== true) {
          throw new CanonicalizationError(
            `Non-enumerable or accessor property: ${key}`,
            "non_enumerable",
          );
        }
        entries.push({ key, value: desc.value });
      }

      addItems(ctx, entries.length);
      // Opening and closing braces
      addBytes(ctx, 2);

      // RFC 8785 §3.2.3: UTF-16 code-unit lexicographic order
      entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

      const parts: string[] = new Array<string>(entries.length);
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]!;
        if (i > 0) {
          addBytes(ctx, 1); // comma
        }
        const keyEscaped = escapeAndAccountJsonString(entry.key, ctx);
        addBytes(ctx, 1); // colon
        const val = canonicalizeValue(entry.value, ctx);
        parts[i] = `${keyEscaped}:${val}`;
      }
      return `{${parts.join(",")}}`;
    }

    throw new CanonicalizationError(
      "Unsupported object type for canonicalization",
      "unsupported_type",
    );
  } finally {
    ctx.depth -= 1;
  }
}

export function canonicalize(value: unknown): string {
  const ctx: CanonicalizeContext = {
    depth: 0,
    totalItems: 0,
    totalBytes: 0,
  };
  return canonicalizeValue(value, ctx);
}

export function canonicalizeUtf8(value: unknown): Uint8Array {
  return utf8Encoder.encode(canonicalize(value));
}

export function sha256DomainTag(domainTag: string, value: unknown): Uint8Array {
  if (typeof domainTag !== "string" || domainTag.length === 0) {
    throw new CanonicalizationError("Domain tag must be a non-empty string", "invalid_domain_tag");
  }
  const data = canonicalizeUtf8(value);
  const tagBytes = utf8Encoder.encode(`${domainTag}\0`);
  const hash = createHash("sha256");
  hash.update(tagBytes);
  hash.update(data);
  return new Uint8Array(hash.digest());
}

export function sha256DomainTagHex(domainTag: string, value: unknown): string {
  if (typeof domainTag !== "string" || domainTag.length === 0) {
    throw new CanonicalizationError("Domain tag must be a non-empty string", "invalid_domain_tag");
  }
  const data = canonicalizeUtf8(value);
  const tagBytes = utf8Encoder.encode(`${domainTag}\0`);
  const hash = createHash("sha256");
  hash.update(tagBytes);
  hash.update(data);
  return hash.digest("hex");
}

export const CANONICAL_DOMAIN_TAGS = Object.freeze({
  catalogItem: "lw:canon:v1:catalog_item" as const,
  searchItem: "lw:canon:v1:search_item" as const,
  metadata: "lw:canon:v1:metadata" as const,
  episodeItem: "lw:canon:v1:episode_item" as const,
  streamRawEnvelope: "lw:canon:v1:stream_raw_env" as const,
  streamRawItem: "lw:canon:v1:stream_raw_item" as const,
  streamRawBatch: "lw:canon:v1:stream_raw_batch" as const,
  streamFinalItem: "lw:canon:v1:stream_final_item" as const,
});
