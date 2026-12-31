import type { ProviderAdapter } from "./index.js";
import type { CapabilityName } from "./trust-policy.js";
import { ValidationError } from "../utils/errors.js";
import { normalizeProviderCode } from "../utils/id-codec.js";

export interface TrustedProviderRegistration {
  readonly trustedCode: string;
  readonly adapter: ProviderAdapter;
  readonly capabilities: readonly CapabilityName[];
}

export interface TrustedProviderContext {
  readonly trustedCode: string;
  readonly capabilities: ReadonlySet<CapabilityName>;
  readonly adapter: ProviderAdapter;
}

export interface TrustedProviderRegistry {
  readonly resolveTrustedProviderContext: (code: string) => TrustedProviderContext | undefined;
}

const VALID_CAPABILITIES: ReadonlySet<CapabilityName> = new Set([
  "catalog",
  "search",
  "metadata",
  "episodes",
  "streams",
]);

const REGISTRATION_KEYS: ReadonlySet<string> = new Set([
  "trustedCode",
  "adapter",
  "capabilities",
]);

const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const CAPABILITY_PROVIDER_SPECS: Readonly<
  Record<string, { readonly method: string }>
> = Object.freeze({
  catalogProvider: { method: "listCatalog" },
  searchProvider: { method: "search" },
  metadataProvider: { method: "fetchMetadata" },
  episodesProvider: { method: "fetchEpisodes" },
  streamsProvider: { method: "fetchStreams" },
});

const ARRAY_INDEX_REGEX = /^(?:0|[1-9][0-9]*)$/;

function isPlainClosedObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function defineImmutableDataProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: false,
    configurable: false,
  });
}

function isPrimitiveValue(value: unknown): boolean {
  return value === null || (typeof value !== "object" && typeof value !== "function");
}

function extractClosedOwnDataRecord(
  raw: unknown,
  allowedKeys: ReadonlySet<string>,
  label: string,
): Record<string, unknown> {
  if (!isPlainClosedObject(raw)) {
    throw new ValidationError(`${label} must be a plain object.`);
  }
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== "string") {
      throw new ValidationError(`${label} must not contain symbol keys.`);
    }
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      throw new ValidationError(`${label} must not contain forbidden property "${key}".`);
    }
    if (!allowedKeys.has(key)) {
      throw new ValidationError(`${label} contains unexpected property "${key}".`);
    }
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    if (desc === undefined || !Object.hasOwn(desc, "value")) {
      throw new ValidationError(`${label} property "${key}" must be an own data property.`);
    }
    defineImmutableDataProperty(out, key, desc.value);
  }
  return out;
}

function readOwnArrayElements(raw: unknown, label: string): unknown[] {
  if (!Array.isArray(raw)) {
    throw new ValidationError(`${label} must be an array.`);
  }
  if (Object.getPrototypeOf(raw) !== Array.prototype) {
    throw new ValidationError(`${label} must be a plain array.`);
  }
  const len = raw.length;
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== "string") {
      throw new ValidationError(`${label} must not contain symbol keys.`);
    }
    if (key === "length") {
      continue;
    }
    if (!ARRAY_INDEX_REGEX.test(key) || Number(key) >= len) {
      throw new ValidationError(`${label} contains unexpected property "${key}".`);
    }
  }
  const out: unknown[] = new Array(len);
  for (let i = 0; i < len; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(raw, String(i));
    if (desc === undefined || !Object.hasOwn(desc, "value")) {
      throw new ValidationError(`${label} element ${i} must be an own data property.`);
    }
    out[i] = desc.value;
  }
  return out;
}

function immutableSet<T>(values: Iterable<T>): ReadonlySet<T> {
  const inner = new Set<T>(values);
  const view: ReadonlySet<T> = {
    has(value: T): boolean {
      return inner.has(value);
    },
    forEach(callbackfn: (value: T, value2: T, set: ReadonlySet<T>) => void, thisArg?: unknown): void {
      inner.forEach((value) => {
        callbackfn.call(thisArg, value, value, view);
      });
    },
    entries() {
      return inner.entries();
    },
    keys() {
      return inner.keys();
    },
    values() {
      return inner.values();
    },
    [Symbol.iterator]() {
      return inner.values();
    },
    get size(): number {
      return inner.size;
    },
  };
  return Object.freeze(view);
}

function assertStrictProviderCode(raw: unknown, label: string): string {
  if (typeof raw !== "string") {
    throw new ValidationError(`${label} must be a primitive string.`);
  }
  if (raw.length === 0 || raw.trim().length === 0) {
    throw new ValidationError(`${label} must not be empty.`);
  }
  if (raw !== raw.trim()) {
    throw new ValidationError(`${label} must not have leading or trailing whitespace.`);
  }
  try {
    return normalizeProviderCode(raw);
  } catch {
    throw new ValidationError(`${label} is invalid.`);
  }
}

/**
 * Strict capability provider contract (P2-1):
 * - Accepts ONLY plain objects (`Object.prototype` or `null` prototype).
 * - Rejects class instances (including `#private` fields, `super`, `instanceof`,
 *   and prototype/inherited methods), accessors, symbol keys, and forbidden keys
 *   (`__proto__`, `constructor`, `prototype`).
 * - Requires the capability method to be an own data property containing a function.
 * - Accepts primitive own data properties (e.g., string/number/boolean config) and
 *   own function properties (bound to the frozen null-prototype snapshot so `this`
 *   resolves safely against snapshotted state).
 * - Rejects nested mutable object state properties at registration time.
 */
