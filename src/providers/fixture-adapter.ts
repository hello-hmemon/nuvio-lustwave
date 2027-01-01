import type { ProviderAdapter } from "./index.js";

export const FIXTURE_PROVIDER_CODE = "fixture";
export const DEFAULT_FIXTURE_STREAM_URL = "https://example.invalid/fixture.mp4";

export interface FixtureProviderOptions {
  readonly streamUrl?: string;
}

export function createFixtureProviderAdapter(
  options?: FixtureProviderOptions,
): ProviderAdapter {
  const streamUrl = options?.streamUrl ?? DEFAULT_FIXTURE_STREAM_URL;
  return Object.freeze({
    code: FIXTURE_PROVIDER_CODE,
    displayName: "Fixture Provider",
    catalogProvider: {
      listCatalog: async (_request: unknown, _signal: AbortSignal) => {
        return Object.freeze({
          items: Object.freeze([
            Object.freeze({
              nativeKey: "series-1",
              name: "Fixture Series",
              type: "series",
            }),
          ]),
        });
      },
    },
    metadataProvider: {
      fetchMetadata: async (_request: unknown, _signal: AbortSignal) => {
        return Object.freeze({
          envelope: Object.freeze({
            providerCode: FIXTURE_PROVIDER_CODE,
            nativeSeriesKey: "series-1",
          }),
          media: Object.freeze({
            name: "Fixture Series",
            contentFlags: Object.freeze({ isAdult: true }),
          }),
        });
      },
    },
    episodesProvider: {
      fetchEpisodes: async (_request: unknown, _signal: AbortSignal) => {
        return Object.freeze({
          envelope: Object.freeze({
            providerCode: FIXTURE_PROVIDER_CODE,
            nativeSeriesKey: "series-1",
          }),
          items: Object.freeze([
            Object.freeze({ title: "Episode 1", season: 1, episode: 1 }),
          ]),
        });
      },
    },
    streamsProvider: {
      fetchStreams: async (_request: unknown, _signal: AbortSignal) => {
        return Object.freeze({
          envelope: Object.freeze({
            providerCode: FIXTURE_PROVIDER_CODE,
            nativeSeriesKey: "series-1",
            season: 1,
            episode: 1,
          }),
          items: Object.freeze([
            Object.freeze({ name: "Fixture Stream", url: streamUrl }),
          ]),
        });
      },
    },
  }) as unknown as ProviderAdapter;
}
