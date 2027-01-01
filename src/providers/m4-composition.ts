import { createTrustedProviderRegistry } from "./trusted-registry.js";
import { createProviderTrustPolicy } from "./trust-policy.js";
import { createAppAuthorityHost } from "./authority-runtime.js";
import { createIdMappingRepository } from "../db/id-mapping-repository.js";
import { createSafetyDenylistRepository } from "../db/safety-denylist-repository.js";
import { createFixtureProviderAdapter, FIXTURE_PROVIDER_CODE } from "./fixture-adapter.js";
import type { AppDatabase } from "../db/database.js";
import type { Logger } from "../utils/logger.js";
import type { StreamUrlPolicy } from "./authority-runtime.js";

export interface M4CompositionOptions {
  readonly fixtureStreamUrl?: string;
  readonly streamUrlPolicy?: StreamUrlPolicy;
}

export const M4_FIXTURE_PROVIDER_CODE = FIXTURE_PROVIDER_CODE;

export function createM4FixtureComposition(
  database: AppDatabase,
  logger: Logger,
  options?: M4CompositionOptions,
) {
  const idMappingRepository = createIdMappingRepository(database, logger);
  const denylistRepository = createSafetyDenylistRepository(database, logger);

  const adapter = createFixtureProviderAdapter(
    options?.fixtureStreamUrl !== undefined ? { streamUrl: options.fixtureStreamUrl } : undefined,
  );
  const streamUrlPolicy: StreamUrlPolicy = options?.streamUrlPolicy ?? Object.freeze({ allowedHttpHosts: ["fixture-http.invalid"] });
  const registry = createTrustedProviderRegistry([
    Object.freeze({
      trustedCode: FIXTURE_PROVIDER_CODE,
      adapter,
      capabilities: Object.freeze(["catalog", "metadata", "episodes", "streams"]) as readonly ("catalog" | "metadata" | "episodes" | "streams")[],
    }),
  ]);

  const trustPolicy = createProviderTrustPolicy({
    policyVersion: "m4_fixture_v1",
    defaultTrustLevel: "unknown",
    auditedSourceScopes: Object.freeze([
      Object.freeze({
        providerCode: FIXTURE_PROVIDER_CODE,
        operation: "catalog",
        endpointId: "fixture-catalog",
        categoryId: null,
        classification: "adult_only",
        auditRef: "audit_fixture_catalog",
        verifiedAt: "2027-01-01T00:00:00.000Z",
      }),
      Object.freeze({
        providerCode: FIXTURE_PROVIDER_CODE,
        operation: "metadata",
        endpointId: "fixture-metadata",
        categoryId: null,
        classification: "adult_only",
        auditRef: "audit_fixture_metadata",
        verifiedAt: "2027-01-01T00:00:00.000Z",
      }),
      Object.freeze({
        providerCode: FIXTURE_PROVIDER_CODE,
        operation: "episodes",
        endpointId: "fixture-episodes",
        categoryId: null,
        classification: "adult_only",
        auditRef: "audit_fixture_episodes",
        verifiedAt: "2027-01-01T00:00:00.000Z",
      }),
      Object.freeze({
        providerCode: FIXTURE_PROVIDER_CODE,
        operation: "streams",
        endpointId: "fixture-streams",
        categoryId: null,
        classification: "adult_only",
        auditRef: "audit_fixture_streams",
        verifiedAt: "2027-01-01T00:00:00.000Z",
      }),
    ]),
  },
  [
    Object.freeze({
      providerCode: FIXTURE_PROVIDER_CODE,
      capability: "catalog",
      enabled: true,
      trustTier: "verified_adult",
    }),
    Object.freeze({
      providerCode: FIXTURE_PROVIDER_CODE,
      capability: "metadata",
      enabled: true,
      trustTier: "verified_adult",
    }),
    Object.freeze({
      providerCode: FIXTURE_PROVIDER_CODE,
      capability: "episodes",
      enabled: true,
      trustTier: "verified_adult",
    }),
    Object.freeze({
      providerCode: FIXTURE_PROVIDER_CODE,
      capability: "streams",
      enabled: true,
      trustTier: "verified_adult",
    }),
  ],
);

  const host = createAppAuthorityHost({
    registry,
    trustPolicy,
    idMappingRepository,
    denylistRepository,
    logger,
    streamUrlPolicy,
    bindings: Object.freeze([
      Object.freeze({
        operation: "catalog",
        type: "series",
        catalogId: "fixture-catalog",
        providerCode: FIXTURE_PROVIDER_CODE,
        endpointId: "fixture-catalog",
        categoryId: null,
      }),
      Object.freeze({
        operation: "metadata",
        providerKey: FIXTURE_PROVIDER_CODE,
        providerCode: FIXTURE_PROVIDER_CODE,
        endpointId: "fixture-metadata",
        categoryId: null,
      }),
      Object.freeze({
        operation: "episodes",
        providerKey: FIXTURE_PROVIDER_CODE,
        providerCode: FIXTURE_PROVIDER_CODE,
        endpointId: "fixture-episodes",
        categoryId: null,
        metadataEndpointId: "fixture-metadata",
        metadataCategoryId: null,
      }),
      Object.freeze({
        operation: "streams",
        providerKey: FIXTURE_PROVIDER_CODE,
        providerCode: FIXTURE_PROVIDER_CODE,
        endpointId: "fixture-streams",
        categoryId: null,
        metadataEndpointId: "fixture-metadata",
        metadataCategoryId: null,
      }),
    ]),
  });

  return Object.freeze({
    registry,
    trustPolicy,
    idMappingRepository,
    denylistRepository,
    host,
    gateway: host.gateway,
    streamUrlPolicy,
  });
}
