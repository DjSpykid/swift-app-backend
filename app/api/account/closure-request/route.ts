import { requireAuth } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { rateLimit } from "@/lib/rateLimit";
import { closureRequestSchema } from "@/lib/validation";
import { ClosureRequest } from "@/models/ClosureRequest";
import { json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/**
 * Flags the account for closure review. It does NOT delete anything.
 *
 * AML rules require transaction records to be retained for years after an
 * account closes, so this can't be a delete even if the user wants one. It also
 * can't be automatic: closing an account with a live balance, a pending
 * transfer or an open dispute would strand money, and only a human should
 * decide that.
 *
 * Returns 202 rather than 200 — the request has been accepted, and nothing has
 * happened yet. Saying 200 here would imply the account is closed.
 */
export const POST = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  await rateLimit(req, { name: "closure-request", limit: 5, windowMs: 24 * 60 * 60 * 1000 });

  const { reason } = await parseBody(req, closureRequestSchema);

  await connectDB();

  // Upserted on the pending-only unique index: asking twice updates the reason
  // on the open request rather than filling the queue with duplicates.
  await ClosureRequest.updateOne(
    { userId: user._id, status: "pending" },
    { $set: { reason }, $setOnInsert: { userId: user._id, status: "pending" } },
    { upsert: true }
  );

  return json(
    {
      message:
        "We've received your request to close your account. Our team will contact you within 5 working days.",
    },
    { status: 202, origin: req.headers.get("origin") }
  );
});
