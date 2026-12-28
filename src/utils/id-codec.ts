import { createHash } from "node:crypto";
import { NotFoundError, ValidationError } from "./errors.js";
import { ADDON_ID_PREFIX, MAX_ID_LENGTH } from "./id-boundary.js";

export const ID_SCHEMA_VERSION = "v1" as const;
export const DEFAULT_CONTENT_KEY_HEX_LENGTH = 24;
export const MAX_NATIVE_KEY_LENGTH = 512;
export const MAX_SEASON_NUMBER = 9_999;
export const MAX_EPISODE_NUMBER = 99_999;

const PROVIDER_CODE_REGEX = /^[a-z0-9]{1,32}$/;
const VERSION_TOKEN_REGEX = /^v[0-9]+$/;
const CONTENT_KEY_REGEX = /^[a-zA-Z0-9._~-]{1,96}$/;
const SEASON_PART_REGEX = /^s(0|[1-9][0-9]*)$/;
const EPISODE_PART_REGEX = /^e(0|[1-9][0-9]*)$/;
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const FORBIDDEN_NATIVE_KEY_REGEX = /(?:^\/\/|:\/\/|\?|#)/;

export type IdSchemaVersion = typeof ID_SCHEMA_VERSION;

export interface ParsedSeriesId {
  readonly kind: "series";
  readonly id: string;
  readonly version: IdSchemaVersion;
  readonly providerCode: string;
  readonly contentKey: string;
}

export interface ParsedEpisodeId {
  readonly kind: "episode";
  readonly id: string;
  readonly version: IdSchemaVersion;
  readonly providerCode: string;
  readonly contentKey: string;
  readonly seriesId: string;
  readonly season: number;
  readonly episode: number;
}

export type ParsedAddonId = ParsedSeriesId | ParsedEpisodeId;

export function normalizeProviderCode(rawProviderCode: string): string {
  if (CONTROL_CHAR_REGEX.test(rawProviderCode)) {
    throw new ValidationError("Provider code contains invalid control characters.");
  }
  const normalized = rawProviderCode.trim().toLowerCase();
  if (!PROVIDER_CODE_REGEX.test(normalized)) {
    throw new ValidationError(
      "Provider code must be 1 to 32 lowercase ASCII alphanumeric characters.",
    );
  }
  return normalized;
}

export function normalizeNativeKey(rawNativeKey: string): string {
  if (CONTROL_CHAR_REGEX.test(rawNativeKey)) {
    throw new ValidationError("Native content key contains invalid control characters.");
  }
  const trimmed = rawNativeKey.trim();
  if (trimmed.length === 0) {
    throw new ValidationError("Native content key must not be empty.");
  }
  if (trimmed.length > MAX_NATIVE_KEY_LENGTH) {
    throw new ValidationError("Native content key exceeds maximum length.");
  }
  if (FORBIDDEN_NATIVE_KEY_REGEX.test(trimmed)) {
    throw new ValidationError(
      "Native content key must not contain URLs, query strings, or fragments.",
    );
  }
  // Canonicalize trailing slashes while leaving opaque identifier casing intact.
  const canonical = trimmed.length > 1 ? trimmed.replace(/\/+$/, "") : trimmed;
  if (canonical.length === 0) {
    throw new ValidationError("Native content key must not be empty.");
  }
  return canonical;
}

function assertContentKey(contentKey: string): string {
  if (
    !CONTENT_KEY_REGEX.test(contentKey) ||
    contentKey.includes("..")
  ) {
    throw new ValidationError("Content key contains disallowed characters.");
  }
  return contentKey;
}

function assertEpisodeNumber(
  value: number,
  max: number,
  label: string,
): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new ValidationError(
      `${label} must be an integer between 0 and ${max}.`,
    );
  }
  return value;
}

export function deriveContentKey(
  rawProviderCode: string,
  rawNativeKey: string,
): string {
  const providerCode = normalizeProviderCode(rawProviderCode);
  const nativeKey = normalizeNativeKey(rawNativeKey);
  const digest = createHash("sha256")
    .update(`${providerCode}\0${nativeKey}`, "utf8")
    .digest("hex");
  return `s_${digest.slice(0, DEFAULT_CONTENT_KEY_HEX_LENGTH)}`;
}

export function formatSeriesId(
  rawProviderCode: string,
  rawContentKey: string,
): string {
  const providerCode = normalizeProviderCode(rawProviderCode);
  const contentKey = assertContentKey(rawContentKey);
  const id = `${ADDON_ID_PREFIX}${ID_SCHEMA_VERSION}:${providerCode}:${contentKey}`;
  if (id.length > MAX_ID_LENGTH) {
    throw new ValidationError("Content identifier exceeds maximum length.");
  }
  return id;
}

