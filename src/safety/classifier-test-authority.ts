// Test-only authority entry point (Phase 5 Option 1, AT-47).
// NEVER import or re-export this module from production barrels
// (src/safety/index.ts, src/providers/index.ts, src/index.ts) or authority-runtime.ts.

import {
  createHostBoundSafetyAuthority,
  type ContentSafetyGateOptions,
  type HostAuthorizedSafetyGate,
  type HostBoundEvaluationOutcome,
  type HostBoundSafetyEvaluator,
  type HostEvaluationProvenance,
  type HostOperationContext,
} from "./classifier.js";

export type {
  ContentSafetyGateOptions,
  HostAuthorizedSafetyGate,
  HostBoundEvaluationOutcome,
  HostBoundSafetyEvaluator,
  HostEvaluationProvenance,
  HostOperationContext,
};

export function createSafetyGateWithHostAuthority(
  options: ContentSafetyGateOptions = {},
): HostAuthorizedSafetyGate {
  return createHostBoundSafetyAuthority(options);
}
