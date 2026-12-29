import { randomUUID } from "node:crypto";
import { DatabaseError, ValidationError } from "../utils/errors.js";
import {
  assertValidV1AddonId,
  normalizeNativeKey,
  normalizeProviderCode,
  parseAddonId,
} from "../utils/id-codec.js";
import type { Logger } from "../utils/logger.js";
import { toSafeDatabaseError, type AppDatabase } from "./database.js";

export type DenylistScope = "id" | "provider_native";
export type DenylistAuditAction = "created" | "updated" | "removed" | "restored";

const REASON_CODE_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ACTOR_REGEX = /^[a-zA-Z0-9._:@-]{1,64}$/;
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const MAX_NOTE_LENGTH = 500;
const DEFAULT_ACTOR = "local-admin";

export interface SafetyDenylistEntry {
  readonly id: string;
  readonly scope: DenylistScope;
  readonly targetId: string | null;
  readonly providerCode: string | null;
  readonly nativeKey: string | null;
  readonly reasonCode: string;
  readonly note: string | null;
  readonly active: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly removedAt: string | null;
}

export interface SafetyDenylistAuditEntry {
  readonly auditId: number;
  readonly denylistId: string;
  readonly action: DenylistAuditAction;
  readonly reasonCode: string;
  readonly note: string | null;
  readonly actor: string;
  readonly occurredAt: string;
}

export type DenylistTargetInput =
  | { readonly id: string; readonly providerCode?: never; readonly nativeKey?: never }
  | { readonly id?: never; readonly providerCode: string; readonly nativeKey: string };

export interface DenylistUpsertInput {
  readonly target: DenylistTargetInput;
  readonly reasonCode: string;
  readonly note?: string | null;
  readonly actor?: string;
}

export interface DenylistRemoveInput {
  readonly entryId?: string;
  readonly target?: DenylistTargetInput;
  readonly reasonCode?: string;
  readonly note?: string | null;
  readonly actor?: string;
}

export interface DenylistLookupInput {
  readonly id?: string;
  readonly providerCode?: string;
  readonly nativeKey?: string;
}

export interface DenylistUpsertResult {
  readonly entry: SafetyDenylistEntry;
  readonly action: "created" | "updated" | "restored";
}

export interface SafetyDenylistRepository {
  addOrUpdateEntry(input: DenylistUpsertInput): DenylistUpsertResult;
  removeEntry(input: DenylistRemoveInput): SafetyDenylistEntry | undefined;
  findActiveMatch(input: DenylistLookupInput): SafetyDenylistEntry | undefined;
  getById(entryId: string): SafetyDenylistEntry | undefined;
  listActiveEntries(): readonly SafetyDenylistEntry[];
  getAuditHistory(denylistId?: string): readonly SafetyDenylistAuditEntry[];
  countActiveEntries(): number;
}

interface RawDenylistRow {
  readonly id: unknown;
  readonly scope: unknown;
  readonly target_id: unknown;
  readonly provider_code: unknown;
  readonly native_key: unknown;
  readonly reason_code: unknown;
  readonly note: unknown;
  readonly active: unknown;
  readonly created_at: unknown;
  readonly updated_at: unknown;
  readonly removed_at: unknown;
}

interface RawAuditRow {
  readonly audit_id: unknown;
  readonly denylist_id: unknown;
  readonly action: unknown;
  readonly reason_code: unknown;
  readonly note: unknown;
  readonly actor: unknown;
  readonly occurred_at: unknown;
}

function normalizeReasonCode(raw: string): string {
  if (typeof raw !== "string" || CONTROL_CHAR_REGEX.test(raw)) {
    throw new ValidationError("Invalid denylist reason code.");
  }
  const normalized = raw.trim().toLowerCase();
  if (!REASON_CODE_REGEX.test(normalized)) {
    throw new ValidationError("Invalid denylist reason code.");
  }
  return normalized;
}

function normalizeActor(raw: string | undefined): string {
  if (raw === undefined) {
    return DEFAULT_ACTOR;
  }
  if (typeof raw !== "string" || CONTROL_CHAR_REGEX.test(raw)) {
    throw new ValidationError("Invalid denylist actor.");
  }
  const trimmed = raw.trim();
  if (!ACTOR_REGEX.test(trimmed)) {
    throw new ValidationError("Invalid denylist actor.");
  }
  return trimmed;
}

