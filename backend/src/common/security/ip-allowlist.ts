/** Optional network restriction for the platform console. Empty/undefined list = no restriction. */
export function parseAllowedIps(raw: string | undefined): string[] {
  return (raw ?? '').split(',').map(s => s.trim()).filter(Boolean);
}

export function ipAllowed(allowed: string[], ip: string | undefined): boolean {
  if (!allowed.length) return true;
  if (!ip) return false;
  const normalized = ip.startsWith('::ffff:') ? ip.slice(7) : ip; // IPv4-mapped IPv6
  return allowed.includes(normalized);
}
