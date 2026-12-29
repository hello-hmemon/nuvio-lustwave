import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openDatabase } from "../dist/db/database.js";
import { createIdMappingRepository } from "../dist/db/id-mapping-repository.js";
import { LATEST_SCHEMA_VERSION, MIGRATIONS } from "../dist/db/migrations.js";
import { createSafetyDenylistRepository } from "../dist/db/safety-denylist-repository.js";
import { ValidationError } from "../dist/utils/errors.js";
import { buildEpisodeId } from "../dist/utils/id-codec.js";
import { createLogger } from "../dist/utils/logger.js";

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "nuvio-lw-m3-"));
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

test("v1 to v2 migration preserves existing M2 id_mappings rows and adds denylist tables", () => {
  const tempRoot = createTempDir();
  const dataDir = path.join(tempRoot, "data");
  let db1;
  try {
    db1 = openDatabase({ dataDir, migrations: MIGRATIONS.slice(0, 1) });
    assert.equal(db1.getSchemaVersion(), 1);
    const idRepo1 = createIdMappingRepository(db1);
    const created = idRepo1.saveOrGetSeriesMapping({
      providerCode: "hv",
      nativeKey: "existing-series",
      safetyStatus: "ALLOW",
      safetyEvaluatedAt: "2026-12-29T00:00:00.000Z",
    });
    db1.close();

    // Reopen with full migrations (v2 additive migration)
    const db2 = openDatabase({ dataDir });
    try {
      assert.equal(db2.getSchemaVersion(), LATEST_SCHEMA_VERSION);
      assert.equal(LATEST_SCHEMA_VERSION, 2);
      const idRepo2 = createIdMappingRepository(db2);
      assert.deepEqual(idRepo2.getById(created.mapping.id), created.mapping);

      const denyRepo = createSafetyDenylistRepository(db2);
      assert.equal(denyRepo.countActiveEntries(), 0);
    } finally {
      db2.close();
    }
  } finally {
    db1?.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("denylist CRUD, soft-remove, restore, append-only audit, id_mappings sync, and restart persistence", () => {
  const tempRoot = createTempDir();
  const dataDir = path.join(tempRoot, "data");
  const logs = createLogBuffer();
  const logger = createLogger({
    level: "info",
    version: "0.1.0",
    stdout: logs.sink,
    stderr: logs.sink,
  });

  let step = 0;
  const steppingNow = () => new Date(Date.parse("2026-12-29T00:00:00.000Z") + (step++) * 1000);

  let db1;
  try {
    db1 = openDatabase({ dataDir, now: steppingNow });
    const idRepo = createIdMappingRepository(db1, logger, steppingNow);
    const denyRepo = createSafetyDenylistRepository(db1, logger, steppingNow);

    const saved = idRepo.saveOrGetSeriesMapping({
      providerCode: "hv",
      nativeKey: "series-secret-native",
      safetyStatus: "ALLOW",
      safetyEvaluatedAt: "2026-12-29T00:00:00.000Z",
    });
    const seriesId = saved.mapping.id;
    const episodeId = buildEpisodeId("hv", "series-secret-native", 1, 2);

    // Create denylist entry by series ID -> syncs id_mappings to REJECT
    const created = denyRepo.addOrUpdateEntry({
      target: { id: seriesId },
      reasonCode: "age_ambiguity",
      note: "sensitive operator review note",
      actor: "reviewer-1",
    });
    assert.equal(created.action, "created");
    assert.equal(created.entry.active, true);
    assert.equal(denyRepo.countActiveEntries(), 1);
    assert.equal(idRepo.getById(seriesId)?.safetyStatus, "REJECT");

    // Matches both series ID and child episode ID
    assert.equal(denyRepo.findActiveMatch({ id: seriesId })?.id, created.entry.id);
    assert.equal(denyRepo.findActiveMatch({ id: episodeId })?.id, created.entry.id);

    // Duplicate upsert updates in place and keeps audit history
    const updated = denyRepo.addOrUpdateEntry({
      target: { id: seriesId },
      reasonCode: "minor_risk",
      note: "updated note",
      actor: "reviewer-2",
    });
    assert.equal(updated.action, "updated");
    assert.equal(updated.entry.id, created.entry.id);
    assert.equal(denyRepo.countActiveEntries(), 1);

    // Remove soft-deletes AND sets id_mappings safetyStatus to UNKNOWN (NEVER ALLOW)
    const removed = denyRepo.removeEntry({
      target: { id: seriesId },
      actor: "reviewer-3",
    });
    assert.equal(removed?.active, false);
    assert.equal(denyRepo.countActiveEntries(), 0);
    assert.equal(denyRepo.findActiveMatch({ id: seriesId }), undefined);
    assert.equal(idRepo.getById(seriesId)?.safetyStatus, "UNKNOWN");

    // Removing again returns undefined cleanly
    assert.equal(denyRepo.removeEntry({ entryId: created.entry.id }), undefined);

    // Re-adding inactive target restores same entry and preserves audit chain
    const restored = denyRepo.addOrUpdateEntry({
      target: { id: seriesId },
      reasonCode: "manual_override",
      actor: "reviewer-4",
    });
    assert.equal(restored.action, "restored");
    assert.equal(restored.entry.id, created.entry.id);
    assert.equal(idRepo.getById(seriesId)?.safetyStatus, "REJECT");

    // Also test provider+nativeKey scope with SQLi-shaped native key
    const sqliNative = "k' OR '1'='1'; DROP TABLE safety_denylist; --";
    const nativeDeny = denyRepo.addOrUpdateEntry({
      target: { providerCode: "HV", nativeKey: `${sqliNative}/` },
      reasonCode: "source_violation",
    });
    assert.equal(nativeDeny.action, "created");
    assert.equal(
      denyRepo.findActiveMatch({ providerCode: "hv", nativeKey: sqliNative })?.id,
      nativeDeny.entry.id,
    );

    const audit = denyRepo.getAuditHistory(created.entry.id);
    assert.deepEqual(
      audit.map((a) => a.action),
      ["created", "updated", "removed", "restored"],
    );

    // Verify no raw notes or native keys leaked into logs
    const joinedLogs = logs.lines.join("");
    assert.equal(joinedLogs.includes("sensitive operator review note"), false);
    assert.equal(joinedLogs.includes("updated note"), false);
    assert.equal(joinedLogs.includes("series-secret-native"), false);
    assert.equal(joinedLogs.includes(sqliNative), false);

    db1.close();

    // Restart survival verification
    const db2 = openDatabase({ dataDir });
    try {
      const denyRepo2 = createSafetyDenylistRepository(db2);
      assert.equal(denyRepo2.countActiveEntries(), 2);
      assert.equal(denyRepo2.findActiveMatch({ id: seriesId })?.id, created.entry.id);
      assert.equal(denyRepo2.getAuditHistory(created.entry.id).length, 4);
    } finally {
      db2.close();
    }
  } finally {
    db1?.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("denylist enforces validation, FK restrict on audit rows, and CHECK constraints", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  try {
    const denyRepo = createSafetyDenylistRepository(db);

    assert.throws(
      () =>
        denyRepo.addOrUpdateEntry({
          target: { id: "tt123456" },
          reasonCode: "manual_review",
        }),
      ValidationError,
    );
    assert.throws(
      () =>
        denyRepo.addOrUpdateEntry({
          target: { providerCode: "hv", nativeKey: "https://example.com/bad" },
          reasonCode: "manual_review",
        }),
      ValidationError,
    );
    assert.throws(
      () =>
        denyRepo.addOrUpdateEntry({
          target: { providerCode: "hv", nativeKey: "ok-key" },
          reasonCode: "BAD REASON WITH SPACES!",
        }),
      ValidationError,
    );
    assert.throws(
      () =>
        denyRepo.addOrUpdateEntry({
          target: { providerCode: "hv", nativeKey: "ok-key" },
          reasonCode: "manual_review",
          note: "x".repeat(501),
        }),
      ValidationError,
    );

    const entry = denyRepo.addOrUpdateEntry({
      target: { providerCode: "hv", nativeKey: "fk-check" },
      reasonCode: "manual_review",
    }).entry;

    // ON DELETE RESTRICT prevents silently wiping audited denylist rows
    assert.throws(() => {
      db.connection()
        .prepare("DELETE FROM safety_denylist WHERE id = ?")
        .run(entry.id);
    });

    // Scope CHECK constraint rejects inconsistent columns
    assert.throws(() => {
      db.connection()
        .prepare(
          `INSERT INTO safety_denylist (
             id, scope, target_id, provider_code, native_key,
             reason_code, active, created_at, updated_at
           ) VALUES (?, 'id', NULL, 'hv', 'bad', 'test', 1, '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z')`,
        )
        .run("bad-scope-row");
    });

    // Finding #11: direct SQL UPDATE / DELETE on audit rows is blocked by triggers
    const auditRows = denyRepo.getAuditHistory(entry.id);
    assert.equal(auditRows.length, 1);
    assert.throws(() => {
      db.connection()
        .prepare("UPDATE safety_denylist_audit SET reason_code = 'tampered' WHERE audit_id = ?")
        .run(auditRows[0].auditId);
    });
    assert.throws(() => {
      db.connection()
        .prepare("DELETE FROM safety_denylist_audit WHERE audit_id = ?")
        .run(auditRows[0].auditId);
    });

    // Finding #11: invalid removeEntry.entryId fails with ValidationError
    for (const badEntryId of ["", "   ", "bad\0id", 12345]) {
      assert.throws(
        () => denyRepo.removeEntry({ entryId: badEntryId }),
        ValidationError,
      );
    }
  } finally {
    db.close();
  }
});

test("removing one denylist scope keeps id_mappings REJECT while another active scope still applies", () => {
  const db = openDatabase({ dbPath: ":memory:" });
  try {
    const idRepo = createIdMappingRepository(db);
    const denyRepo = createSafetyDenylistRepository(db);

    const saved = idRepo.saveOrGetSeriesMapping({
      providerCode: "hv",
      nativeKey: "dual-scope-series",
      safetyStatus: "ALLOW",
    });
    const seriesId = saved.mapping.id;

    // Deny under BOTH id and provider_native scopes
    denyRepo.addOrUpdateEntry({
      target: { id: seriesId },
      reasonCode: "manual_review",
    });
    denyRepo.addOrUpdateEntry({
      target: { providerCode: "hv", nativeKey: "dual-scope-series" },
      reasonCode: "source_violation",
    });
    assert.equal(idRepo.getById(seriesId)?.safetyStatus, "REJECT");

    // Removing id scope alone MUST keep safety_status = 'REJECT' because provider_native is still active
    denyRepo.removeEntry({ target: { id: seriesId } });
    assert.equal(idRepo.getById(seriesId)?.safetyStatus, "REJECT");
    assert.equal(denyRepo.countActiveEntries(), 1);

    // Removing final active scope downgrades to UNKNOWN (NEVER ALLOW)
    denyRepo.removeEntry({
      target: { providerCode: "hv", nativeKey: "dual-scope-series" },
    });
    assert.equal(idRepo.getById(seriesId)?.safetyStatus, "UNKNOWN");
    assert.equal(denyRepo.countActiveEntries(), 0);
  } finally {
    db.close();
  }
});
