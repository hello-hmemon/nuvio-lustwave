import {
  checkSearchPreflight,
  filterCatalogItems,
  filterSearchItems,
  type SafetyItemCandidate,
} from "../safety/enforcers.js";
import { validateSearchQuery, handleSearchStub } from "../search/index.js";
import { NotFoundError, ValidationError } from "../utils/errors.js";
import {
  isSafetyAllowed,
  type SafetyGate,
  type SafetyEvaluationInput,
} from "../utils/safety-boundary.js";
import type { AddonManifest } from "../manifest.js";

export const CATALOG_PAGE_SIZE = 100;
export const MAX_SKIP = 10000;
export const MAX_GENRE_LENGTH = 64;

const STRICT_INT_REGEX = /^\d+$/;
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;

// Aligned with Nuvio HomeCatalogParser.kt
export interface MetaPreview {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly poster?: string;
  readonly background?: string;
  readonly banner?: string;
  readonly landscapePoster?: string;
  readonly logo?: string;
  readonly posterShape?: "square" | "poster" | "landscape";
  readonly description?: string;
  readonly releaseInfo?: string;
  readonly released?: string;
  readonly imdbRating?: string;
  readonly genres?: readonly string[];
}

export interface CatalogResponse {
  readonly metas: readonly MetaPreview[];
}

export interface CatalogExtras {
  readonly search?: string;
  readonly genre?: string;
  readonly skip?: number;
}

function decodeComponentSafely(raw: string, label: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new ValidationError(`Invalid percent-encoding in catalog ${label}.`);
  }
}

export function parseCatalogExtraArgs(rawExtraArgs: string): CatalogExtras {
  if (rawExtraArgs.length === 0) {
    throw new ValidationError("Catalog extraArgs segment must not be empty.");
  }

  const segments = rawExtraArgs.split("&");
  const seenKeys = new Set<string>();
  let search: string | undefined;
  let genre: string | undefined;
  let skip: number | undefined;

  for (const segment of segments) {
    if (segment.length === 0) {
      throw new ValidationError("Catalog extraArgs contains an empty segment.");
    }
    const separatorIndex = segment.indexOf("=");
    if (separatorIndex <= 0) {
      throw new ValidationError("Catalog extraArgs entries must use key=value format.");
    }

    const rawKey = segment.slice(0, separatorIndex);
    const rawValue = segment.slice(separatorIndex + 1);
    const key = decodeComponentSafely(rawKey, "extra key");

    if (seenKeys.has(key)) {
      throw new ValidationError(`Duplicate catalog extra key "${key}".`);
    }
    seenKeys.add(key);

    if (key === "skip") {
      const decoded = decodeComponentSafely(rawValue, "skip");
      if (!STRICT_INT_REGEX.test(decoded)) {
        throw new ValidationError("Catalog skip must be a non-negative integer.");
      }
      const parsed = Number.parseInt(decoded, 10);
      if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_SKIP) {
        throw new ValidationError(`Catalog skip must be between 0 and ${MAX_SKIP}.`);
      }
      skip = parsed;
    } else if (key === "genre") {
      const decoded = decodeComponentSafely(rawValue, "genre");
      if (CONTROL_CHAR_REGEX.test(decoded)) {
        throw new ValidationError("Catalog genre contains invalid control characters.");
      }
      const trimmed = decoded.trim();
      if (trimmed.length === 0 || trimmed.length > MAX_GENRE_LENGTH) {
        throw new ValidationError(
          `Catalog genre must be between 1 and ${MAX_GENRE_LENGTH} characters.`,
        );
      }
      genre = trimmed;
    } else if (key === "search") {
      const decoded = decodeComponentSafely(rawValue, "search");
      search = validateSearchQuery(decoded);
    } else {
      throw new ValidationError(`Unsupported catalog extra key "${key}".`);
    }
  }

  return {
    ...(search === undefined ? {} : { search }),
    ...(genre === undefined ? {} : { genre }),
    ...(skip === undefined ? {} : { skip }),
  };
}

export function isKnownCatalog(
  manifest: AddonManifest,
  type: string,
  catalogId: string,
): boolean {
  return manifest.catalogs.some(
    (entry) => entry.type === type && entry.id === catalogId,
  );
}

export function handleCatalogRequest(
  manifest: AddonManifest,
  safetyGate: SafetyGate,
  type: string,
  catalogId: string,
  extras?: CatalogExtras,
  candidates?: readonly SafetyItemCandidate<MetaPreview>[],
  signals?: Omit<SafetyEvaluationInput, "boundary">,
): CatalogResponse {
  if (!isKnownCatalog(manifest, type, catalogId)) {
    throw new NotFoundError("Catalog not found.");
  }

  if (extras?.search !== undefined) {
    // Preflight gates the query fan-out ONLY; it never authorizes returned items.
    const preflight = checkSearchPreflight(safetyGate, extras.search);
    if (!preflight.allowedForPreflight) {
      return { metas: [] };
    }
    if (candidates !== undefined) {
      // Every returned item is independently cross-checked against its DTO.
      return { metas: filterSearchItems(safetyGate, candidates) };
    }
    return handleSearchStub();
  }

  if (candidates !== undefined) {
    // Item-level DTO cross-check at the catalog boundary.
    return { metas: filterCatalogItems(safetyGate, candidates) };
  }

  // Providers absent: fail-closed stub with route-level gate evaluation.
  // Authoritative boundary comes after caller spread.
  const decision = safetyGate.evaluate({
    ...(signals ?? {}),
    boundary: "catalog",
  });
  if (!isSafetyAllowed(decision)) {
    return { metas: [] };
  }

  return { metas: [] };
}
