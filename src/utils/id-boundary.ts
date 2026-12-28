import { ValidationError } from "./errors.js";

export const ADDON_ID_PREFIX = "lw:";
export const MAX_ID_LENGTH = 160;

// M1 boundary syntax check ONLY (no SHA-256 derivation, no v1 codec, no DB/collision logic).
const SAFE_ID_BODY_REGEX = /^[a-zA-Z0-9._~:-]+$/;
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;

export function assertValidAddonId(rawId: string): string {
  if (rawId.length === 0) {
    throw new ValidationError("Content identifier must not be empty.");
  }
  if (rawId.length > MAX_ID_LENGTH) {
    throw new ValidationError("Content identifier exceeds maximum length.");
  }
  if (CONTROL_CHAR_REGEX.test(rawId)) {
    throw new ValidationError("Content identifier contains invalid control characters.");
  }
  if (!rawId.startsWith(ADDON_ID_PREFIX)) {
    throw new ValidationError("Content identifier must use the lw: prefix.");
  }
  if (rawId.includes("..")) {
    throw new ValidationError("Content identifier contains invalid path traversal sequence.");
  }
  if (rawId.includes("/") || rawId.includes("\\") || rawId.includes("%")) {
    throw new ValidationError("Content identifier contains invalid path characters.");
  }

  const body = rawId.slice(ADDON_ID_PREFIX.length);
  if (body.length === 0) {
    throw new ValidationError("Content identifier body must not be empty.");
  }
  if (!SAFE_ID_BODY_REGEX.test(body)) {
    throw new ValidationError("Content identifier contains disallowed characters.");
  }

  return rawId;
}

export function isValidAddonId(rawId: string): boolean {
  try {
    assertValidAddonId(rawId);
    return true;
  } catch {
    return false;
  }
}
