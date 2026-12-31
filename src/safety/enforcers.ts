// Reusable five-boundary fail-closed Content Safety Gate enforcement helpers.
// Zero circular runtime imports with resource handlers (type-only DTO imports).

import type { MetaPreview } from "../catalog/index.js";
import type { VideoEntry } from "../episodes/index.js";
import type { MetaDetail } from "../metadata/index.js";
import type { StreamItem } from "../streams/index.js";
import {
  MAX_EPISODE_NUMBER,
  MAX_SEASON_NUMBER,
  parseAddonId,
} from "../utils/id-codec.js";
import {
  isSafetyAllowed,
  type SafetyDecision,
  type SafetyEpisodeInput,
  type SafetyEvaluationInput,
  type SafetyGate,
  type SafetySeriesSignals,
} from "../utils/safety-boundary.js";

function combineDecisions(a: SafetyDecision, b: SafetyDecision): SafetyDecision {
  if (a === "REJECT" || b === "REJECT") {
    return "REJECT";
  }
  if (a === "UNKNOWN" || b === "UNKNOWN") {
    return "UNKNOWN";
  }
  return "ALLOW";
}

function isValidBoundedEpisodeNumber(
  value: unknown,
  max: number,
): value is number | undefined {
  return (
    value === undefined ||
    (typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0 &&
      value <= max)
  );
}

type MergeStringsResult =
  | { readonly ok: true; readonly values: readonly string[] | undefined }
  | { readonly ok: false };

function mergeUniqueStrings(
  first: unknown,
  second: unknown,
): MergeStringsResult {
  if (first === undefined && second === undefined) {
    return { ok: true, values: undefined };
  }
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const list of [first, second]) {
    if (list === undefined) {
      continue;
    }
    if (!Array.isArray(list)) {
      return { ok: false };
    }
    for (const item of list) {
      if (typeof item !== "string") {
        return { ok: false };
      }
      if (!seen.has(item)) {
        seen.add(item);
        merged.push(item);
      }
    }
  }
  return { ok: true, values: merged };
}

export interface SafetyItemCandidate<T> {
  readonly item: T;
  readonly signals: Omit<SafetyEvaluationInput, "boundary">;
}

export interface SafeEpisodesResult {
  readonly allowed: boolean;
  readonly parentDecision: SafetyDecision;
  readonly videos: readonly VideoEntry[];
}

export interface StreamAccessResult {
  readonly allowed: boolean;
  readonly decision: SafetyDecision;
}

