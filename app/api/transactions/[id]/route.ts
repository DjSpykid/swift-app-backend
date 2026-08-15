import mongoose from "mongoose";
import { requireAuth } from "@/lib/auth";
import { ensureAccount, publicTransactionDetail } from "@/lib/ledger";
import { settleDueEntries } from "@/lib/settlement";
import { primeBankLogos } from "@/lib/banks";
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

  // The receipt screen is where someone watches a pending transfer complete, so
  // settle before reading rather than after.
  await settleDueEntries(account._id, user._id);
  await primeBankLogos();

  // Scoped to the caller's account, so an id from someone else's ledger reads
  // as "not found" rather than leaking that it exists.
  const entry = await LedgerEntry.findOne({ _id: id, accountId: account._id }).populate(
    "counterpartyUserId",
    "avatarUrl"
  );
  if (!entry) {
    throw new ApiError(NOT_FOUND, 404, "TRANSACTION_NOT_FOUND");
  }

  const fee = await findFeeFor(entry._id);

  /**
   * The counterparty's photo comes from the populated `counterpartyUserId`
   * above — a stored link written at transfer time, not a lookup by account
   * number. Account numbers can be reassigned, so resolving one on read could
   * eventually put a stranger's face on an old receipt.
   */
  return json(
    { transaction: publicTransactionDetail(entry, fee?.amountInKobo ?? 0) },
    { origin: req.headers.get("origin") }
  );
});
