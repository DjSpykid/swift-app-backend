import { requireAuth } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { billBeneficiaryServiceSchema } from "@/lib/validation";
import { BillBeneficiary, publicBillBeneficiary } from "@/models/BillBeneficiary";
import { json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const GET = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  await connectDB();

  const url = new URL(req.url);
  const requested = url.searchParams.get("service");

  // An unrecognised service returns everything rather than erroring — the
  // filter is a convenience for a screen that only shows one kind.
  const parsed = billBeneficiaryServiceSchema.safeParse(requested);
  const filter = {
    userId: user._id,
    ...(parsed.success ? { service: parsed.data } : {}),
  };

  const rows = await BillBeneficiary.find(filter).sort({ lastUsedAt: -1 }).limit(50);

  return json(
    { beneficiaries: rows.map(publicBillBeneficiary) },
    { origin: req.headers.get("origin") }
  );
});
