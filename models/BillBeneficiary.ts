import mongoose, { Schema, type Model, type InferSchemaType } from "mongoose";

export const BILL_SERVICES = ["airtime", "data", "electricity", "voucher"] as const;
export type BillServiceName = (typeof BILL_SERVICES)[number];

/**
 * A phone number or meter number the user has paid before.
 *
 * Written automatically after every successful bill payment — there is no "save
 * this number" button. Nobody remembers to save a meter number before they need
 * it again, and the useful list is simply "the ones you've actually used".
 */
const billBeneficiarySchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    service: { type: String, required: true, enum: BILL_SERVICES },
    /** What the user sees. Defaults to the identifier until they rename it. */
    label: { type: String, required: true, trim: true },
    /** The phone number or meter number. The natural key, with the service. */
    identifier: { type: String, required: true, trim: true },
    /** Network for airtime and data, disco for electricity, brand for vouchers. */
    provider: { type: String, trim: true },
    lastUsedAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true }
);

/**
 * Paying the same number twice updates one row rather than adding another.
 *
 * Keyed on the service too, because the same 11 digits can legitimately be both
 * an airtime recipient and a data recipient, and the user thinks of those as
 * two different saved things.
 */
billBeneficiarySchema.index({ userId: 1, service: 1, identifier: 1 }, { unique: true });

// The list query: one user's saved numbers for one service, most recent first.
billBeneficiarySchema.index({ userId: 1, service: 1, lastUsedAt: -1 });

export type BillBeneficiaryDoc = InferSchemaType<typeof billBeneficiarySchema> & {
  _id: mongoose.Types.ObjectId;
};

export const BillBeneficiary: Model<BillBeneficiaryDoc> =
  (mongoose.models.BillBeneficiary as Model<BillBeneficiaryDoc>) ||
  mongoose.model<BillBeneficiaryDoc>("BillBeneficiary", billBeneficiarySchema);

export function publicBillBeneficiary(b: BillBeneficiaryDoc) {
  return {
    id: b._id.toString(),
    service: b.service,
    label: b.label,
    identifier: b.identifier,
    provider: b.provider ?? null,
    lastUsedAt: b.lastUsedAt.toISOString(),
  };
}
