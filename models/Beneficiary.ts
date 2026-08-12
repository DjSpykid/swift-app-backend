import mongoose, { Schema, type Model, type InferSchemaType } from "mongoose";

const beneficiarySchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    name: { type: String, required: true, trim: true },
    accountNumber: { type: String, required: true, trim: true },
    bankName: { type: String, required: true, trim: true },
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
  return {
    id: b._id.toString(),
    name: b.name,
    accountNumber: b.accountNumber,
    bankName: b.bankName,
    lastUsedAt: b.lastUsedAt.toISOString(),
  };
}