export function formatEpisodeId(
  rawSeriesId: string,
  season: number,
  episode: number,
): string {
  const parsed = parseAddonId(rawSeriesId);
  if (parsed.kind !== "series") {
    throw new ValidationError("Episode ID must be derived from a series ID.");
  }
  const validSeason = assertEpisodeNumber(season, MAX_SEASON_NUMBER, "Season");
  const validEpisode = assertEpisodeNumber(episode, MAX_EPISODE_NUMBER, "Episode");
  const id = `${parsed.id}:s${validSeason}:e${validEpisode}`;
  if (id.length > MAX_ID_LENGTH) {
    throw new ValidationError("Content identifier exceeds maximum length.");
  }
  return id;
}

export function buildSeriesId(
  rawProviderCode: string,
  rawNativeKey: string,
): string {
  const providerCode = normalizeProviderCode(rawProviderCode);
  const contentKey = deriveContentKey(providerCode, rawNativeKey);
  return formatSeriesId(providerCode, contentKey);
}

export function buildEpisodeId(
  rawProviderCode: string,
  rawNativeKey: string,
  season: number,
  episode: number,
): string {
  const seriesId = buildSeriesId(rawProviderCode, rawNativeKey);
  return formatEpisodeId(seriesId, season, episode);
}

export function parseAddonId(rawId: string): ParsedAddonId {
  if (rawId.length === 0) {
    throw new ValidationError("Content identifier must not be empty.");
  }
  if (rawId.length > MAX_ID_LENGTH) {
    throw new ValidationError("Content identifier exceeds maximum length.");
  }
  if (CONTROL_CHAR_REGEX.test(rawId)) {
    throw new ValidationError("Content identifier contains invalid control characters.");
  }
  if (!rawId.startsWith(ADDON_ID_PREFIX)) {
    throw new ValidationError("Content identifier must use the lw: prefix.");
  }
  if (rawId.includes("..")) {
    throw new ValidationError("Content identifier contains invalid path traversal sequence.");
  }
  if (rawId.includes("/") || rawId.includes("\\") || rawId.includes("%")) {
    throw new ValidationError("Content identifier contains invalid path characters.");
  }

  const parts = rawId.split(":");
  if (parts.length !== 4 && parts.length !== 6) {
    throw new ValidationError("Content identifier has an invalid segment structure.");
  }

  const namespace = parts[0];
  const version = parts[1];
  const providerCode = parts[2];
  const contentKey = parts[3];

  if (
    namespace !== "lw" ||
    version === undefined ||
    providerCode === undefined ||
    contentKey === undefined
  ) {
    throw new ValidationError("Content identifier has an invalid format.");
  }

  if (!VERSION_TOKEN_REGEX.test(version)) {
    throw new ValidationError("Content identifier has an invalid version segment.");
  }
  if (version !== ID_SCHEMA_VERSION) {
    throw new NotFoundError(
      "Unsupported identifier version.",
      "UNSUPPORTED_ID_VERSION",
    );
  }
  if (!PROVIDER_CODE_REGEX.test(providerCode)) {
    throw new ValidationError("Content identifier has an invalid provider code.");
  }
  assertContentKey(contentKey);

  const seriesId = `${namespace}:${version}:${providerCode}:${contentKey}`;
  if (parts.length === 4) {
    return {
      kind: "series",
      id: seriesId,
      version: ID_SCHEMA_VERSION,
      providerCode,
      contentKey,
    };
  }

  const seasonPart = parts[4];
  const episodePart = parts[5];
  if (seasonPart === undefined || episodePart === undefined) {
    throw new ValidationError("Content identifier has invalid episode segments.");
  }

  const seasonMatch = SEASON_PART_REGEX.exec(seasonPart);
  const episodeMatch = EPISODE_PART_REGEX.exec(episodePart);
  if (seasonMatch === null || episodeMatch === null) {
    throw new ValidationError("Content identifier has invalid episode segments.");
  }

  const seasonRaw = seasonMatch[1];
  const episodeRaw = episodeMatch[1];
  if (seasonRaw === undefined || episodeRaw === undefined) {
    throw new ValidationError("Content identifier has invalid episode segments.");
  }

  const season = assertEpisodeNumber(
    Number.parseInt(seasonRaw, 10),
    MAX_SEASON_NUMBER,
    "Season",
  );
  const episode = assertEpisodeNumber(
    Number.parseInt(episodeRaw, 10),
    MAX_EPISODE_NUMBER,
    "Episode",
  );

  return {
    kind: "episode",
    id: `${seriesId}:s${season}:e${episode}`,
    version: ID_SCHEMA_VERSION,
    providerCode,
    contentKey,
    seriesId,
    season,
    episode,
  };
}

export function assertValidV1AddonId(rawId: string): ParsedAddonId {
  return parseAddonId(rawId);
}
