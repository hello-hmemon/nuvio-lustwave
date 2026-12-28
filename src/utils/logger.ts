import { AppError } from "./errors.js";

export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

export interface LogSink {
  write(chunk: string): unknown;
}

export interface LoggerOptions {
  readonly level: LogLevel;
  readonly version: string;
  readonly service?: string;
  readonly stdout?: LogSink;
  readonly stderr?: LogSink;
  readonly now?: () => Date;
  readonly bindings?: Readonly<Record<string, unknown>>;
}

export interface Logger {
  readonly level: LogLevel;
  debug(msg: string, meta?: Readonly<Record<string, unknown>>): void;
  info(msg: string, meta?: Readonly<Record<string, unknown>>): void;
  warn(msg: string, meta?: Readonly<Record<string, unknown>>): void;
  error(msg: string, meta?: Readonly<Record<string, unknown>>): void;
  child(bindings: Readonly<Record<string, unknown>>): Logger;
}

const REDACTED = "[REDACTED]";
const CIRCULAR = "[Circular]";
const TRUNCATED = "[Truncated]";
const MAX_DEPTH = 6;
const MAX_STRING_LENGTH = 2048;

const SENSITIVE_KEYS = new Set<string>([
  "authorization",
  "proxyauthorization",
  "cookie",
  "setcookie",
  "xcsrftoken",
  "xxsrftoken",
  "xapikey",
  "apikey",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "session",
  "sessionid",
  "secret",
  "proxysigningsecret",
  "password",
  "passwd",
  "credential",
  "credentials",
  "signature",
  "sig",
  "hmac",
]);

const NON_NEWLINE_CTRL_GLOBAL = /[\x00-\x09\x0b\x0c\x0e-\x1f\x7f]/g;
const NEWLINE_GLOBAL = /[\r\n]/g;
const URL_IN_TEXT_REGEX = /\bhttps?:\/\/[^\s"'<>]+/gi;
const BEARER_REGEX = /\b(bearer)[ \t]+[^\s"'<>]+/gi;
const BASIC_REGEX = /\b(basic)[ \t]+[^\s"'<>]+/gi;
const HEADER_INLINE_REGEX =
  /\b(authorization|proxy-authorization|cookie|set-cookie|x-csrf-token|x-xsrf-token|x-api-key)[ \t]*:[ \t]*[^\r\n]+/gi;
const KV_INLINE_REGEX =
  /\b([a-zA-Z0-9_-]{2,32})=([^\s&;,]+)/g;

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[-_]/g, "");
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEYS.has(normalizeKey(key));
}

function redactUrlString(rawUrl: string): string {
  let trailing = "";
  let candidate = rawUrl;
  while (/[).,;]$/.test(candidate)) {
    trailing = candidate.slice(-1) + trailing;
    candidate = candidate.slice(0, -1);
  }

  try {
    const parsed = new URL(candidate);
    const hasUserinfo = parsed.username !== "" || parsed.password !== "";
    const hasQuery = parsed.search !== "";
    const hasHash = parsed.hash !== "";
    const authPart = hasUserinfo ? `${REDACTED}@` : "";
    const queryPart = hasQuery ? `?${REDACTED}` : "";
    const hashPart = hasHash ? `#${REDACTED}` : "";
    return `${parsed.protocol}//${authPart}${parsed.host}${parsed.pathname}${queryPart}${hashPart}${trailing}`;
  } catch {
    return `${REDACTED}${trailing}`;
  }
}

export function sanitizeLogString(input: string): string {
  // Strip non-newline control characters first so obfuscated bytes cannot bypass
  // header matching while preserving \r/\n as line boundaries for header redaction.
  let value = input.replace(NON_NEWLINE_CTRL_GLOBAL, " ");
  value = value.replace(URL_IN_TEXT_REGEX, (match) => redactUrlString(match));
  value = value.replace(
    HEADER_INLINE_REGEX,
    (_match, headerName: string) => `${headerName}: ${REDACTED}`,
  );
  value = value.replace(BEARER_REGEX, (_match, scheme: string) => `${scheme} ${REDACTED}`);
  value = value.replace(BASIC_REGEX, (_match, scheme: string) => `${scheme} ${REDACTED}`);
  value = value.replace(KV_INLINE_REGEX, (match, key: string) => {
    if (isSensitiveKey(key)) {
      return `${key}=${REDACTED}`;
    }
    return match;
  });
  value = value.replace(NEWLINE_GLOBAL, " ");

  if (value.length > MAX_STRING_LENGTH) {
    return `${value.slice(0, MAX_STRING_LENGTH)}...`;
  }
  return value;
}

