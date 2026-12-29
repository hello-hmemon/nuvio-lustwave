import { normalizeTextForSafety } from "./dist/safety/text-normalizer.js";

const ITERATIONS = 100;
const EIGHT_K = 8000;

function makeOrdinaryText(len) {
  const base = "The quick brown fox jumps over the lazy dog. ";
  const reps = Math.ceil(len / base.length);
  return (base.repeat(reps)).slice(0, len);
}

function makeRepeatedPattern(len) {
  const pattern = "night lounge night lounge ";
  const reps = Math.ceil(len / pattern.length);
  return (pattern.repeat(reps)).slice(0, len);
}

function makeAdversarialObfuscation(len) {
  const parts = [];
  const homoglyph = "\u043e\u043b\u0438";
  const leet = "l0l1d";
  let i = 0;
  while (parts.join(" ").length < len) {
    const r = i % 3;
    if (r === 0) parts.push(homoglyph);
    else if (r === 1) parts.push(leet);
    else parts.push("l o l i");
    i += 1;
  }
  return parts.join(" ").slice(0, len);
}

function makeSplitWordText() {
  return "a l i t t l e g i r l lo l i d school";
}

function makeHomoglyphText() {
  return "\u043e\u043b\u0438 \u043a\u043b\u0443\u0431 \u0441\u0435\u0440\u0438\u044f";
}

function makeBenignControls() {
  return "LOL I can't believe it worked. Night lounge is open late.";
}

const testInputs = [
  { name: "ordinary-8k", text: makeOrdinaryText(EIGHT_K), desc: "8 KB regular ASCII text", expectOk: true },
  { name: "repeated-pattern-8k", text: makeRepeatedPattern(EIGHT_K), desc: "8 KB repeated phrase pattern", expectOk: true },
  { name: "adversarial-8k", text: makeAdversarialObfuscation(EIGHT_K), desc: "8 KB adversarial obfuscation mix", expectOk: false, expectReason: "complexity" },
  { name: "split-word", text: makeSplitWordText(), desc: "split-word with chars separated", expectOk: true },
  { name: "homoglyph", text: makeHomoglyphText(), desc: "Cyrillic homoglyph text", expectOk: true },
  { name: "benign-controls", text: makeBenignControls(), desc: "benign control phrases", expectOk: true },
];

function median(arr) {
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return sorted[mid];
}

function checkExpected(label, result, expect) {
  if (expect.expectOk) {
    if (!result.ok) {
      return `${label}: expected ok=true, got reason=${result.reason}`;
    }
    return null;
  }
  if (result.ok) {
    return `${label}: expected ok=false, got ok=true`;
  }
  if (result.reason !== expect.expectReason) {
    return `${label}: expected reason=${expect.expectReason}, got reason=${result.reason}`;
  }
  return null;
}

async function run() {
  const failures = [];

  console.log("=== Text Normalizer Benchmark ===");
  console.log(`Input length: ${EIGHT_K} chars (for 8 KB inputs)`);
  console.log(`Iterations per input: ${ITERATIONS}`);
  console.log(`Node.js: ${process.version} on ${process.platform}`);
  console.log("");

  for (const input of testInputs) {
    const times = [];
    let lastResult = null;
    for (let i = 0; i < ITERATIONS; i += 1) {
      const start = performance.now();
      const result = normalizeTextForSafety(input.text);
      const end = performance.now();
      times.push(end - start);
      lastResult = result;
    }
    const m = median(times);
    const max = Math.max(...times);
    console.log(`${input.name}:`);
    console.log(`  description: ${input.desc}`);
    console.log(`  input length: ${input.text.length} chars`);
    console.log(`  median time: ${m.toFixed(3)} ms`);
    console.log(`  max time:    ${max.toFixed(3)} ms`);
    console.log(`  iterations:  ${ITERATIONS}`);
    if (lastResult.ok) {
      console.log(`  canonical length: ${lastResult.canonical.length}`);
      console.log(`  tokens count: ${lastResult.tokens.length}`);
      console.log(`  obfuscationViews count: ${lastResult.obfuscationViews.length}`);
    } else {
      console.log(`  reason: ${lastResult.reason}`);
    }
    const expectationFailure = checkExpected(input.name, lastResult, input);
    if (expectationFailure !== null) {
      failures.push(expectationFailure);
    }
    console.log("");
  }

  console.log("=== Pathological input verification ===");

  const oversized = "a".repeat(EIGHT_K + 1);
  const oversizedResult = normalizeTextForSafety(oversized);
  const oversizedTime = (() => {
    const start = performance.now();
    normalizeTextForSafety(oversized);
    return performance.now() - start;
  })();
  console.log(`oversized (${oversized.length} chars): reason=${oversizedResult.reason} time=${oversizedTime.toFixed(3)} ms`);
  if (oversizedResult.ok || oversizedResult.reason !== "oversized") {
    failures.push(`oversized (${oversized.length} chars): expected ok=false reason=oversized, got ok=${oversizedResult.ok} reason=${oversizedResult.ok ? "n/a" : oversizedResult.reason}`);
  }

  const malformedResult = normalizeTextForSafety(null);
  console.log(`malformed (null): reason=${malformedResult.reason}`);
  if (malformedResult.ok || malformedResult.reason !== "malformed") {
    failures.push(`malformed (null): expected ok=false reason=malformed, got ok=${malformedResult.ok} reason=${malformedResult.ok ? "n/a" : malformedResult.reason}`);
  }

  const emptyResult = normalizeTextForSafety("");
  console.log(`empty string: ok=${emptyResult.ok}`);
  if (!emptyResult.ok) {
    failures.push(`empty string: expected ok=true, got reason=${emptyResult.reason}`);
  }

  const flooded = "a b c d e f g h i j ".repeat(300);
  const floodResult = normalizeTextForSafety(flooded);
  const floodTime = (() => {
    const start = performance.now();
    normalizeTextForSafety(flooded);
    return performance.now() - start;
  })();
  console.log(`complexity flood (${flooded.length} chars, ~${flooded.split(" ").length} tokens): reason=${floodResult.reason} time=${floodTime.toFixed(3)} ms`);
  if (floodResult.ok || floodResult.reason !== "complexity") {
    failures.push(`complexity flood: expected ok=false reason=complexity, got ok=${floodResult.ok} reason=${floodResult.ok ? "n/a" : floodResult.reason}`);
  }

  if (failures.length > 0) {
    console.log("");
    console.log("=== Benchmark FAILED ===");
    for (const failure of failures) {
      console.log(`  - ${failure}`);
    }
    process.exit(1);
  }

  console.log("");
  console.log("=== Benchmark complete ===");
}

run().catch((err) => {
  console.error("Benchmark failed:", err);
  process.exit(1);
});
