import { ADDON_ID_PREFIX } from "./utils/id-boundary.js";

export const ADDON_ID = "org.nuvio.lustwave";
export const ADDON_VERSION = "0.1.0";
export const ADDON_NAME = "Nuvio LustWave";
export const ADDON_DESCRIPTION =
  "Clean-room Stremio-compatible HTTP addon server for Nuvio.";
export const DEFAULT_MEDIA_TYPE = "series";
export const DEFAULT_CATALOG_ID = "lw-catalog";
export const DEFAULT_CATALOG_NAME = "LustWave";

export interface CatalogExtraDescriptor {
  readonly name: "search" | "genre" | "skip";
  readonly isRequired: boolean;
}

export interface CatalogDescriptor {
  readonly type: string;
  readonly id: string;
  readonly name: string;
  readonly extra: readonly CatalogExtraDescriptor[];
}

export interface AddonBehaviorHints {
  readonly adult: boolean;
  readonly configurable: boolean;
  readonly configurationRequired: boolean;
  readonly p2p: boolean;
}

export interface AddonManifest {
  readonly id: string;
  readonly version: string;
  readonly name: string;
  readonly description: string;
  readonly resources: readonly ("catalog" | "meta" | "stream")[];
  readonly types: readonly string[];
  readonly idPrefixes: readonly string[];
  readonly catalogs: readonly CatalogDescriptor[];
  readonly behaviorHints: AddonBehaviorHints;
}

export function buildManifest(): AddonManifest {
  return {
    id: ADDON_ID,
    version: ADDON_VERSION,
    name: ADDON_NAME,
    description: ADDON_DESCRIPTION,
    resources: ["catalog", "meta", "stream"],
    types: [DEFAULT_MEDIA_TYPE],
    idPrefixes: [ADDON_ID_PREFIX],
    catalogs: [
      {
        type: DEFAULT_MEDIA_TYPE,
        id: DEFAULT_CATALOG_ID,
        name: DEFAULT_CATALOG_NAME,
        extra: [
          { name: "search", isRequired: false },
          { name: "genre", isRequired: false },
          { name: "skip", isRequired: false },
        ],
      },
    ],
    behaviorHints: {
      adult: true,
      configurable: false,
      configurationRequired: false,
      p2p: false,
    },
  };
}
