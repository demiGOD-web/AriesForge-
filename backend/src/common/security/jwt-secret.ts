const PLACEHOLDER = /(replace|change[_-]?me|changeit|example|placeholder|your[_-]?secret|secret[_-]?here|todo)/i;

/** Returns the secret if it is usable for signing JWTs, otherwise throws. */
export function assertStrongJwtSecret(secret: string | undefined): string {
  if (!secret) throw new Error('JWT_SECRET is not set');
  if (secret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
  // .env.example ships a 34-character placeholder; it must never boot a real server.
  if (PLACEHOLDER.test(secret)) throw new Error('JWT_SECRET looks like a placeholder; generate one with: openssl rand -base64 48');
  if (new Set(secret).size < 10) throw new Error('JWT_SECRET has too little variety; generate one with: openssl rand -base64 48');
  return secret;
}
