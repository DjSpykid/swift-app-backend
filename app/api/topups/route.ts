import { requireAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/rateLimit";
import { topupSchema } from "@/lib/validation";
import { MAX_TRANSFER, MIN_TRANSFER } from "@/lib/config";
import { generateReference, publicTransactionDetail, requireAccount } from "@/lib/ledger";
import { findByIdempotencyKey, respondWithExisting } from "@/lib/transfers";
import { notify, topupNotification } from "@/lib/notifications";
import { LedgerEntry } from "@/models/LedgerEntry";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/**
 * Simulated funding. No PIN: adding money to your own account isn't a risk, and
 * demanding one for it just trains people to enter their PIN more often.
 */
export const POST = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  await rateLimit(req, { name: "topups", limit: 30, windowMs: 15 * 60 * 1000 });

  const body = await parseBody(req, topupSchema);
  const origin = req.headers.get("origin");
  const account = await requireAccount(user._id);

  if (body.amountInCents < MIN_TRANSFER) {
    throw new ApiError(
      `The minimum amount is ₦${(MIN_TRANSFER / 100).toLocaleString("en-NG")}.`,
      422,
      "AMOUNT_TOO_SMALL"
    );
  }
  if (body.amountInCents > MAX_TRANSFER) {
    throw new ApiError(
      `The maximum amount is ₦${(MAX_TRANSFER / 100).toLocaleString("en-NG")}.`,
      422,
      "AMOUNT_TOO_LARGE"
    );
  }

  if (body.idempotencyKey) {
    const replay = await findByIdempotencyKey(account._id, body.idempotencyKey);
    if (replay) {
      return json({ transaction: await respondWithExisting(replay) }, { status: 200, origin });
    }
  }

  // A credit stands alone — there's no paired debit and no fee — so it doesn't
  // need the transaction machinery that postDebitWithFee provides.
  const entry = await LedgerEntry.create({
    accountId: account._id,
    direction: "credit",
    amountInKobo: body.amountInCents,
    type: "topup",
    counterpartyName: "Wallet Top-Up",
    reference: generateReference(),
    status: "successful",
    idempotencyKey: body.idempotencyKey,
    occurredAt: new Date(),
  });

  await notify({
    userId: user._id,
    ...topupNotification(body.amountInCents),
    relatedTransactionId: entry._id,
  });

  return json({ transaction: publicTransactionDetail(entry) }, { status: 201, origin });
});
