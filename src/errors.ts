// Expected refusals raised by services. They carry a snake_case code only;
// the API layer (src/api/server.ts) maps each code to an HTTP status.
// Services never know about HTTP (docs/conventions.md §5).

export type ErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'validation_failed'
  | 'room_not_found'
  | 'participant_not_found'
  | 'limit_reached'
  | 'payload_too_large'
  | 'rate_limited';

export class DomainError extends Error {
  constructor(
    public readonly code: ErrorCode,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(code);
    this.name = 'DomainError';
  }
}
