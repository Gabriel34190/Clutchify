/**
 * Domain errors. Services throw these; the Discord layer turns them into friendly,
 * ephemeral messages. Anything else is treated as an unexpected internal error
 * (logged with a reference id, generic message to the user).
 */
export class AppError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** Invalid input or forbidden state transition: message is shown verbatim to the user. */
export class UserError extends AppError {
  constructor(message: string) {
    super(message, 'USER_ERROR');
  }
}

export class NotFoundError extends AppError {
  constructor(message: string) {
    super(message, 'NOT_FOUND');
  }
}

export class PermissionError extends AppError {
  constructor(message = "Tu n'as pas la permission d'effectuer cette action.") {
    super(message, 'FORBIDDEN');
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super(message, 'CONFLICT');
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

/** Postgres unique_violation (23505), from node-postgres or PGlite. */
export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth++) {
    if (typeof current === 'object' && current !== null && 'code' in current && (current as { code: unknown }).code === '23505') {
      return true;
    }
    current = typeof current === 'object' && current !== null && 'cause' in current ? (current as { cause: unknown }).cause : undefined;
  }
  return false;
}
