import mongoose from "mongoose";
import { requireAdmin } from "@/lib/adminAuth";
import { connectDB } from "@/lib/db";
import { adminTopupSchema } from "@/lib/validation";
import { generateReference, publicTransactionDetail, requireAccount } from "@/lib/ledger";
import { notify, topupNotification } from "@/lib/notifications";
import { LedgerEntry } from "@/models/LedgerEntry";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/**
 * Credits an account manually.
 *
 * This is how a demo account gets money without a payment provider. In a real
 * deployment the equivalent is a treasury operation with dual authorisation —
 * one person requests, another approves — because an endpoint that creates
 * money from nothing is the single most dangerous thing in a banking system.
 * It lives behind ADMIN_TOKEN here for exactly that reason.
 */
export const POST = withErrorHandling(async (req) => {
  await requireAdmin(req);

  const { userId, amountInCents, narration } = await parseBody(req, adminTopupSchema);

  if (!mongoose.isValidObjectId(userId)) {
    throw new ApiError("We couldn't find that user.", 404, "USER_NOT_FOUND");
  }

  await connectDB();

  const account = await requireAccount(new mongoose.Types.ObjectId(userId));

  // A credit stands alone — no paired debit, no fee — so it doesn't need the
  // transaction machinery `postDebitWithFee` provides.
  const entry = await LedgerEntry.create({
    accountId: account._id,
    direction: "credit",
    amountInKobo: amountInCents,
    type: "topup",
    category: "others",
    counterpartyName: narration || "Wallet Top-Up",
    reference: generateReference(),
    status: "successful",
    occurredAt: new Date(),
  });

  await notify({
    userId: new mongoose.Types.ObjectId(userId),
    ...topupNotification(amountInCents),
    relatedTransactionId: entry._id,
  });

  return json(
    { transaction: publicTransactionDetail(entry) },
    { status: 201, origin: req.headers.get("origin") }
  );
});
