import { randomUUID } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddonManifest } from "./manifest.js";
import {
  dispatchRouteAsync,
  extractValidatedPathname,
  matchRoute,
} from "./router.js";
import { toSafeHttpError } from "./utils/errors.js";
import type { Logger } from "./utils/logger.js";
import type { SafetyGate } from "./utils/safety-boundary.js";

const VALID_REQUEST_ID_REGEX = /^[a-zA-Z0-9-]{1,64}$/;
const HEADERS_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 15_000;
const KEEP_ALIVE_TIMEOUT_MS = 5_000;

export interface AddonServerDependencies {
  readonly manifest: AddonManifest;
  readonly safetyGate: SafetyGate;
  readonly logger: Logger;
  readonly routeService?: import("./router.js").HttpRouteService;
  readonly startedAtMs?: number;
}

export interface AddonServerInstance {
  readonly server: http.Server;
  close(): Promise<void>;
}

function resolveRequestId(req: IncomingMessage): string {
  const header = req.headers["x-request-id"];
  if (typeof header === "string" && VALID_REQUEST_ID_REGEX.test(header)) {
    return header;
  }
  return randomUUID();
}

function applyCommonHeaders(res: ServerResponse, requestId: string): void {
  res.setHeader("X-Request-Id", requestId);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  // Approved wildcard CORS policy with NO credentials on ALL responses.
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function writeJsonResponse(
  res: ServerResponse,
  status: number,
  body: unknown,
  isHead: boolean,
): number {
  const serialized = JSON.stringify(body);
  const buffer = Buffer.from(serialized, "utf8");
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", String(buffer.byteLength));
  if (isHead) {
    res.end();
  } else {
    res.end(buffer);
  }
  return buffer.byteLength;
}

export function createAddonServer(
  deps: AddonServerDependencies,
): AddonServerInstance {
  const startedAtMs = deps.startedAtMs ?? Date.now();
  const getUptimeSeconds = (): number =>
    Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000));

  async function handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const startNs = process.hrtime.bigint();
    const requestId = resolveRequestId(req);
    const reqLogger = deps.logger.child({ reqId: requestId });
    const method = (req.method ?? "GET").toUpperCase();
    const isHead = method === "HEAD";
    let routeTemplate = "unmatched";
    let status = 500;

    const controller = new AbortController();
    const onAbort = (): void => controller.abort();
    const onClose = (): void => {
      if (!res.writableEnded) {
        controller.abort();
      }
    };
    req.on("aborted", onAbort);
    res.on("close", onClose);

    try {
      applyCommonHeaders(res, requestId);

      const rawUrl = req.url ?? "";
      const pathname = extractValidatedPathname(rawUrl);
      const match = matchRoute(pathname);
      if (match !== undefined) {
        routeTemplate = match.template;
      }

      const result = await dispatchRouteAsync(match, method, {
        manifest: deps.manifest,
        safetyGate: deps.safetyGate,
        getUptimeSeconds,
        ...(deps.routeService !== undefined ? { routeService: deps.routeService } : {}),
        signal: controller.signal,
      });

      if (controller.signal.aborted || res.writableEnded || res.headersSent) {
        reqLogger.info("request_aborted_before_write", { method, route: routeTemplate });
        res.destroy();
        return;
      }

      status = result.status;
      if (result.allowMethods !== undefined) {
        res.setHeader("Allow", result.allowMethods.join(", "));
      }

      if (result.status === 204) {
        res.statusCode = 204;
        res.end();
      } else {
        writeJsonResponse(res, result.status, result.body, isHead);
      }
    } catch (error: unknown) {
      const normalized = toSafeHttpError(error, requestId);
      status = normalized.httpStatus;

      if (res.headersSent || res.writableEnded) {
        reqLogger.error("request_failed_after_headers", {
          method,
          route: routeTemplate,
          status,
          error,
        });
        res.destroy();
        return;
      }

      applyCommonHeaders(res, requestId);
      if (controller.signal.aborted) {
        reqLogger.info("request_aborted_after_error", { method, route: routeTemplate });
        res.destroy();
        return;
      }
      if (normalized.allowedMethods !== undefined) {
        res.setHeader("Allow", normalized.allowedMethods.join(", "));
      }
      writeJsonResponse(res, status, normalized.envelope, isHead);

      if (status >= 500) {
        reqLogger.error("request_internal_error", {
          method,
          route: routeTemplate,
          status,
          error,
        });
      }
    } finally {
      req.off("aborted", onAbort);
      res.off("close", onClose);
      const durationMs =
        Math.round(Number(process.hrtime.bigint() - startNs) / 10_000) / 100;
      reqLogger.info("http_request", {
        method,
        route: routeTemplate,
        status,
        durationMs,
      });
    }
  }

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((unexpected: unknown) => {
      deps.logger.error("unhandled_request_exception", { error: unexpected });
      if (!res.writableEnded) {
        res.destroy();
      }
    });
  });

  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;

  function close(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close((err) => {
        if (err !== undefined) {
          reject(err);
          return;
        }
        resolve();
      });
    });
  }

  return { server, close };
}
