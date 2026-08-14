import mongoose, { Schema, type Model, type InferSchemaType } from "mongoose";
import { maskedGroups } from "@/lib/cards";

export const CARD_TYPES = ["virtual", "physical"] as const;
export const CARD_STATUSES = ["requested", "shipped", "active"] as const;
export const CARD_SCHEMES = ["mastercard", "visa"] as const;
export const CARD_THEMES = ["purple", "dark"] as const;

export type CardType = (typeof CARD_TYPES)[number];
export type CardStatus = (typeof CARD_STATUSES)[number];

/**
 * Delivery only ever moves forwards: requested → shipped → active.
 *
 * A card that has been delivered cannot go back to being in transit, and one
 * that shipped cannot un-ship. Encoding it as a table rather than a chain of
 * ifs means the admin endpoint has exactly one place to check.
 */
export const CARD_STATUS_TRANSITIONS: Record<CardStatus, readonly CardStatus[]> = {
  requested: ["shipped"],
  shipped: ["active"],
  active: [],
};

const cardSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    type: { type: String, required: true, enum: CARD_TYPES },
    status: { type: String, required: true, enum: CARD_STATUSES },
    scheme: { type: String, required: true, enum: CARD_SCHEMES },

    /**
     * PAN and CVV are stored ENCRYPTED (see lib/encryption.ts) and are
     * `select: false`, so a query that doesn't ask for them by name cannot
     * return them even in ciphertext. Two independent barriers: a stray
     * `Card.find()` gets nothing, and a database dump gets ciphertext.
     */
    pan: { type: String, required: true, select: false },
    cvv: { type: String, required: true, select: false },

    /**
     * The last four digits, in the clear.
     *
     * Deliberately duplicated out of the PAN rather than decrypted on every
     * read: the card list shows it for every card, and needing the encryption
     * key to render a list would mean decrypting a full PAN just to throw
     * twelve digits away.
     */
    last4: { type: String, required: true },

    expiryMonth: { type: Number, required: true, min: 1, max: 12 },
    expiryYear: { type: Number, required: true },
    holderName: { type: String, required: true, trim: true, uppercase: true },

    /** Physical cards only — where the courier takes it. */
    deliveryAddress: { type: String, trim: true },

    frozen: { type: Boolean, required: true, default: false },
    theme: { type: String, required: true, enum: CARD_THEMES },
  },
  { timestamps: true }
);

/**
 * One virtual and one physical card per user.
 *
 * The unique index is the actual guarantee — a "do they already have one?"
 * check before inserting is racy, and two taps on a slow connection would
 * otherwise issue two cards.
 */
cardSchema.index({ userId: 1, type: 1 }, { unique: true });

export type CardDoc = InferSchemaType<typeof cardSchema> & {
  _id: mongoose.Types.ObjectId;
  createdAt: Date;
};

export type CardDocument = mongoose.HydratedDocument<CardDoc>;

export const Card: Model<CardDoc> =
  (mongoose.models.Card as Model<CardDoc>) || mongoose.model<CardDoc>("Card", cardSchema);

/**
 * The ONLY shape of a card any customer endpoint returns.
 *
 * `pan` and `cvv` are not merely omitted here — they aren't in the document to
 * begin with, because the schema marks them `select: false`. Reading full card
 * details is a separate, PIN-protected call: if the list carried them, every
 * screen that renders a card would hold live card numbers in memory and any
 * logged response body would leak them.
 */
export function publicCard(card: CardDoc) {
  return {
    id: card._id.toString(),
    type: card.type,
    status: card.status,
    scheme: card.scheme,
    holderName: card.holderName,
    last4: card.last4,
    maskedGroups: maskedGroups(card.last4),
    expiryMonth: card.expiryMonth,
    expiryYear: card.expiryYear,
    frozen: card.frozen,
    theme: card.theme,
    createdAt: card.createdAt.toISOString(),
  };
}
