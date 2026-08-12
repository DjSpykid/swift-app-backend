import { requireAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/rateLimit";
import { transferSchema } from "@/lib/validation";
import { verifyPin } from "@/lib/pin";
import { calculateFee } from "@/lib/config";
import { findBank, SWIFTBANK_CODE } from "@/lib/banks";
import { fakeAccountName } from "@/lib/simulation";
import { getBalanceInKobo, publicTransactionDetail, requireAccount } from "@/lib/ledger";
import {
  assertSufficientFunds,
  assertWithinLimits,
  findByIdempotencyKey,
  findInternalAccount,
  postDebitWithFee,
  respondWithExisting,
  upsertBeneficiary,
} from "@/lib/transfers";
import { User } from "@/models/User";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const POST = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  await rateLimit(req, { name: "transfers", limit: 30, windowMs: 15 * 60 * 1000 });

  const body = await parseBody(req, transferSchema);
  const origin = req.headers.get("origin");
  const account = await requireAccount(user._id);

  // 1. PIN first — a wrong PIN must not touch the ledger, and must not reveal
  //    anything about the recipient or the balance either.
  await verifyPin(user, body.pin);

  // 2. Idempotency. A retry over a flaky connection replays the same key, and
  //    has to return the original result rather than sending the money again.
  const replay = await findByIdempotencyKey(account._id, body.idempotencyKey);
  if (replay) {
    return json({ transaction: await respondWithExisting(replay) }, { status: 200, origin });
  }

  const bank = findBank(body.bankCode);
  if (!bank) {
    throw new ApiError("We don't recognise that bank. Please pick another.", 404, "BANK_NOT_FOUND");
  }

  const recipientAccount = await findInternalAccount(body.accountNumber);
  const isInternal = Boolean(recipientAccount) && body.bankCode === SWIFTBANK_CODE;

  if (body.bankCode === SWIFTBANK_CODE && !recipientAccount) {
    throw new ApiError(
      "We couldn't find that account. Please check the number.",
      404,
      "ACCOUNT_NOT_FOUND"
    );
  }

  if (recipientAccount && recipientAccount._id.equals(account._id)) {
    throw new ApiError("You can't send money to your own account.", 422, "SELF_TRANSFER");
  }

  if (recipientAccount && recipientAccount.status === "frozen") {
    throw new ApiError(
      "That account can't receive transfers right now.",
      422,
      "ACCOUNT_FROZEN"
    );
  }

  // 3. Limits, fee and balance — all recomputed server-side. The client sends
  //    intent; anything it claims about fees or its own balance is ignored.
  assertWithinLimits(body.amountInCents);

  const feeInKobo = calculateFee(isInternal);
  const balance = await getBalanceInKobo(account._id);
  assertSufficientFunds(balance, body.amountInCents + feeInKobo);

  let recipientName: string;
  if (recipientAccount) {
    const owner = await User.findById(recipientAccount.userId);
    recipientName = (owner?.fullName ?? "SwiftBank user").toUpperCase();
  } else {
    recipientName = fakeAccountName(body.accountNumber);
  }

  // 4. Debit, fee and matching credit committed atomically.
  const entry = await postDebitWithFee({
    accountId: account._id,
    amountInKobo: body.amountInCents,
    feeInKobo,
    type: "transfer",
    counterpartyName: recipientName,
    counterpartyAccountNumber: body.accountNumber,
    counterpartyBankName: bank.name,
    narration: body.narration,
    idempotencyKey: body.idempotencyKey,
    creditAccountId: recipientAccount?._id,
    creditCounterpartyName: user.fullName.toUpperCase(),
  });

  // Convenience only, and deliberately after the money moved — a failure here
  // must not turn a completed transfer into an error.
  await upsertBeneficiary(user._id, recipientName, body.accountNumber, bank.name);

  return json(
    { transaction: publicTransactionDetail(entry, feeInKobo) },
    { status: 201, origin }
  );
});
