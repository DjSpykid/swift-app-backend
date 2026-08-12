import mongoose, { Schema, type Model, type InferSchemaType } from "mongoose";

/**
 * One account per user, created on signup.
 *
 * Deliberately has no `balance` field: the balance is derived by aggregating
 * the ledger (see lib/ledger.ts). A stored, incremented balance is the classic
 * banking bug — a request that dies midway leaves it disagreeing with the
 * entries that produced it, and nothing tells you which one is right.
 */
const accountSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    accountNumber: { type: String, required: true, unique: true },
    currency: { type: String, required: true, default: "NGN" },
    status: { type: String, required: true, enum: ["active", "frozen"], default: "active" },
  },
  { timestamps: true }
);

export type AccountDoc = InferSchemaType<typeof accountSchema> & {
  _id: mongoose.Types.ObjectId;
};

export type AccountDocument = mongoose.HydratedDocument<AccountDoc>;

export const Account: Model<AccountDoc> =
  (mongoose.models.Account as Model<AccountDoc>) ||
  mongoose.model<AccountDoc>("Account", accountSchema);

/** The only shape of an account any endpoint returns. */
export function publicAccount(account: AccountDoc) {
  return {
    accountNumber: account.accountNumber,
    currency: account.currency,
    status: account.status,
  };
}