function sanitizeError(
  error: Error,
  includeStack: boolean,
): Record<string, unknown> {
  const result: Record<string, unknown> = {
    name: sanitizeLogString(error.name),
    message: sanitizeLogString(error.message),
  };

  if (error instanceof AppError) {
    result["code"] = sanitizeLogString(error.code);
  } else {
    const maybeCode = (error as { code?: unknown }).code;
    if (typeof maybeCode === "string" || typeof maybeCode === "number") {
      result["code"] = sanitizeLogString(String(maybeCode));
    }
  }

  if (includeStack && typeof error.stack === "string") {
    result["stack"] = sanitizeLogString(error.stack);
  }

  return result;
}

function sanitizeValue(
  value: unknown,
  seen: WeakSet<object>,
  depth: number,
  includeStack: boolean,
): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    return sanitizeLogString(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "symbol" || typeof value === "function") {
    return `[${typeof value}]`;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
  }
  if (value instanceof Error) {
    return sanitizeError(value, includeStack);
  }
  if (typeof value === "object") {
    if (seen.has(value)) {
      return CIRCULAR;
    }
    if (depth >= MAX_DEPTH) {
      return TRUNCATED;
    }
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        return value.map((item) =>
          sanitizeValue(item, seen, depth + 1, includeStack),
        );
      }
      const record: Record<string, unknown> = {};
      for (const [key, entryValue] of Object.entries(value)) {
        const cleanKey = sanitizeLogString(key);
        if (isSensitiveKey(key)) {
          record[cleanKey] = REDACTED;
        } else {
          record[cleanKey] = sanitizeValue(
            entryValue,
            seen,
            depth + 1,
            includeStack,
          );
        }
      }
      return record;
    } finally {
      seen.delete(value);
    }
  }
  return sanitizeLogString(String(value));
}

function sanitizeBindings(
  raw: Readonly<Record<string, unknown>> | undefined,
  includeStack: boolean,
): Record<string, unknown> {
  if (raw === undefined) {
    return {};
  }
  const seen = new WeakSet<object>();
  const sanitized = sanitizeValue(raw, seen, 0, includeStack);
  if (sanitized !== null && typeof sanitized === "object" && !Array.isArray(sanitized)) {
    return sanitized as Record<string, unknown>;
  }
  return {};
}

export function createLogger(options: LoggerOptions): Logger {
  const level = options.level;
  const service = options.service ?? "nuvio-lustwave";
  const version = options.version;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const now = options.now ?? (() => new Date());
  const baseBindings = sanitizeBindings(options.bindings, false);

  function emit(
    entryLevel: Exclude<LogLevel, "silent">,
    msg: string,
    meta?: Readonly<Record<string, unknown>>,
  ): void {
    if (LEVEL_PRIORITY[entryLevel] < LEVEL_PRIORITY[level]) {
      return;
    }

    const includeStack = entryLevel === "debug";
    const payload: Record<string, unknown> = {
      ts: now().toISOString(),
      level: entryLevel,
      service,
      version,
      ...baseBindings,
    };

    if (meta !== undefined) {
      const sanitizedMeta = sanitizeBindings(meta, includeStack);
      for (const [key, value] of Object.entries(sanitizedMeta)) {
        if (key === "ts" || key === "level" || key === "service" || key === "version") {
          continue;
        }
        payload[key] = value;
      }
    }

    payload["msg"] = sanitizeLogString(msg);
    const line = `${JSON.stringify(payload)}\n`;
    const sink = entryLevel === "warn" || entryLevel === "error" ? stderr : stdout;
    sink.write(line);
  }

  return {
    level,
    debug(msg, meta) {
      emit("debug", msg, meta);
    },
    info(msg, meta) {
      emit("info", msg, meta);
    },
    warn(msg, meta) {
      emit("warn", msg, meta);
    },
    error(msg, meta) {
      emit("error", msg, meta);
    },
    child(bindings) {
      return createLogger({
        level,
        service,
        version,
        stdout,
        stderr,
        now,
        bindings: {
          ...baseBindings,
          ...bindings,
        },
      });
    },
  };
}
