import { requireAuth } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { beneficiarySchema } from "@/lib/validation";
import { Beneficiary, publicBeneficiary } from "@/models/Beneficiary";
import { findBank, findBankByName, primeBankLogos, SWIFTBANK_CODE } from "@/lib/banks";
import { findInternalAccount } from "@/lib/transfers";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const GET = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  await connectDB();

  await primeBankLogos();

  // One extra query for the whole list, and the photo is always their current
  // one rather than a copy taken when they were first saved.
  const rows = await Beneficiary.find({ userId: user._id })
    .sort({ lastUsedAt: -1 })
    .populate("counterpartyUserId", "avatarUrl");

  return json(
    { beneficiaries: rows.map(publicBeneficiary) },
    { origin: req.headers.get("origin") }
  );
});

export const POST = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  const body = await parseBody(req, beneficiarySchema);
  const { name, accountNumber, bankName } = body;

  /**
   * The code is what a transfer actually needs — the name is for display. A
   * client that sends only a name gets the code resolved here, so a beneficiary
   * can never be stored without one and then fail bank validation on the
   * transfer that uses it.
   */
  const bank = (body.bankCode && findBank(body.bankCode)) || findBankByName(bankName);
  if (!bank) {
    throw new ApiError("We don't recognise that bank. Please pick another.", 404, "BANK_NOT_FOUND");
  }

  await connectDB();

  /**
   * Idempotent on the unique index: saving someone you already saved refreshes
   * them rather than erroring. Re-adding a known recipient is a normal thing to
   * do, not a mistake worth an error message.
   */
  // A saved recipient who banks here gets linked, so the row shows their face.
  const internal = await findInternalAccount(accountNumber);
  const counterpartyUserId = bank.code === SWIFTBANK_CODE && internal ? internal.userId : undefined;

  const beneficiary = await Beneficiary.findOneAndUpdate(
    { userId: user._id, accountNumber, bankName: bank.name },
    {
      $set: {
        name,
        bankCode: bank.code,
        lastUsedAt: new Date(),
        ...(counterpartyUserId ? { counterpartyUserId } : {}),
      },
      $setOnInsert: { userId: user._id, accountNumber, bankName: bank.name },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  await beneficiary!.populate("counterpartyUserId", "avatarUrl");

  return json(
    { beneficiary: publicBeneficiary(beneficiary!) },
    { status: 201, origin: req.headers.get("origin") }
  );
});
