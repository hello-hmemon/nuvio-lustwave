import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openDatabase, resolveDatabasePath } from "../dist/db/database.js";
import { createIdMappingRepository } from "../dist/db/id-mapping-repository.js";
import {
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  applyMigrations,
} from "../dist/db/migrations.js";
import {
  DatabaseError,
  IdCollisionError,
  ValidationError,
  toSafeHttpError,
} from "../dist/utils/errors.js";
import { buildEpisodeId, buildSeriesId, deriveContentKey } from "../dist/utils/id-codec.js";
import { createLogger } from "../dist/utils/logger.js";
import { createShutdownController } from "../dist/utils/shutdown.js";

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "nuvio-lw-m2-"));
}

function createLogBuffer() {
  const lines = [];
  return {
    lines,
    sink: {
      write(chunk) {
        lines.push(chunk);
      },
    },
  };
}

test("openDatabase creates dataDir, applies schema v1 deterministically, and persists across restarts", () => {
  const tempRoot = createTempDir();
  const nestedDataDir = path.join(tempRoot, "nested", "data");
  const expectedDbPath = path.join(nestedDataDir, "app.db");
  assert.equal(resolveDatabasePath(nestedDataDir), expectedDbPath);

  const fixedNow = () => new Date("2026-12-29T00:00:00.000Z");

  let db1;
  try {
    db1 = openDatabase({ dataDir: nestedDataDir, now: fixedNow });
    assert.equal(fs.existsSync(expectedDbPath), true);
    assert.equal(db1.isOpen(), true);
    assert.equal(db1.isInMemory, false);
    assert.equal(db1.getSchemaVersion(), LATEST_SCHEMA_VERSION);
    // L5: PRAGMA synchronous = FULL (2) ensures denylist durability under WAL
    const syncRow = db1.connection().prepare("PRAGMA synchronous").get();
    assert.equal(syncRow?.synchronous, 2);

    const repo1 = createIdMappingRepository(db1, undefined, fixedNow);
    const saved = repo1.saveOrGetSeriesMapping({
      providerCode: "HV",
      nativeKey: "series-1001/",
    });
    assert.equal(saved.status, "created");
    assert.equal(saved.mapping.providerCode, "hv");
    assert.equal(saved.mapping.nativeKey, "series-1001");
    assert.equal(saved.mapping.safetyStatus, "UNKNOWN");
    assert.equal(saved.mapping.safetyEvaluatedAt, null);
    assert.equal(saved.mapping.schemaVersion, "v1");

    db1.close();
    assert.equal(db1.isOpen(), false);
    // close() is idempotent
    db1.close();
    assert.throws(() => db1.getSchemaVersion(), DatabaseError);

    // Reopen existing DB: migration is idempotent and record survives restart
    const db2 = openDatabase({ dataDir: nestedDataDir, now: fixedNow });
    try {
      assert.equal(db2.getSchemaVersion(), LATEST_SCHEMA_VERSION);
      const repo2 = createIdMappingRepository(db2, undefined, fixedNow);
      assert.equal(repo2.countMappings(), 1);
      const reloaded = repo2.getById(saved.mapping.id);
      assert.deepEqual(reloaded, saved.mapping);

      // Episode ID resolves parent series mapping
      const epId = buildEpisodeId("hv", "series-1001", 1, 3);
      assert.deepEqual(repo2.getById(epId), saved.mapping);
    } finally {
      db2.close();
    }
  } finally {
    db1?.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("migrations roll back failed SQL and refuse newer schema versions", () => {
  const v1Only = MIGRATIONS.slice(0, 1);
  const db = openDatabase({ dbPath: ":memory:", migrations: v1Only });
  try {
    assert.equal(db.getSchemaVersion(), 1);
    assert.throws(
      () =>
        applyMigrations(db.connection(), [
          ...v1Only,
          {
            version: 2,
            name: "002_broken",
            sql: "CREATE TABLE partial_ok (id INTEGER); THIS IS INVALID SQL;",
          },
        ]),
      DatabaseError,
    );
    assert.equal(db.getSchemaVersion(), 1);

    const tables = db
      .connection()
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'partial_ok'",
      )
      .all();
    assert.equal(tables.length, 0);

    // Upgrade v1 -> latest (v2) succeeds cleanly
    const upgradedVersion = applyMigrations(db.connection(), MIGRATIONS);
    assert.equal(upgradedVersion, LATEST_SCHEMA_VERSION);
    assert.equal(db.getSchemaVersion(), LATEST_SCHEMA_VERSION);

    // Simulate a database migrated by a newer server version
    db.connection()
      .prepare(
        "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
      )
      .run(99, "future_migration", "2027-01-01T00:00:00.000Z");

    assert.throws(
      () => applyMigrations(db.connection()),
      DatabaseError,
    );

    // Invalid migration ordering fails cleanly
    assert.throws(
      () =>
        applyMigrations(db.connection(), [
          { version: 2, name: "two", sql: "SELECT 1;" },
          { version: 1, name: "one", sql: "SELECT 1;" },
        ]),
      DatabaseError,
    );
  } finally {
    db.close();
  }
});

test("repository handles idempotent reuse, collision refusal, and duplicate native key safely", () => {
  const logs = createLogBuffer();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout: logs.sink,
    stderr: logs.sink,
  });
  const db = openDatabase({ dbPath: ":memory:" });
  try {
    const repo = createIdMappingRepository(db, logger);

    const first = repo.saveOrGetSeriesMapping({
      providerCode: "hv",
      nativeKey: "alpha",
    });
    const second = repo.saveOrGetSeriesMapping({
      providerCode: " HV ",
      nativeKey: " alpha/ ",
    });
    assert.equal(first.status, "created");
    assert.equal(second.status, "existing");
    assert.deepEqual(second.mapping, first.mapping);

    // Mismatched ID/nativeKey association is rejected before any write
    assert.throws(
      () =>
        repo.registerExplicitMapping({
          id: first.mapping.id,
          providerCode: "hv",
          nativeKey: "beta",
        }),
      ValidationError,
    );
    assert.throws(
      () =>
        repo.registerExplicitMapping({
          id: "lw:v1:hv:s_deadbeefdeadbeefdeadbeef",
          providerCode: "hv",
          nativeKey: "alpha",
        }),
      ValidationError,
    );
    assert.deepEqual(repo.getById(first.mapping.id), first.mapping);

    // Provider code mismatch with ID prefix is rejected
    assert.throws(
      () =>
        repo.registerExplicitMapping({
          id: "lw:v1:hv:s_1234567890abcdef12345678",
          providerCode: "other",
          nativeKey: "gamma",
        }),
      ValidationError,
    );

    // Collision refusal remains unchanged for a tampered mapping row
    // (out-of-band DB tampering; ordinary operations cannot produce this state)
    const insertTampered = db.connection().prepare(
      `INSERT INTO id_mappings (
         id, provider_code, native_key, schema_version,
         safety_status, safety_evaluated_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const tamperedId = buildSeriesId("hv", "gamma");
    insertTampered.run(
      tamperedId,
      "hv",
      "not-gamma",
      "v1",
      "UNKNOWN",
      null,
      "2026-12-29T00:00:00.000Z",
      "2026-12-29T00:00:00.000Z",
    );
    assert.throws(
      () =>
        repo.registerExplicitMapping({
          id: tamperedId,
          providerCode: "hv",
          nativeKey: "gamma",
        }),
      IdCollisionError,
    );

    // Duplicate native key mapped to a different ID remains refused
    const duplicateNative = "delta";
    insertTampered.run(
      "lw:v1:hv:s_feedfacefeedfacefeedface",
      "hv",
      duplicateNative,
      "v1",
      "UNKNOWN",
      null,
      "2026-12-29T00:00:00.000Z",
      "2026-12-29T00:00:00.000Z",
    );
    assert.throws(
      () =>
        repo.registerExplicitMapping({
          id: buildSeriesId("hv", duplicateNative),
          providerCode: "hv",
          nativeKey: duplicateNative,
        }),
      IdCollisionError,
    );
    assert.deepEqual(
      repo.getByProviderAndNativeKey("hv", "alpha"),
      first.mapping,
    );

    const joinedLogs = logs.lines.join("");
    assert.ok(joinedLogs.includes("id_mapping_collision_detected"));
    assert.ok(joinedLogs.includes("id_mapping_duplicate_native_key"));
  } finally {
    db.close();
  }
});

test("registerExplicitMapping requires exact ID/providerCode/nativeKey integrity", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  try {
    const repo = createIdMappingRepository(db);
    const nativeKey = "series-alpha";
    const correctId = buildSeriesId("hv", nativeKey);

    // Correct ID + correct nativeKey => accepted
    const created = repo.registerExplicitMapping({
      id: correctId,
      providerCode: "hv",
      nativeKey,
      safetyStatus: "ALLOW",
    });
    assert.equal(created.status, "created");
    assert.equal(created.mapping.id, correctId);
    assert.equal(created.mapping.providerCode, "hv");
    assert.equal(created.mapping.nativeKey, nativeKey);
    assert.equal(created.mapping.safetyStatus, "ALLOW");

    // Re-registering the same valid triple is idempotent (existing, unchanged)
    const existing = repo.registerExplicitMapping({
      id: correctId,
      providerCode: "hv",
      nativeKey,
    });
    assert.equal(existing.status, "existing");
    assert.deepEqual(existing.mapping, created.mapping);
    assert.equal(repo.countMappings(), 1);

    // ID derived from A + nativeKey B => rejected
    assert.throws(
      () =>
        repo.registerExplicitMapping({
          id: correctId,
          providerCode: "hv",
          nativeKey: "series-beta",
        }),
      ValidationError,
    );

    // Fabricated ID for the given nativeKey => rejected
    assert.throws(
      () =>
        repo.registerExplicitMapping({
          id: "lw:v1:hv:s_deadbeefdeadbeefdeadbeef",
          providerCode: "hv",
          nativeKey: "series-beta",
        }),
      ValidationError,
    );

    // Wrong providerCode => rejected
    assert.throws(
      () =>
        repo.registerExplicitMapping({
          id: correctId,
          providerCode: "other",
          nativeKey,
        }),
      ValidationError,
    );

    // Rejected attempts never create rows or alter the existing mapping
    assert.equal(repo.countMappings(), 1);
    assert.deepEqual(repo.getById(correctId), created.mapping);

    // Canonicalization edge cases: trimmed/slash-canonicalized inputs resolve
    // to the same derived ID and are accepted as the existing mapping
    const canonical = repo.registerExplicitMapping({
      id: correctId,
      providerCode: " HV ",
      nativeKey: " series-alpha/ ",
    });
    assert.equal(canonical.status, "existing");
    assert.deepEqual(canonical.mapping, created.mapping);
    assert.equal(buildSeriesId("hv", "series-alpha//"), correctId);

    // Non-canonical content key casing cannot be smuggled via a valid ID string
    const upperContentKey = deriveContentKey("hv", nativeKey).toUpperCase();
    assert.throws(
      () =>
        repo.registerExplicitMapping({
          id: `lw:v1:hv:${upperContentKey}`,
          providerCode: "hv",
          nativeKey,
        }),
      ValidationError,
    );

    // Episode IDs are never valid primary mappings
    const epId = buildEpisodeId("hv", nativeKey, 1, 1);
    assert.throws(
      () =>
        repo.registerExplicitMapping({
          id: epId,
          providerCode: "hv",
          nativeKey,
        }),
      ValidationError,
    );
  } finally {
    db.close();
  }
});

test("repository uses parameterized SQL, enforces CHECK constraint, and updates safety status", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  try {
    const repo = createIdMappingRepository(db);
    const sqliNativeKey = "x' OR '1'='1'; DROP TABLE id_mappings; --";
    const created = repo.saveOrGetSeriesMapping({
      providerCode: "hv",
      nativeKey: sqliNativeKey,
    });
    assert.equal(created.mapping.nativeKey, sqliNativeKey);
    assert.equal(repo.countMappings(), 1);
    assert.deepEqual(
      repo.getByProviderAndNativeKey("hv", sqliNativeKey),
      created.mapping,
    );

    const allowed = repo.updateSafetyStatus(
      created.mapping.id,
      "ALLOW",
      "2026-12-29T01:00:00.000Z",
    );
    assert.equal(allowed?.safetyStatus, "ALLOW");
    assert.equal(allowed?.safetyEvaluatedAt, "2026-12-29T01:00:00.000Z");

    const resetUnknown = repo.updateSafetyStatus(created.mapping.id, "UNKNOWN");
    assert.equal(resetUnknown?.safetyStatus, "UNKNOWN");
    assert.equal(resetUnknown?.safetyEvaluatedAt, null);

    // Missing ID returns undefined
    const missingId = buildSeriesId("hv", "does-not-exist");
    assert.equal(repo.updateSafetyStatus(missingId, "REJECT"), undefined);

    // SQLite CHECK constraint rejects invalid safety_status directly
    assert.throws(() => {
      db.connection()
        .prepare(
          `INSERT INTO id_mappings (
             id, provider_code, native_key, schema_version,
             safety_status, safety_evaluated_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "lw:v1:hv:s_aaaaaaaaaaaaaaaaaaaaaaaa",
          "hv",
          "bad-status",
          "v1",
          "MAYBE",
          null,
          "2026-12-29T00:00:00.000Z",
          "2026-12-29T00:00:00.000Z",
        );
    });

    // Safe HTTP error mapping strips internal details
    const normalized = toSafeHttpError(
      new DatabaseError("sqlite failure C:\\secret\\app.db", new Error("raw SQL")),
      "req-db-1",
    );
    assert.equal(normalized.httpStatus, 500);
    assert.equal(JSON.stringify(normalized.envelope).includes("secret"), false);
    assert.equal(JSON.stringify(normalized.envelope).includes("SQL"), false);
  } finally {
    db.close();
  }
});

