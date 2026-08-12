import mongoose from "mongoose";
import { requireAuth } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { Beneficiary } from "@/models/Beneficiary";
import { ApiError, json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

type Ctx = { params: Promise<{ id: string }> };

const NOT_FOUND = "We couldn't find that saved recipient.";

export const DELETE = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requireAuth(req);
  const { id } = await ctx.params;

  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(NOT_FOUND, 404, "BENEFICIARY_NOT_FOUND");
  }

  await connectDB();

  // Scoped to the owner, so one user can't delete another's saved recipients.
  const result = await Beneficiary.deleteOne({ _id: id, userId: user._id });
  if (result.deletedCount === 0) {
    throw new ApiError(NOT_FOUND, 404, "BENEFICIARY_NOT_FOUND");
  }

  return json({ message: "Recipient removed" }, { origin: req.headers.get("origin") });
});
