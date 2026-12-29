import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DatabaseError } from "../utils/errors.js";
import {
  applyMigrations,
  getCurrentSchemaVersion,
  MIGRATIONS,
  type Migration,
} from "./migrations.js";

export const DATABASE_FILENAME = "app.db";
const DEFAULT_BUSY_TIMEOUT_MS = 5_000;

export interface OpenDatabaseOptions {
  readonly dataDir?: string;
  readonly filename?: string;
  readonly dbPath?: string;
  readonly migrations?: readonly Migration[];
  readonly now?: () => Date;
}

export interface AppDatabase {
  readonly isInMemory: boolean;
  readonly isOpen: () => boolean;
  readonly getSchemaVersion: () => number;
  readonly runInTransaction: <T>(fn: () => T) => T;
  readonly connection: () => DatabaseSync;
  close(): void;
}

export function resolveDatabasePath(
  dataDir: string,
  filename = DATABASE_FILENAME,
): string {
  if (dataDir.includes("\0") || filename.includes("\0")) {
    throw new DatabaseError("Invalid database path.");
  }
  const resolvedDir = path.resolve(dataDir);
  return path.join(resolvedDir, filename);
}

export function toSafeDatabaseError(
  error: unknown,
  message = "Database operation failed.",
): DatabaseError {
  if (error instanceof DatabaseError) {
    return error;
  }
  return new DatabaseError(message, error);
}

export function openDatabase(options: OpenDatabaseOptions = {}): AppDatabase {
  const isInMemory = options.dbPath === ":memory:";
  const targetPath =
    options.dbPath !== undefined
      ? options.dbPath
      : resolveDatabasePath(
          options.dataDir ?? "./data",
          options.filename ?? DATABASE_FILENAME,
        );

  if (!isInMemory) {
    if (targetPath.includes("\0")) {
      throw new DatabaseError("Invalid database path.");
    }
    const parentDir = path.dirname(path.resolve(targetPath));
    try {
      fs.mkdirSync(parentDir, { recursive: true });
    } catch (error: unknown) {
      throw new DatabaseError("Failed to prepare database directory.", error);
    }
  }

  let db: DatabaseSync | undefined;
  let closed = false;

  try {
    db = new DatabaseSync(targetPath, {
      enableForeignKeyConstraints: true,
      enableDoubleQuotedStringLiterals: false,
      allowExtension: false,
    });

    db.exec(`PRAGMA busy_timeout = ${DEFAULT_BUSY_TIMEOUT_MS};`);
    db.exec("PRAGMA foreign_keys = ON;");
    if (!isInMemory) {
      db.exec("PRAGMA journal_mode = WAL;");
    }
    // FULL ensures committed safety_denylist and audit writes survive OS crashes/power loss under WAL.
    db.exec("PRAGMA synchronous = FULL;");
    db.exec("PRAGMA temp_store = MEMORY;");

    applyMigrations(
      db,
      options.migrations ?? MIGRATIONS,
      options.now ?? (() => new Date()),
    );
  } catch (error: unknown) {
    if (db !== undefined) {
      try {
        db.close();
      } catch {
        // Ignore close error while surfacing original initialization failure.
      }
    }
    throw toSafeDatabaseError(error, "Failed to initialize database.");
  }

  const activeDb = db;

  function ensureOpen(): DatabaseSync {
    if (closed) {
      throw new DatabaseError("Database connection is closed.");
    }
    return activeDb;
  }

  function runInTransaction<T>(fn: () => T): T {
    const conn = ensureOpen();
    conn.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      conn.exec("COMMIT");
      return result;
    } catch (error: unknown) {
      try {
        conn.exec("ROLLBACK");
      } catch {
        // Preserve original error if rollback fails.
      }
      throw error;
    }
  }

  return {
    isInMemory,
    isOpen: () => !closed,
    getSchemaVersion: () => {
      try {
        return getCurrentSchemaVersion(ensureOpen());
      } catch (error: unknown) {
        throw toSafeDatabaseError(error, "Failed to read schema version.");
      }
    },
    runInTransaction,
    connection: ensureOpen,
    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      try {
        activeDb.close();
      } catch (error: unknown) {
        throw toSafeDatabaseError(error, "Failed to close database.");
      }
    },
  };
}
