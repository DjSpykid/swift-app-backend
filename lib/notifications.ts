import mongoose, { type ClientSession } from "mongoose";
import { connectDB } from "./db";
import { Notification, type NotificationType } from "@/models/Notification";
import { CURRENCY } from "./config";

/** ₦5,000.00 — the format every notification body uses. */
export function formatNaira(amountInKobo: number): string {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: CURRENCY,
    minimumFractionDigits: 2,
  }).format(amountInKobo / 100);
}

type NotifyParams = {
  userId: mongoose.Types.ObjectId;
  title: string;
  body: string;
  type: NotificationType;
  relatedTransactionId?: mongoose.Types.ObjectId;
  /** Pass the money transaction's session so the notification commits with it. */
  session?: ClientSession;
};

/**
 * Writes one notification.
 *
 * Never throws. A notification is a courtesy on top of something that already
 * happened — the money has moved, the PIN has changed — so a failure here must
 * not turn a completed action into an error the user sees. The exception is
 * when a session is passed: inside a transaction the caller has explicitly
 * chosen to tie the two together, so the error propagates and rolls both back.
 */
export async function notify(params: NotifyParams): Promise<void> {
  const doc = {
    userId: params.userId,
    title: params.title,
    body: params.body,
    type: params.type,
    relatedTransactionId: params.relatedTransactionId,
    readAt: null,
  };

  if (params.session) {
    await Notification.create([doc], { session: params.session });
    return;
  }

  try {
    await connectDB();
    await Notification.create(doc);
  } catch (err) {
    console.error("[notifications] write failed:", err);
  }
}

// ---------------------------------------------------------------------------
// The events that produce notifications
// ---------------------------------------------------------------------------

export function transferSentNotification(amountInKobo: number, recipientName: string) {
  return {
    title: "Transfer sent",
    body: `You sent ${formatNaira(amountInKobo)} to ${recipientName}`,
    type: "debit" as const,
  };
}

export function moneyReceivedNotification(amountInKobo: number, senderName: string) {
  return {
    title: "Money received",
    body: `You received ${formatNaira(amountInKobo)} from ${senderName}`,
    type: "credit" as const,
  };
}

export function feeNotification(feeInKobo: number) {
  return {
    title: "Transfer fee",
    body: `${formatNaira(feeInKobo)} transfer fee`,
    type: "fee" as const,
  };
}

export function billPaidNotification(amountInKobo: number, description: string) {
  return {
    title: "Payment successful",
    body: `You paid ${formatNaira(amountInKobo)} for ${description}`,
    type: "debit" as const,
  };
}

export function topupNotification(amountInKobo: number) {
  return {
    title: "Wallet funded",
    body: `You added ${formatNaira(amountInKobo)} to your wallet`,
    type: "credit" as const,
  };
}

// --- cards ---

export function cardCreatedNotification(type: "virtual" | "physical", last4: string) {
  return type === "virtual"
    ? {
        title: "Virtual card ready",
        body: `Your virtual card ending ${last4} is active and ready to use.`,
        type: "system" as const,
      }
    : {
        title: "Card requested",
        body: `Your physical card ending ${last4} has been requested. We'll let you know when it ships.`,
        type: "system" as const,
      };
}

export function cardShippedNotification(last4: string) {
  return {
    title: "Card shipped",
    body: `Your card ending ${last4} is on its way. Delivery usually takes 3–5 working days.`,
    type: "system" as const,
  };
}

export function cardDeliveredNotification(last4: string) {
  return {
    title: "Card delivered",
    body: `Your card ending ${last4} has been delivered and is now active.`,
    type: "system" as const,
  };
}

export function cardPaymentNotification(amountInKobo: number, merchant: string, last4: string) {
  return {
    title: "Card payment",
    body: `${formatNaira(amountInKobo)} at ${merchant} on your card ending ${last4}`,
    type: "debit" as const,
  };
}

// --- disputes ---

export function disputeReceivedNotification(reference: string) {
  return {
    title: "Report received",
    body: `We're looking into your report on ${reference}. We'll be in touch within 3 working days.`,
    type: "system" as const,
  };
}

// Security events. These are written even though the user just performed the
// action — the point is that the *other* person sees it if it wasn't them.
export const pinChangedNotification = {
  title: "Transaction PIN changed",
  body: "Your transaction PIN was changed. If this wasn't you, contact support immediately.",
  type: "security" as const,
};

export function pinLockedNotification(lockedUntil: Date) {
  const time = lockedUntil.toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" });
  return {
    title: "Transaction PIN locked",
    body: `Too many incorrect PIN attempts. Transactions are locked until ${time}.`,
    type: "security" as const,
  };
}

export const passwordChangedNotification = {
  title: "Password changed",
  body: "Your password was changed. If this wasn't you, contact support immediately.",
  type: "security" as const,
};

/** The badge count. The client must never compute this from a page of results. */
export async function unreadCount(userId: mongoose.Types.ObjectId): Promise<number> {
  await connectDB();
  return Notification.countDocuments({ userId, readAt: null });
}
