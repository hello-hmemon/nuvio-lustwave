import {
  handleCatalogRequest,
  parseCatalogExtraArgs,
} from "./catalog/index.js";
import type { AddonManifest } from "./manifest.js";
import { handleEpisodesRequest } from "./episodes/index.js";
import { handleMetaRequest } from "./metadata/index.js";
import { handleStreamRequest } from "./streams/index.js";
import {
  MethodNotAllowedError,
  NotFoundError,
  ValidationError,
} from "./utils/errors.js";
import type { SafetyGate } from "./utils/safety-boundary.js";

export const MAX_URL_LENGTH = 2048;
export const ALLOWED_READ_METHODS = ["GET", "HEAD", "OPTIONS"] as const;

const RAW_PATH_FORBIDDEN_REGEX = /%2f|%5c|%00|\\|\.\.|[\x00-\x1f\x7f]/i;

const MANIFEST_PATH_REGEX = /^\/manifest\.json$/;
const HEALTH_PATH_REGEX = /^\/health$/;
const CATALOG_BASE_PATH_REGEX = /^\/catalog\/([^/]+)\/([^/]+)\.json$/;
const CATALOG_EXTRAS_PATH_REGEX = /^\/catalog\/([^/]+)\/([^/]+)\/([^/]+)\.json$/;
const META_PATH_REGEX = /^\/meta\/([^/]+)\/([^/]+)\.json$/;
const STREAM_PATH_REGEX = /^\/stream\/([^/]+)\/([^/]+)\.json$/;
const EPISODES_PATH_REGEX = /^\/episodes\/([^/]+)\/([^/]+)\.json$/;

export type RouteMatch =
  | {
      readonly kind: "manifest";
      readonly template: "/manifest.json";
    }
  | {
      readonly kind: "health";
      readonly template: "/health";
    }
  | {
      readonly kind: "catalog";
      readonly template: "/catalog/:type/:id.json";
      readonly rawType: string;
      readonly rawId: string;
    }
  | {
      readonly kind: "catalog-extras";
      readonly template: "/catalog/:type/:id/:extraArgs.json";
      readonly rawType: string;
      readonly rawId: string;
      readonly rawExtraArgs: string;
    }
  | {
      readonly kind: "meta";
      readonly template: "/meta/:type/:id.json";
      readonly rawType: string;
      readonly rawId: string;
    }
  | {
      readonly kind: "stream";
      readonly template: "/stream/:type/:id.json";
      readonly rawType: string;
      readonly rawId: string;
    }
  | {
      readonly kind: "episodes";
      readonly template: "/episodes/:type/:id.json";
      readonly rawType: string;
      readonly rawId: string;
    };

export interface RouterContext {
  readonly manifest: AddonManifest;
  readonly safetyGate: SafetyGate;
  readonly getUptimeSeconds: () => number;
  readonly routeService?: HttpRouteService;
  readonly signal?: AbortSignal;
}

export interface HttpRouteService {
  catalog(type: string, id: string, signal: AbortSignal): Promise<unknown>;
  metadata(type: string, id: string, signal: AbortSignal): Promise<unknown>;
  streams(id: string, signal: AbortSignal): Promise<unknown>;
}

export interface RouteDispatchResult {
  readonly status: number;
  readonly body: unknown;
  readonly allowMethods?: readonly string[];
}

function decodePathSegment(rawSegment: string, label: string): string {
  try {
    return decodeURIComponent(rawSegment);
  } catch {
    throw new ValidationError(`Invalid percent-encoding in ${label}.`);
  }
}

