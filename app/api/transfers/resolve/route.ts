import { requireAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/rateLimit";
import { resolveAccountSchema } from "@/lib/validation";
import { findBank, isInternalCode } from "@/lib/banks";
import { resolveExternalName } from "@/lib/simulation";
import { findInternalAccount } from "@/lib/transfers";
import { User } from "@/models/User";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/**
 * Name enquiry, for any bank in the registry.
 *
 * The client calls this BEFORE asking for an amount, so a typo in the account
 * number is caught while it's still free to fix.
 */
export const POST = withErrorHandling(async (req) => {
  await requireAuth(req);
  // Resolving is cheap but enumerable — it maps account numbers to names.
  await rateLimit(req, { name: "resolve", limit: 60, windowMs: 15 * 60 * 1000 });

  const { accountNumber, bankCode } = await parseBody(req, resolveAccountSchema);
  const origin = req.headers.get("origin");

  const bank = findBank(bankCode);
  if (!bank) {
    throw new ApiError("We don't recognise that bank. Please pick another.", 404, "BANK_NOT_FOUND");
  }

  // A number that exists here resolves to its real owner, whichever bank the
  // user picked — sending to a SwiftBank account should never take the external
  // path just because the wrong bank was selected in the dropdown.
  const internal = await findInternalAccount(accountNumber);
  if (internal) {
    const owner = await User.findById(internal.userId);
    if (owner) {
      return json(
        {
          accountName: owner.fullName.toUpperCase(),
          bankName: "SwiftBank",
          isInternal: true,
        },
        { origin }
      );
    }
  }

  // Picking SwiftBank for a number that isn't ours is a real failure, not
  // something to paper over with a simulated name.
  if (isInternalCode(bankCode)) {
    throw new ApiError(
      "We couldn't find that account. Please check the number.",
      404,
      "ACCOUNT_NOT_FOUND"
    );
  }

  /**
   * Simulated, and DERIVED from the account number and bank code — never
   * random. A user who checks the same number twice must see the same name both
   * times, and the name shown at confirmation has to match the receipt.
   */
  return json(
    {
      accountName: resolveExternalName(accountNumber, bankCode),
      bankName: bank.name,
      isInternal: false,
    },
    { origin }
  );
});
