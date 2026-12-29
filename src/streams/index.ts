import type { AddonManifest } from "../manifest.js";
import { NotFoundError } from "../utils/errors.js";
import { assertValidV1AddonId } from "../utils/id-codec.js";
import { filterStreams } from "../safety/enforcers.js";
import {
  isSafetyAllowed,
  type SafetyEvaluationInput,
  type SafetyGate,
} from "../utils/safety-boundary.js";

// Aligned with Nuvio StreamParser.kt
export interface SubtitleItem {
  readonly id?: string;
  readonly url: string;
  readonly lang?: string;
  readonly language?: string;
  readonly label?: string;
  readonly name?: string;
}

export interface StreamBehaviorHints {
  readonly notWebReady?: boolean;
  readonly bingeGroup?: string;
  readonly videoSize?: number;
  readonly videoHash?: string;
  readonly filename?: string;
  readonly proxyHeaders?: {
    readonly request?: Readonly<Record<string, string>>;
    readonly response?: Readonly<Record<string, string>>;
  };
}

export interface StreamItem {
  readonly name?: string;
  readonly title?: string;
  readonly description?: string;
  readonly url?: string;
  readonly infoHash?: string;
  readonly externalUrl?: string;
  readonly ytId?: string;
  readonly clientResolve?: string;
  readonly nzbUrl?: string;
  readonly subtitles?: readonly SubtitleItem[];
  readonly behaviorHints?: StreamBehaviorHints;
}

export interface StreamResponse {
  readonly streams: readonly StreamItem[];
}

export function handleStreamRequest(
  manifest: AddonManifest,
  safetyGate: SafetyGate,
  type: string,
  rawId: string,
  signals?: Omit<SafetyEvaluationInput, "boundary" | "id" | "parentSeriesId">,
  streams?: readonly StreamItem[],
): StreamResponse {
  if (!manifest.types.includes(type)) {
    throw new NotFoundError("Stream type not found.");
  }

  const parsed = assertValidV1AddonId(rawId);
  const parentSeriesId =
    parsed.kind === "episode" ? parsed.seriesId : parsed.id;

  if (streams !== undefined) {
    // DTO-level enforcement: parent series AND episode safety must both pass
    // via evaluateStreamAccess (identity integrity + gate evaluation).
    return {
      streams: filterStreams(
        safetyGate,
        rawId,
        streams,
        signals?.seriesSignals,
        signals?.episode,
      ),
    };
  }

  // Providers absent: fail-closed stub with route-level gate evaluation.
  // Authoritative boundary/id/parentSeriesId come after caller spread.
  const decision = safetyGate.evaluate({
    ...(signals ?? {}),
    boundary: "streams",
    id: parsed.id,
    parentSeriesId,
  });
  if (!isSafetyAllowed(decision)) {
    return { streams: [] };
  }

  return { streams: [] };
}
