import mongoose, { Schema, type Model, type InferSchemaType } from "mongoose";

export const LEDGER_TYPES = [
  "transfer",
  "topup",
  "fee",
  "airtime",
  "data",
  "electricity",
  "voucher",
  "card",
  "reversal",
] as const;

export type LedgerType = (typeof LEDGER_TYPES)[number];

export const SPEND_CATEGORIES = [
  "expenses",
  "utilities",
  "subscription",
  "transport",
  "others",
] as const;

export type SpendCategory = (typeof SPEND_CATEGORIES)[number];

/**
 * The category a given kind of spending falls under.
 *
 * Resolved once, when the entry is WRITTEN, and stored on the row. Deriving it
 * at read time would mean this month's statistics silently rewrite last year's
 * the moment the mapping changes — a category is a fact about the transaction
 * as it was categorised then, not a view of it now.
 */
export function categoryForType(type: LedgerType): SpendCategory {
  switch (type) {
    case "electricity":
    case "airtime":
    case "data":
      return "utilities";
    case "voucher":
    case "card":
      return "expenses";
    default:
      return "others";
  }
}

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
    /**
     * Which spending bucket this falls in. Stored rather than derived — see
     * `categoryForType`. Defaulted so rows written before the field existed
     * still aggregate rather than dropping out of the totals.
     */
    category: { type: String, required: true, enum: SPEND_CATEGORIES, default: "others" },
    /** Set when the entry came from a card authorisation. */
    cardId: { type: Schema.Types.ObjectId, ref: "Card" },
    counterpartyName: { type: String, required: true },
    counterpartyAccountNumber: { type: String },
    counterpartyBankName: { type: String },
    /**
     * Stored alongside the name so the client can render the bank's logo on a
     * transaction row. The code is the stable key — bank display names change
     * and a row written years ago must still find its image.
     */
    counterpartyBankCode: { type: String },
    /**
     * The other person, when they also bank here. Set ONLY for SwiftBank ↔
     * SwiftBank movements — an external transfer has no user to point at.
     *
     * Written at transfer time rather than resolved from the account number on
     * read, for two reasons: a lookup per row is a query per row, and account
     * numbers can be reassigned, so a receipt from years ago could silently
     * start showing a different person's face.
     *
     * The id is stored, never the photo — see `publicTransaction`.
     */
    counterpartyUserId: { type: Schema.Types.ObjectId, ref: "User" },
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

// The card statement: one card's entries, newest first.
ledgerEntrySchema.index({ cardId: 1, occurredAt: -1 });

// The statistics aggregation: one account's successful debits in a date range.
ledgerEntrySchema.index({ accountId: 1, direction: 1, status: 1, occurredAt: -1 });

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
