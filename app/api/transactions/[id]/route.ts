import mongoose from "mongoose";
import { requireAuth } from "@/lib/auth";
import { ensureAccount, publicTransactionDetail } from "@/lib/ledger";
import { LedgerEntry } from "@/models/LedgerEntry";
import { findFeeFor } from "@/lib/transfers";
import { ApiError, json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

type Ctx = { params: Promise<{ id: string }> };

const NOT_FOUND = "We couldn't find that transaction.";

export const GET = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requireAuth(req);
  const account = await ensureAccount(user._id);
  const { id } = await ctx.params;

  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(NOT_FOUND, 404, "TRANSACTION_NOT_FOUND");
  }

  // Scoped to the caller's account, so an id from someone else's ledger reads
  // as "not found" rather than leaking that it exists.
  const entry = await LedgerEntry.findOne({ _id: id, accountId: account._id });
  if (!entry) {
    throw new ApiError(NOT_FOUND, 404, "TRANSACTION_NOT_FOUND");
  }

  const fee = await findFeeFor(entry._id);

  return json(
    { transaction: publicTransactionDetail(entry, fee?.amountInKobo ?? 0) },
    { origin: req.headers.get("origin") }
  );
});
