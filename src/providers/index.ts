// M1 clean-room provider contract and empty registry stub ONLY.
// Zero provider adapters, zero scraping, zero network requests, zero mock fixtures.

export interface ProviderAdapter {
  readonly code: string;
  readonly displayName: string;
}

export interface ProviderRegistry {
  list(): readonly ProviderAdapter[];
  get(code: string): ProviderAdapter | undefined;
}

export function createEmptyProviderRegistry(): ProviderRegistry {
  return {
    list(): readonly ProviderAdapter[] {
      return [];
    },
    get(_code: string): ProviderAdapter | undefined {
      return undefined;
    },
  };
}