export interface SearchPreflightResult {
  readonly allowedForPreflight: boolean;
  readonly decision: SafetyDecision;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Shared DTO cross-check for catalog, search result, and metadata items (M6 & L4).
// Always evaluates BOTH signals and every client-returned DTO field.
function evaluateDtoWithSignals(
  safetyGate: SafetyGate,
  boundary: "catalog" | "search" | "metadata",
  dto: unknown,
  signals: Omit<SafetyEvaluationInput, "boundary">,
): SafetyDecision {
  if (!isPlainRecord(dto) || typeof dto["id"] !== "string" || !isPlainRecord(signals)) {
    return "UNKNOWN";
  }

  const dtoId = dto["id"];
  if (signals.id !== undefined && signals.id !== dtoId) {
    return "UNKNOWN";
  }

  const dtoName = dto["name"];
  const dtoDescription = dto["description"];
  const dtoGenres = dto["genres"];
  const dtoReleaseInfo = dto["releaseInfo"];

  if (
    typeof dtoName !== "string" ||
    dtoName.trim().length === 0 ||
    (dtoDescription !== undefined && typeof dtoDescription !== "string") ||
    (dtoReleaseInfo !== undefined && typeof dtoReleaseInfo !== "string")
  ) {
    return "UNKNOWN";
  }

  const mergedGenresResult = mergeUniqueStrings(
    signals.taxonomy?.genres,
    dtoGenres,
  );
  if (!mergedGenresResult.ok) {
    return "UNKNOWN";
  }
  const mergedTaxonomy = {
    ...(signals.taxonomy ?? {}),
    ...(mergedGenresResult.values === undefined
      ? {}
      : { genres: mergedGenresResult.values }),
  };

  const altTitles: string[] = [];
  if (Array.isArray(signals.text?.alternateTitles)) {
    altTitles.push(...signals.text.alternateTitles);
  }
  if (signals.text?.title !== undefined && dtoName !== signals.text.title) {
    altTitles.push(dtoName);
  }

  const effectiveDescription = signals.text?.description ?? dtoDescription;
  const effectiveReleaseInfo = signals.text?.releaseInfo ?? dtoReleaseInfo;
  const mergedText = {
    ...(signals.text ?? {}),
    title: signals.text?.title ?? dtoName,
    ...(altTitles.length > 0 ? { alternateTitles: altTitles } : {}),
    ...(effectiveDescription !== undefined
      ? { description: effectiveDescription }
      : {}),
    ...(effectiveReleaseInfo !== undefined
      ? { releaseInfo: effectiveReleaseInfo }
      : {}),
  };

  let decision = safetyGate.evaluate({
    ...signals,
    boundary,
    id: dtoId,
    text: mergedText,
    taxonomy: mergedTaxonomy,
  });

  // Independently scan differing DTO description / releaseInfo so clean signals
  // can never hide unsafe returned fields.
  const descDiffers =
    dtoDescription !== undefined &&
    signals.text?.description !== undefined &&
    dtoDescription !== signals.text.description;
  const releaseDiffers =
    dtoReleaseInfo !== undefined &&
    signals.text?.releaseInfo !== undefined &&
    dtoReleaseInfo !== signals.text.releaseInfo;

  if (descDiffers || releaseDiffers) {
    const secondAltTitles: string[] = [];
    if (signals.text?.title !== undefined && signals.text.title !== dtoName) {
      secondAltTitles.push(signals.text.title);
    }
    const dtoDecision = safetyGate.evaluate({
      ...signals,
      boundary,
      id: dtoId,
      text: {
        title: dtoName,
        ...(secondAltTitles.length > 0 ? { alternateTitles: secondAltTitles } : {}),
        ...(dtoDescription !== undefined ? { description: dtoDescription } : {}),
        ...(dtoReleaseInfo !== undefined ? { releaseInfo: dtoReleaseInfo } : {}),
      },
      taxonomy: mergedTaxonomy,
    });
    decision = combineDecisions(decision, dtoDecision);
  }

  return decision;
}

// Boundary 1: Catalog — cross-checks DTO and signals; only ALLOW items pass through.
export function filterCatalogItems<T = MetaPreview>(
  safetyGate: SafetyGate,
  candidates: readonly SafetyItemCandidate<T>[],
): T[] {
  const allowed: T[] = [];
  for (const candidate of candidates) {
    const decision = evaluateDtoWithSignals(
      safetyGate,
      "catalog",
      candidate.item,
      candidate.signals,
    );
    if (isSafetyAllowed(decision)) {
      allowed.push(candidate.item);
    }
  }
  return allowed;
}

// Boundary 2a: Search preflight — permits fan-out ONLY; NEVER authorizes returned items (L1).
export function checkSearchPreflight(
  safetyGate: SafetyGate,
  searchQuery: string,
): SearchPreflightResult {
  const decision = safetyGate.evaluate({
    boundary: "search",
    searchQuery,
  });
  return {
    allowedForPreflight: isSafetyAllowed(decision),
    decision,
  };
}

// Backward-compatible wrapper returning preflight decision ONLY.
export function evaluateSearchQuery(
  safetyGate: SafetyGate,
  searchQuery: string,
): SafetyDecision {
  return checkSearchPreflight(safetyGate, searchQuery).decision;
}

// Boundary 2b: Search results — cross-checks DTO and signals; every returned item must independently evaluate to ALLOW.
export function filterSearchItems<T = MetaPreview>(
  safetyGate: SafetyGate,
  candidates: readonly SafetyItemCandidate<T>[],
): T[] {
  const allowed: T[] = [];
  for (const candidate of candidates) {
    const decision = evaluateDtoWithSignals(
      safetyGate,
      "search",
      candidate.item,
      candidate.signals,
    );
    if (isSafetyAllowed(decision)) {
      allowed.push(candidate.item);
    }
  }
  return allowed;
}

// Boundary 3: Metadata — evaluates BOTH signals and every returned meta.* DTO field.
export function evaluateMetadataItem(
  safetyGate: SafetyGate,
  meta: Pick<MetaDetail, "id" | "name" | "description" | "genres" | "releaseInfo">,
  signals: Omit<SafetyEvaluationInput, "boundary">,
): SafetyDecision {
  return evaluateDtoWithSignals(safetyGate, "metadata", meta, signals);
}

// Boundary 4: Episodes — parent series must pass AND each episode is checked independently.
// Excludes the series (allowed: false) if parent fails OR zero safe episodes remain.
export function filterSafeEpisodes(
  safetyGate: SafetyGate,
  seriesId: string,
  seriesSignals: SafetySeriesSignals,
  episodes: readonly VideoEntry[],
): SafeEpisodesResult {
  if (!isPlainRecord(seriesSignals) || !Array.isArray(episodes)) {
    return {
      allowed: false,
      parentDecision: "UNKNOWN",
      videos: [],
    };
  }
  // Never allow caller-supplied seriesSignals.id to replace authoritative seriesId.
  if (seriesSignals.id !== undefined && seriesSignals.id !== seriesId) {
    return {
      allowed: false,
      parentDecision: "UNKNOWN",
      videos: [],
    };
  }

  const authoritativeParentSignals: SafetySeriesSignals = {
    ...seriesSignals,
    id: seriesId,
  };

  // Caller-supplied sourceScope / directEvidenceApproval are never accepted or forwarded.
  if (
    seriesSignals.sourceScope !== undefined ||
    seriesSignals.directEvidenceApproval !== undefined
  ) {
    return {
      allowed: false,
      parentDecision: "UNKNOWN",
      videos: [],
    };
  }

  const parentDecision = safetyGate.evaluate({
    boundary: "metadata",
    id: seriesId,
    ...(authoritativeParentSignals.source === undefined
      ? {}
      : { source: authoritativeParentSignals.source }),
    ...(authoritativeParentSignals.providerFlags === undefined
      ? {}
      : { providerFlags: authoritativeParentSignals.providerFlags }),
    ...(authoritativeParentSignals.taxonomy === undefined
      ? {}
      : { taxonomy: authoritativeParentSignals.taxonomy }),
    ...(authoritativeParentSignals.text === undefined
      ? {}
      : { text: authoritativeParentSignals.text }),
    ...(authoritativeParentSignals.persistedStatus === undefined
      ? {}
      : { persistedStatus: authoritativeParentSignals.persistedStatus }),
  });

  if (!isSafetyAllowed(parentDecision)) {
    return {
      allowed: false,
      parentDecision,
      videos: [],
    };
  }

  const safeVideos: VideoEntry[] = [];
  for (const episode of episodes) {
    const rawEpisode: unknown = episode;
    if (!isPlainRecord(rawEpisode)) {
      continue;
    }
    const epId = rawEpisode["id"];
    const epTitle = rawEpisode["title"];
    const epName = rawEpisode["name"];
    const epOverview = rawEpisode["overview"];
    const epSeason = rawEpisode["season"];
    const epEpisode = rawEpisode["episode"];
    if (
      typeof epId !== "string" ||
      (epTitle !== undefined && typeof epTitle !== "string") ||
      (epName !== undefined && typeof epName !== "string") ||
      (epOverview !== undefined && typeof epOverview !== "string") ||
      !isValidBoundedEpisodeNumber(epSeason, MAX_SEASON_NUMBER) ||
      !isValidBoundedEpisodeNumber(epEpisode, MAX_EPISODE_NUMBER)
    ) {
      continue;
    }

    const episodeInput: SafetyEpisodeInput = {
      id: epId,
      ...(epTitle === undefined ? {} : { title: epTitle }),
      ...(epName === undefined ? {} : { name: epName }),
      ...(epOverview === undefined ? {} : { overview: epOverview }),
      ...(epSeason === undefined ? {} : { season: epSeason }),
      ...(epEpisode === undefined ? {} : { episode: epEpisode }),
    };

    const epDecision = safetyGate.evaluate({
      boundary: "episodes",
      id: epId,
      parentSeriesId: seriesId,
      seriesSignals: authoritativeParentSignals,
      episode: episodeInput,
    });

    if (isSafetyAllowed(epDecision)) {
      safeVideos.push(episode);
    }
  }

  return {
    allowed: safeVideos.length > 0,
    parentDecision,
    videos: safeVideos,
  };
}

// Boundary 5: Streams — requires an exact episode ID (both season and episode coordinates)
// and verifies parent series AND episode safety before allowing streams.
export function evaluateStreamAccess(
  safetyGate: SafetyGate,
  rawId: string,
  seriesSignals?: SafetySeriesSignals,
  episodeSignals?: SafetyEpisodeInput,
): StreamAccessResult {
  let parsed;
  try {
    parsed = parseAddonId(rawId);
  } catch {
    return { allowed: false, decision: "UNKNOWN" };
  }

  // Balanced Policy v1.1: series-only stream IDs are unsupported and fail closed.
  if (parsed.kind !== "episode") {
    return { allowed: false, decision: "UNKNOWN" };
  }

  const parentSeriesId = parsed.seriesId;

  // Reject malformed or mismatched parent series / episode IDs or coordinates.
  if (seriesSignals !== undefined && !isPlainRecord(seriesSignals)) {
    return { allowed: false, decision: "UNKNOWN" };
  }
  if (episodeSignals !== undefined && !isPlainRecord(episodeSignals)) {
    return { allowed: false, decision: "UNKNOWN" };
  }
  if (
    seriesSignals !== undefined &&
    seriesSignals.id !== undefined &&
    seriesSignals.id !== parentSeriesId
  ) {
    return { allowed: false, decision: "UNKNOWN" };
  }
  if (
    episodeSignals !== undefined &&
    episodeSignals.id !== undefined &&
    episodeSignals.id !== parsed.id
  ) {
    return { allowed: false, decision: "UNKNOWN" };
  }
  if (
    episodeSignals !== undefined &&
    episodeSignals.season !== undefined &&
    episodeSignals.season !== parsed.season
  ) {
    return { allowed: false, decision: "UNKNOWN" };
  }
  if (
    episodeSignals !== undefined &&
    episodeSignals.episode !== undefined &&
    episodeSignals.episode !== parsed.episode
  ) {
    return { allowed: false, decision: "UNKNOWN" };
  }

  if (
    seriesSignals !== undefined &&
    (seriesSignals.sourceScope !== undefined ||
      seriesSignals.directEvidenceApproval !== undefined)
  ) {
    return { allowed: false, decision: "UNKNOWN" };
  }

  const decision = safetyGate.evaluate({
    boundary: "streams",
    id: parsed.id,
    parentSeriesId,
    ...(seriesSignals === undefined
      ? {}
      : {
          seriesSignals: {
            ...seriesSignals,
            id: parentSeriesId,
          },
        }),
    ...(episodeSignals === undefined ? {} : { episode: episodeSignals }),
  });

  return {
    allowed: isSafetyAllowed(decision),
    decision,
  };
}

export function filterStreams(
  safetyGate: SafetyGate,
  rawId: string,
  streams: readonly StreamItem[],
  seriesSignals?: SafetySeriesSignals,
  episodeSignals?: SafetyEpisodeInput,
): readonly StreamItem[] {
  const access = evaluateStreamAccess(
    safetyGate,
    rawId,
    seriesSignals,
    episodeSignals,
  );
  if (!access.allowed) {
    return [];
  }
  return streams;
}
