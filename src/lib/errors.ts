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

export function isAppError(e: unknown): e is AppError {
  return e instanceof AppError;
}

/** Postgres unique_violation (23505), from node-postgres or PGlite. */
export function isUniqueViolation(e: unknown): boolean {
  let cur: unknown = e;
  for (let i = 0; i < 4 && cur; i++) {
    if (typeof cur === 'object' && cur !== null && 'code' in cur && (cur as { code: unknown }).code === '23505') {
      return true;
    }
    cur = typeof cur === 'object' && cur !== null && 'cause' in cur ? (cur as { cause: unknown }).cause : undefined;
  }
  return false;
}
