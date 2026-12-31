import { AsyncLocalStorage } from 'node:async_hooks';

/** Per-request facts the audit trail records (never used for authorization). */
export type RequestContext = { ip?: string; userAgent?: string };

const storage = new AsyncLocalStorage<RequestContext>();

export const runWithRequestContext = <T>(ctx: RequestContext, fn: () => T): T => storage.run(ctx, fn);
export const getRequestContext = (): RequestContext | undefined => storage.getStore();

type Req = { ip?: string; headers: Record<string, string | string[] | undefined> };

/** Express middleware. Register AFTER `trust proxy` is set so `req.ip` is the real client. */
export function requestContextMiddleware(req: Req, _res: unknown, next: () => void): void {
  const ua = req.headers['user-agent'];
  const userAgent = (Array.isArray(ua) ? ua[0] : ua)?.slice(0, 255);
  runWithRequestContext({ ip: req.ip, userAgent }, next);
}
