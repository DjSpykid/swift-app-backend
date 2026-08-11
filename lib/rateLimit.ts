import { ApiError } from "./http";
import { connectDB } from "./db";
import { RateLimit } from "@/models/RateLimit";

/**
 * Fixed-window per-IP rate limiting, stored in MongoDB.
 *
 * The counter has to be shared: on a serverless platform each request may hit a
 * different short-lived instance, so an in-process Map would let a caller reset
 * their own budget just by being routed elsewhere.
 */
export function clientIp(req: Request): string {
  // On Vercel, x-forwarded-for is set by the platform and the left-most entry is
  // the real client. Behind another proxy, confirm it can't be spoofed.
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim();
  return req.headers.get("x-real-ip") || "unknown";
}

export type RateLimitOptions = {
  /** Requests allowed per window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
  /** Distinguishes one endpoint's budget from another's. */
  name: string;
};

/** Throws a 429 ApiError when the caller's IP has exhausted its budget. */
export async function rateLimit(req: Request, opts: RateLimitOptions): Promise<void> {
  const key = `${opts.name}:${clientIp(req)}`;
  const now = new Date();

  await connectDB();

  let doc;
  try {
    // $inc is atomic, so concurrent requests can't share a read and undercount.
    doc = await RateLimit.findOneAndUpdate(
      { key },
      { $inc: { count: 1 }, $setOnInsert: { key, expiresAt: new Date(now.getTime() + opts.windowMs) } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  } catch (err) {
    // Two concurrent upserts can race on the unique index; the loser retries
    // against the row the winner just created.
    if ((err as { code?: number }).code === 11000) {
      doc = await RateLimit.findOneAndUpdate({ key }, { $inc: { count: 1 } }, { new: true });
    } else {
      // Never let a limiter outage take down authentication.
      console.error("[rateLimit] check failed, allowing request:", err);
      return;
    }
  }

  if (!doc) return;

  // Window elapsed — start a new one. Rewriting rather than deleting keeps the
  // unique key stable for anything racing us.
  if (doc.expiresAt <= now) {
    await RateLimit.updateOne(
      { key },
      { $set: { count: 1, expiresAt: new Date(now.getTime() + opts.windowMs) } }
    );
    return;
  }

  if (doc.count > opts.limit) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((doc.expiresAt.getTime() - now.getTime()) / 1000)
    );
    throw new ApiError(
      "Too many attempts. Please wait a moment and try again.",
      429,
      "RATE_LIMITED",
      { retryAfterSeconds }
    );
  }
}
