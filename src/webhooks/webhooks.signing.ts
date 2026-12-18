import { createHash } from 'node:crypto';
import { SignJWT } from 'jose';

/**
 * W2: every webhook carries `Authorization: <jwt>`, an HS256 JWT signed with
 * the project's secret, `iss` = the project's key id, and a `sha256` claim
 * holding the base64 SHA-256 of the exact body bytes.
 *
 * The signature is the same scheme LiveKit uses for its own webhooks, so the
 * receiving app verifies it the same way: check the JWT with its key + secret,
 * then compare `sha256` with the hash of the raw body. Only the body differs:
 * it is cog_meet's JSON (webhooks.types.ts), not LiveKit's.
 */
export function bodySha256(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('base64');
}

export async function signWebhook(body: string, keyId: string, secret: string, ttlSeconds = 5 * 60): Promise<string> {
  return new SignJWT({ sha256: bodySha256(body) })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(keyId)
    .setIssuedAt()
    .setNotBefore('0s')
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(new TextEncoder().encode(secret));
}
