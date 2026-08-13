import mongoose, { Schema, type Model, type InferSchemaType } from "mongoose";

export const NOTIFICATION_TYPES = [
  "credit",
  "debit",
  "fee",
  "security",
  "system",
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/**
 * A notification is a RECORD OF SOMETHING THAT HAPPENED, written at the moment
 * it happened. It is never derived from the ledger at read time.
 *
 * The difference matters: the wording of "You received ₦5,000.00 from Adebayo
 * Ogundimu" is fixed when the money lands. If it were rebuilt on every read it
 * would silently change when the sender renamed themselves, and a user's
 * history would rewrite itself.
 */
const notificationSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    title: { type: String, required: true },
    body: { type: String, required: true },
    type: { type: String, required: true, enum: NOTIFICATION_TYPES },
    /** Null until read. A date rather than a boolean — when is worth keeping. */
    readAt: { type: Date, default: null },
    relatedTransactionId: { type: Schema.Types.ObjectId, ref: "LedgerEntry" },
  },
  { timestamps: true }
);

// The list query: one user's notifications, newest first. `_id` is in the key
// because several notifications from one transfer share a createdAt, and the
// cursor has to break that tie deterministically.
notificationSchema.index({ userId: 1, createdAt: -1, _id: -1 });

// The badge query: unread only, for one user.
notificationSchema.index({ userId: 1, readAt: 1 });

export type NotificationDoc = InferSchemaType<typeof notificationSchema> & {
  _id: mongoose.Types.ObjectId;
  createdAt: Date;
};

export const Notification: Model<NotificationDoc> =
  (mongoose.models.Notification as Model<NotificationDoc>) ||
  mongoose.model<NotificationDoc>("Notification", notificationSchema);

export function publicNotification(n: NotificationDoc) {
  return {
    id: n._id.toString(),
    title: n.title,
    body: n.body,
    type: n.type,
    read: n.readAt !== null,
    readAt: n.readAt ? n.readAt.toISOString() : null,
    relatedTransactionId: n.relatedTransactionId?.toString() ?? null,
    createdAt: n.createdAt.toISOString(),
  };
}
