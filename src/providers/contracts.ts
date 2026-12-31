import { ValidationError } from "../utils/errors.js";
import {
  CATALOG_PAGE_SIZE,
  MAX_GENRE_LENGTH,
  MAX_SKIP,
} from "../catalog/index.js";
import { MAX_SEARCH_QUERY_LENGTH } from "../search/index.js";
import {
  MAX_EPISODE_NUMBER,
  MAX_NATIVE_KEY_LENGTH,
  MAX_SEASON_NUMBER,
} from "../utils/id-codec.js";
import {
  MAX_ALT_TITLES,
  MAX_TAG_LENGTH,
  MAX_TAXONOMY_ITEMS_PER_LIST,
  MAX_TEXT_FIELD_LENGTH,
} from "../safety/text-normalizer.js";
import type { LogicalOperation } from "../utils/safety-boundary.js";

export const MAX_RAW_NAME_LENGTH = 512;
export const MAX_RAW_URL_LENGTH = 2_048;
export const MAX_RAW_RELEASE_INFO_LENGTH = 128;
export const MAX_RAW_TYPE_LENGTH = 64;
export const MAX_RAW_AGE_RATING_LENGTH = 64;
export const MAX_RAW_PROVIDER_CODE_LENGTH = 64;
export const MAX_RAW_TEXT_LENGTH = MAX_TEXT_FIELD_LENGTH;
export const MAX_RAW_TAXONOMY_ITEMS = MAX_TAXONOMY_ITEMS_PER_LIST;
export const MAX_RAW_TAXONOMY_ITEM_LENGTH = MAX_TAG_LENGTH;
export const MAX_RAW_ALT_TITLES = MAX_ALT_TITLES;
export const MAX_RAW_EPISODES_COUNT = 2_000;
export const MAX_RAW_STREAMS_COUNT = 256;
export const MAX_RAW_PROXY_HEADERS = 32;
export const MAX_RAW_HEADER_NAME_LENGTH = 128;
export const MAX_RAW_HEADER_VALUE_LENGTH = 1_024;
export const MAX_CATALOG_ID_LENGTH = 128;

export interface CatalogRequest {
  readonly type: string;
  readonly catalogId: string;
  readonly extras?: { readonly search?: string; readonly genre?: string; readonly skip?: number };
}

export interface SearchRequest {
  readonly type: string;
  readonly catalogId: string;
  readonly query: string;
}

export interface SeriesSubjectRequest {
  readonly providerCode: string;
  readonly nativeKey: string;
}

// Distinct adapter-facing internal metadata fetch request (R10-C2).
// Public getMetadata() strictly forbids caller-supplied cacheBypass; ONLY the
// gateway constructs cacheBypass: true on postflight metadata refreshes.
export interface InternalMetadataFetchRequest extends SeriesSubjectRequest {
  readonly cacheBypass?: true;
}

export interface StreamsSubjectRequest extends SeriesSubjectRequest {
  readonly season: number;
  readonly episode: number;
}

export interface RawContentFlags {
  readonly isAdult?: boolean;
  readonly ageRating?: string;
}

export interface RawCatalogItem {
  readonly nativeKey: string;
  readonly name: string;
  readonly type?: string;
  readonly poster?: string;
  readonly description?: string;
  readonly releaseInfo?: string;
  readonly genres?: readonly string[];
  readonly tags?: readonly string[];
  readonly categories?: readonly string[];
  readonly synopsis?: string;
  readonly alternateTitles?: readonly string[];
  readonly contentFlags?: RawContentFlags;
}

export interface RawCatalogResult {
  readonly items: readonly RawCatalogItem[];
  readonly pagination?: { readonly next?: string };
}

export interface RawSearchResult {
  readonly items: readonly RawCatalogItem[];
}

export interface RawMetadataEnvelope {
  readonly providerCode: string;
  readonly nativeSeriesKey: string;
}

export interface RawMetadata {
  readonly name: string;
  readonly poster?: string;
  readonly description?: string;
  readonly genres?: readonly string[];
  readonly releaseInfo?: string;
  readonly tags?: readonly string[];
  readonly categories?: readonly string[];
  readonly synopsis?: string;
  readonly alternateTitles?: readonly string[];
  readonly contentFlags?: RawContentFlags;
}

