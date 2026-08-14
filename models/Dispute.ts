import mongoose, { Schema, type Model, type InferSchemaType } from "mongoose";

export const DISPUTE_STATUSES = ["open", "resolved"] as const;

/**
 * A customer's report about a transaction.
 *
 * Deliberately a record for a human to work, not an automated reversal. Whether
 * a transaction was fraudulent is a judgement about the world outside the
 * database, and a system that reverses on request is a system that refunds
 * anyone who asks twice.
 */
const disputeSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    transactionId: { type: Schema.Types.ObjectId, ref: "LedgerEntry", required: true },
    /** Copied at creation so the queue reads without joining the ledger. */
    reference: { type: String, required: true },
    reason: { type: String, required: true, trim: true },
    note: { type: String, trim: true },
    status: { type: String, required: true, enum: DISPUTE_STATUSES, default: "open" },
    resolvedAt: { type: Date },
  },
  { timestamps: true }
);

// One transaction can only be disputed once — a second report on the same
// entry is the same complaint, and two rows would split one investigation.
disputeSchema.index({ userId: 1, transactionId: 1 }, { unique: true });

// The admin queue: open disputes, oldest first, so nothing ages out of sight.
disputeSchema.index({ status: 1, createdAt: 1 });

export type DisputeDoc = InferSchemaType<typeof disputeSchema> & {
  _id: mongoose.Types.ObjectId;
  createdAt: Date;
};

export const Dispute: Model<DisputeDoc> =
  (mongoose.models.Dispute as Model<DisputeDoc>) ||
  mongoose.model<DisputeDoc>("Dispute", disputeSchema);

export function publicDispute(d: DisputeDoc) {
  return {
    id: d._id.toString(),
    transactionId: d.transactionId.toString(),
    reference: d.reference,
    reason: d.reason,
    note: d.note ?? null,
    status: d.status,
    createdAt: d.createdAt.toISOString(),
    resolvedAt: d.resolvedAt ? d.resolvedAt.toISOString() : null,
  };
}
