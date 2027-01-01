import type {
  ProviderGatewayFacade,
  GatewayResult,
  GatewayCompletedItem,
  GatewayCompletedBatch,
} from "./authority-runtime.js";
import type { IdMappingRepository } from "../db/id-mapping-repository.js";
import { parseAddonId, buildSeriesId } from "../utils/id-codec.js";
import type { MetaDetail } from "../metadata/index.js";
import type { MetaPreview } from "../catalog/index.js";
import type { VideoEntry } from "../episodes/index.js";
import type { StreamItem } from "../streams/index.js";
import { validateFinalStreamUrl, type StreamUrlPolicy } from "./authority-runtime.js";
import { NotFoundError, ValidationError } from "../utils/errors.js";
import { resolveCanonicalEpisodeIdentity } from "./m4-identity-resolver.js";

export interface M4RouteService {
  getMetadata(
    canonicalSeriesId: string,
    idMappingRepository: IdMappingRepository,
    gateway: ProviderGatewayFacade,
    signal: AbortSignal,
  ): Promise<
    | { readonly status: "ok"; readonly payload: MetaDetail }
    | { readonly status: "denied"; readonly reason: string }
  >;
  getEpisodes(
    canonicalEpisodeId: string,
    idMappingRepository: IdMappingRepository,
    gateway: ProviderGatewayFacade,
    signal: AbortSignal,
  ): Promise<
    | { readonly status: "ok"; readonly payload: readonly VideoEntry[] }
    | { readonly status: "denied"; readonly reason: string }
  >;
  getEpisodesForSeries(
    canonicalSeriesId: string,
    idMappingRepository: IdMappingRepository,
    gateway: ProviderGatewayFacade,
    signal: AbortSignal,
  ): Promise<
    | { readonly status: "ok"; readonly payload: readonly VideoEntry[] }
    | { readonly status: "denied"; readonly reason: string }
  >;
  getStreams(
    canonicalEpisodeId: string,
    idMappingRepository: IdMappingRepository,
    gateway: ProviderGatewayFacade,
    signal: AbortSignal,
    urlPolicy?: StreamUrlPolicy,
  ): Promise<
    | { readonly status: "ok"; readonly payload: readonly StreamItem[] }
    | { readonly status: "denied"; readonly reason: string }
  >;
  getCatalog(
    type: string,
    catalogId: string,
    gateway: ProviderGatewayFacade,
    signal: AbortSignal,
  ): Promise<
    | { readonly status: "ok"; readonly payload: { readonly metas: readonly MetaPreview[] } }
    | { readonly status: "denied"; readonly reason: string }
  >;
}

function deny(reason: unknown): { status: "denied"; reason: string } {
  return {
    status: "denied",
    reason: reason instanceof Error ? reason.message : String(reason),
  };
}

interface DrainResult {
  attempts: number;
  released: number;
  failed: number;
  malformed: boolean;
  duplicate: boolean;
  payloads: unknown[];
}

type Handle = Parameters<ProviderGatewayFacade["releaseAuthorizedPayload"]>[0];

