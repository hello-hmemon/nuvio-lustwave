// Episode DTO aligned with Nuvio MetaDetailsParser.kt (videos[] entries).
// No episode mapping, normalization, or scraping logic in M1.

import type { AddonManifest } from "../manifest.js";
import { NotFoundError } from "../utils/errors.js";
import { assertValidV1AddonId } from "../utils/id-codec.js";
import { filterSafeEpisodes } from "../safety/enforcers.js";
import type { SafetyGate, SafetySeriesSignals } from "../utils/safety-boundary.js";

export interface VideoEntry {
  readonly id: string;
  readonly title?: string;
  readonly name?: string;
  readonly season?: number;
  readonly episode?: number;
  readonly released?: string;
  readonly available?: boolean;
  readonly thumbnail?: string;
  readonly seasonPoster?: string;
  readonly overview?: string;
  readonly runtime?: string;
  readonly rating?: string;
  readonly imdb_id?: string;
  readonly imdbSeason?: number;
  readonly imdbEpisode?: number;
}

// Episode boundary enforcement handler.
// Wires filterSafeEpisodes into the /episodes/:type/:id.json request path.
// No provider integration in M1: providers absent => fail-closed stub.

export interface EpisodesResponse {
  readonly videos: readonly VideoEntry[];
}

export function handleEpisodesRequest(
  manifest: AddonManifest,
  safetyGate: SafetyGate,
  type: string,
  rawId: string,
  signals?: { readonly seriesSignals?: SafetySeriesSignals },
  episodes?: readonly VideoEntry[],
): EpisodesResponse {
  if (!manifest.types.includes(type)) {
    throw new NotFoundError("Episode type not found.");
  }

  const parsed = assertValidV1AddonId(rawId);
  const seriesId =
    parsed.kind === "episode" ? parsed.seriesId : parsed.id;

  if (episodes !== undefined) {
    const result = filterSafeEpisodes(
      safetyGate,
      seriesId,
      signals?.seriesSignals ?? {},
      episodes,
    );
    return { videos: result.videos };
  }

  // Providers absent: fail-closed stub.
  throw new NotFoundError("Episode not found.");
}
