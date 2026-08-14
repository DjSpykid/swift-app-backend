import mongoose from "mongoose";
import { requireAuth } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { BillBeneficiary } from "@/models/BillBeneficiary";
import { ApiError, json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

type Ctx = { params: Promise<{ id: string }> };

const NOT_FOUND = "We couldn't find that saved number.";

export const DELETE = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requireAuth(req);
  const { id } = await ctx.params;

  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(NOT_FOUND, 404, "BILL_BENEFICIARY_NOT_FOUND");
  }

  await connectDB();

  // Scoped to the owner, so one user can't delete another's saved numbers.
  const result = await BillBeneficiary.deleteOne({ _id: id, userId: user._id });
  if (result.deletedCount === 0) {
    throw new ApiError(NOT_FOUND, 404, "BILL_BENEFICIARY_NOT_FOUND");
  }

  return json({ message: "Saved number removed" }, { origin: req.headers.get("origin") });
});
