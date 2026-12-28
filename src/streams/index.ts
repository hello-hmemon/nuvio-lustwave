import type { AddonManifest } from "../manifest.js";
import { NotFoundError } from "../utils/errors.js";
import { assertValidV1AddonId } from "../utils/id-codec.js";
import { isSafetyAllowed, type SafetyGate } from "../utils/safety-boundary.js";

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
): StreamResponse {
  if (!manifest.types.includes(type)) {
    throw new NotFoundError("Stream type not found.");
  }

  const parsed = assertValidV1AddonId(rawId);
  const decision = safetyGate.evaluate({ boundary: "streams", id: parsed.id });
  if (!isSafetyAllowed(decision)) {
    return { streams: [] };
  }

  return { streams: [] };
}
