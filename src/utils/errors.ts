export interface ConfigIssue {
  readonly key: string;
  readonly message: string;
}

export interface SafeErrorEnvelope {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly requestId: string;
  };
}

export interface AppErrorOptions {
  readonly code: string;
  readonly httpStatus: number;
  readonly expose: boolean;
  readonly cause?: unknown;
}

export class AppError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;
  public readonly expose: boolean;

  constructor(message: string, options: AppErrorOptions) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = new.target.name;
    this.code = options.code;
    this.httpStatus = options.httpStatus;
    this.expose = options.expose;
  }
}

export class ConfigError extends AppError {
  public readonly issues: readonly ConfigIssue[];

  constructor(issues: readonly ConfigIssue[], message?: string) {
    const summary =
      message ??
      (issues.length === 0
        ? "Invalid configuration."
        : `Invalid configuration: ${issues.map((issue) => `${issue.key} (${issue.message})`).join("; ")}`);
    super(summary, {
      code: "CONFIG_ERROR",
      httpStatus: 500,
      expose: false,
    });
    this.issues = issues.map((issue) => ({
      key: issue.key,
      message: issue.message,
    }));
  }
}

export class ValidationError extends AppError {
  constructor(
    message = "Invalid request.",
    httpStatus = 400,
    code = "BAD_REQUEST",
  ) {
    super(message, {
      code,
      httpStatus,
      expose: true,
    });
  }
}

export class NotFoundError extends AppError {
  constructor(message = "Resource not found.", code = "NOT_FOUND") {
    super(message, {
      code,
      httpStatus: 404,
      expose: true,
    });
  }
}

export class MethodNotAllowedError extends AppError {
  public readonly allowedMethods: readonly string[];

  constructor(
    allowedMethods: readonly string[],
    message = "Method not allowed.",
  ) {
    super(message, {
      code: "METHOD_NOT_ALLOWED",
      httpStatus: 405,
      expose: true,
    });
    this.allowedMethods = [...allowedMethods];
  }
}

export class TimeoutError extends AppError {
  constructor(message = "Request timed out.") {
    super(message, {
      code: "GATEWAY_TIMEOUT",
      httpStatus: 504,
      expose: true,
    });
  }
}

export class InternalError extends AppError {
  constructor(message = "Internal server error.", cause?: unknown) {
    super(message, {
      code: "INTERNAL_ERROR",
      httpStatus: 500,
      expose: false,
      cause,
    });
  }
}

export class DatabaseError extends AppError {
  constructor(message = "Database operation failed.", cause?: unknown) {
    super(message, {
      code: "DATABASE_ERROR",
      httpStatus: 500,
      expose: false,
      cause,
    });
  }
}

export class IdCollisionError extends AppError {
  constructor(message = "Identifier collision detected.") {
    super(message, {
      code: "ID_COLLISION",
      httpStatus: 409,
      expose: false,
    });
  }
}

export interface NormalizedHttpError {
  readonly httpStatus: number;
  readonly code: string;
  readonly message: string;
  readonly allowedMethods?: readonly string[];
  readonly envelope: SafeErrorEnvelope;
}

export function toSafeHttpError(
  error: unknown,
  requestId: string,
): NormalizedHttpError {
  if (error instanceof AppError && error.expose) {
    const base: NormalizedHttpError = {
      httpStatus: error.httpStatus,
      code: error.code,
      message: error.message,
      envelope: {
        error: {
          code: error.code,
          message: error.message,
          requestId,
        },
      },
    };
    if (error instanceof MethodNotAllowedError) {
      return {
        ...base,
        allowedMethods: error.allowedMethods,
      };
    }
    return base;
  }

  return {
    httpStatus: 500,
    code: "INTERNAL_ERROR",
    message: "Internal server error.",
    envelope: {
      error: {
        code: "INTERNAL_ERROR",
        message: "Internal server error.",
        requestId,
      },
    },
  };
}
