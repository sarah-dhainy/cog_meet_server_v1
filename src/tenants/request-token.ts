import { SignJWT } from 'jose';

/**
 * How a project backend signs a call to the server API (S6). This is the
 * reference implementation: edu_lab's Laravel driver does the same in PHP
 * (HS256, `iss` = key id, `iat` and `exp` at most 10 minutes apart).
 */
export async function signRequestToken(keyId: string, secret: string, ttlSeconds = 60): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(keyId)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(new TextEncoder().encode(secret));
}
