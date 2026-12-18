import { randomUUID } from 'node:crypto';

const TRACE_ID = /^[A-Za-z0-9._-]{8,128}$/;

// Accept an incoming X-Trace-Id (conventions §11) or create one.
export function traceIdFrom(header: string | string[] | undefined): string {
  const value = Array.isArray(header) ? header[0] : header;
  return value && TRACE_ID.test(value) ? value : randomUUID();
}
