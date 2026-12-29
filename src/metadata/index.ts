import type { VideoEntry } from "../episodes/index.js";
import type { AddonManifest } from "../manifest.js";
import { evaluateMetadataItem } from "../safety/enforcers.js";
import { NotFoundError } from "../utils/errors.js";
import { assertValidV1AddonId } from "../utils/id-codec.js";
import {
  isSafetyAllowed,
  type SafetyEvaluationInput,
  type SafetyGate,
} from "../utils/safety-boundary.js";

// Aligned with Nuvio MetaDetailsParser.kt
export interface MetaDetail {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly poster?: string;
  readonly background?: string;
  readonly banner?: string;
  readonly landscapePoster?: string;
  readonly logo?: string;
  readonly description?: string;
  readonly releaseInfo?: string;
  readonly released?: string;
  readonly imdbRating?: string;
  readonly genres?: readonly string[];
  readonly videos: readonly VideoEntry[];
}

export interface MetaResponse {
  readonly meta: MetaDetail;
}

export function handleMetaRequest(
  manifest: AddonManifest,
  safetyGate: SafetyGate,
  type: string,
  rawId: string,
  signals?: Omit<SafetyEvaluationInput, "boundary" | "id" | "parentSeriesId">,
  meta?: Pick<
    MetaDetail,
    "id" | "name" | "description" | "genres" | "releaseInfo"
  >,
): MetaResponse {
  if (!manifest.types.includes(type)) {
    throw new NotFoundError("Metadata type not found.");
  }

  const parsed = assertValidV1AddonId(rawId);
  const authoritativeParentSeriesId =
    parsed.kind === "episode" ? parsed.seriesId : parsed.id;

  if (meta !== undefined) {
    // M6 & L4: DTO-level cross-check: meta.id must match the route ID; evaluateMetadataItem
    // cross-checks meta DTO fields (name, description, genres, releaseInfo) against signals.
    if (meta.id !== parsed.id) {
      throw new NotFoundError("Metadata not found.");
    }
    const decision = evaluateMetadataItem(safetyGate, meta, {
      ...(signals ?? {}),
      id: parsed.id,
      parentSeriesId: authoritativeParentSeriesId,
    });
    if (!isSafetyAllowed(decision)) {
      throw new NotFoundError("Metadata not found.");
    }
    // In M1 there is no metadata store; allowed metadata without a provider returns 404.
    throw new NotFoundError("Metadata not found.");
  }

  // Providers absent: fail-closed stub with route-level gate evaluation.
  const decision = safetyGate.evaluate({
    ...(signals ?? {}),
    boundary: "metadata",
    id: parsed.id,
    parentSeriesId: authoritativeParentSeriesId,
  });
  if (!isSafetyAllowed(decision)) {
    throw new NotFoundError("Metadata not found.");
  }

  throw new NotFoundError("Metadata not found.");
}
