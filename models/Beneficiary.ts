import mongoose, { Schema, type Model, type InferSchemaType } from "mongoose";
import { findBankByName, logoUrlForCode } from "@/lib/banks";

const beneficiarySchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    name: { type: String, required: true, trim: true },
    accountNumber: { type: String, required: true, trim: true },
    bankName: { type: String, required: true, trim: true },
    /**
     * Added after launch, so rows written before it exist without one — which is
     * why it isn't `required` and why `publicBeneficiary` backfills from the
     * name on read. The client sends this straight back on a transfer, and an
     * empty value fails bank validation, so it must never be missing in a
     * response.
     */
    bankCode: { type: String, trim: true },
    /** Kept so the transaction row and the recipient list show the same face. */
    avatarUrl: { type: String },
    // The list's sort key, so people you paid recently rise to the top.
    lastUsedAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true }
);

// Saving the same recipient twice is an update, not a second row.
beneficiarySchema.index({ userId: 1, accountNumber: 1, bankName: 1 }, { unique: true });

export type BeneficiaryDoc = InferSchemaType<typeof beneficiarySchema> & {
  _id: mongoose.Types.ObjectId;
};

export const Beneficiary: Model<BeneficiaryDoc> =
  (mongoose.models.Beneficiary as Model<BeneficiaryDoc>) ||
  mongoose.model<BeneficiaryDoc>("Beneficiary", beneficiarySchema);

export function publicBeneficiary(b: BeneficiaryDoc) {
  // Rows saved before `bankCode` existed resolve it from the stored name. The
  // alternative — returning "" — is what made a wrong PIN surface as "please
  // choose a bank", because the client echoed the empty string back.
  const bankCode = b.bankCode || findBankByName(b.bankName)?.code || null;

  return {
    id: b._id.toString(),
    name: b.name,
    accountNumber: b.accountNumber,
    bankName: b.bankName,
    bankCode,
    bankLogoUrl: logoUrlForCode(bankCode),
    avatarUrl: b.avatarUrl ?? null,
    lastUsedAt: b.lastUsedAt.toISOString(),
  };
}