export function extractValidatedPathname(rawUrl: string): string {
  if (rawUrl.length > MAX_URL_LENGTH) {
    throw new ValidationError(
      "Request URL exceeds maximum length.",
      414,
      "URI_TOO_LONG",
    );
  }
  if (!rawUrl.startsWith("/")) {
    throw new ValidationError("Request URL must be an origin-form path.");
  }

  const queryIdx = rawUrl.indexOf("?");
  const hashIdx = rawUrl.indexOf("#");
  let endIdx = rawUrl.length;
  if (queryIdx !== -1 && queryIdx < endIdx) {
    endIdx = queryIdx;
  }
  if (hashIdx !== -1 && hashIdx < endIdx) {
    endIdx = hashIdx;
  }
  const rawPathname = rawUrl.slice(0, endIdx);
  if (RAW_PATH_FORBIDDEN_REGEX.test(rawPathname)) {
    throw new ValidationError("Request path contains disallowed sequence.");
  }

  let pathname: string;
  try {
    const parsed = new URL(rawUrl, "http://localhost");
    pathname = parsed.pathname;
  } catch {
    throw new ValidationError("Malformed request URL.");
  }

  if (RAW_PATH_FORBIDDEN_REGEX.test(pathname)) {
    throw new ValidationError("Request path contains disallowed sequence.");
  }

  return pathname;
}

export function matchRoute(pathname: string): RouteMatch | undefined {
  // /proxy and /proxy/* are intentionally NOT registered (ENABLE_PROXY=false in M1).
  if (MANIFEST_PATH_REGEX.test(pathname)) {
    return { kind: "manifest", template: "/manifest.json" };
  }
  if (HEALTH_PATH_REGEX.test(pathname)) {
    return { kind: "health", template: "/health" };
  }

  const catalogBase = CATALOG_BASE_PATH_REGEX.exec(pathname);
  if (catalogBase !== null) {
    const rawType = catalogBase[1];
    const rawId = catalogBase[2];
    if (rawType !== undefined && rawId !== undefined) {
      return {
        kind: "catalog",
        template: "/catalog/:type/:id.json",
        rawType,
        rawId,
      };
    }
  }

  const catalogExtras = CATALOG_EXTRAS_PATH_REGEX.exec(pathname);
  if (catalogExtras !== null) {
    const rawType = catalogExtras[1];
    const rawId = catalogExtras[2];
    const rawExtraArgs = catalogExtras[3];
    if (
      rawType !== undefined &&
      rawId !== undefined &&
      rawExtraArgs !== undefined
    ) {
      return {
        kind: "catalog-extras",
        template: "/catalog/:type/:id/:extraArgs.json",
        rawType,
        rawId,
        rawExtraArgs,
      };
    }
  }

  const metaMatch = META_PATH_REGEX.exec(pathname);
  if (metaMatch !== null) {
    const rawType = metaMatch[1];
    const rawId = metaMatch[2];
    if (rawType !== undefined && rawId !== undefined) {
      return {
        kind: "meta",
        template: "/meta/:type/:id.json",
        rawType,
        rawId,
      };
    }
  }

  const streamMatch = STREAM_PATH_REGEX.exec(pathname);
  if (streamMatch !== null) {
    const rawType = streamMatch[1];
    const rawId = streamMatch[2];
    if (rawType !== undefined && rawId !== undefined) {
      return {
        kind: "stream",
        template: "/stream/:type/:id.json",
        rawType,
        rawId,
      };
    }
  }

  const episodesMatch = EPISODES_PATH_REGEX.exec(pathname);
  if (episodesMatch !== null) {
    const rawType = episodesMatch[1];
    const rawId = episodesMatch[2];
    if (rawType !== undefined && rawId !== undefined) {
      return {
        kind: "episodes",
        template: "/episodes/:type/:id.json",
        rawType,
        rawId,
      };
    }
  }

  return undefined;
}