export interface RawMetadataResult {
  readonly envelope: RawMetadataEnvelope;
  readonly media: RawMetadata;
}

export interface RawEpisodeItem {
  readonly title?: string;
  readonly name?: string;
  readonly season: number;
  readonly episode: number;
  readonly overview?: string;
  readonly thumbnail?: string;
}

export interface RawEpisodesEnvelope {
  readonly providerCode: string;
  readonly nativeSeriesKey: string;
}

export interface RawEpisodesResult {
  readonly envelope: RawEpisodesEnvelope;
  readonly items: readonly RawEpisodeItem[];
}

export interface RawProxyHeaders {
  readonly request?: Readonly<Record<string, string>>;
  readonly response?: Readonly<Record<string, string>>;
}

export interface RawStreamBehaviorHints {
  readonly notWebReady?: boolean;
  readonly proxyHeaders?: RawProxyHeaders;
}

export interface RawStreamItem {
  readonly name?: string;
  readonly url: string;
  readonly behaviorHints?: RawStreamBehaviorHints;
}

export interface RawStreamsEnvelope {
  readonly providerCode: string;
  readonly nativeSeriesKey: string;
  readonly season: number;
  readonly episode: number;
}

export interface RawStreamsResult {
  readonly envelope: RawStreamsEnvelope;
  readonly items: readonly RawStreamItem[];
}

export type GatewayOperation = LogicalOperation;

export const FORBIDDEN_ITEM_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "canonicalId",
  "trustLevel",
  "verifiedAdult",
  "isSafe",
  "safetyVerdict",
  "policyState",
  "safetyStatus",
  "provenance",
  "providerCode",
  "sourceScope",
  "directEvidenceApproval",
  "isAdultCatalog",
  "cacheBypass",
]);

export interface NormalizedCatalogItem {
  readonly canonicalId: string;
  readonly providerCode: string;
  readonly nativeKey: string;
  readonly name: string;
  readonly type?: string;
  readonly poster?: string;
  readonly description?: string;
  readonly releaseInfo?: string;
  readonly genres?: readonly string[];
  readonly tags?: readonly string[];
  readonly categories?: readonly string[];
  readonly synopsis?: string;
  readonly alternateTitles?: readonly string[];
}

export interface NormalizedMetadata {
  readonly canonicalId: string;
  readonly providerCode: string;
  readonly nativeKey: string;
  readonly name: string;
  readonly poster?: string;
  readonly description?: string;
  readonly genres?: readonly string[];
  readonly releaseInfo?: string;
  readonly tags?: readonly string[];
  readonly categories?: readonly string[];
  readonly synopsis?: string;
  readonly alternateTitles?: readonly string[];
}

export interface NormalizedEpisode {
  readonly canonicalId: string;
  readonly providerCode: string;
  readonly nativeKey: string;
  readonly season: number;
  readonly episode: number;
  readonly title?: string;
  readonly name?: string;
  readonly overview?: string;
  readonly thumbnail?: string;
}

export interface NormalizedStream {
  readonly canonicalId: string;
  readonly parentSeriesId: string;
  readonly providerCode: string;
  readonly nativeKey: string;
  readonly season: number;
  readonly episode: number;
  readonly name?: string;
  readonly url: string;
  readonly behaviorHints?: RawStreamBehaviorHints;
}

const ARRAY_INDEX_REGEX = /^(?:0|[1-9][0-9]*)$/;
const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function isPlainClosedObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function extractClosedOwnDataRecord(
  raw: unknown,
  allowed: ReadonlySet<string>,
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
    if (FORBIDDEN_PROTO_KEYS.has(key)) {
      throw new ValidationError(`${label} contains forbidden field "${key}".`);
    }
    if (!allowed.has(key)) {
      if (FORBIDDEN_ITEM_FIELDS.has(key)) {
        throw new ValidationError(`${label} contains forbidden field "${key}".`);
      }
      throw new ValidationError(`${label} contains disallowed field "${key}".`);
    }
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    if (desc === undefined || !Object.hasOwn(desc, "value") || desc.enumerable !== true) {
      throw new ValidationError(`${label} field "${key}" must be an own enumerable data property.`);
    }
    out[key] = desc.value;
  }
  return out;
}

