import mongoose from "mongoose";
import { requireAuth } from "@/lib/auth";
import { ensureAccount, publicTransactionDetail } from "@/lib/ledger";
import { settleDueEntries } from "@/lib/settlement";
import { primeBankLogos } from "@/lib/banks";
import { LedgerEntry } from "@/models/LedgerEntry";
import { findFeeFor, findInternalAccount } from "@/lib/transfers";
import { User } from "@/models/User";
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
  const entry = await LedgerEntry.findOne({ _id: id, accountId: account._id });
  if (!entry) {
    throw new ApiError(NOT_FOUND, 404, "TRANSACTION_NOT_FOUND");
  }

  const fee = await findFeeFor(entry._id);

  /**
   * The counterparty's photo, when they bank here.
   *
   * Resolved at read time rather than copied onto the entry, so a receipt shows
   * the person's current picture. That's the opposite of the rule for their
   * *name*, which is frozen onto the entry — a name is what the server vouched
   * for when the money moved, a photo is just decoration.
   */
  let counterpartyAvatarUrl: string | null = null;
  if (entry.counterpartyAccountNumber) {
    const other = await findInternalAccount(entry.counterpartyAccountNumber);
    if (other) {
      const owner = await User.findById(other.userId);
      counterpartyAvatarUrl = owner?.avatarUrl ?? null;
    }
  }

  return json(
    {
      transaction: publicTransactionDetail(
        entry,
        fee?.amountInKobo ?? 0,
        counterpartyAvatarUrl
      ),
    },
    { origin: req.headers.get("origin") }
  );
});
