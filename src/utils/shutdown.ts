import type http from "node:http";
import type { Logger } from "./logger.js";

export interface ShutdownControllerOptions {
  readonly server: http.Server;
  readonly logger: Logger;
  readonly drainTimeoutMs?: number;
  readonly exitFn?: (code: number) => void;
  readonly processTarget?: Pick<NodeJS.Process, "on" | "removeListener">;
  readonly onShutdown?: () => void | Promise<void>;
}

export interface ShutdownController {
  readonly isShuttingDown: () => boolean;
  shutdown(reason: string, exitCodeOnClean?: number): Promise<void>;
  registerSignalHandlers(): () => void;
  registerFatalHandlers(): () => void;
}

const DEFAULT_DRAIN_TIMEOUT_MS = 10_000;

export function createShutdownController(
  options: ShutdownControllerOptions,
): ShutdownController {
  const { server, logger, onShutdown } = options;
  const drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
  const exitFn = options.exitFn ?? ((code: number) => process.exit(code));
  const target = options.processTarget ?? process;

  let shuttingDown = false;
  let completed = false;
  let exitCalled = false;
  let trackingCleaned = false;
  let requestedExitCode = 0;
  let activeShutdown: Promise<void> | undefined;
  const activeResponses = new Map<http.ServerResponse, () => void>();

  function trackResponse(
    _req: http.IncomingMessage,
    res: http.ServerResponse,
  ): void {
    if (completed || res.closed || activeResponses.has(res)) {
      return;
    }

    let cleaned = false;
    const onDone = (): void => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      res.removeListener("close", onDone);
      activeResponses.delete(res);

      if (shuttingDown && !completed) {
        server.closeIdleConnections();
      }
    };

    activeResponses.set(res, onDone);
    res.once("close", onDone);
  }

  function cleanupRequestTracking(): void {
    if (trackingCleaned) {
      return;
    }
    trackingCleaned = true;
    server.removeListener("request", trackResponse);
    for (const [res, onDone] of activeResponses) {
      res.removeListener("close", onDone);
    }
    activeResponses.clear();
  }

  server.on("request", trackResponse);

  function finalizeExit(code: number): void {
    completed = true;
    if (exitCalled) {
      return;
    }
    exitCalled = true;
    exitFn(code);
  }

  async function runOnShutdown(reason: string): Promise<boolean> {
    if (onShutdown === undefined) {
      return false;
    }
    try {
      await onShutdown();
      return false;
    } catch (error: unknown) {
      logger.error("shutdown_cleanup_error", { reason, error });
      return true;
    }
  }

  async function runShutdown(reason: string): Promise<void> {
    logger.info("shutdown_started", { reason, drainTimeoutMs });

    if (!server.listening) {
      cleanupRequestTracking();
      const cleanupFailed = await runOnShutdown(reason);
      const finalExitCode = cleanupFailed
        ? Math.max(requestedExitCode, 1)
        : requestedExitCode;
      logger.info("shutdown_completed", { reason, exitCode: finalExitCode });
      finalizeExit(finalExitCode);
      return;
    }

    let forced = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    await new Promise<void>((resolve) => {
      const finish = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        cleanupRequestTracking();
        resolve();
      };

      timer = setTimeout(() => {
        if (settled) {
          return;
        }
        forced = true;
        logger.warn("shutdown_drain_timeout_forcing_close", {
          reason,
          drainTimeoutMs,
        });
        server.closeAllConnections();
        finish();
      }, drainTimeoutMs);
      timer.unref();

      server.close((error) => {
        if (settled) {
          return;
        }
        if (error !== undefined) {
          logger.error("shutdown_close_error", { reason, error });
          forced = true;
        }
        finish();
      });

      server.closeIdleConnections();
    });

    if (timer !== undefined) {
      clearTimeout(timer);
    }

    const cleanupFailed = await runOnShutdown(reason);
    const hasFailure = forced || cleanupFailed;
    const finalExitCode = hasFailure
      ? Math.max(requestedExitCode, 1)
      : requestedExitCode;
    logger.info("shutdown_completed", {
      reason,
      forced,
      exitCode: finalExitCode,
    });
    finalizeExit(finalExitCode);
  }

  function shutdown(reason: string, exitCodeOnClean = 0): Promise<void> {
    if (shuttingDown && activeShutdown !== undefined) {
      if (!completed && exitCodeOnClean > requestedExitCode) {
        requestedExitCode = exitCodeOnClean;
        logger.warn("shutdown_exit_code_escalated", {
          reason,
          exitCode: requestedExitCode,
        });
      }
      return activeShutdown;
    }
    requestedExitCode = exitCodeOnClean;
    shuttingDown = true;
    activeShutdown = runShutdown(reason);
    return activeShutdown;
  }

  function registerSignalHandlers(): () => void {
    const onSigint = (): void => {
      void shutdown("SIGINT", 0);
    };
    const onSigterm = (): void => {
      void shutdown("SIGTERM", 0);
    };
    target.on("SIGINT", onSigint);
    target.on("SIGTERM", onSigterm);

    return () => {
      target.removeListener("SIGINT", onSigint);
      target.removeListener("SIGTERM", onSigterm);
    };
  }

  function registerFatalHandlers(): () => void {
    const onUnhandledRejection = (reason: unknown): void => {
      logger.error("fatal_unhandled_rejection", { error: reason });
      void shutdown("unhandledRejection", 1);
    };
    const onUncaughtException = (error: unknown): void => {
      logger.error("fatal_uncaught_exception", { error });
      void shutdown("uncaughtException", 1);
    };

    target.on("unhandledRejection", onUnhandledRejection);
    target.on("uncaughtException", onUncaughtException);

    return () => {
      target.removeListener("unhandledRejection", onUnhandledRejection);
      target.removeListener("uncaughtException", onUncaughtException);
    };
  }

  return {
    isShuttingDown: () => shuttingDown,
    shutdown,
    registerSignalHandlers,
    registerFatalHandlers,
  };
}
