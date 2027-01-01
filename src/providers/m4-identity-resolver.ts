import { ValidationError, NotFoundError } from "../utils/errors.js";
import { parseAddonId, buildSeriesId } from "../utils/id-codec.js";
import type { IdMappingRepository } from "../db/id-mapping-repository.js";

export interface ResolvedCanonicalEpisodeIdentity {
  readonly episodeId: string;
  readonly providerCode: string;
  readonly parentSeriesId: string;
  readonly nativeKey: string;
  readonly season: number;
  readonly episode: number;
}

export function resolveCanonicalEpisodeIdentity(
  rawEpisodeId: string,
  idMappingRepository: IdMappingRepository,
): ResolvedCanonicalEpisodeIdentity {
  const parsed = parseAddonId(rawEpisodeId);
  if (parsed.kind !== "episode") {
    throw new ValidationError("Canonical episode ID required.");
  }
  const { providerCode, seriesId, season, episode } = parsed;
  if (typeof season !== "number" || typeof episode !== "number") {
    throw new ValidationError("Invalid episode coordinates.");
  }

  const mapping = idMappingRepository.getById(seriesId);
  if (mapping === undefined) {
    throw new NotFoundError("Parent series mapping not found.");
  }
  if (mapping.providerCode !== providerCode) {
    throw new ValidationError("Provider mismatch in parent mapping.");
  }
  if (mapping.id !== seriesId) {
    throw new ValidationError("Canonical parent series ID mismatch.");
  }
  if (buildSeriesId(providerCode, mapping.nativeKey) !== seriesId) {
    throw new ValidationError("Canonical parent series ID mismatch.");
  }

  return Object.freeze({
    episodeId: parsed.id,
    providerCode,
    parentSeriesId: seriesId,
    nativeKey: mapping.nativeKey,
    season,
    episode,
  });
}
