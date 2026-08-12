import { requireAuth } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { beneficiarySchema } from "@/lib/validation";
import { Beneficiary, publicBeneficiary } from "@/models/Beneficiary";
import { json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const GET = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  await connectDB();

  const rows = await Beneficiary.find({ userId: user._id }).sort({ lastUsedAt: -1 });

  return json(
    { beneficiaries: rows.map(publicBeneficiary) },
    { origin: req.headers.get("origin") }
  );
});

export const POST = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  const { name, accountNumber, bankName } = await parseBody(req, beneficiarySchema);

  await connectDB();

  /**
   * Idempotent on the unique index: saving someone you already saved refreshes
   * them rather than erroring. Re-adding a known recipient is a normal thing to
   * do, not a mistake worth an error message.
   */
  const beneficiary = await Beneficiary.findOneAndUpdate(
    { userId: user._id, accountNumber, bankName },
    { $set: { name, lastUsedAt: new Date() }, $setOnInsert: { userId: user._id, accountNumber, bankName } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  return json(
    { beneficiary: publicBeneficiary(beneficiary!) },
    { status: 201, origin: req.headers.get("origin") }
  );
});
