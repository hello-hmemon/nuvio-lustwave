import { ValidationError } from "../utils/errors.js";

export const MAX_SEARCH_QUERY_LENGTH = 200;
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;

export function validateSearchQuery(rawQuery: string): string {
  if (CONTROL_CHAR_REGEX.test(rawQuery)) {
    throw new ValidationError("Search query contains invalid control characters.");
  }
  const trimmed = rawQuery.trim();
  if (trimmed.length === 0) {
    throw new ValidationError("Search query must not be empty.");
  }
  if (trimmed.length > MAX_SEARCH_QUERY_LENGTH) {
    throw new ValidationError(
      `Search query must not exceed ${MAX_SEARCH_QUERY_LENGTH} characters.`,
    );
  }
  return trimmed;
}

export interface SearchResponse {
  readonly metas: readonly [];
}

export function handleSearchStub(): SearchResponse {
  // M1 stub: zero provider fan-out, zero scraping.
  return { metas: [] };
}