function readOwnArrayElements(raw: unknown, maxLength: number, label: string): unknown[] {
  if (!Array.isArray(raw)) {
    throw new ValidationError(`${label} must be an array.`);
  }
  if (Object.getPrototypeOf(raw) !== Array.prototype) {
    throw new ValidationError(`${label} must be a plain array.`);
  }
  const len = raw.length;
  if (len > maxLength) {
    throw new ValidationError(`${label} exceeds maximum length ${maxLength}.`);
  }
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

function assertString(value: unknown, maxLength: number, label: string): string {
  if (typeof value !== "string") {
    throw new ValidationError(`${label} must be a string.`);
  }
  if (value.length > maxLength) {
    throw new ValidationError(`${label} exceeds maximum length ${maxLength}.`);
  }
  return value;
}

function assertNonEmptyString(value: unknown, maxLength: number, label: string): string {
  const result = assertString(value, maxLength, label);
  if (result.trim().length === 0) {
    throw new ValidationError(`${label} must not be empty.`);
  }
  return result;
}

function assertOptionalString(
  value: unknown,
  maxLength: number,
  label: string,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return assertString(value, maxLength, label);
}

function assertOptionalStringArray(
  value: unknown,
  maxItems: number,
  maxItemLength: number,
  label: string,
): readonly string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  const elements = readOwnArrayElements(value, maxItems, label);
  const copy: string[] = new Array(elements.length);
  for (let i = 0; i < elements.length; i += 1) {
    copy[i] = assertString(elements[i], maxItemLength, `${label}[${i}]`);
  }
  return Object.freeze(copy);
}

function assertRequiredBoundedNumber(
  value: unknown,
  max: number,
  label: string,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > max
  ) {
    throw new ValidationError(`${label} must be an integer between 0 and ${max}.`);
  }
  return value;
}

function assertOptionalBoundedNumber(
  value: unknown,
  max: number,
  label: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  return assertRequiredBoundedNumber(value, max, label);
}

// =============================================================================
// Closed Request DTO Validators (snapshotted to frozen null-prototype objects)
// =============================================================================

function freezeNullProto<T>(props: Record<string, unknown>): T {
  const target: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(props)) {
    Object.defineProperty(target, key, {
      value: props[key],
      enumerable: true,
      writable: false,
      configurable: false,
    });
  }
  return Object.freeze(target) as T;
}

const CATALOG_REQUEST_KEYS: ReadonlySet<string> = new Set(["type", "catalogId", "extras"]);
const CATALOG_EXTRAS_KEYS: ReadonlySet<string> = new Set(["search", "genre", "skip"]);

export function validateCatalogRequest(raw: unknown): CatalogRequest {
  const record = extractClosedOwnDataRecord(raw, CATALOG_REQUEST_KEYS, "catalog request");
  const type = assertNonEmptyString(record.type, MAX_RAW_TYPE_LENGTH, "catalog request type");
  const catalogId = assertNonEmptyString(
    record.catalogId,
    MAX_CATALOG_ID_LENGTH,
    "catalog request catalogId",
  );
  let extras: CatalogRequest["extras"] | undefined;
  if (record.extras !== undefined) {
    const extRecord = extractClosedOwnDataRecord(
      record.extras,
      CATALOG_EXTRAS_KEYS,
      "catalog request extras",
    );
    const search = assertOptionalString(
      extRecord.search,
      MAX_SEARCH_QUERY_LENGTH,
      "catalog request extras search",
    );
    const genre = assertOptionalString(
      extRecord.genre,
      MAX_GENRE_LENGTH,
      "catalog request extras genre",
    );
    const skip = assertOptionalBoundedNumber(
      extRecord.skip,
      MAX_SKIP,
      "catalog request extras skip",
    );
    extras = freezeNullProto<NonNullable<CatalogRequest["extras"]>>({
      ...(search !== undefined ? { search } : {}),
      ...(genre !== undefined ? { genre } : {}),
      ...(skip !== undefined ? { skip } : {}),
    });
  }
  return freezeNullProto<CatalogRequest>({
    type,
    catalogId,
    ...(extras !== undefined ? { extras } : {}),
  });
}

