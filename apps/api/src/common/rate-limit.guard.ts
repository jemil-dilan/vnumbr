import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RATE_LIMIT_KEY, type RateLimitOptions } from './rate-limit.decorator.js';

interface Bucket {
  count: number;
  resetAt: number;
}

interface RateLimitedRequest {
  ip?: string;
  method?: string;
  route?: { path?: string };
  url?: string;
  socket?: { remoteAddress?: string };
  headers: Record<string, string | string[] | undefined>;
}

const MAX_TRACKED_KEYS = 20_000;

/**
 * Fixed-window rate limiter for public endpoints. State is per process and
 * intentionally small; it exists to stop accidental loops and casual scraping,
 * not to replace an edge WAF.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly buckets = new Map<string, Bucket>();
  private lastPrune = 0;

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const options = this.reflector.getAllAndOverride<RateLimitOptions>(RATE_LIMIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!options) return true;

    const request = context.switchToHttp().getRequest<RateLimitedRequest>();
    const now = Date.now();
    const key = `${clientAddress(request)}|${request.method ?? 'GET'}|${request.route?.path ?? pathOf(request.url)}`;

    this.prune(now);
    const current = this.buckets.get(key);
    if (!current || current.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      return true;
    }
    if (current.count >= options.limit) {
      throw new HttpException(
        'Trop de requêtes. Patientez quelques secondes avant de réessayer.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    current.count += 1;
    return true;
  }

  private prune(now: number): void {
    if (this.buckets.size < MAX_TRACKED_KEYS && now - this.lastPrune < 60_000) return;
    this.lastPrune = now;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
    if (this.buckets.size > MAX_TRACKED_KEYS) this.buckets.clear();
  }
}

function clientAddress(request: RateLimitedRequest): string {
  const forwarded = request.headers['x-forwarded-for'];
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (typeof first === 'string' && first.length > 0) return first.split(',')[0]!.trim().slice(0, 64);
  return (request.ip ?? request.socket?.remoteAddress ?? 'unknown').slice(0, 64);
}

function pathOf(url: string | undefined): string {
  return (url ?? '').split('?')[0]!.slice(0, 120);
}
