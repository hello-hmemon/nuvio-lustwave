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
  {
    version: 2,
    name: "002_safety_denylist",
    sql: `
      CREATE TABLE IF NOT EXISTS safety_denylist (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL CHECK (scope IN ('id', 'provider_native')),
        target_id TEXT,
        provider_code TEXT,
        native_key TEXT,
        reason_code TEXT NOT NULL,
        note TEXT,
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        removed_at TEXT,
        CHECK (
          (scope = 'id' AND target_id IS NOT NULL AND provider_code IS NULL AND native_key IS NULL)
          OR
          (scope = 'provider_native' AND target_id IS NULL AND provider_code IS NOT NULL AND native_key IS NOT NULL)
        )
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_safety_denylist_target_id
        ON safety_denylist (target_id)
        WHERE scope = 'id';

      CREATE UNIQUE INDEX IF NOT EXISTS idx_safety_denylist_provider_native
        ON safety_denylist (provider_code, native_key)
        WHERE scope = 'provider_native';

      CREATE INDEX IF NOT EXISTS idx_safety_denylist_active
        ON safety_denylist (active, scope);

      CREATE TABLE IF NOT EXISTS safety_denylist_audit (
        audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
        denylist_id TEXT NOT NULL REFERENCES safety_denylist(id) ON DELETE RESTRICT,
        action TEXT NOT NULL CHECK (action IN ('created', 'updated', 'removed', 'restored')),
        reason_code TEXT NOT NULL,
        note TEXT,
        actor TEXT NOT NULL,
        occurred_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_safety_denylist_audit_entry
        ON safety_denylist_audit (denylist_id, occurred_at);

      CREATE TRIGGER IF NOT EXISTS trg_safety_denylist_audit_no_update
      BEFORE UPDATE ON safety_denylist_audit
      BEGIN
        SELECT RAISE(ABORT, 'safety_denylist_audit is append-only');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_safety_denylist_audit_no_delete
      BEFORE DELETE ON safety_denylist_audit
      BEGIN
        SELECT RAISE(ABORT, 'safety_denylist_audit is append-only');
      END;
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
