export interface RateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
  remaining: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

/**
 * 进程内固定窗口限流。单实例部署足够；多实例时需要换成共享存储。
 */
export class InMemoryRateLimiter {
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly buckets = new Map<string, Bucket>();

  constructor(options: { windowMs: number; maxRequests: number }) {
    if (!Number.isInteger(options.windowMs) || options.windowMs <= 0) {
      throw new Error('限流窗口必须大于 0。');
    }
    if (!Number.isInteger(options.maxRequests) || options.maxRequests <= 0) {
      throw new Error('限流次数必须大于 0。');
    }
    this.windowMs = options.windowMs;
    this.maxRequests = options.maxRequests;
  }

  consume(key: string, now = Date.now()): RateLimitResult {
    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      this.prune(now);
      return { allowed: true, retryAfterMs: 0, remaining: this.maxRequests - 1 };
    }

    if (existing.count >= this.maxRequests) {
      return {
        allowed: false,
        retryAfterMs: Math.max(0, existing.resetAt - now),
        remaining: 0
      };
    }

    existing.count += 1;
    return {
      allowed: true,
      retryAfterMs: 0,
      remaining: this.maxRequests - existing.count
    };
  }

  reset(): void {
    this.buckets.clear();
  }

  private prune(now: number): void {
    if (this.buckets.size < 10000) return;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }
}
