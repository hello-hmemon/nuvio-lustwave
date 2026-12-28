import type http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseConfig } from "./config.js";
import { ADDON_VERSION, buildManifest } from "./manifest.js";
import { createAddonServer } from "./server.js";
import { ConfigError } from "./utils/errors.js";
import { createLogger, type Logger } from "./utils/logger.js";
import { createFailClosedSafetyGate } from "./utils/safety-boundary.js";
import {
  createShutdownController,
  type ShutdownController,
} from "./utils/shutdown.js";

export interface BindServerOptions {
  readonly server: http.Server;
  readonly port: number;
  readonly host: string;
  readonly shutdownController: ShutdownController;
  readonly logger: Logger;
}

export async function bindServer(options: BindServerOptions): Promise<boolean> {
  const { server, port, host, shutdownController, logger } = options;
  const unregisterSignals = shutdownController.registerSignalHandlers();
  const unregisterFatal = shutdownController.registerFatalHandlers();

  let bound = false;
  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException): void => {
        server.removeListener("listening", onListening);
        reject(error);
      };
      const onListening = (): void => {
        server.removeListener("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, host);
    });
    bound = true;
  } catch (error: unknown) {
    unregisterSignals();
    unregisterFatal();
    const errno = error as NodeJS.ErrnoException | null;
    if (errno?.code === "EADDRINUSE") {
      logger.error("server_bind_failed", {
        code: "EADDRINUSE",
        port,
      });
    } else if (errno?.code === "EACCES") {
      logger.error("server_bind_failed", {
        code: "EACCES",
        port,
      });
    } else {
      logger.error("server_bind_failed", { error });
    }
  }

  return bound;
}

function loadOptionalDotEnv(): void {
  try {
    process.loadEnvFile();
  } catch (error: unknown) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "ENOENT") {
      return;
    }
    throw error;
  }
}

async function main(): Promise<void> {
  const bootstrapLogger = createLogger({
    level: "info",
    version: ADDON_VERSION,
  });

  try {
    loadOptionalDotEnv();
  } catch (error: unknown) {
    bootstrapLogger.error("env_load_failed", { error });
    process.exitCode = 1;
    return;
  }

  let config;
  try {
    config = parseConfig(process.env);
  } catch (error: unknown) {
    if (error instanceof ConfigError) {
      bootstrapLogger.error("config_validation_failed", {
        issues: error.issues,
      });
    } else {
      bootstrapLogger.error("config_load_failed", { error });
    }
    process.exitCode = 1;
    return;
  }

  const logger = createLogger({
    level: config.logLevel,
    version: ADDON_VERSION,
  });

  for (const warning of config.warnings) {
    logger.warn("config_warning", { warning });
  }

  const manifest = buildManifest();
  const safetyGate = createFailClosedSafetyGate();
  const { server } = createAddonServer({
    manifest,
    safetyGate,
    logger,
  });

  const shutdownController = createShutdownController({
    server,
    logger,
  });

  const bound = await bindServer({
    server,
    port: config.port,
    host: config.host,
    shutdownController,
    logger,
  });
  if (!bound) {
    process.exitCode = 1;
    return;
  }

  logger.info("server_started", {
    host: config.host,
    port: config.port,
    baseUrl: config.baseUrl,
    logLevel: config.logLevel,
    enableProxy: config.enableProxy,
    enabledProvidersCount: config.enabledProviders.length,
  });
}

function isEntrypoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) {
    return false;
  }
  const currentFile = path.resolve(fileURLToPath(import.meta.url));
  const invokedFile = path.resolve(entry);
  if (process.platform === "win32") {
    return currentFile.toLowerCase() === invokedFile.toLowerCase();
  }
  return currentFile === invokedFile;
}

if (isEntrypoint()) {
  void main();
}