const SEARCH_REQUEST_KEYS: ReadonlySet<string> = new Set(["type", "catalogId", "query"]);

export function validateSearchRequest(raw: unknown): SearchRequest {
  const record = extractClosedOwnDataRecord(raw, SEARCH_REQUEST_KEYS, "search request");
  const type = assertNonEmptyString(record.type, MAX_RAW_TYPE_LENGTH, "search request type");
  const catalogId = assertNonEmptyString(
    record.catalogId,
    MAX_CATALOG_ID_LENGTH,
    "search request catalogId",
  );
  const query = assertString(record.query, MAX_SEARCH_QUERY_LENGTH, "search request query");
  return freezeNullProto<SearchRequest>({
    type,
    catalogId,
    query,
  });
}

const SERIES_SUBJECT_REQUEST_KEYS: ReadonlySet<string> = new Set([
  "providerCode",
  "nativeKey",
]);

export function validateSeriesSubjectRequest(raw: unknown): SeriesSubjectRequest {
  const record = extractClosedOwnDataRecord(
    raw,
    SERIES_SUBJECT_REQUEST_KEYS,
    "series subject request",
  );
  const providerCode = assertNonEmptyString(
    record.providerCode,
    MAX_RAW_PROVIDER_CODE_LENGTH,
    "series subject request providerCode",
  );
  const nativeKey = assertNonEmptyString(
    record.nativeKey,
    MAX_NATIVE_KEY_LENGTH,
    "series subject request nativeKey",
  );
  return freezeNullProto<SeriesSubjectRequest>({
    providerCode,
    nativeKey,
  });
}

const STREAMS_SUBJECT_REQUEST_KEYS: ReadonlySet<string> = new Set([
  "providerCode",
  "nativeKey",
  "season",
  "episode",
]);

export function validateStreamsSubjectRequest(raw: unknown): StreamsSubjectRequest {
  const record = extractClosedOwnDataRecord(
    raw,
    STREAMS_SUBJECT_REQUEST_KEYS,
    "streams subject request",
  );
  const providerCode = assertNonEmptyString(
    record.providerCode,
    MAX_RAW_PROVIDER_CODE_LENGTH,
    "streams subject request providerCode",
  );
  const nativeKey = assertNonEmptyString(
    record.nativeKey,
    MAX_NATIVE_KEY_LENGTH,
    "streams subject request nativeKey",
  );
  const season = assertRequiredBoundedNumber(
    record.season,
    MAX_SEASON_NUMBER,
    "streams subject request season",
  );
  const episode = assertRequiredBoundedNumber(
    record.episode,
    MAX_EPISODE_NUMBER,
    "streams subject request episode",
  );
  return freezeNullProto<StreamsSubjectRequest>({
    providerCode,
    nativeKey,
    season,
    episode,
  });
}

// =============================================================================
// Raw Provider Response DTO Validators
// =============================================================================

const CONTENT_FLAGS_KEYS: ReadonlySet<string> = new Set(["isAdult", "ageRating"]);

function validateOptionalContentFlags(
  raw: unknown,
  label: string,
): RawContentFlags | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const record = extractClosedOwnDataRecord(raw, CONTENT_FLAGS_KEYS, label);
  const isAdult = record.isAdult;
  if (isAdult !== undefined && typeof isAdult !== "boolean") {
    throw new ValidationError(`${label} isAdult must be a boolean.`);
  }
  const ageRating = assertOptionalString(
    record.ageRating,
    MAX_RAW_AGE_RATING_LENGTH,
    `${label} ageRating`,
  );
  return Object.freeze({
    ...(isAdult !== undefined ? { isAdult } : {}),
    ...(ageRating !== undefined ? { ageRating } : {}),
  });
}

