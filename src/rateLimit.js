'use strict';

/**
 * Fixed-window rate limiter, in memory.
 *
 * Each key (client IP) gets `max` requests per `windowMs`. Fixed
 * windows are simple and predictable; the known trade-off is a burst
 * of up to 2x the limit across a window boundary, which is acceptable
 * for link creation. State is per-process: behind multiple instances
 * this must move to a shared store (e.g. Redis INCR + EXPIRE), which
 * the README's scaling section covers.
 */
class FixedWindowRateLimiter {
  constructor({ max = 30, windowMs = 60_000 } = {}) {
    if (!Number.isInteger(max) || max <= 0) throw new Error('max must be a positive integer');
    if (!Number.isFinite(windowMs) || windowMs <= 0) throw new Error('windowMs must be positive');
    this.max = max;
    this.windowMs = windowMs;
    this.buckets = new Map(); // key -> { count, resetAt }
  }

  check(key, nowMs = Date.now()) {
    let bucket = this.buckets.get(key);
    if (!bucket || nowMs >= bucket.resetAt) {
      bucket = { count: 0, resetAt: nowMs + this.windowMs };
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;
    const allowed = bucket.count <= this.max;
    return {
      allowed,
      limit: this.max,
      remaining: Math.max(0, this.max - bucket.count),
      resetAt: bucket.resetAt,
      retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((bucket.resetAt - nowMs) / 1000))
    };
  }

  /** Drop expired buckets so the map cannot grow without bound. */
  prune(nowMs = Date.now()) {
    for (const [key, bucket] of this.buckets) {
      if (nowMs >= bucket.resetAt) this.buckets.delete(key);
    }
  }
}

module.exports = { FixedWindowRateLimiter };
