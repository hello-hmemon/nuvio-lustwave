import { isIP } from "node:net";
import path from "node:path";
import { ConfigError, type ConfigIssue } from "./utils/errors.js";
import type { LogLevel } from "./utils/logger.js";

export type EnvMap = Readonly<Record<string, string | undefined>>;

export interface AppConfig {
  readonly port: number;
  readonly host: string;
  readonly baseUrl: string;
  readonly dataDir: string;
  readonly enabledProviders: readonly string[];
  readonly enableProxy: false;
  readonly proxyAllowedHosts: readonly string[];
  readonly proxySigningSecret?: string;
  readonly requestTimeoutMs: number;
  readonly fanoutBudgetMs: number;
  readonly cacheTtlMs: number;
  readonly logLevel: LogLevel;
  readonly warnings: readonly string[];
}

const STRICT_INT_REGEX = /^\d+$/;
const PROVIDER_CODE_REGEX = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const WHITESPACE_OR_CTRL_REGEX = /[\s\x00-\x1f\x7f]/;
const HOSTNAME_REGEX =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const VALID_LOG_LEVELS = new Set<string>([
  "debug",
  "info",
  "warn",
  "error",
  "silent",
]);
const PLACEHOLDER_SECRETS = new Set<string>([
  "changeme",
  "change-me",
  "secret",
  "replace-me",
  "your-secret-here",
]);
const MIN_PROXY_SECRET_LENGTH = 32;

function parseStrictInt(
  raw: string | undefined,
  key: string,
  defaultValue: number,
  min: number,
  max: number,
  issues: ConfigIssue[],
): number {
  if (raw === undefined || raw.trim() === "") {
    return defaultValue;
  }
  const trimmed = raw.trim();
  if (!STRICT_INT_REGEX.test(trimmed)) {
    issues.push({ key, message: "must be a non-negative integer" });
    return defaultValue;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    issues.push({ key, message: `must be between ${min} and ${max}` });
    return defaultValue;
  }
  return parsed;
}

function parseStrictBoolean(
  raw: string | undefined,
  key: string,
  defaultValue: boolean,
  issues: ConfigIssue[],
): boolean {
  if (raw === undefined || raw.trim() === "") {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true") {
    return true;
  }
  if (normalized === "false") {
    return false;
  }
  issues.push({ key, message: "must be strictly 'true' or 'false'" });
  return defaultValue;
}

function parseCsvList(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim() === "") {
    return [];
  }
  const seen = new Set<string>();
  const items: string[] = [];
  for (const part of raw.split(",")) {
    const normalized = part.trim().toLowerCase();
    if (normalized === "" || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    items.push(normalized);
  }
  return items;
}

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return (
    normalized === "127.0.0.1" ||
    normalized === "localhost" ||
    normalized === "::1" ||
    normalized === "[::1]"
  );
}

function isWildcardBindHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === "0.0.0.0" || normalized === "::" || normalized === "[::]";
}

const ALL_DIGITS_REGEX = /^\d+$/;

function normalizeAndValidateHost(rawHost: string): string | undefined {
  if (
    rawHost.length === 0 ||
    WHITESPACE_OR_CTRL_REGEX.test(rawHost) ||
    rawHost.includes("%")
  ) {
    return undefined;
  }

  if (rawHost.startsWith("[") && rawHost.endsWith("]")) {
    const inner = rawHost.slice(1, -1);
    return isIP(inner) === 6 ? inner : undefined;
  }
  if (rawHost.includes("[") || rawHost.includes("]")) {
    return undefined;
  }

  const ipVersion = isIP(rawHost);
  if (ipVersion === 4 || ipVersion === 6) {
    return rawHost;
  }

  if (rawHost.includes(":")) {
    return undefined;
  }

  const lower = rawHost.toLowerCase();
  if (!HOSTNAME_REGEX.test(lower)) {
    return undefined;
  }
  const lastLabel = lower.slice(lower.lastIndexOf(".") + 1);
  if (ALL_DIGITS_REGEX.test(lastLabel)) {
    return undefined;
  }
  return rawHost;
}

function defaultBaseUrlForHost(host: string, port: number): string {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (isIP(bare) === 6) {
    return `http://[${bare}]:${port}`;
  }
  return `http://${bare}:${port}`;
}

