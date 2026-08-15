import { requireAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/rateLimit";
import { transferSchema, verifyPinSchema } from "@/lib/validation";
import { verifyPin } from "@/lib/pin";
import { calculateFee } from "@/lib/config";
import { findBank, isInternalCode, primeBankLogos } from "@/lib/banks";
import { resolveExternalName } from "@/lib/simulation";
import { EXTERNAL_SETTLEMENT_MS } from "@/lib/settlement";
import { transferSentNotification } from "@/lib/notifications";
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
import { ApiError, json, preflight, readJson, validate, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const POST = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  await rateLimit(req, { name: "transfers", limit: 30, windowMs: 15 * 60 * 1000 });

  const origin = req.headers.get("origin");
  const raw = await readJson(req);

  /**
   * 1. PIN first — before the rest of the body is validated.
   *
   * Two reasons. A wrong PIN must not reveal anything about the recipient or
   * the balance. And validating the whole body first meant an unrelated field
   * error won the race: a beneficiary saved without a bank code made a user
   * typing the wrong PIN see "please choose a bank", which is a confusing lie.
   * The PIN is checked against its own narrow schema so nothing else can
   * surface ahead of it.
   */
  const { pin } = validate(raw, verifyPinSchema);
  await verifyPin(user, pin);

  const body = validate(raw, transferSchema);
  const account = await requireAccount(user._id);
  await primeBankLogos();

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

  /**
   * 3. Internal or external.
   *
   * Internal means both sides live here: the recipient's account gets a real
   * credit. External means the money leaves SwiftBank as far as the user is
   * concerned — the sender is debited and there is no counterparty account to
   * credit, because it's simulated and no real bank is ever called.
   */
  const internalBank = isInternalCode(body.bankCode);
  const recipientAccount = internalBank ? await findInternalAccount(body.accountNumber) : null;
  const isInternal = Boolean(recipientAccount);

  if (internalBank && !recipientAccount) {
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
    throw new ApiError("That account can't receive transfers right now.", 422, "ACCOUNT_FROZEN");
  }

  // 4. Limits, fee and balance — all recomputed server-side. The client sends
  //    intent; anything it claims about fees or its own balance is ignored.
  assertWithinLimits(body.amountInCents);

  const feeInKobo = calculateFee(isInternal);
  const balance = await getBalanceInKobo(account._id);
  assertSufficientFunds(balance, body.amountInCents + feeInKobo);

  // The recipient's name is resolved here, not taken from the request — the
  // name on the receipt has to be the one the server vouched for.
  let recipientName: string;
  let recipientUserId: (typeof user)["_id"] | undefined;
  // Held only to fill in this one response. It is NOT written to the ledger —
  // the entry stores `counterpartyUserId`, and every later read resolves the
  // photo through that so it's always current.
  let recipientAvatarUrl: string | null = null;

  if (recipientAccount) {
    const owner = await User.findById(recipientAccount.userId);
    recipientName = (owner?.fullName ?? "SwiftBank user").toUpperCase();
    recipientUserId = owner?._id;
    recipientAvatarUrl = owner?.avatarUrl ?? null;
  } else {
    recipientName = resolveExternalName(body.accountNumber, body.bankCode);
  }

  /**
   * 5. The write. External transfers hold in `pending` for a few seconds before
   *    settling, so the client's processing animation has somewhere to run —
   *    and so their notification says "sent" only once it actually is.
   */
  const entry = await postDebitWithFee({
    accountId: account._id,
    userId: user._id,
    amountInKobo: body.amountInCents,
    feeInKobo,
    type: "transfer",
    counterpartyName: recipientName,
    counterpartyAccountNumber: body.accountNumber,
    counterpartyBankName: bank.name,
    counterpartyBankCode: bank.code,
    narration: body.narration,
    idempotencyKey: body.idempotencyKey,
    creditAccountId: recipientAccount?._id,
    creditUserId: recipientUserId,
    creditCounterpartyName: user.fullName.toUpperCase(),
    holdMs: isInternal ? undefined : EXTERNAL_SETTLEMENT_MS,
    notification: isInternal
      ? transferSentNotification(body.amountInCents, recipientName)
      : undefined,
  });

  // Convenience only, and deliberately after the money moved — a failure here
  // must not turn a completed transfer into an error.
  await upsertBeneficiary(
    user._id,
    recipientName,
    body.accountNumber,
    bank.name,
    bank.code,
    recipientUserId
  );

  return json(
    // The photo is passed through here so the confirmation screen has it
    // immediately, without a second request.
    { transaction: publicTransactionDetail(entry, feeInKobo, recipientAvatarUrl) },
    { status: 201, origin }
  );
});
