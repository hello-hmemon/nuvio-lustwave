import assert from "node:assert/strict";
import test from "node:test";
import { ValidationError } from "../dist/utils/errors.js";
import { assertValidAddonId, isValidAddonId } from "../dist/utils/id-boundary.js";
import { createEmptyProviderRegistry } from "../dist/providers/index.js";
import {
  createFailClosedSafetyGate,
  isSafetyAllowed,
} from "../dist/utils/safety-boundary.js";

test("id-boundary accepts safe lw: identifiers", () => {
  assert.equal(assertValidAddonId("lw:v1:hv:s_abc123"), "lw:v1:hv:s_abc123");
  assert.equal(
    assertValidAddonId("lw:v1:hv:abc.def~1-2:s1:e1"),
    "lw:v1:hv:abc.def~1-2:s1:e1",
  );
  assert.equal(isValidAddonId("lw:test:1"), true);
});

test("id-boundary rejects malformed, non-lw:, traversal, URL, and oversized IDs", () => {
  const invalidIds = [
    "",
    "lw:",
    "tt123456",
    "tmdb:1",
    "lw:../etc/passwd",
    "lw:a/b",
    "lw:a\\b",
    "lw:a%2fb",
    "lw:has space",
    "lw:bad\nid",
    "lw:https://evil.test",
    `lw:${"a".repeat(160)}`,
  ];

  for (const id of invalidIds) {
    assert.throws(() => assertValidAddonId(id), ValidationError);
    assert.equal(isValidAddonId(id), false);
  }
});

test("default SafetyGate stub is strictly fail-closed (UNKNOWN)", () => {
  const gate = createFailClosedSafetyGate();
  for (const boundary of [
    "catalog",
    "search",
    "metadata",
    "episodes",
    "streams",
  ]) {
    const decision = gate.evaluate({ boundary, id: "lw:v1:test:1" });
    assert.equal(decision, "UNKNOWN");
    assert.equal(isSafetyAllowed(decision), false);
  }
  assert.equal(isSafetyAllowed("REJECT"), false);
  assert.equal(isSafetyAllowed("ALLOW"), true);
});

test("default M1 provider registry is empty", () => {
  const registry = createEmptyProviderRegistry();
  assert.deepEqual(registry.list(), []);
  assert.equal(registry.get("hentaverse"), undefined);
});
