import mongoose from "mongoose";
import { requireAdmin } from "@/lib/adminAuth";
import { connectDB } from "@/lib/db";
import { adminAuthorizeSchema } from "@/lib/validation";
import { getBalanceInKobo, publicTransactionDetail } from "@/lib/ledger";
import { postDebitWithFee } from "@/lib/transfers";
import { cardPaymentNotification } from "@/lib/notifications";
import { Card } from "@/models/Card";
import { Account } from "@/models/Account";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

type Ctx = { params: Promise<{ id: string }> };

/**
 * The merchant terminal simulator — stands in for a POS talking to the card
 * network.
 *
 * This lives under /api/admin for a reason that is not cosmetic: a customer
 * endpoint that charges a card is a customer endpoint that can charge ANY card,
 * and no amount of validation makes that safe. In a real system this request
 * arrives from the card scheme, not from the app, and the cardholder is not the
 * one making it.
 *
 * The DECLINES below are the substance. A freeze button that doesn't stop a
 * payment is a toggle that lies to the user.
 */
export const POST = withErrorHandling<Ctx>(async (req, ctx) => {
  await requireAdmin(req);

  const { id } = await ctx.params;
  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError("We couldn't find that card.", 404, "CARD_NOT_FOUND");
  }

  const { merchant, amountInCents } = await parseBody(req, adminAuthorizeSchema);

  await connectDB();

  const card = await Card.findById(id);
  if (!card) {
    throw new ApiError("We couldn't find that card.", 404, "CARD_NOT_FOUND");
  }

  // Decline 1 — the cardholder froze it. Checked first because it's the one the
  // customer controls, and the one they'll test.
  if (card.frozen) {
    throw new ApiError("This card is frozen.", 422, "CARD_FROZEN");
  }

  // Decline 2 — a physical card that hasn't been delivered yet can't be present
  // at a terminal, and a requested card has never been in anyone's hands.
  if (card.status !== "active") {
    throw new ApiError("This card is not active.", 422, "CARD_INACTIVE");
  }

  const account = await Account.findOne({ userId: card.userId });
  if (!account) {
    throw new ApiError("That cardholder has no account.", 404, "ACCOUNT_NOT_FOUND");
  }

  if (account.status === "frozen") {
    throw new ApiError("That account is frozen.", 422, "ACCOUNT_FROZEN");
  }

  // Decline 3 — insufficient funds. Checked here for a clean decline, and again
  // inside the ledger transaction, which is what actually prevents an overdraft
  // when two terminals authorise at once.
  const balance = await getBalanceInKobo(account._id);
  if (amountInCents > balance) {
    throw new ApiError("Insufficient funds.", 422, "INSUFFICIENT_FUNDS");
  }

  /**
   * Approved. The debit goes through the same ledger path as every other
   * movement — no card-specific write, no stored balance to adjust.
   *
   * No idempotency key: each tap of a physical terminal is a genuinely separate
   * authorisation, and collapsing two identical ones would hide a real double
   * charge rather than prevent one.
   */
  const entry = await postDebitWithFee({
    accountId: account._id,
    userId: card.userId,
    amountInKobo: amountInCents,
    feeInKobo: 0,
    type: "card",
    counterpartyName: merchant.toUpperCase(),
    cardId: card._id,
    notification: cardPaymentNotification(amountInCents, merchant, card.last4),
  });

  return json(
    {
      approved: true,
      transaction: publicTransactionDetail(entry),
    },
    { status: 201, origin: req.headers.get("origin") }
  );
});