export function dispatchRoute(
  match: RouteMatch | undefined,
  method: string,
  context: RouterContext,
): RouteDispatchResult {
  if (match === undefined) {
    throw new NotFoundError("Resource not found.");
  }

  const upperMethod = method.toUpperCase();
  if (upperMethod === "OPTIONS") {
    return {
      status: 204,
      body: undefined,
      allowMethods: ALLOWED_READ_METHODS,
    };
  }
  if (upperMethod !== "GET" && upperMethod !== "HEAD") {
    throw new MethodNotAllowedError(ALLOWED_READ_METHODS);
  }

  switch (match.kind) {
    case "manifest":
      return { status: 200, body: context.manifest };

    case "health":
      return {
        status: 200,
        body: {
          status: "ok",
          version: context.manifest.version,
          uptimeSeconds: context.getUptimeSeconds(),
        },
      };

    case "catalog": {
      const type = decodePathSegment(match.rawType, "catalog type");
      const id = decodePathSegment(match.rawId, "catalog id");
      const body = handleCatalogRequest(
        context.manifest,
        context.safetyGate,
        type,
        id,
      );
      return { status: 200, body };
    }

    case "catalog-extras": {
      const type = decodePathSegment(match.rawType, "catalog type");
      const id = decodePathSegment(match.rawId, "catalog id");
      // Strictly parse search, genre, skip from the {extraArgs} path segment,
      // never from URL query parameters.
      const extras = parseCatalogExtraArgs(match.rawExtraArgs);
      const body = handleCatalogRequest(
        context.manifest,
        context.safetyGate,
        type,
        id,
        extras,
      );
      return { status: 200, body };
    }

    case "meta": {
      const type = decodePathSegment(match.rawType, "metadata type");
      const id = decodePathSegment(match.rawId, "metadata id");
      const body = handleMetaRequest(
        context.manifest,
        context.safetyGate,
        type,
        id,
      );
      return { status: 200, body };
    }

    case "stream": {
      const type = decodePathSegment(match.rawType, "stream type");
      const id = decodePathSegment(match.rawId, "stream id");
      const body = handleStreamRequest(
        context.manifest,
        context.safetyGate,
        type,
        id,
      );
      return { status: 200, body };
    }

    case "episodes": {
      const type = decodePathSegment(match.rawType, "episodes type");
      const id = decodePathSegment(match.rawId, "episodes id");
      const body = handleEpisodesRequest(
        context.manifest,
        context.safetyGate,
        type,
        id,
      );
      return { status: 200, body };
    }
  }
}

export async function dispatchRouteAsync(
  match: RouteMatch | undefined,
  method: string,
  context: RouterContext,
): Promise<RouteDispatchResult> {
  if (match === undefined) {
    throw new NotFoundError("Resource not found.");
  }

  const upperMethod = method.toUpperCase();
  if (upperMethod === "OPTIONS") {
    return { status: 204, body: undefined, allowMethods: ALLOWED_READ_METHODS };
  }
  if (upperMethod !== "GET" && upperMethod !== "HEAD") {
    throw new MethodNotAllowedError(ALLOWED_READ_METHODS);
  }

  const routeService = context.routeService;
  if (routeService === undefined) {
    return dispatchRoute(match, method, context);
  }

  const signal = context.signal ?? new AbortController().signal;

  switch (match.kind) {
    case "manifest":
      return { status: 200, body: context.manifest };
    case "health":
      return {
        status: 200,
        body: {
          status: "ok",
          version: context.manifest.version,
          uptimeSeconds: context.getUptimeSeconds(),
        },
      };
    case "catalog": {
      const type = decodePathSegment(match.rawType, "catalog type");
      const id = decodePathSegment(match.rawId, "catalog id");
      if (!context.manifest.types.includes(type)) {
        throw new NotFoundError("Resource not found.");
      }
      const body = await routeService.catalog(type, id, signal);
      return { status: 200, body };
    }
    case "meta": {
      const type = decodePathSegment(match.rawType, "metadata type");
      const id = decodePathSegment(match.rawId, "metadata id");
      if (!context.manifest.types.includes(type)) {
        throw new NotFoundError("Resource not found.");
      }
      const body = await routeService.metadata(type, id, signal);
      return { status: 200, body };
    }
    case "stream": {
      const type = decodePathSegment(match.rawType, "stream type");
      const id = decodePathSegment(match.rawId, "stream id");
      if (!context.manifest.types.includes(type)) {
        throw new NotFoundError("Resource not found.");
      }
      const body = await routeService.streams(id, signal);
      return { status: 200, body };
    }
    case "catalog-extras": {
      return dispatchRoute(match, method, context);
    }
    case "episodes": {
      const type = decodePathSegment(match.rawType, "episodes type");
      const id = decodePathSegment(match.rawId, "episodes id");
      const body = handleEpisodesRequest(context.manifest, context.safetyGate, type, id);
      return { status: 200, body };
    }
  }
}
