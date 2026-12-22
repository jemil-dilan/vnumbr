import { SetMetadata } from '@nestjs/common';

export const RATE_LIMIT_KEY = 'vnumber:rate-limit';

export interface RateLimitOptions {
  /** Requests allowed per window for one client and route. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
}

/**
 * Applies an in-memory fixed-window limit to a controller or handler.
 *
 * The MVP runs a single API process; a shared counter (Redis) is a post-MVP
 * concern. Limits are deliberately generous for browsing and tight enough to
 * blunt scripted scraping of the public catalog.
 */
export const RateLimit = (options: RateLimitOptions) => SetMetadata(RATE_LIMIT_KEY, options);
