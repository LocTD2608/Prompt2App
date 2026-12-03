interface RateLimitGlobal {
  buckets: Map<string, number[]>;
}

const globalForRateLimit = globalThis as typeof globalThis & {
  __p2aRateLimitBuckets?: RateLimitGlobal;
};

function getBuckets(): Map<string, number[]> {
  if (!globalForRateLimit.__p2aRateLimitBuckets) {
    globalForRateLimit.__p2aRateLimitBuckets = {
      buckets: new Map<string, number[]>(),
    };
  }
  return globalForRateLimit.__p2aRateLimitBuckets.buckets;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export function getRateLimitPerMinute(): number {
  const parsed = Number(process.env.RATE_LIMIT_REQUESTS_PER_MINUTE || 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 10;
}

export function checkRateLimit(
  key: string,
  options?: { maxRequests?: number; windowMs?: number; nowMs?: number },
): RateLimitResult {
  const maxRequests = options?.maxRequests ?? getRateLimitPerMinute();
  const windowMs = options?.windowMs ?? 60_000;
  const nowMs = options?.nowMs ?? Date.now();
  const cutoff = nowMs - windowMs;

  const buckets = getBuckets();
  const existing = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);

  if (existing.length >= maxRequests) {
    const oldest = existing[0] ?? nowMs;
    const retryAfterMs = Math.max(1000, oldest + windowMs - nowMs);
    buckets.set(key, existing);
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    };
  }

  existing.push(nowMs);
  buckets.set(key, existing);
  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - existing.length),
    retryAfterSeconds: 0,
  };
}

export function resetRateLimiter(): void {
  getBuckets().clear();
}
