/**
 * Creates (or resets) a platform admin, i.e. a SaaS-owner account for /api/platform.
 *
 *   npm run platform:create-admin -- owner@example.com "Your Name"
 *
 * Reads PLATFORM_DATABASE_URL (falls back to DATABASE_URL outside production). Set PLATFORM_ADMIN_PASSWORD
 * to choose the password; otherwise a strong one is generated. The password and the authenticator secret
 * are printed ONCE and stored only as a bcrypt hash / in the database. Re-running for an existing email
 * replaces the password and authenticator secret (use it to recover access).
 */
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import { BCRYPT_COST } from '../src/common/security/password';
import { generateTotpSecret, otpauthUri } from '../src/common/security/totp';

async function main() {
  const [emailArg, ...nameParts] = process.argv.slice(2);
  const email = (emailArg ?? '').trim().toLowerCase();
  const name = nameParts.join(' ').trim() || 'Platform owner';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { console.error('Usage: npm run platform:create-admin -- <email> ["Full Name"]'); process.exit(1); }

  const provided = process.env.PLATFORM_ADMIN_PASSWORD;
  if (provided !== undefined && provided.length < 14) { console.error('PLATFORM_ADMIN_PASSWORD must be at least 14 characters'); process.exit(1); }
  const password = provided ?? randomBytes(18).toString('base64url');
  const totpSecret = generateTotpSecret();

  const url = process.env.PLATFORM_DATABASE_URL ?? (process.env.NODE_ENV === 'production' ? undefined : process.env.DATABASE_URL);
  if (!url) { console.error('PLATFORM_DATABASE_URL is required'); process.exit(1); }
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
    const existing = await db.platformAdmin.findUnique({ where: { email }, select: { id: true } });
    const admin = await db.platformAdmin.upsert({
      where: { email },
      create: { email, name, passwordHash, totpSecret },
      update: { name, passwordHash, totpSecret, lastTotpStep: null, failedLogins: 0, lockedUntil: null, isActive: true },
      select: { id: true },
    });
    await db.platformAuditLog.create({ data: { adminId: admin.id, action: existing ? 'PLATFORM_ADMIN_RESET' : 'PLATFORM_ADMIN_CREATED', metadata: { via: 'cli' } } });
    console.log(`\nPlatform admin ${existing ? 'reset' : 'created'}: ${email}`);
    if (provided === undefined) console.log(`Password (shown once): ${password}`);
    console.log(`Authenticator secret (shown once): ${totpSecret}`);
    console.log(`otpauth URI (paste into an authenticator app, or make a QR code from it):\n${otpauthUri(totpSecret, email)}\n`);
  } finally {
    await db.$disconnect();
  }
}
main().catch(e => { console.error(e); process.exit(1); });
