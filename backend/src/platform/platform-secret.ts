import { assertStrongJwtSecret } from '../common/security/jwt-secret';

/**
 * Platform tokens are signed with their own secret so a tenant token can never validate on a platform
 * route (and the reverse), even if a claim check were ever wrong.
 */
export function assertPlatformJwtSecret(platformSecret: string | undefined, tenantSecret: string | undefined): string {
  if (!platformSecret) throw new Error('PLATFORM_JWT_SECRET is not set');
  const secret = assertStrongJwtSecret(platformSecret);
  if (tenantSecret && secret === tenantSecret) throw new Error('PLATFORM_JWT_SECRET must differ from JWT_SECRET');
  return secret;
}

export type PlatformPrincipal = { adminId: string; email: string; name: string; typ: 'platform' };
