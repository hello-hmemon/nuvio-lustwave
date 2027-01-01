import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../dist/db/database.js";
import { createLogger } from "../dist/utils/logger.js";
import { createM4FixtureComposition, M4_FIXTURE_PROVIDER_CODE } from "../dist/providers/m4-composition.js";

test("m4 wave1: fixture registration and capabilities", () => {
  const db = openDatabase({ dataDir: "./.tmp-m4" });
  const logger = createLogger({ level: "error", version: "0.1.0" });
  const comp = createM4FixtureComposition(db, logger);
  const ctx = comp.registry.resolveTrustedProviderContext(M4_FIXTURE_PROVIDER_CODE);
  assert.ok(ctx);
  assert.equal(ctx.trustedCode, M4_FIXTURE_PROVIDER_CODE);
  assert.ok(ctx.capabilities.has("catalog"));
  assert.ok(ctx.capabilities.has("metadata"));
  assert.ok(ctx.capabilities.has("episodes"));
  assert.ok(ctx.capabilities.has("streams"));
  db.close();
});

test("m4 wave1: production defaults empty", async () => {
  const { createEmptyProviderRegistry } = await import("../dist/providers/index.js");
  const reg = createEmptyProviderRegistry();
  assert.equal(reg.list().length, 0);
  assert.equal(reg.get("fixture"), undefined);
});
