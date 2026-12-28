// M1 minimal fail-closed safety boundary stub ONLY.
// Full multi-signal classifier, blocklists, and manual denylist belong to M3.

export type SafetyDecision = "ALLOW" | "REJECT" | "UNKNOWN";

export type SafetyBoundary =
  | "catalog"
  | "search"
  | "metadata"
  | "episodes"
  | "streams";

export interface SafetyEvaluationInput {
  readonly boundary: SafetyBoundary;
  readonly id?: string;
}

export interface SafetyGate {
  evaluate(input: SafetyEvaluationInput): SafetyDecision;
}

export function createFailClosedSafetyGate(): SafetyGate {
  return {
    evaluate(_input: SafetyEvaluationInput): SafetyDecision {
      return "UNKNOWN";
    },
  };
}

export function isSafetyAllowed(decision: SafetyDecision): boolean {
  return decision === "ALLOW";
}
