import mongoose from "mongoose";
import { requireAdmin } from "@/lib/adminAuth";
import { connectDB } from "@/lib/db";
import { notify } from "@/lib/notifications";
import { Dispute, publicDispute } from "@/models/Dispute";
import { ApiError, json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

type Ctx = { params: Promise<{ id: string }> };

/**
 * Marks a dispute resolved.
 *
 * Resolving does NOT move money. If an investigation concludes the customer
 * should be refunded, that's a separate compensating ledger entry — keeping the
 * two apart means closing a case can never accidentally pay someone, and a
 * refund always has its own auditable row.
 */
export const POST = withErrorHandling<Ctx>(async (req, ctx) => {
  await requireAdmin(req);

  const { id } = await ctx.params;
  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError("We couldn't find that report.", 404, "DISPUTE_NOT_FOUND");
  }

  await connectDB();

  // Filtered on `status: "open"` so re-resolving keeps the original timestamp.
  const dispute = await Dispute.findOneAndUpdate(
    { _id: id, status: "open" },
    { $set: { status: "resolved", resolvedAt: new Date() } },
    { new: true }
  );

  if (!dispute) {
    const existing = await Dispute.findById(id);
    if (!existing) {
      throw new ApiError("We couldn't find that report.", 404, "DISPUTE_NOT_FOUND");
    }
    // Already resolved is a success, not an error — two operators clicking the
    // same row shouldn't produce a failure for the second one.
    return json({ report: publicDispute(existing) }, { origin: req.headers.get("origin") });
  }

  await notify({
    userId: dispute.userId,
    title: "Report resolved",
    body: `Your report on ${dispute.reference} has been reviewed and closed.`,
    type: "system",
    relatedTransactionId: dispute.transactionId,
  });

  return json({ report: publicDispute(dispute) }, { origin: req.headers.get("origin") });
});