// RFC 9110 HTTP token (tchar) syntax for header field names.
const HTTP_HEADER_NAME_REGEX = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
// Reject CR, LF, NUL, DEL, and all ASCII control characters except RFC 9110 HTAB (0x09).
const HEADER_VALUE_CONTROL_CHAR_REGEX = /[\x00-\x08\x0a-\x1f\x7f]/;

function validateHeaderMap(raw: unknown, label: string): Readonly<Record<string, string>> {
  if (!isPlainClosedObject(raw)) {
    throw new ValidationError(`${label} must be a plain object.`);
  }
  const keys = Reflect.ownKeys(raw);
  if (keys.length > MAX_RAW_PROXY_HEADERS) {
    throw new ValidationError(`${label} exceeds maximum header count ${MAX_RAW_PROXY_HEADERS}.`);
  }
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const key of keys) {
    if (typeof key !== "string") {
      throw new ValidationError(`${label} must not contain symbol keys.`);
    }
    if (
      key.length === 0 ||
      key.length > MAX_RAW_HEADER_NAME_LENGTH ||
      !HTTP_HEADER_NAME_REGEX.test(key)
    ) {
      throw new ValidationError(`${label} contains invalid HTTP header name.`);
    }
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    if (desc === undefined || !Object.hasOwn(desc, "value") || desc.enumerable !== true) {
      throw new ValidationError(`${label} header "${key}" must be an own enumerable data property.`);
    }
    const value = assertString(desc.value, MAX_RAW_HEADER_VALUE_LENGTH, `${label}["${key}"]`);
    if (HEADER_VALUE_CONTROL_CHAR_REGEX.test(value)) {
      throw new ValidationError(`${label}["${key}"] contains prohibited control characters.`);
    }
    Object.defineProperty(out, key, {
      value,
      enumerable: true,
      writable: false,
      configurable: false,
    });
  }
  return Object.freeze(out);
}

const PROXY_HEADERS_KEYS: ReadonlySet<string> = new Set(["request", "response"]);

function validateOptionalProxyHeaders(
  raw: unknown,
  label: string,
): RawProxyHeaders | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const record = extractClosedOwnDataRecord(raw, PROXY_HEADERS_KEYS, label);
  const request =
    record.request !== undefined ? validateHeaderMap(record.request, `${label} request`) : undefined;
  const response =
    record.response !== undefined
      ? validateHeaderMap(record.response, `${label} response`)
      : undefined;
  return Object.freeze({
    ...(request !== undefined ? { request } : {}),
    ...(response !== undefined ? { response } : {}),
  });
}

const CATALOG_ITEM_KEYS: ReadonlySet<string> = new Set([
  "nativeKey",
  "name",
  "type",
  "poster",
  "description",
  "releaseInfo",
  "genres",
  "tags",
  "categories",
  "synopsis",
  "alternateTitles",
  "contentFlags",
]);

