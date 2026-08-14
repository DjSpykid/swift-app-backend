import mongoose from "mongoose";
import { requireAuth } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { rateLimit } from "@/lib/rateLimit";
import { disputeSchema } from "@/lib/validation";
import { ensureAccount } from "@/lib/ledger";
import { notify, disputeReceivedNotification } from "@/lib/notifications";
import { LedgerEntry } from "@/models/LedgerEntry";
import { Dispute, publicDispute } from "@/models/Dispute";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

const NOT_FOUND = "We couldn't find that transaction.";

export const POST = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  await rateLimit(req, { name: "disputes", limit: 10, windowMs: 60 * 60 * 1000 });

  const { transactionId, reason, note } = await parseBody(req, disputeSchema);
  const account = await ensureAccount(user._id);

  if (!mongoose.isValidObjectId(transactionId)) {
    throw new ApiError(NOT_FOUND, 404, "TRANSACTION_NOT_FOUND");
  }

  await connectDB();

  // Scoped to the caller's account: you can only dispute your own transaction,
  // and someone else's id reads as "not found" rather than confirming it exists.
  const entry = await LedgerEntry.findOne({ _id: transactionId, accountId: account._id });
  if (!entry) {
    throw new ApiError(NOT_FOUND, 404, "TRANSACTION_NOT_FOUND");
  }

  let dispute;
  try {
    dispute = await Dispute.create({
      userId: user._id,
      transactionId: entry._id,
      reference: entry.reference,
      reason,
      note,
      status: "open",
    });
  } catch (err) {
    // The unique index on (userId, transactionId) is the guard. Reporting the
    // same transaction twice is the same complaint, not a second case.
    if ((err as { code?: number }).code === 11000) {
      throw new ApiError(
        "You've already reported this transaction. We're looking into it.",
        409,
        "DISPUTE_ALREADY_OPEN"
      );
    }
    throw err;
  }

  await notify({
    userId: user._id,
    ...disputeReceivedNotification(entry.reference),
    relatedTransactionId: entry._id,
  });

  return json(
    { report: publicDispute(dispute) },
    { status: 201, origin: req.headers.get("origin") }
  );
});

export const GET = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  await connectDB();

  const rows = await Dispute.find({ userId: user._id }).sort({ createdAt: -1 }).limit(50);

  return json({ reports: rows.map(publicDispute) }, { origin: req.headers.get("origin") });
});
