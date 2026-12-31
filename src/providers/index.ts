// M1 clean-room provider contract and empty registry stub ONLY.
// Zero provider adapters, zero scraping, zero network requests, zero mock fixtures.

import type {
  CatalogRequest,
  InternalMetadataFetchRequest,
  SearchRequest,
  SeriesSubjectRequest,
  StreamsSubjectRequest,
  RawCatalogResult,
  RawSearchResult,
  RawMetadataResult,
  RawEpisodesResult,
  RawStreamsResult,
} from "./contracts.js";

export interface CatalogProvider {
  listCatalog(request: CatalogRequest, signal: AbortSignal): Promise<RawCatalogResult>;
}

export interface SearchProvider {
  search(request: SearchRequest, signal: AbortSignal): Promise<RawSearchResult>;
}

export interface MetadataProvider {
  fetchMetadata(request: InternalMetadataFetchRequest, signal: AbortSignal): Promise<RawMetadataResult>;
}

export interface EpisodesProvider {
  fetchEpisodes(request: SeriesSubjectRequest, signal: AbortSignal): Promise<RawEpisodesResult>;
}

export interface StreamsProvider {
  fetchStreams(request: StreamsSubjectRequest, signal: AbortSignal): Promise<RawStreamsResult>;
}

// Extended ProviderAdapter — optional capability instances; adapter.code is NOT trusted identity.
export interface ProviderAdapter {
  readonly code: string;
  readonly displayName: string;
  readonly catalogProvider?: CatalogProvider;
  readonly searchProvider?: SearchProvider;
  readonly metadataProvider?: MetadataProvider;
  readonly episodesProvider?: EpisodesProvider;
  readonly streamsProvider?: StreamsProvider;
}

export interface ProviderRegistry {
  list(): readonly ProviderAdapter[];
  get(code: string): ProviderAdapter | undefined;
}

export function createEmptyProviderRegistry(): ProviderRegistry {
  const registry: ProviderRegistry = {
    list(): readonly ProviderAdapter[] {
      return [];
    },
    get(_code: string): ProviderAdapter | undefined {
      return undefined;
    },
  };
  return Object.freeze(registry);
}
