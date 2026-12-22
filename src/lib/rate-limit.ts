// Bounded in-memory sliding-window rate limiter (zero external dependencies).
interface Bucket {
  timestamps: number[];
}

const MAX_BUCKETS = 5_000;

function getStore(): Map<string, Bucket> {
  const g = globalThis as typeof globalThis & { __byteForgeRateLimitStore?: Map<string, Bucket> };
  if (!g.__byteForgeRateLimitStore) {
    g.__byteForgeRateLimitStore = new Map<string, Bucket>();
  }
  return g.__byteForgeRateLimitStore;
}

export function getClientKey(request: Request | undefined): string {
  if (!request?.headers) return "unknown";
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp.slice(0, 128);
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 128);
  }
  return "unknown";
}

export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
): { ok: true } | { ok: false; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - windowMs;
  const store = getStore();

  // Opportunistic bound to keep memory strictly finite.
  if (store.size > MAX_BUCKETS) {
    for (const [k, v] of store.entries()) {
      const kept = v.timestamps.filter((t) => t > cutoff);
      if (kept.length === 0) store.delete(k);
      else v.timestamps = kept;
    }
    if (store.size > MAX_BUCKETS) {
      const firstKey = store.keys().next().value;
      if (firstKey !== undefined) store.delete(firstKey);
    }
  }

  const bucket = store.get(key) ?? { timestamps: [] };
  const recent = bucket.timestamps.filter((t) => t > cutoff);

  if (recent.length >= limit) {
    const oldest = recent[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    bucket.timestamps = recent;
    store.set(key, bucket);
    return { ok: false, retryAfterSec };
  }

  recent.push(now);
  bucket.timestamps = recent;
  store.set(key, bucket);
  return { ok: true };
}

export function rateLimitResponse(retryAfterSec: number): Response {
  return Response.json(
    { error: "Too many requests. Please slow down and try again." },
    {
      status: 429,
      headers: {
        "Retry-After": String(retryAfterSec),
      },
    },
  );
}
