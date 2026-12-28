import type { DatabaseSync } from "node:sqlite";
import { DatabaseError } from "../utils/errors.js";

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "001_initial_id_mappings",
    sql: `
      CREATE TABLE IF NOT EXISTS id_mappings (
        id TEXT PRIMARY KEY,
        provider_code TEXT NOT NULL,
        native_key TEXT NOT NULL,
        schema_version TEXT NOT NULL,
        safety_status TEXT NOT NULL CHECK (safety_status IN ('ALLOW', 'REJECT', 'UNKNOWN')),
        safety_evaluated_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_id_mappings_provider_native
        ON id_mappings (provider_code, native_key);

      CREATE INDEX IF NOT EXISTS idx_id_mappings_provider_version
        ON id_mappings (provider_code, schema_version);
    `,
  },
];

export const LATEST_SCHEMA_VERSION =
  MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

function ensureMigrationsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
}

function getAppliedVersions(db: DatabaseSync): Set<number> {
  const rows = db
    .prepare("SELECT version FROM schema_migrations ORDER BY version ASC")
    .all() as Array<{ version: unknown }>;
  const versions = new Set<number>();
  for (const row of rows) {
    if (typeof row.version !== "number" || !Number.isSafeInteger(row.version)) {
      throw new DatabaseError("Corrupted schema migration metadata.");
    }
    versions.add(row.version);
  }
  return versions;
}

export function getCurrentSchemaVersion(db: DatabaseSync): number {
  const row = db
    .prepare("SELECT MAX(version) AS max_version FROM schema_migrations")
    .get() as { max_version: unknown } | undefined;
  const maxVersion = row?.max_version;
  if (maxVersion === null || maxVersion === undefined) {
    return 0;
  }
  if (typeof maxVersion !== "number" || !Number.isSafeInteger(maxVersion)) {
    throw new DatabaseError("Corrupted schema migration version.");
  }
  return maxVersion;
}

export function applyMigrations(
  db: DatabaseSync,
  migrations: readonly Migration[] = MIGRATIONS,
  now: () => Date = () => new Date(),
): number {
  // Validate migration list ordering and uniqueness before touching the database.
  let previousVersion = 0;
  for (const migration of migrations) {
    if (
      !Number.isSafeInteger(migration.version) ||
      migration.version <= previousVersion
    ) {
      throw new DatabaseError("Invalid schema migration sequence.");
    }
    if (migration.name.trim().length === 0) {
      throw new DatabaseError("Invalid schema migration name.");
    }
    previousVersion = migration.version;
  }

  ensureMigrationsTable(db);
  const applied = getAppliedVersions(db);
  const maxSupportedVersion =
    migrations[migrations.length - 1]?.version ?? 0;

  for (const version of applied) {
    if (version > maxSupportedVersion) {
      throw new DatabaseError(
        "Database schema version is newer than supported by this server.",
      );
    }
  }

  const insertMigration = db.prepare(
    "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
  );

  for (const migration of migrations) {
    if (applied.has(migration.version)) {
      continue;
    }

    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(migration.sql);
      insertMigration.run(
        migration.version,
        migration.name,
        now().toISOString(),
      );
      db.exec("COMMIT");
    } catch (error: unknown) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure so the primary migration error is preserved.
      }
      throw new DatabaseError(
        `Failed to apply schema migration ${migration.version}.`,
        error,
      );
    }
  }

  return getCurrentSchemaVersion(db);
}
