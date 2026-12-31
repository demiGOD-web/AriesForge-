/**
 * How many reverse-proxy hops Express should trust when deriving `req.ip`.
 *
 * Behind nginx every connection arrives from 127.0.0.1. Without this setting the
 * rate limiter keys every client to the same address, so one noisy client (or an
 * attacker) exhausts the budget for everybody. Trusting too many hops is also
 * unsafe: clients could spoof X-Forwarded-For. So the default is one hop in
 * production (the bundled nginx config) and none elsewhere.
 */
export function resolveTrustProxy(env: { NODE_ENV?: string; TRUST_PROXY_HOPS?: string }): number | false {
  const raw = env.TRUST_PROXY_HOPS?.trim();
  if (raw) {
    if (!/^\d+$/.test(raw)) throw new Error('TRUST_PROXY_HOPS must be a non-negative integer');
    const hops = Number(raw);
    if (hops > 5) throw new Error('TRUST_PROXY_HOPS above 5 is not supported; check the proxy chain');
    return hops === 0 ? false : hops;
  }
  return env.NODE_ENV === 'production' ? 1 : false;
}
