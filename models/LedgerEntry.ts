import mongoose, { Schema, type Model, type InferSchemaType } from "mongoose";

export const LEDGER_TYPES = [
  "transfer",
  "topup",
  "fee",
  "airtime",
  "data",
  "electricity",
  "voucher",
  "reversal",
] as const;

export type LedgerType = (typeof LEDGER_TYPES)[number];

export const LEDGER_STATUSES = ["pending", "successful", "failed", "reversed"] as const;

/**
 * The source of truth for money. APPEND-ONLY — never update or delete a row.
 *
 * To undo something, write a compensating `reversal` entry pointing at the
 * original via `relatedEntryId`. That keeps the history auditable: you can
 * always replay how a balance came to be.
 *
 * `amountInKobo` is always POSITIVE; `direction` carries the sign. Storing
 * signed amounts invites a missing Math.abs() somewhere to flip a debit into a
 * credit.
 */
const ledgerEntrySchema = new Schema(
  {
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true, index: true },
    direction: { type: String, required: true, enum: ["credit", "debit"] },
    amountInKobo: {
      type: Number,
      required: true,
      min: [1, "Amount must be greater than zero."],
      validate: {
        // Money must never be fractional. A decimal here means a float crept in
        // upstream, and it will drift.
        validator: Number.isInteger,
        message: "Amount must be a whole number of kobo.",
      },
    },
    type: { type: String, required: true, enum: LEDGER_TYPES },
    counterpartyName: { type: String, required: true },
    counterpartyAccountNumber: { type: String },
    counterpartyBankName: { type: String },
    /**
     * Stored alongside the name so the client can render the bank's logo on a
     * transaction row. The code is the stable key — bank display names change
     * and a row written years ago must still find its image.
     */
    counterpartyBankCode: { type: String },
    reference: { type: String, required: true, unique: true },
    status: { type: String, required: true, enum: LEDGER_STATUSES, default: "successful" },
    narration: { type: String },
    relatedEntryId: { type: Schema.Types.ObjectId, ref: "LedgerEntry" },
    /**
     * Set when the entry was created by a client-supplied idempotency key.
     * Unique per account, sparse so the vast majority of rows (no key) don't
     * collide on null.
     */
    idempotencyKey: { type: String },
    /**
     * When a `pending` entry becomes `successful`.
     *
     * External transfers hold for a few seconds so the client has a processing
     * state to show — instant success on a transfer to another bank reads as
     * fake. There is no timer: this deploys serverless, where nothing survives
     * the response, so settlement is applied lazily on the next read (see
     * `settleDueEntries` in lib/settlement.ts).
     *
     * The balance is correct throughout regardless, because pending debits are
     * already subtracted by `getBalanceInKobo`.
     */
    settlesAt: { type: Date },
    occurredAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true }
);

// The settlement sweep: pending rows whose hold has elapsed.
ledgerEntrySchema.index({ accountId: 1, status: 1, settlesAt: 1 });

// The transaction list's sort key: newest first, scoped to one account.
ledgerEntrySchema.index({ accountId: 1, occurredAt: -1, _id: -1 });

// Makes a replayed transfer collide instead of double-spending. Partial rather
// than sparse so it only covers rows that actually carry a key.
ledgerEntrySchema.index(
  { accountId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } }
);

export type LedgerEntryDoc = InferSchemaType<typeof ledgerEntrySchema> & {
  _id: mongoose.Types.ObjectId;
};

export type LedgerEntryDocument = mongoose.HydratedDocument<LedgerEntryDoc>;

export const LedgerEntry: Model<LedgerEntryDoc> =
  (mongoose.models.LedgerEntry as Model<LedgerEntryDoc>) ||
  mongoose.model<LedgerEntryDoc>("LedgerEntry", ledgerEntrySchema);