function normalizeNote(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== "string") {
    throw new ValidationError("Invalid denylist note.");
  }
  const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, " ").trim();
  if (cleaned.length === 0) {
    return null;
  }
  if (cleaned.length > MAX_NOTE_LENGTH) {
    throw new ValidationError(
      `Denylist note must not exceed ${MAX_NOTE_LENGTH} characters.`,
    );
  }
  return cleaned;
}

interface NormalizedTarget {
  readonly scope: DenylistScope;
  readonly targetId: string | null;
  readonly providerCode: string | null;
  readonly nativeKey: string | null;
  readonly relatedSeriesId: string | null;
}

function normalizeTarget(target: DenylistTargetInput): NormalizedTarget {
  if (target === null || typeof target !== "object") {
    throw new ValidationError("Denylist target is required.");
  }
  const hasId = target.id !== undefined;
  const hasProvider =
    target.providerCode !== undefined || target.nativeKey !== undefined;

  if (hasId === hasProvider) {
    throw new ValidationError(
      "Denylist target must specify either id or providerCode+nativeKey.",
    );
  }

  if (hasId) {
    const parsed = assertValidV1AddonId(target.id as string);
    return {
      scope: "id",
      targetId: parsed.id,
      providerCode: null,
      nativeKey: null,
      relatedSeriesId: parsed.kind === "series" ? parsed.id : null,
    };
  }

  if (target.providerCode === undefined || target.nativeKey === undefined) {
    throw new ValidationError(
      "Denylist provider_native target requires both providerCode and nativeKey.",
    );
  }
  const providerCode = normalizeProviderCode(target.providerCode);
  const nativeKey = normalizeNativeKey(target.nativeKey);
  return {
    scope: "provider_native",
    targetId: null,
    providerCode,
    nativeKey,
    relatedSeriesId: null,
  };
}

function mapDenylistRow(row: RawDenylistRow): SafetyDenylistEntry {
  if (
    typeof row.id !== "string" ||
    (row.scope !== "id" && row.scope !== "provider_native") ||
    (row.target_id !== null && typeof row.target_id !== "string") ||
    (row.provider_code !== null && typeof row.provider_code !== "string") ||
    (row.native_key !== null && typeof row.native_key !== "string") ||
    typeof row.reason_code !== "string" ||
    (row.note !== null && typeof row.note !== "string") ||
    (row.active !== 0 && row.active !== 1) ||
    typeof row.created_at !== "string" ||
    typeof row.updated_at !== "string" ||
    (row.removed_at !== null && typeof row.removed_at !== "string")
  ) {
    throw new DatabaseError("Corrupted safety denylist record.");
  }

  return {
    id: row.id,
    scope: row.scope,
    targetId: row.target_id,
    providerCode: row.provider_code,
    nativeKey: row.native_key,
    reasonCode: row.reason_code,
    note: row.note,
    active: row.active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    removedAt: row.removed_at,
  };
}

function mapAuditRow(row: RawAuditRow): SafetyDenylistAuditEntry {
  if (
    typeof row.audit_id !== "number" ||
    !Number.isSafeInteger(row.audit_id) ||
    typeof row.denylist_id !== "string" ||
    (row.action !== "created" &&
      row.action !== "updated" &&
      row.action !== "removed" &&
      row.action !== "restored") ||
    typeof row.reason_code !== "string" ||
    (row.note !== null && typeof row.note !== "string") ||
    typeof row.actor !== "string" ||
    typeof row.occurred_at !== "string"
  ) {
    throw new DatabaseError("Corrupted safety denylist audit record.");
  }

  return {
    auditId: row.audit_id,
    denylistId: row.denylist_id,
    action: row.action,
    reasonCode: row.reason_code,
    note: row.note,
    actor: row.actor,
    occurredAt: row.occurred_at,
  };
}

