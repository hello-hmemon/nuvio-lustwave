export const MAX_SOURCE_SCOPE_REF_LENGTH = 70;

export const OPAQUE_AUDIT_REF_REGEX = /^(?:audit_|AUDIT-)[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9])?$/;

export function isValidOpaqueAuditRef(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  if (value.length === 0 || value.length > MAX_SOURCE_SCOPE_REF_LENGTH) {
    return false;
  }
  return OPAQUE_AUDIT_REF_REGEX.test(value);
}
