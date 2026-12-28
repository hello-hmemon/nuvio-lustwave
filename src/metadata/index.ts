import type { VideoEntry } from "../episodes/index.js";
import type { AddonManifest } from "../manifest.js";
import { NotFoundError } from "../utils/errors.js";
import { assertValidV1AddonId } from "../utils/id-codec.js";
import { isSafetyAllowed, type SafetyGate } from "../utils/safety-boundary.js";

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
): MetaResponse {
  if (!manifest.types.includes(type)) {
    throw new NotFoundError("Metadata type not found.");
  }

  const parsed = assertValidV1AddonId(rawId);
  const decision = safetyGate.evaluate({ boundary: "metadata", id: parsed.id });
  if (!isSafetyAllowed(decision)) {
    // Provisional 404 for missing/unverified metadata in M1 (re-verify in M4).
    throw new NotFoundError("Metadata not found.");
  }

  throw new NotFoundError("Metadata not found.");
}