function inspectEnvelope(envelope: unknown): { ok: true; handle: Handle } | { ok: false } {
  try {
    if (envelope === null || typeof envelope !== "object") {
      return { ok: false };
    }
    const descriptor = Object.getOwnPropertyDescriptor(envelope, "handle");
    if (descriptor === undefined || !Object.hasOwn(descriptor, "value")) {
      return { ok: false };
    }
    const handle: unknown = descriptor.value;
    if (handle === null || typeof handle !== "object") {
      return { ok: false };
    }
    return { ok: true, handle: handle as Handle };
  } catch {
    return { ok: false };
  }
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function readOwnField(
  source: unknown,
  key: string,
): { ok: true; value: unknown } | { ok: false } {
  try {
    if (source === null || typeof source !== "object") {
      return { ok: false };
    }
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (descriptor === undefined || !Object.hasOwn(descriptor, "value")) {
      return { ok: false };
    }
    return { ok: true, value: descriptor.value };
  } catch {
    return { ok: false };
  }
}

function readOwnArray(
  source: unknown,
): { ok: true; handles: Handle[]; malformed: boolean } | { ok: false } {
  try {
    if (!Array.isArray(source)) {
      return { ok: false };
    }
    const lengthDescriptor = Object.getOwnPropertyDescriptor(source, "length");
    if (lengthDescriptor === undefined || !Object.hasOwn(lengthDescriptor, "value")) {
      return { ok: false };
    }
    const length: unknown = lengthDescriptor.value;
    if (typeof length !== "number" || !Number.isInteger(length) || length < 0) {
      return { ok: false };
    }
    const handles: Handle[] = [];
    let malformed = false;
    for (let index = 0; index < length; index += 1) {
      let slot: unknown;
      try {
        const descriptor = Object.getOwnPropertyDescriptor(source, String(index));
        if (descriptor === undefined || !Object.hasOwn(descriptor, "value")) {
          malformed = true;
          continue;
        }
        slot = descriptor.value;
      } catch {
        malformed = true;
        continue;
      }
      const inspected = inspectEnvelope(slot);
      if (!inspected.ok) {
        malformed = true;
        continue;
      }
      handles.push(inspected.handle);
    }
    return { ok: true, handles, malformed };
  } catch {
    return { ok: false };
  }
}

async function drainHandles(
  gateway: ProviderGatewayFacade,
  handles: readonly Handle[],
): Promise<DrainResult> {
  const result: DrainResult = {
    attempts: 0,
    released: 0,
    failed: 0,
    malformed: false,
    duplicate: false,
    payloads: [],
  };
  const seen = new Set<Handle>();
  for (const handle of handles) {
    if (seen.has(handle)) {
      result.duplicate = true;
      continue;
    }
    seen.add(handle);
    result.attempts += 1;
    try {
      const raw = gateway.releaseAuthorizedPayload(handle);
      const outcome = (isThenable(raw) ? await raw : raw) as
        | { status: "released"; payload: unknown }
        | { status: "rejected"; reason: string };
      if (outcome.status === "released") {
        result.released += 1;
        result.payloads.push(outcome.payload);
      } else {
        result.failed += 1;
      }
    } catch {
      result.failed += 1;
    }
  }
  return result;
}

export function createM4RouteService(): M4RouteService {
  async function getMetadata(
    canonicalSeriesId: string,
    idMappingRepository: IdMappingRepository,
    gateway: ProviderGatewayFacade,
    signal: AbortSignal,
  ): Promise<{ status: "ok"; payload: MetaDetail } | { status: "denied"; reason: string }> {
    let parsed: ReturnType<typeof parseAddonId>;
    try {
      parsed = parseAddonId(canonicalSeriesId);
    } catch (error) {
      return deny(error);
    }
    if (parsed.kind !== "series") {
      return { status: "denied", reason: "Canonical series ID required." };
    }
    const seriesId = parsed.id;
    const mapping = idMappingRepository.getById(seriesId);
    if (mapping === undefined) {
      return deny(new NotFoundError("Parent series mapping not found."));
    }
    if (mapping.providerCode !== parsed.providerCode || mapping.id !== seriesId) {
      return deny(new ValidationError("Canonical parent series ID mismatch."));
    }
    if (buildSeriesId(mapping.providerCode, mapping.nativeKey) !== seriesId) {
      return deny(new ValidationError("Canonical parent series ID mismatch."));
    }

    const result: GatewayResult<GatewayCompletedItem<unknown>> = await gateway.getMetadata(
      { providerCode: mapping.providerCode, nativeKey: mapping.nativeKey },
      signal,
    );
    const status = readOwnField(result, "status");
    if (!status.ok) {
      return deny("malformed_completed_result");
    }
    if (status.value === "denied" || status.value === "failed") {
      const reason = readOwnField(result, "reason");
      return { status: "denied", reason: reason.ok ? String(reason.value) : "malformed_completed_result" };
    }
    if (status.value !== "completed") {
      return deny("malformed_completed_result");
    }
    const item = readOwnField(result, "item");
    if (!item.ok) {
      return deny("malformed_completed_result");
    }
    const inspected = inspectEnvelope(item.value);
    if (!inspected.ok) {
      return deny("malformed_completed_result");
    }

    const drain = await drainHandles(gateway, [inspected.handle]);
    if (drain.duplicate || drain.failed > 0 || drain.attempts !== 1 || drain.released !== 1) {
      return deny("release_failed");
    }
    if (signal.aborted) {
      return deny("aborted");
    }
    return { status: "ok", payload: projectMetadata(drain.payloads[0]) };
  }

  async function drainCompletedEpisodes(
    gateway: ProviderGatewayFacade,
    result: GatewayResult<GatewayCompletedBatch<unknown>>,
    signal: AbortSignal,
  ): Promise<
    | { readonly status: "ok"; readonly payloads: readonly unknown[] }
    | { readonly status: "denied"; readonly reason: string }
  > {
    const status = readOwnField(result, "status");
    if (!status.ok) {
      return deny("malformed_completed_result");
    }
    if (status.value === "denied" || status.value === "failed") {
      const reason = readOwnField(result, "reason");
      return {
        status: "denied",
        reason: reason.ok ? String(reason.value) : "malformed_completed_result",
      };
    }
    if (status.value !== "completed") {
      return deny("malformed_completed_result");
    }
    const itemsField = readOwnField(result, "items");
    if (!itemsField.ok) {
      return deny("malformed_batch");
    }
    const itemsRead = readOwnArray(itemsField.value);
    if (!itemsRead.ok) {
      return deny("malformed_batch");
    }

    const drain = await drainHandles(gateway, itemsRead.handles);
    if (
      itemsRead.malformed ||
      drain.duplicate ||
      drain.failed > 0 ||
      drain.attempts !== itemsRead.handles.length ||
      drain.released !== itemsRead.handles.length
    ) {
      return deny("release_failed");
    }
    if (signal.aborted) {
      return deny("aborted");
    }
    return { status: "ok", payloads: drain.payloads };
  }

  async function getEpisodes(
    canonicalEpisodeId: string,
    idMappingRepository: IdMappingRepository,
    gateway: ProviderGatewayFacade,
    signal: AbortSignal,
  ): Promise<{ status: "ok"; payload: readonly VideoEntry[] } | { status: "denied"; reason: string }> {
    let identity;
    try {
      identity = resolveCanonicalEpisodeIdentity(canonicalEpisodeId, idMappingRepository);
    } catch (error) {
      return deny(error);
    }

    const result: GatewayResult<GatewayCompletedBatch<unknown>> = await gateway.getEpisodes(
      { providerCode: identity.providerCode, nativeKey: identity.nativeKey },
      signal,
    );
    const drained = await drainCompletedEpisodes(gateway, result, signal);
    if (drained.status === "denied") {
      return drained;
    }
    return { status: "ok", payload: Object.freeze(drained.payloads.map(projectEpisode)) };
  }

  async function getEpisodesForSeries(
    canonicalSeriesId: string,
    idMappingRepository: IdMappingRepository,
    gateway: ProviderGatewayFacade,
    signal: AbortSignal,
  ): Promise<{ status: "ok"; payload: readonly VideoEntry[] } | { status: "denied"; reason: string }> {
    let providerCode: string;
    let nativeKey: string;
    try {
      const parsed = parseAddonId(canonicalSeriesId);
      if (parsed.kind !== "series") {
        return deny(new ValidationError("Canonical series ID required."));
      }
      const seriesId = parsed.id;
      const mapping = idMappingRepository.getById(seriesId);
      if (mapping === undefined) {
        return deny(new NotFoundError("Parent series mapping not found."));
      }
      if (mapping.providerCode !== parsed.providerCode || mapping.id !== seriesId) {
        return deny(new ValidationError("Canonical series ID mismatch."));
      }
      if (buildSeriesId(mapping.providerCode, mapping.nativeKey) !== seriesId) {
        return deny(new ValidationError("Canonical series ID mismatch."));
      }
      providerCode = mapping.providerCode;
      nativeKey = mapping.nativeKey;
    } catch (error) {
      return deny(error);
    }

    const result: GatewayResult<GatewayCompletedBatch<unknown>> = await gateway.getEpisodes(
      { providerCode, nativeKey },
      signal,
    );
    const drained = await drainCompletedEpisodes(gateway, result, signal);
    if (drained.status === "denied") {
      return drained;
    }
    return { status: "ok", payload: Object.freeze(drained.payloads.map(projectEpisode)) };
  }

  async function getStreams(
    canonicalEpisodeId: string,
    idMappingRepository: IdMappingRepository,
    gateway: ProviderGatewayFacade,
    signal: AbortSignal,
    urlPolicy: StreamUrlPolicy = {},
  ): Promise<{ status: "ok"; payload: readonly StreamItem[] } | { status: "denied"; reason: string }> {
    let identity;
    try {
      identity = resolveCanonicalEpisodeIdentity(canonicalEpisodeId, idMappingRepository);
    } catch (error) {
      return deny(error);
    }

    const result: GatewayResult<GatewayCompletedBatch<unknown>> = await gateway.getStreams(
      {
        providerCode: identity.providerCode,
        nativeKey: identity.nativeKey,
        season: identity.season,
        episode: identity.episode,
      },
      signal,
    );
    const status = readOwnField(result, "status");
    if (!status.ok) {
      return deny("malformed_completed_result");
    }
    if (status.value === "denied" || status.value === "failed") {
      const reason = readOwnField(result, "reason");
      return { status: "denied", reason: reason.ok ? String(reason.value) : "malformed_completed_result" };
    }
    if (status.value !== "completed") {
      return deny("malformed_completed_result");
    }
    const itemsField = readOwnField(result, "items");
    if (!itemsField.ok) {
      return deny("malformed_batch");
    }
    const itemsRead = readOwnArray(itemsField.value);
    if (!itemsRead.ok) {
      return deny("malformed_batch");
    }

    const drain = await drainHandles(gateway, itemsRead.handles);
    if (
      itemsRead.malformed ||
      drain.duplicate ||
      drain.failed > 0 ||
      drain.attempts !== itemsRead.handles.length ||
      drain.released !== itemsRead.handles.length
    ) {
      return deny("release_failed");
    }
    if (signal.aborted) {
      return deny("aborted");
    }

    const projected: StreamItem[] = [];
    for (let index = 0; index < drain.payloads.length; index += 1) {
      const payload = drain.payloads[index] as Record<string, unknown>;
      if (
        payload.canonicalId !== canonicalEpisodeId ||
        payload.parentSeriesId !== identity.parentSeriesId ||
        payload.providerCode !== identity.providerCode ||
        payload.season !== identity.season ||
        payload.episode !== identity.episode
      ) {
        return deny("identity_mismatch");
      }
      if (!validateFinalStreamUrl(payload.url, urlPolicy).ok) {
        return deny("url_policy");
      }
      projected.push(projectStream(payload));
    }
    return { status: "ok", payload: Object.freeze(projected) };
  }

  function projectStream(payload: unknown): StreamItem {
    const src = payload as Record<string, unknown>;
    const out: Record<string, unknown> = { url: src.url };
    if (typeof src.name === "string") out.name = src.name;
    if (src.behaviorHints !== null && typeof src.behaviorHints === "object") {
      const hints = src.behaviorHints as Record<string, unknown>;
      const projectedHints: Record<string, unknown> = {};
      if (typeof hints.notWebReady === "boolean") projectedHints.notWebReady = hints.notWebReady;
      if (hints.proxyHeaders !== null && typeof hints.proxyHeaders === "object") {
        const proxyHeaders = hints.proxyHeaders as Record<string, unknown>;
        const projectedProxy: Record<string, unknown> = {};
        if (proxyHeaders.request !== null && typeof proxyHeaders.request === "object") {
          projectedProxy.request = Object.freeze({ ...(proxyHeaders.request as Record<string, unknown>) });
        }
        if (proxyHeaders.response !== null && typeof proxyHeaders.response === "object") {
          projectedProxy.response = Object.freeze({ ...(proxyHeaders.response as Record<string, unknown>) });
        }
        projectedHints.proxyHeaders = Object.freeze(projectedProxy);
      }
      out.behaviorHints = Object.freeze(projectedHints);
    }
    return Object.freeze(out) as unknown as StreamItem;
  }

  async function getCatalog(
    type: string,
    catalogId: string,
    gateway: ProviderGatewayFacade,
    signal: AbortSignal,
  ): Promise<
    | { status: "ok"; payload: { readonly metas: readonly MetaPreview[] } }
    | { status: "denied"; reason: string }
  > {
    const result: GatewayResult<GatewayCompletedBatch<unknown>> = await gateway.getCatalog(
      { type, catalogId },
      signal,
    );
    const status = readOwnField(result, "status");
    if (!status.ok) {
      return deny("malformed_completed_result");
    }
    if (status.value === "denied" || status.value === "failed") {
      const reason = readOwnField(result, "reason");
      return { status: "denied", reason: reason.ok ? String(reason.value) : "malformed_completed_result" };
    }
    if (status.value !== "completed") {
      return deny("malformed_completed_result");
    }
    const itemsField = readOwnField(result, "items");
    if (!itemsField.ok) {
      return deny("malformed_batch");
    }
    const itemsRead = readOwnArray(itemsField.value);
    if (!itemsRead.ok) {
      return deny("malformed_batch");
    }

    const drain = await drainHandles(gateway, itemsRead.handles);
    if (
      itemsRead.malformed ||
      drain.duplicate ||
      drain.failed > 0 ||
      drain.attempts !== itemsRead.handles.length ||
      drain.released !== itemsRead.handles.length
    ) {
      return deny("release_failed");
    }
    if (signal.aborted) {
      return deny("aborted");
    }
    const metas = drain.payloads.map(projectCatalogPreview);
    return { status: "ok", payload: Object.freeze({ metas: Object.freeze(metas) }) };
  }

  function projectCatalogPreview(payload: unknown): MetaPreview {
    const src = payload as Record<string, unknown>;
    const out: Record<string, unknown> = {
      id: src.canonicalId,
      type: src.type ?? "series",
      name: src.name,
    };
    if (typeof src.poster === "string") out.poster = src.poster;
    if (typeof src.description === "string") out.description = src.description;
    if (typeof src.releaseInfo === "string") out.releaseInfo = src.releaseInfo;
    if (Array.isArray(src.genres)) out.genres = Object.freeze([...src.genres]);
    return Object.freeze(out) as unknown as MetaPreview;
  }

  function projectMetadata(payload: unknown): MetaDetail {
    const src = payload as Record<string, unknown>;
    const meta: Record<string, unknown> = {
      id: src.canonicalId,
      type: "series",
      name: src.name,
      videos: [],
    };
    if (typeof src.poster === "string") meta.poster = src.poster;
    if (typeof src.description === "string") meta.description = src.description;
    if (Array.isArray(src.genres)) meta.genres = Object.freeze([...src.genres]);
    if (typeof src.releaseInfo === "string") meta.releaseInfo = src.releaseInfo;
    return Object.freeze(meta) as unknown as MetaDetail;
  }

  function projectEpisode(payload: unknown): VideoEntry {
    const src = payload as Record<string, unknown>;
    const entry: Record<string, unknown> = {
      id: src.canonicalId,
      season: src.season,
      episode: src.episode,
    };
    if (typeof src.title === "string") entry.title = src.title;
    if (typeof src.name === "string") entry.name = src.name;
    if (typeof src.overview === "string") entry.overview = src.overview;
    if (typeof src.thumbnail === "string") entry.thumbnail = src.thumbnail;
    return Object.freeze(entry) as unknown as VideoEntry;
  }

  return Object.freeze({ getMetadata, getEpisodes, getEpisodesForSeries, getStreams, getCatalog });
}