export function parseConfig(env: EnvMap): AppConfig {
  const issues: ConfigIssue[] = [];
  const warnings: string[] = [];

  const port = parseStrictInt(env["PORT"], "PORT", 3000, 1, 65535, issues);

  const rawHost = env["HOST"];
  let host = "127.0.0.1";
  if (rawHost !== undefined && rawHost.trim() !== "") {
    const trimmedHost = rawHost.trim();
    if (WHITESPACE_OR_CTRL_REGEX.test(trimmedHost)) {
      issues.push({ key: "HOST", message: "must not contain whitespace or control characters" });
    } else {
      const normalizedHost = normalizeAndValidateHost(trimmedHost);
      if (normalizedHost === undefined) {
        issues.push({
          key: "HOST",
          message: "must be a valid IPv4 address, IPv6 address, or hostname",
        });
      } else {
        host = normalizedHost;
      }
    }
  }
  if (!isLoopbackHost(host)) {
    warnings.push(
      `HOST is set to non-loopback address "${host}". Ensure network access controls are configured.`,
    );
  }

  const rawBaseUrl = env["BASE_URL"];
  let baseUrl = defaultBaseUrlForHost(host, port);
  if (rawBaseUrl === undefined || rawBaseUrl.trim() === "") {
    if (isWildcardBindHost(host)) {
      warnings.push(
        "BASE_URL is not explicitly set while HOST is a wildcard bind address.",
      );
    }
  } else {
    const trimmedBaseUrl = rawBaseUrl.trim();
    try {
      const parsed = new URL(trimmedBaseUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        issues.push({ key: "BASE_URL", message: "must use http: or https: protocol" });
      }
      if (parsed.username !== "" || parsed.password !== "") {
        issues.push({ key: "BASE_URL", message: "must not contain embedded credentials" });
      }
      if (parsed.search !== "" || parsed.hash !== "") {
        issues.push({ key: "BASE_URL", message: "must not contain query string or fragment" });
      }
      baseUrl = parsed.toString().replace(/\/+$/, "");
    } catch {
      issues.push({ key: "BASE_URL", message: "must be a valid URL" });
    }
  }

  // DATA_DIR is validated and resolved only; M1 NEVER creates directories or touches SQLite.
  const rawDataDir = env["DATA_DIR"];
  let dataDir = path.resolve("./data");
  if (rawDataDir !== undefined && rawDataDir.trim() !== "") {
    if (rawDataDir.includes("\0")) {
      issues.push({ key: "DATA_DIR", message: "must not contain null bytes" });
    } else {
      dataDir = path.resolve(rawDataDir.trim());
    }
  }

  const enabledProviders = parseCsvList(env["ENABLED_PROVIDERS"]);
  for (const provider of enabledProviders) {
    if (!PROVIDER_CODE_REGEX.test(provider)) {
      issues.push({
        key: "ENABLED_PROVIDERS",
        message: "contains an invalid provider identifier",
      });
    }
  }
  if (enabledProviders.length > 0) {
    issues.push({
      key: "ENABLED_PROVIDERS",
      message: "must be empty in M1 (no approved providers are implemented)",
    });
  }

  const enableProxy = parseStrictBoolean(
    env["ENABLE_PROXY"],
    "ENABLE_PROXY",
    false,
    issues,
  );
  const proxyAllowedHosts = parseCsvList(env["PROXY_ALLOWED_HOSTS"]);
  for (const entry of proxyAllowedHosts) {
    if (
      entry.includes("://") ||
      entry.includes("/") ||
      entry.includes(":") ||
      entry.includes("*") ||
      !HOSTNAME_REGEX.test(entry)
    ) {
      issues.push({
        key: "PROXY_ALLOWED_HOSTS",
        message: "must contain valid bare hostnames only (no scheme, path, port, or wildcard)",
      });
      break;
    }
  }

  const rawProxySecret = env["PROXY_SIGNING_SECRET"];
  const trimmedProxySecret =
    rawProxySecret === undefined ? "" : rawProxySecret.trim();

  if (enableProxy) {
    issues.push({
      key: "ENABLE_PROXY",
      message: "must be false in M1 (stream proxy is not implemented)",
    });
    if (proxyAllowedHosts.length === 0) {
      issues.push({
        key: "PROXY_ALLOWED_HOSTS",
        message: "must be non-empty when ENABLE_PROXY is true",
      });
    }
    if (
      trimmedProxySecret.length < MIN_PROXY_SECRET_LENGTH ||
      PLACEHOLDER_SECRETS.has(trimmedProxySecret.toLowerCase())
    ) {
      issues.push({
        key: "PROXY_SIGNING_SECRET",
        message: `must be at least ${MIN_PROXY_SECRET_LENGTH} non-placeholder characters when ENABLE_PROXY is true`,
      });
    }
  } else if (proxyAllowedHosts.length > 0) {
    warnings.push(
      "PROXY_ALLOWED_HOSTS is configured while ENABLE_PROXY is false; entries are ignored.",
    );
  }

  const requestTimeoutMs = parseStrictInt(
    env["REQUEST_TIMEOUT_MS"],
    "REQUEST_TIMEOUT_MS",
    10000,
    1000,
    30000,
    issues,
  );
  const fanoutBudgetMs = parseStrictInt(
    env["FANOUT_BUDGET_MS"],
    "FANOUT_BUDGET_MS",
    12000,
    1000,
    45000,
    issues,
  );
  if (fanoutBudgetMs < requestTimeoutMs) {
    issues.push({
      key: "FANOUT_BUDGET_MS",
      message: "must be greater than or equal to REQUEST_TIMEOUT_MS",
    });
  }
  if (fanoutBudgetMs >= 60000) {
    issues.push({
      key: "FANOUT_BUDGET_MS",
      message: "must be less than 60000ms (Nuvio client timeout)",
    });
  }

  const cacheTtlMs = parseStrictInt(
    env["CACHE_TTL_MS"],
    "CACHE_TTL_MS",
    300000,
    0,
    86400000,
    issues,
  );

  const rawLogLevel = env["LOG_LEVEL"];
  let logLevel: LogLevel = "info";
  if (rawLogLevel !== undefined && rawLogLevel.trim() !== "") {
    const normalized = rawLogLevel.trim().toLowerCase();
    if (!VALID_LOG_LEVELS.has(normalized)) {
      issues.push({
        key: "LOG_LEVEL",
        message: "must be one of: debug, info, warn, error, silent",
      });
    } else {
      logLevel = normalized as LogLevel;
    }
  }

  if (issues.length > 0) {
    throw new ConfigError(issues);
  }

  const config: AppConfig = {
    port,
    host,
    baseUrl,
    dataDir,
    enabledProviders,
    enableProxy: false,
    proxyAllowedHosts,
    requestTimeoutMs,
    fanoutBudgetMs,
    cacheTtlMs,
    logLevel,
    warnings,
  };

  if (trimmedProxySecret.length > 0) {
    return {
      ...config,
      proxySigningSecret: trimmedProxySecret,
    };
  }
  return config;
}
