import mongoose, { Schema, type Model, type InferSchemaType } from "mongoose";

export const CLOSURE_STATUSES = ["pending", "approved", "rejected"] as const;

/**
 * A request to close an account. It does NOT delete anything.
 *
 * Anti-money-laundering rules require a bank to retain transaction records for
 * years after an account closes, so "close my account" can never mean "erase my
 * history" — the row here flags the account for a human to review, and the
 * ledger stays exactly where it is.
 *
 * That distinction is also what makes the endpoint safe: a stolen session can
 * file a request, but it cannot destroy the evidence of what it did.
 */
const closureRequestSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    reason: { type: String, trim: true },
    status: { type: String, required: true, enum: CLOSURE_STATUSES, default: "pending" },
    reviewedAt: { type: Date },
  },
  { timestamps: true }
);

// One open request per user; asking twice updates the existing one.
closureRequestSchema.index(
  { userId: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: "pending" } }
);

export type ClosureRequestDoc = InferSchemaType<typeof closureRequestSchema> & {
  _id: mongoose.Types.ObjectId;
  createdAt: Date;
};

export const ClosureRequest: Model<ClosureRequestDoc> =
  (mongoose.models.ClosureRequest as Model<ClosureRequestDoc>) ||
  mongoose.model<ClosureRequestDoc>("ClosureRequest", closureRequestSchema);
