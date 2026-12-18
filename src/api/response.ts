// docs/conventions.md §9: one JSON envelope, snake_case error codes.

export interface Success<T> {
  success: true;
  message: string;
  data: T;
}

export interface Failure {
  success: false;
  message: string;
  errors: Record<string, unknown>;
}

export function ok<T>(message: string, data: T): Success<T> {
  return { success: true, message, data };
}

export function fail(message: string, errors: Record<string, unknown> = {}): Failure {
  return { success: false, message, errors };
}