test("shutdown controller runs onShutdown cleanup and escalates exit code on cleanup failure", async () => {
  const logs = createLogBuffer();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout: logs.sink,
    stderr: logs.sink,
  });
  const server = http.createServer((_req, res) => res.end("ok"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  const db = openDatabase({ dbPath: ":memory:" });
  const exitCodes = [];
  const controller = createShutdownController({
    server,
    logger,
    drainTimeoutMs: 500,
    exitFn: (code) => exitCodes.push(code),
    onShutdown: () => db.close(),
  });

  await controller.shutdown("SIGTERM", 0);
  assert.equal(db.isOpen(), false);
  assert.deepEqual(exitCodes, [0]);

  // Failing cleanup escalates exit code to 1 without skipping exitFn
  const failLogs = createLogBuffer();
  const failLogger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout: failLogs.sink,
    stderr: failLogs.sink,
  });
  const failExitCodes = [];
  const failController = createShutdownController({
    server: http.createServer(),
    logger: failLogger,
    exitFn: (code) => failExitCodes.push(code),
    onShutdown: () => {
      throw new Error("cleanup failed");
    },
  });

  await failController.shutdown("SIGTERM", 0);
  assert.deepEqual(failExitCodes, [1]);
  assert.ok(failLogs.lines.join("").includes("shutdown_cleanup_error"));
});
