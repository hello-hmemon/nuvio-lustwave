// Phase 5 ProviderGateway facade — delegates exclusively to the closure-private
// authority runtime kernel (src/providers/authority-runtime.ts).
// Zero mutable collaborator properties exist on the returned gateway facade.

import {
  DEFAULT_PROOF_TTL_MS,
  createAppAuthorityHost,
  type AppAuthorityHost,
  type AppAuthorityHostOptions,
  type AuthorizedItemEnvelope,
  type AuthorizedItemProvenance,
  type BatchSummaryProvenance,
  type DeepReadonly,
  type GatewayCompletedBatch,
  type GatewayCompletedItem,
  type GatewayDenialReason,
  type GatewayDenied,
  type GatewayFailed,
  type GatewayFailureReason,
  type GatewayResult,
  type HostEndpointBinding,
  type ParentLinkageHandle,
  type ProviderGatewayFacade,
  type ReleaseOutcome,
  type ReleaseRejected,
  type ReleaseRejectionReason,
  type ReleaseSucceeded,
  type SealedPayloadHandle,
  type SealingPhase,
  type StreamUrlPolicy,
} from "./authority-runtime.js";

export type {
  AppAuthorityHost,
  AppAuthorityHostOptions,
  AuthorizedItemEnvelope,
  AuthorizedItemProvenance,
  BatchSummaryProvenance,
  DeepReadonly,
  GatewayCompletedBatch,
  GatewayCompletedItem,
  GatewayDenialReason,
  GatewayDenied,
  GatewayFailed,
  GatewayFailureReason,
  GatewayResult,
  HostEndpointBinding,
  ParentLinkageHandle,
  ProviderGatewayFacade,
  ReleaseOutcome,
  ReleaseRejected,
  ReleaseRejectionReason,
  ReleaseSucceeded,
  SealedPayloadHandle,
  SealingPhase,
  StreamUrlPolicy,
};

export { DEFAULT_PROOF_TTL_MS, createAppAuthorityHost };

export type ProviderGatewayOptions = AppAuthorityHostOptions;
export type ProviderGateway = ProviderGatewayFacade;

export function createProviderGateway(
  options: ProviderGatewayOptions,
): ProviderGatewayFacade {
  return createAppAuthorityHost(options).gateway;
}
