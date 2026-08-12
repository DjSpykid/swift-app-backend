import { requireAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/rateLimit";
import { resolveAccountSchema } from "@/lib/validation";
import { findBank, SWIFTBANK_CODE } from "@/lib/banks";
import { fakeAccountName } from "@/lib/simulation";
import { findInternalAccount } from "@/lib/transfers";
import { User } from "@/models/User";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/**
 * Name enquiry. The client calls this BEFORE asking for an amount, so a typo in
 * the account number is caught while it's still free to fix.
 */
export const POST = withErrorHandling(async (req) => {
  await requireAuth(req);
  // Resolving is cheap but enumerable — it maps account numbers to names.
  await rateLimit(req, { name: "resolve", limit: 60, windowMs: 15 * 60 * 1000 });

  const { accountNumber, bankCode } = await parseBody(req, resolveAccountSchema);

  const bank = findBank(bankCode);
  if (!bank) {
    throw new ApiError("We don't recognise that bank. Please pick another.", 404, "BANK_NOT_FOUND");
  }

  // Internal accounts resolve to the real account holder.
  const internal = await findInternalAccount(accountNumber);
  if (internal) {
    const owner = await User.findById(internal.userId);
    if (owner) {
      return json(
        { accountName: owner.fullName.toUpperCase(), bankName: "SwiftBank" },
        { origin: req.headers.get("origin") }
      );
    }
  }

  // Picking SwiftBank for a number that isn't ours is a real failure, not
  // something to paper over with a fake name.
  if (bankCode === SWIFTBANK_CODE) {
    throw new ApiError(
      "We couldn't find that account. Please check the number.",
      404,
      "ACCOUNT_NOT_FOUND"
    );
  }

  // Simulated: deterministic, so the name shown at confirmation matches the
  // one that ends up on the receipt.
  return json(
    { accountName: fakeAccountName(accountNumber), bankName: bank.name },
    { origin: req.headers.get("origin") }
  );
});
