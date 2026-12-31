import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';

type Bucket = { timestamps: number[]; touchedAt: number };
/** Process-local defence in depth. Keep the global IP throttle as an additional layer. */
@Injectable()
export class AssistantRateLimitGuard implements CanActivate {
  private readonly buckets = new Map<string, Bucket>();
  private readonly windowMs = 60_000;
  private checks = 0;

  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{ user?: TenantPrincipal }>();
    const principal = req.user;
    if (!principal?.tenantId || !principal.userId) {
      throw new HttpException('Assistant identity is unavailable', HttpStatus.TOO_MANY_REQUESTS);
    }

    const now = Date.now();
    const userKey = `u:${principal.tenantId}:${principal.userId}`;
    const tenantKey = `t:${principal.tenantId}`;
    // Periodically remove idle keys so long-lived processes do not retain every user forever.
    if (++this.checks % 100 === 0 || this.buckets.size >= 5000) this.prune(now);

    const configured = Number(this.config.get('ASSISTANT_USER_RATE_PER_MIN') ?? 12);
    const userLimit = Number.isInteger(configured) && configured > 0 ? Math.min(configured, 120) : 12;

    // Check both limits before mutating either bucket. A company-level rejection
    // must not consume that user's remaining allowance.
    this.assertAvailable(userKey, userLimit, now);
    this.assertAvailable(tenantKey, 60, now);
    this.consume(userKey, now);
    this.consume(tenantKey, now);
    return true;
  }

  private current(key: string, now: number): Bucket {
    const bucket = this.buckets.get(key) || { timestamps: [], touchedAt: now };
    bucket.timestamps = bucket.timestamps.filter(timestamp => now - timestamp < this.windowMs);
    return bucket;
  }

  private assertAvailable(key: string, limit: number, now: number): void {
    if (this.current(key, now).timestamps.length >= limit) {
      throw new HttpException('Assistant rate limit reached. Please wait a minute and try again.', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  private consume(key: string, now: number): void {
    const bucket = this.current(key, now);
    bucket.touchedAt = now;
    bucket.timestamps.push(now);
    this.buckets.set(key, bucket);
  }

  private prune(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.touchedAt >= this.windowMs) this.buckets.delete(key);
    }
  }
}