export function createSafetyDenylistRepository(
  database: AppDatabase,
  logger?: Logger,
  now: () => Date = () => new Date(),
): SafetyDenylistRepository {
  function selectByEntryId(entryId: string): SafetyDenylistEntry | undefined {
    const conn = database.connection();
    const row = conn
      .prepare(
        `SELECT id, scope, target_id, provider_code, native_key, reason_code,
                note, active, created_at, updated_at, removed_at
         FROM safety_denylist
         WHERE id = ?`,
      )
      .get(entryId) as RawDenylistRow | undefined;
    return row === undefined ? undefined : mapDenylistRow(row);
  }

  function selectByTarget(
    target: NormalizedTarget,
  ): SafetyDenylistEntry | undefined {
    const conn = database.connection();
    const row =
      target.scope === "id"
        ? (conn
            .prepare(
              `SELECT id, scope, target_id, provider_code, native_key, reason_code,
                      note, active, created_at, updated_at, removed_at
               FROM safety_denylist
               WHERE scope = 'id' AND target_id = ?`,
            )
            .get(target.targetId) as RawDenylistRow | undefined)
        : (conn
            .prepare(
              `SELECT id, scope, target_id, provider_code, native_key, reason_code,
                      note, active, created_at, updated_at, removed_at
               FROM safety_denylist
               WHERE scope = 'provider_native' AND provider_code = ? AND native_key = ?`,
            )
            .get(target.providerCode, target.nativeKey) as
            | RawDenylistRow
            | undefined);
    return row === undefined ? undefined : mapDenylistRow(row);
  }

  function appendAudit(
    denylistId: string,
    action: DenylistAuditAction,
    reasonCode: string,
    note: string | null,
    actor: string,
    occurredAt: string,
  ): void {
    const conn = database.connection();
    conn
      .prepare(
        `INSERT INTO safety_denylist_audit (
           denylist_id, action, reason_code, note, actor, occurred_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(denylistId, action, reasonCode, note, actor, occurredAt);
  }

  function syncIdMappingOnDeny(target: NormalizedTarget, timestamp: string): void {
    const conn = database.connection();
    if (target.scope === "id" && target.relatedSeriesId !== null) {
      conn
        .prepare(
          `UPDATE id_mappings
           SET safety_status = 'REJECT', safety_evaluated_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(timestamp, timestamp, target.relatedSeriesId);
    } else if (
      target.scope === "provider_native" &&
      target.providerCode !== null &&
      target.nativeKey !== null
    ) {
      conn
        .prepare(
          `UPDATE id_mappings
           SET safety_status = 'REJECT', safety_evaluated_at = ?, updated_at = ?
           WHERE provider_code = ? AND native_key = ?`,
        )
        .run(timestamp, timestamp, target.providerCode, target.nativeKey);
    }
  }

  // Removing a denylist entry MUST recalculate status across all active scopes:
  // keep REJECT if another active denylist scope still matches; otherwise reset to UNKNOWN (NEVER ALLOW).
  function syncIdMappingOnRemove(entry: SafetyDenylistEntry, timestamp: string): void {
    const conn = database.connection();

    const affectedMappings = (() => {
      if (entry.scope === "id" && entry.targetId !== null) {
        const parsed = parseAddonId(entry.targetId);
        if (parsed.kind !== "series") {
          return [];
        }
        return conn
          .prepare(
            `SELECT id, provider_code, native_key
             FROM id_mappings
             WHERE id = ? AND safety_status = 'REJECT'`,
          )
          .all(parsed.id) as Array<{
          readonly id: string;
          readonly provider_code: string;
          readonly native_key: string;
        }>;
      }
      if (
        entry.scope === "provider_native" &&
        entry.providerCode !== null &&
        entry.nativeKey !== null
      ) {
        return conn
          .prepare(
            `SELECT id, provider_code, native_key
             FROM id_mappings
             WHERE provider_code = ? AND native_key = ? AND safety_status = 'REJECT'`,
          )
          .all(entry.providerCode, entry.nativeKey) as Array<{
          readonly id: string;
          readonly provider_code: string;
          readonly native_key: string;
        }>;
      }
      return [];
    })();

    const checkOtherActive = conn.prepare(
      `SELECT 1 AS hit
       FROM safety_denylist
       WHERE active = 1
         AND (
           (scope = 'id' AND target_id = ?)
           OR
           (scope = 'provider_native' AND provider_code = ? AND native_key = ?)
         )
       LIMIT 1`,
    );

    const downgradeUnknown = conn.prepare(
      `UPDATE id_mappings
       SET safety_status = 'UNKNOWN', safety_evaluated_at = NULL, updated_at = ?
       WHERE id = ? AND safety_status = 'REJECT'`,
    );

    for (const mapping of affectedMappings) {
      const stillDenied = checkOtherActive.get(
        mapping.id,
        mapping.provider_code,
        mapping.native_key,
      );
      if (stillDenied === undefined) {
        downgradeUnknown.run(timestamp, mapping.id);
      }
    }
  }

  function addOrUpdateEntry(input: DenylistUpsertInput): DenylistUpsertResult {
    const target = normalizeTarget(input.target);
    const reasonCode = normalizeReasonCode(input.reasonCode);
    const note = normalizeNote(input.note);
    const actor = normalizeActor(input.actor);

    try {
      const result = database.runInTransaction<DenylistUpsertResult>(() => {
        const timestamp = now().toISOString();
        const existing = selectByTarget(target);
        const conn = database.connection();

        if (existing === undefined) {
          const entryId = randomUUID();
          conn
            .prepare(
              `INSERT INTO safety_denylist (
                 id, scope, target_id, provider_code, native_key, reason_code,
                 note, active, created_at, updated_at, removed_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, NULL)`,
            )
            .run(
              entryId,
              target.scope,
              target.targetId,
              target.providerCode,
              target.nativeKey,
              reasonCode,
              note,
              timestamp,
              timestamp,
            );
          appendAudit(entryId, "created", reasonCode, note, actor, timestamp);
          syncIdMappingOnDeny(target, timestamp);

          return {
            action: "created",
            entry: {
              id: entryId,
              scope: target.scope,
              targetId: target.targetId,
              providerCode: target.providerCode,
              nativeKey: target.nativeKey,
              reasonCode,
              note,
              active: true,
              createdAt: timestamp,
              updatedAt: timestamp,
              removedAt: null,
            },
          };
        }

        const action: "updated" | "restored" = existing.active
          ? "updated"
          : "restored";
        conn
          .prepare(
            `UPDATE safety_denylist
             SET reason_code = ?, note = ?, active = 1, updated_at = ?, removed_at = NULL
             WHERE id = ?`,
          )
          .run(reasonCode, note, timestamp, existing.id);
        appendAudit(existing.id, action, reasonCode, note, actor, timestamp);
        syncIdMappingOnDeny(target, timestamp);

        return {
          action,
          entry: {
            ...existing,
            reasonCode,
            note,
            active: true,
            updatedAt: timestamp,
            removedAt: null,
          },
        };
      });

      // Log only safe identifiers and reason codes — NEVER nativeKey or note.
      logger?.info("safety_denylist_changed", {
        entryId: result.entry.id,
        scope: result.entry.scope,
        action: result.action,
        reasonCode: result.entry.reasonCode,
      });

      return result;
    } catch (error: unknown) {
      if (error instanceof ValidationError) {
        throw error;
      }
      throw toSafeDatabaseError(error, "Failed to update safety denylist.");
    }
  }

  function removeEntry(
    input: DenylistRemoveInput,
  ): SafetyDenylistEntry | undefined {
    const actor = normalizeActor(input.actor);
    const note = normalizeNote(input.note);
    const explicitReason =
      input.reasonCode === undefined
        ? undefined
        : normalizeReasonCode(input.reasonCode);

    const hasEntryId = input.entryId !== undefined;
    const hasTarget = input.target !== undefined;
    if (hasEntryId === hasTarget) {
      throw new ValidationError(
        "Removal must specify either entryId or target.",
      );
    }

    let validatedEntryId: string | undefined;
    if (hasEntryId) {
      if (
        typeof input.entryId !== "string" ||
        CONTROL_CHAR_REGEX.test(input.entryId) ||
        input.entryId.trim().length === 0
      ) {
        throw new ValidationError("Invalid denylist entry ID.");
      }
      validatedEntryId = input.entryId.trim();
    }

    const normalizedTarget = hasTarget
      ? normalizeTarget(input.target as DenylistTargetInput)
      : undefined;

    try {
      const removed = database.runInTransaction(() => {
        const existing = hasEntryId
          ? selectByEntryId(validatedEntryId as string)
          : selectByTarget(normalizedTarget as NormalizedTarget);
        if (existing === undefined || !existing.active) {
          return undefined;
        }

        const timestamp = now().toISOString();
        const reasonCode = explicitReason ?? existing.reasonCode;
        const conn = database.connection();
        conn
          .prepare(
            `UPDATE safety_denylist
             SET active = 0, updated_at = ?, removed_at = ?
             WHERE id = ?`,
          )
          .run(timestamp, timestamp, existing.id);
        appendAudit(existing.id, "removed", reasonCode, note, actor, timestamp);
        syncIdMappingOnRemove(existing, timestamp);

        return {
          ...existing,
          active: false,
          updatedAt: timestamp,
          removedAt: timestamp,
        };
      });

      if (removed !== undefined) {
        logger?.info("safety_denylist_changed", {
          entryId: removed.id,
          scope: removed.scope,
          action: "removed",
          reasonCode: explicitReason ?? removed.reasonCode,
        });
      }

      return removed;
    } catch (error: unknown) {
      if (error instanceof ValidationError) {
        throw error;
      }
      throw toSafeDatabaseError(error, "Failed to remove safety denylist entry.");
    }
  }

  function findActiveMatch(
    input: DenylistLookupInput,
  ): SafetyDenylistEntry | undefined {
    try {
      const conn = database.connection();

      if (input.id !== undefined) {
        const parsed = assertValidV1AddonId(input.id);
        const exactRow = conn
          .prepare(
            `SELECT id, scope, target_id, provider_code, native_key, reason_code,
                    note, active, created_at, updated_at, removed_at
             FROM safety_denylist
             WHERE scope = 'id' AND target_id = ? AND active = 1`,
          )
          .get(parsed.id) as RawDenylistRow | undefined;
        if (exactRow !== undefined) {
          return mapDenylistRow(exactRow);
        }

        if (parsed.kind === "episode") {
          const parentRow = conn
            .prepare(
              `SELECT id, scope, target_id, provider_code, native_key, reason_code,
                      note, active, created_at, updated_at, removed_at
               FROM safety_denylist
               WHERE scope = 'id' AND target_id = ? AND active = 1`,
            )
            .get(parsed.seriesId) as RawDenylistRow | undefined;
          if (parentRow !== undefined) {
            return mapDenylistRow(parentRow);
          }
        }
      }

      if (input.providerCode !== undefined && input.nativeKey !== undefined) {
        const providerCode = normalizeProviderCode(input.providerCode);
        const nativeKey = normalizeNativeKey(input.nativeKey);
        const nativeRow = conn
          .prepare(
            `SELECT id, scope, target_id, provider_code, native_key, reason_code,
                    note, active, created_at, updated_at, removed_at
             FROM safety_denylist
             WHERE scope = 'provider_native' AND provider_code = ? AND native_key = ? AND active = 1`,
          )
          .get(providerCode, nativeKey) as RawDenylistRow | undefined;
        if (nativeRow !== undefined) {
          return mapDenylistRow(nativeRow);
        }
      }

      return undefined;
    } catch (error: unknown) {
      if (error instanceof ValidationError) {
        throw error;
      }
      throw toSafeDatabaseError(error, "Failed to query safety denylist.");
    }
  }

  function getById(entryId: string): SafetyDenylistEntry | undefined {
    try {
      return selectByEntryId(entryId);
    } catch (error: unknown) {
      throw toSafeDatabaseError(error, "Failed to read safety denylist entry.");
    }
  }

  function listActiveEntries(): readonly SafetyDenylistEntry[] {
    try {
      const conn = database.connection();
      const rows = conn
        .prepare(
          `SELECT id, scope, target_id, provider_code, native_key, reason_code,
                  note, active, created_at, updated_at, removed_at
           FROM safety_denylist
           WHERE active = 1
           ORDER BY updated_at DESC, id ASC`,
        )
        .all() as unknown as RawDenylistRow[];
      return rows.map(mapDenylistRow);
    } catch (error: unknown) {
      throw toSafeDatabaseError(error, "Failed to list safety denylist entries.");
    }
  }

  function getAuditHistory(
    denylistId?: string,
  ): readonly SafetyDenylistAuditEntry[] {
    try {
      const conn = database.connection();
      const rows =
        denylistId === undefined
          ? (conn
              .prepare(
                `SELECT audit_id, denylist_id, action, reason_code, note, actor, occurred_at
                 FROM safety_denylist_audit
                 ORDER BY audit_id ASC`,
              )
              .all() as unknown as RawAuditRow[])
          : (conn
              .prepare(
                `SELECT audit_id, denylist_id, action, reason_code, note, actor, occurred_at
                 FROM safety_denylist_audit
                 WHERE denylist_id = ?
                 ORDER BY audit_id ASC`,
              )
              .all(denylistId) as unknown as RawAuditRow[]);
      return rows.map(mapAuditRow);
    } catch (error: unknown) {
      throw toSafeDatabaseError(error, "Failed to read safety denylist audit history.");
    }
  }

  function countActiveEntries(): number {
    try {
      const conn = database.connection();
      const row = conn
        .prepare(
          "SELECT COUNT(*) AS total FROM safety_denylist WHERE active = 1",
        )
        .get() as { total: unknown } | undefined;
      const total = row?.total;
      if (typeof total !== "number" || !Number.isSafeInteger(total)) {
        throw new DatabaseError("Corrupted safety denylist count.");
      }
      return total;
    } catch (error: unknown) {
      throw toSafeDatabaseError(error, "Failed to count safety denylist entries.");
    }
  }

  return {
    addOrUpdateEntry,
    removeEntry,
    findActiveMatch,
    getById,
    listActiveEntries,
    getAuditHistory,
    countActiveEntries,
  };
}
