import {
  DatabaseError,
  IdCollisionError,
  ValidationError,
} from "../utils/errors.js";
import {
  assertValidV1AddonId,
  buildSeriesId,
  ID_SCHEMA_VERSION,
  normalizeNativeKey,
  normalizeProviderCode,
} from "../utils/id-codec.js";
import type { Logger } from "../utils/logger.js";
import type { SafetyDecision } from "../utils/safety-boundary.js";
import { toSafeDatabaseError, type AppDatabase } from "./database.js";

const VALID_SAFETY_STATUSES = new Set<SafetyDecision>([
  "ALLOW",
  "REJECT",
  "UNKNOWN",
]);

export interface IdMappingRecord {
  readonly id: string;
  readonly providerCode: string;
  readonly nativeKey: string;
  readonly schemaVersion: string;
  readonly safetyStatus: SafetyDecision;
  readonly safetyEvaluatedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SaveMappingInput {
  readonly providerCode: string;
  readonly nativeKey: string;
  readonly safetyStatus?: SafetyDecision;
  readonly safetyEvaluatedAt?: string | null;
}

export interface RegisterExplicitMappingInput extends SaveMappingInput {
  readonly id: string;
}

export interface SaveMappingResult {
  readonly mapping: IdMappingRecord;
  readonly status: "created" | "existing";
}

export interface IdMappingRepository {
  saveOrGetSeriesMapping(input: SaveMappingInput): SaveMappingResult;
  registerExplicitMapping(input: RegisterExplicitMappingInput): SaveMappingResult;
  getById(rawId: string): IdMappingRecord | undefined;
  getByProviderAndNativeKey(
    rawProviderCode: string,
    rawNativeKey: string,
  ): IdMappingRecord | undefined;
  updateSafetyStatus(
    rawId: string,
    status: SafetyDecision,
    evaluatedAt?: string | null,
  ): IdMappingRecord | undefined;
  countMappings(): number;
}

interface RawIdMappingRow {
  readonly id: unknown;
  readonly provider_code: unknown;
  readonly native_key: unknown;
  readonly schema_version: unknown;
  readonly safety_status: unknown;
  readonly safety_evaluated_at: unknown;
  readonly created_at: unknown;
  readonly updated_at: unknown;
}

function assertSafetyStatus(status: SafetyDecision): SafetyDecision {
  if (!VALID_SAFETY_STATUSES.has(status)) {
    throw new ValidationError("Invalid safety status.");
  }
  return status;
}

function normalizeTimestamp(
  raw: string | null | undefined,
  fallback: string | null,
): string | null {
  if (raw === undefined) {
    return fallback;
  }
  if (raw === null) {
    return null;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError("Invalid timestamp.");
  }
  return parsed.toISOString();
}

function mapRow(row: RawIdMappingRow): IdMappingRecord {
  if (
    typeof row.id !== "string" ||
    typeof row.provider_code !== "string" ||
    typeof row.native_key !== "string" ||
    typeof row.schema_version !== "string" ||
    typeof row.safety_status !== "string" ||
    !VALID_SAFETY_STATUSES.has(row.safety_status as SafetyDecision) ||
    (row.safety_evaluated_at !== null &&
      typeof row.safety_evaluated_at !== "string") ||
    typeof row.created_at !== "string" ||
    typeof row.updated_at !== "string"
  ) {
    throw new DatabaseError("Corrupted identifier mapping record.");
  }

  return {
    id: row.id,
    providerCode: row.provider_code,
    nativeKey: row.native_key,
    schemaVersion: row.schema_version,
    safetyStatus: row.safety_status as SafetyDecision,
    safetyEvaluatedAt: row.safety_evaluated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createIdMappingRepository(
  database: AppDatabase,
  logger?: Logger,
  now: () => Date = () => new Date(),
): IdMappingRepository {
  function selectById(id: string): IdMappingRecord | undefined {
    const conn = database.connection();
    const row = conn
      .prepare(
        `SELECT id, provider_code, native_key, schema_version, safety_status,
                safety_evaluated_at, created_at, updated_at
         FROM id_mappings
         WHERE id = ?`,
      )
      .get(id) as RawIdMappingRow | undefined;
    return row === undefined ? undefined : mapRow(row);
  }

  function selectByProviderAndNativeKey(
    providerCode: string,
    nativeKey: string,
  ): IdMappingRecord | undefined {
    const conn = database.connection();
    const row = conn
      .prepare(
        `SELECT id, provider_code, native_key, schema_version, safety_status,
                safety_evaluated_at, created_at, updated_at
         FROM id_mappings
         WHERE provider_code = ? AND native_key = ?`,
      )
      .get(providerCode, nativeKey) as RawIdMappingRow | undefined;
    return row === undefined ? undefined : mapRow(row);
  }

  function insertOrReuse(
    id: string,
    providerCode: string,
    nativeKey: string,
    safetyStatus: SafetyDecision,
    safetyEvaluatedAt: string | null,
  ): SaveMappingResult {
    try {
      return database.runInTransaction(() => {
        const byId = selectById(id);
        if (byId !== undefined) {
          if (
            byId.providerCode === providerCode &&
            byId.nativeKey === nativeKey
          ) {
            return { mapping: byId, status: "existing" };
          }
          logger?.error("id_mapping_collision_detected", {
            id,
            providerCode,
          });
          throw new IdCollisionError("Identifier collision detected.");
        }

        const byNative = selectByProviderAndNativeKey(providerCode, nativeKey);
        if (byNative !== undefined) {
          logger?.error("id_mapping_duplicate_native_key", {
            existingId: byNative.id,
            requestedId: id,
            providerCode,
          });
          throw new IdCollisionError(
            "Provider native key is already mapped to a different identifier.",
          );
        }

        const timestamp = now().toISOString();
        const effectiveEvaluatedAt =
          safetyEvaluatedAt ??
          (safetyStatus === "UNKNOWN" ? null : timestamp);

        const conn = database.connection();
        conn
          .prepare(
            `INSERT INTO id_mappings (
               id, provider_code, native_key, schema_version,
               safety_status, safety_evaluated_at, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            providerCode,
            nativeKey,
            ID_SCHEMA_VERSION,
            safetyStatus,
            effectiveEvaluatedAt,
            timestamp,
            timestamp,
          );

        const created: IdMappingRecord = {
          id,
          providerCode,
          nativeKey,
          schemaVersion: ID_SCHEMA_VERSION,
          safetyStatus,
          safetyEvaluatedAt: effectiveEvaluatedAt,
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        return { mapping: created, status: "created" };
      });
    } catch (error: unknown) {
      if (error instanceof IdCollisionError || error instanceof ValidationError) {
        throw error;
      }
      throw toSafeDatabaseError(error, "Failed to persist identifier mapping.");
    }
  }

  function saveOrGetSeriesMapping(input: SaveMappingInput): SaveMappingResult {
    const providerCode = normalizeProviderCode(input.providerCode);
    const nativeKey = normalizeNativeKey(input.nativeKey);
    const safetyStatus = assertSafetyStatus(input.safetyStatus ?? "UNKNOWN");
    const safetyEvaluatedAt = normalizeTimestamp(input.safetyEvaluatedAt, null);
    const id = buildSeriesId(providerCode, nativeKey);

    return insertOrReuse(
      id,
      providerCode,
      nativeKey,
      safetyStatus,
      safetyEvaluatedAt,
    );
  }

  function registerExplicitMapping(
    input: RegisterExplicitMappingInput,
  ): SaveMappingResult {
    const parsed = assertValidV1AddonId(input.id);
    if (parsed.kind !== "series") {
      throw new ValidationError("Only series IDs can be stored as primary mappings.");
    }
    const providerCode = normalizeProviderCode(input.providerCode);
    if (providerCode !== parsed.providerCode) {
      throw new ValidationError(
        "Provider code must match the identifier prefix.",
      );
    }
    const nativeKey = normalizeNativeKey(input.nativeKey);
    const derivedId = buildSeriesId(providerCode, nativeKey);
    if (parsed.id !== derivedId) {
      throw new ValidationError(
        "Identifier does not match its provider code and native key.",
      );
    }
    const safetyStatus = assertSafetyStatus(input.safetyStatus ?? "UNKNOWN");
    const safetyEvaluatedAt = normalizeTimestamp(input.safetyEvaluatedAt, null);

    return insertOrReuse(
      parsed.id,
      providerCode,
      nativeKey,
      safetyStatus,
      safetyEvaluatedAt,
    );
  }

  function getById(rawId: string): IdMappingRecord | undefined {
    const parsed = assertValidV1AddonId(rawId);
    const seriesId = parsed.kind === "episode" ? parsed.seriesId : parsed.id;
    try {
      return selectById(seriesId);
    } catch (error: unknown) {
      throw toSafeDatabaseError(error, "Failed to read identifier mapping.");
    }
  }

  function getByProviderAndNativeKey(
    rawProviderCode: string,
    rawNativeKey: string,
  ): IdMappingRecord | undefined {
    const providerCode = normalizeProviderCode(rawProviderCode);
    const nativeKey = normalizeNativeKey(rawNativeKey);
    try {
      return selectByProviderAndNativeKey(providerCode, nativeKey);
    } catch (error: unknown) {
      throw toSafeDatabaseError(error, "Failed to read identifier mapping.");
    }
  }

  function updateSafetyStatus(
    rawId: string,
    status: SafetyDecision,
    evaluatedAt?: string | null,
  ): IdMappingRecord | undefined {
    const parsed = assertValidV1AddonId(rawId);
    if (parsed.kind !== "series") {
      throw new ValidationError("Safety status must target a series ID.");
    }
    const validStatus = assertSafetyStatus(status);
    const updatedAt = now().toISOString();
    const effectiveEvaluatedAt = normalizeTimestamp(
      evaluatedAt,
      validStatus === "UNKNOWN" ? null : updatedAt,
    );

    try {
      return database.runInTransaction(() => {
        const existing = selectById(parsed.id);
        if (existing === undefined) {
          return undefined;
        }
        const conn = database.connection();
        conn
          .prepare(
            `UPDATE id_mappings
             SET safety_status = ?, safety_evaluated_at = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(validStatus, effectiveEvaluatedAt, updatedAt, parsed.id);

        return {
          ...existing,
          safetyStatus: validStatus,
          safetyEvaluatedAt: effectiveEvaluatedAt,
          updatedAt,
        };
      });
    } catch (error: unknown) {
      throw toSafeDatabaseError(error, "Failed to update safety status.");
    }
  }

  function countMappings(): number {
    try {
      const conn = database.connection();
      const row = conn
        .prepare("SELECT COUNT(*) AS total FROM id_mappings")
        .get() as { total: unknown } | undefined;
      const total = row?.total;
      if (typeof total !== "number" || !Number.isSafeInteger(total)) {
        throw new DatabaseError("Corrupted identifier mapping count.");
      }
      return total;
    } catch (error: unknown) {
      throw toSafeDatabaseError(error, "Failed to count identifier mappings.");
    }
  }

  return {
    saveOrGetSeriesMapping,
    registerExplicitMapping,
    getById,
    getByProviderAndNativeKey,
    updateSafetyStatus,
    countMappings,
  };
}