function snapshotCapabilityProvider(
  rawProvider: unknown,
  fieldName: string,
  requiredMethod: string,
): Record<string, unknown> {
  if (!isPlainClosedObject(rawProvider)) {
    throw new ValidationError(
      `Registration adapter ${fieldName} must be a plain object with Object.prototype or null prototype.`,
    );
  }

  const snapshot: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  const capturedMethods = new Map<string, (...args: unknown[]) => unknown>();

  for (const key of Reflect.ownKeys(rawProvider)) {
    if (typeof key !== "string") {
      throw new ValidationError(
        `Registration adapter ${fieldName} must not contain symbol keys.`,
      );
    }
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      throw new ValidationError(
        `Registration adapter ${fieldName} must not contain forbidden property "${key}".`,
      );
    }
    const desc = Object.getOwnPropertyDescriptor(rawProvider, key);
    if (desc === undefined || !Object.hasOwn(desc, "value")) {
      throw new ValidationError(
        `Registration adapter ${fieldName} property "${key}" must be an own data property.`,
      );
    }
    if (typeof desc.value === "function") {
      capturedMethods.set(key, desc.value as (...args: unknown[]) => unknown);
    } else if (isPrimitiveValue(desc.value)) {
      defineImmutableDataProperty(snapshot, key, desc.value);
    } else {
      throw new ValidationError(
        `Registration adapter ${fieldName} property "${key}" must be a primitive value or function.`,
      );
    }
  }

  if (!capturedMethods.has(requiredMethod)) {
    throw new ValidationError(
      `Registration adapter ${fieldName} must define own data property method "${requiredMethod}".`,
    );
  }

  for (const [key, fn] of capturedMethods) {
    defineImmutableDataProperty(snapshot, key, fn.bind(snapshot));
  }

  return Object.freeze(snapshot);
}

function snapshotAdapterOwnDataProperties(rawAdapter: unknown): Record<string, unknown> {
  if (!isPlainClosedObject(rawAdapter)) {
    throw new ValidationError(
      "Registration adapter must be a plain object with Object.prototype or null prototype.",
    );
  }

  const snapshot: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(rawAdapter)) {
    if (typeof key !== "string") {
      throw new ValidationError("Registration adapter must not contain symbol keys.");
    }
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      throw new ValidationError(
        `Registration adapter must not contain forbidden property "${key}".`,
      );
    }
    const desc = Object.getOwnPropertyDescriptor(rawAdapter, key);
    if (desc === undefined || !Object.hasOwn(desc, "value")) {
      throw new ValidationError(
        `Registration adapter property "${key}" must be an own data property.`,
      );
    }
    const capSpec = Object.hasOwn(CAPABILITY_PROVIDER_SPECS, key)
      ? CAPABILITY_PROVIDER_SPECS[key]
      : undefined;
    if (capSpec !== undefined) {
      if (desc.value !== undefined) {
        defineImmutableDataProperty(
          snapshot,
          key,
          snapshotCapabilityProvider(desc.value, key, capSpec.method),
        );
      }
      continue;
    }
    if (desc.enumerable) {
      defineImmutableDataProperty(snapshot, key, desc.value);
    }
  }
  return snapshot;
}

export function createTrustedProviderRegistry(
  registrations: readonly TrustedProviderRegistration[],
): TrustedProviderRegistry {
  const providers = new Map<string, TrustedProviderContext>();
  const rawRegistrations = readOwnArrayElements(
    registrations,
    "Trusted provider registrations",
  );

  for (const registration of rawRegistrations) {
    const regRecord = extractClosedOwnDataRecord(
      registration,
      REGISTRATION_KEYS,
      "Registration",
    );

    const trustedCode = assertStrictProviderCode(
      regRecord.trustedCode,
      "Trusted provider code",
    );

    const adapterSnapshotRecord = snapshotAdapterOwnDataProperties(regRecord.adapter);
    const adapterCode = assertStrictProviderCode(
      Object.hasOwn(adapterSnapshotRecord, "code") ? adapterSnapshotRecord.code : undefined,
      "Adapter code",
    );
    if (adapterCode !== trustedCode) {
      throw new ValidationError(
        `Adapter code "${adapterCode}" does not match trusted code "${trustedCode}".`,
      );
    }

    if (providers.has(trustedCode)) {
      throw new ValidationError(`Provider "${trustedCode}" is already registered.`);
    }

    const capabilitiesRaw = readOwnArrayElements(
      regRecord.capabilities,
      "Registration capabilities",
    );
    const capabilities = new Set<CapabilityName>();
    for (const capability of capabilitiesRaw) {
      if (
        typeof capability !== "string" ||
        !VALID_CAPABILITIES.has(capability as CapabilityName)
      ) {
        throw new ValidationError(`Invalid capability for provider "${trustedCode}".`);
      }
      const typedCapability = capability as CapabilityName;
      if (capabilities.has(typedCapability)) {
        throw new ValidationError(
          `Duplicate capability "${typedCapability}" for provider "${trustedCode}".`,
        );
      }
      capabilities.add(typedCapability);
    }

    const adapterSnapshot: ProviderAdapter = Object.freeze(
      adapterSnapshotRecord,
    ) as unknown as ProviderAdapter;
    const context: TrustedProviderContext = Object.freeze({
      trustedCode,
      capabilities: immutableSet(capabilities),
      adapter: adapterSnapshot,
    });
    providers.set(trustedCode, context);
  }

  return Object.freeze({
    resolveTrustedProviderContext(code: string): TrustedProviderContext | undefined {
      if (typeof code !== "string" || code.length === 0 || code !== code.trim()) {
        return undefined;
      }
      let normalized: string;
      try {
        normalized = normalizeProviderCode(code);
      } catch {
        return undefined;
      }
      return providers.get(normalized);
    },
  });
}
