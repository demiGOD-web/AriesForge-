/**
 * Runs `work` and does not resolve before `minMs` has elapsed. Used on endpoints
 * whose work differs between "account exists" and "account does not exist", so
 * response time does not reveal which case happened.
 */
export async function withMinDuration<T>(minMs: number, work: () => Promise<T>): Promise<T> {
  const started = Date.now();
  try {
    return await work();
  } finally {
    const remaining = minMs - (Date.now() - started);
    if (remaining > 0) await new Promise<void>(resolve => setTimeout(resolve, remaining));
  }
}