export function validateRawCatalogItem(raw: unknown): RawCatalogItem {
  const record = extractClosedOwnDataRecord(raw, CATALOG_ITEM_KEYS, "catalog item");
  const nativeKey = assertNonEmptyString(
    record.nativeKey,
    MAX_NATIVE_KEY_LENGTH,
    "catalog item nativeKey",
  );
  const name = assertNonEmptyString(record.name, MAX_RAW_NAME_LENGTH, "catalog item name");
  const type = assertOptionalString(record.type, MAX_RAW_TYPE_LENGTH, "catalog item type");
  const poster = assertOptionalString(record.poster, MAX_RAW_URL_LENGTH, "catalog item poster");
  const description = assertOptionalString(
    record.description,
    MAX_RAW_TEXT_LENGTH,
    "catalog item description",
  );
  const releaseInfo = assertOptionalString(
    record.releaseInfo,
    MAX_RAW_RELEASE_INFO_LENGTH,
    "catalog item releaseInfo",
  );
  const genres = assertOptionalStringArray(
    record.genres,
    MAX_RAW_TAXONOMY_ITEMS,
    MAX_RAW_TAXONOMY_ITEM_LENGTH,
    "catalog item genres",
  );
  const tags = assertOptionalStringArray(
    record.tags,
    MAX_RAW_TAXONOMY_ITEMS,
    MAX_RAW_TAXONOMY_ITEM_LENGTH,
    "catalog item tags",
  );
  const categories = assertOptionalStringArray(
    record.categories,
    MAX_RAW_TAXONOMY_ITEMS,
    MAX_RAW_TAXONOMY_ITEM_LENGTH,
    "catalog item categories",
  );
  const synopsis = assertOptionalString(
    record.synopsis,
    MAX_RAW_TEXT_LENGTH,
    "catalog item synopsis",
  );
  const alternateTitles = assertOptionalStringArray(
    record.alternateTitles,
    MAX_RAW_ALT_TITLES,
    MAX_RAW_NAME_LENGTH,
    "catalog item alternateTitles",
  );
  const contentFlags = validateOptionalContentFlags(
    record.contentFlags,
    "catalog item contentFlags",
  );
  return Object.freeze({
    nativeKey,
    name,
    ...(type !== undefined ? { type } : {}),
    ...(poster !== undefined ? { poster } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(releaseInfo !== undefined ? { releaseInfo } : {}),
    ...(genres !== undefined ? { genres } : {}),
    ...(tags !== undefined ? { tags } : {}),
    ...(categories !== undefined ? { categories } : {}),
    ...(synopsis !== undefined ? { synopsis } : {}),
    ...(alternateTitles !== undefined ? { alternateTitles } : {}),
    ...(contentFlags !== undefined ? { contentFlags } : {}),
  });
}

const CATALOG_RESULT_KEYS: ReadonlySet<string> = new Set(["items", "pagination"]);
const PAGINATION_KEYS: ReadonlySet<string> = new Set(["next"]);

export function validateRawCatalogResult(raw: unknown): RawCatalogResult {
  const record = extractClosedOwnDataRecord(raw, CATALOG_RESULT_KEYS, "catalog result");
  const rawItems = readOwnArrayElements(record.items, CATALOG_PAGE_SIZE, "catalog result items");
  const items = Object.freeze(rawItems.map((item) => validateRawCatalogItem(item)));

  if (record.pagination === undefined) {
    return Object.freeze({ items });
  }
  const paginationRecord = extractClosedOwnDataRecord(
    record.pagination,
    PAGINATION_KEYS,
    "catalog pagination",
  );
  const next = assertOptionalString(
    paginationRecord.next,
    MAX_RAW_NAME_LENGTH,
    "catalog pagination next",
  );
  return Object.freeze({
    items,
    pagination: Object.freeze({ ...(next !== undefined ? { next } : {}) }),
  });
}

const SEARCH_RESULT_KEYS: ReadonlySet<string> = new Set(["items"]);

export function validateRawSearchResult(raw: unknown): RawSearchResult {
  const record = extractClosedOwnDataRecord(raw, SEARCH_RESULT_KEYS, "search result");
  const rawItems = readOwnArrayElements(record.items, CATALOG_PAGE_SIZE, "search result items");
  const items = Object.freeze(rawItems.map((item) => validateRawCatalogItem(item)));
  return Object.freeze({ items });
}

const ENVELOPE_IDENTITY_KEYS: ReadonlySet<string> = new Set(["providerCode", "nativeSeriesKey"]);

function validateEnvelopeIdentity(
  raw: unknown,
  label: string,
): { readonly providerCode: string; readonly nativeSeriesKey: string } {
  const record = extractClosedOwnDataRecord(raw, ENVELOPE_IDENTITY_KEYS, `${label} envelope`);
  const providerCode = assertNonEmptyString(
    record.providerCode,
    MAX_RAW_PROVIDER_CODE_LENGTH,
    `${label} envelope providerCode`,
  );
  const nativeSeriesKey = assertNonEmptyString(
    record.nativeSeriesKey,
    MAX_NATIVE_KEY_LENGTH,
    `${label} envelope nativeSeriesKey`,
  );
  return Object.freeze({
    providerCode,
    nativeSeriesKey,
  });
}

const METADATA_KEYS: ReadonlySet<string> = new Set([
  "name",
  "poster",
  "description",
  "genres",
  "releaseInfo",
  "tags",
  "categories",
  "synopsis",
  "alternateTitles",
  "contentFlags",
]);

export function validateRawMetadata(raw: unknown): RawMetadata {
  const record = extractClosedOwnDataRecord(raw, METADATA_KEYS, "metadata");
  const name = assertNonEmptyString(record.name, MAX_RAW_NAME_LENGTH, "metadata name");
  const poster = assertOptionalString(record.poster, MAX_RAW_URL_LENGTH, "metadata poster");
  const description = assertOptionalString(
    record.description,
    MAX_RAW_TEXT_LENGTH,
    "metadata description",
  );
  const genres = assertOptionalStringArray(
    record.genres,
    MAX_RAW_TAXONOMY_ITEMS,
    MAX_RAW_TAXONOMY_ITEM_LENGTH,
    "metadata genres",
  );
  const releaseInfo = assertOptionalString(
    record.releaseInfo,
    MAX_RAW_RELEASE_INFO_LENGTH,
    "metadata releaseInfo",
  );
  const tags = assertOptionalStringArray(
    record.tags,
    MAX_RAW_TAXONOMY_ITEMS,
    MAX_RAW_TAXONOMY_ITEM_LENGTH,
    "metadata tags",
  );
  const categories = assertOptionalStringArray(
    record.categories,
    MAX_RAW_TAXONOMY_ITEMS,
    MAX_RAW_TAXONOMY_ITEM_LENGTH,
    "metadata categories",
  );
  const synopsis = assertOptionalString(record.synopsis, MAX_RAW_TEXT_LENGTH, "metadata synopsis");
  const alternateTitles = assertOptionalStringArray(
    record.alternateTitles,
    MAX_RAW_ALT_TITLES,
    MAX_RAW_NAME_LENGTH,
    "metadata alternateTitles",
  );
  const contentFlags = validateOptionalContentFlags(record.contentFlags, "metadata contentFlags");
  return Object.freeze({
    name,
    ...(poster !== undefined ? { poster } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(genres !== undefined ? { genres } : {}),
    ...(releaseInfo !== undefined ? { releaseInfo } : {}),
    ...(tags !== undefined ? { tags } : {}),
    ...(categories !== undefined ? { categories } : {}),
    ...(synopsis !== undefined ? { synopsis } : {}),
    ...(alternateTitles !== undefined ? { alternateTitles } : {}),
    ...(contentFlags !== undefined ? { contentFlags } : {}),
  });
}

const METADATA_RESULT_KEYS: ReadonlySet<string> = new Set(["envelope", "media"]);

export function validateRawMetadataResult(raw: unknown): RawMetadataResult {
  const record = extractClosedOwnDataRecord(raw, METADATA_RESULT_KEYS, "metadata result");
  const envelope = validateEnvelopeIdentity(record.envelope, "metadata");
  const media = validateRawMetadata(record.media);
  return Object.freeze({ envelope, media });
}

const EPISODE_ITEM_KEYS: ReadonlySet<string> = new Set([
  "title",
  "name",
  "season",
  "episode",
  "overview",
  "thumbnail",
]);

export function validateRawEpisodeItem(raw: unknown): RawEpisodeItem {
  const record = extractClosedOwnDataRecord(raw, EPISODE_ITEM_KEYS, "episode item");
  const title = assertOptionalString(record.title, MAX_RAW_NAME_LENGTH, "episode item title");
  const name = assertOptionalString(record.name, MAX_RAW_NAME_LENGTH, "episode item name");
  const season = assertRequiredBoundedNumber(record.season, MAX_SEASON_NUMBER, "episode item season");
  const episode = assertRequiredBoundedNumber(
    record.episode,
    MAX_EPISODE_NUMBER,
    "episode item episode",
  );
  const overview = assertOptionalString(
    record.overview,
    MAX_RAW_TEXT_LENGTH,
    "episode item overview",
  );
  const thumbnail = assertOptionalString(
    record.thumbnail,
    MAX_RAW_URL_LENGTH,
    "episode item thumbnail",
  );
  return Object.freeze({
    ...(title !== undefined ? { title } : {}),
    ...(name !== undefined ? { name } : {}),
    season,
    episode,
    ...(overview !== undefined ? { overview } : {}),
    ...(thumbnail !== undefined ? { thumbnail } : {}),
  });
}

const EPISODES_RESULT_KEYS: ReadonlySet<string> = new Set(["envelope", "items"]);

export function validateRawEpisodesResult(raw: unknown): RawEpisodesResult {
  const record = extractClosedOwnDataRecord(raw, EPISODES_RESULT_KEYS, "episodes result");
  const envelope = validateEnvelopeIdentity(record.envelope, "episodes");
  const rawItems = readOwnArrayElements(record.items, MAX_RAW_EPISODES_COUNT, "episodes result items");
  const items = Object.freeze(rawItems.map((item) => validateRawEpisodeItem(item)));
  return Object.freeze({ envelope, items });
}

const STREAM_ITEM_KEYS: ReadonlySet<string> = new Set(["name", "url", "behaviorHints"]);
const STREAM_BEHAVIOR_HINTS_KEYS: ReadonlySet<string> = new Set(["notWebReady", "proxyHeaders"]);

export function validateRawStreamItem(raw: unknown): RawStreamItem {
  const record = extractClosedOwnDataRecord(raw, STREAM_ITEM_KEYS, "stream item");
  const name = assertOptionalString(record.name, MAX_RAW_NAME_LENGTH, "stream item name");
  const url = assertNonEmptyString(record.url, MAX_RAW_URL_LENGTH, "stream item url");
  let behaviorHints: RawStreamBehaviorHints | undefined;
  if (record.behaviorHints !== undefined) {
    const hints = extractClosedOwnDataRecord(
      record.behaviorHints,
      STREAM_BEHAVIOR_HINTS_KEYS,
      "stream item behaviorHints",
    );
    const notWebReady = hints.notWebReady;
    if (notWebReady !== undefined && typeof notWebReady !== "boolean") {
      throw new ValidationError("stream item behaviorHints notWebReady must be a boolean.");
    }
    const proxyHeaders = validateOptionalProxyHeaders(
      hints.proxyHeaders,
      "stream item behaviorHints proxyHeaders",
    );
    behaviorHints = Object.freeze({
      ...(notWebReady !== undefined ? { notWebReady } : {}),
      ...(proxyHeaders !== undefined ? { proxyHeaders } : {}),
    });
  }
  return Object.freeze({
    url,
    ...(name !== undefined ? { name } : {}),
    ...(behaviorHints !== undefined ? { behaviorHints } : {}),
  });
}

const STREAMS_RESULT_KEYS: ReadonlySet<string> = new Set(["envelope", "items"]);
const STREAMS_ENVELOPE_KEYS: ReadonlySet<string> = new Set([
  "providerCode",
  "nativeSeriesKey",
  "season",
  "episode",
]);

export function validateRawStreamsResult(raw: unknown): RawStreamsResult {
  const record = extractClosedOwnDataRecord(raw, STREAMS_RESULT_KEYS, "streams result");
  const envelopeRecord = extractClosedOwnDataRecord(
    record.envelope,
    STREAMS_ENVELOPE_KEYS,
    "streams envelope",
  );
  const providerCode = assertNonEmptyString(
    envelopeRecord.providerCode,
    MAX_RAW_PROVIDER_CODE_LENGTH,
    "streams envelope providerCode",
  );
  const nativeSeriesKey = assertNonEmptyString(
    envelopeRecord.nativeSeriesKey,
    MAX_NATIVE_KEY_LENGTH,
    "streams envelope nativeSeriesKey",
  );
  const season = assertRequiredBoundedNumber(
    envelopeRecord.season,
    MAX_SEASON_NUMBER,
    "streams envelope season",
  );
  const episode = assertRequiredBoundedNumber(
    envelopeRecord.episode,
    MAX_EPISODE_NUMBER,
    "streams envelope episode",
  );
  const envelope: RawStreamsEnvelope = Object.freeze({
    providerCode,
    nativeSeriesKey,
    season,
    episode,
  });
  const rawItems = readOwnArrayElements(record.items, MAX_RAW_STREAMS_COUNT, "streams result items");
  const items = Object.freeze(rawItems.map((item) => validateRawStreamItem(item)));
  return Object.freeze({ envelope, items });
}
