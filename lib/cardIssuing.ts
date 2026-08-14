import type mongoose from "mongoose";
import { connectDB } from "./db";
import { ApiError } from "./http";
import { encrypt, encryptionConfigured } from "./encryption";
import { expiryFromNow, generateCvv, generatePan } from "./cards";
import { Card, type CardDocument, type CardType } from "@/models/Card";

/**
 * Issuing rules, in one place so the customer route and the seed script can't
 * drift apart on what a card looks like.
 *
 * Virtual cards are Mastercard and active immediately — nothing has to be
 * manufactured or delivered. Physical cards are Visa and start as `requested`,
 * because a card that says "active" before it's in the customer's hand invites
 * them to try using it.
 */
const ISSUING: Record<CardType, { scheme: "mastercard" | "visa"; theme: "purple" | "dark"; status: "active" | "requested" }> = {
  virtual: { scheme: "mastercard", theme: "purple", status: "active" },
  physical: { scheme: "visa", theme: "dark", status: "requested" },
};

export type IssueParams = {
  userId: mongoose.Types.ObjectId;
  holderName: string;
  type: CardType;
  deliveryAddress?: string;
};

export async function issueCard(params: IssueParams): Promise<CardDocument> {
  if (!encryptionConfigured()) {
    // Better to refuse than to write a PAN we can't protect.
    throw new ApiError(
      "Card issuing isn't available right now. Please try again later.",
      503,
      "ISSUING_UNAVAILABLE"
    );
  }

  await connectDB();

  const spec = ISSUING[params.type];
  const pan = generatePan(spec.scheme);
  const { expiryMonth, expiryYear } = expiryFromNow();

  try {
    return await Card.create({
      userId: params.userId,
      type: params.type,
      status: spec.status,
      scheme: spec.scheme,
      theme: spec.theme,
      // Encrypted here, at the only point a plaintext PAN exists in the app.
      pan: encrypt(pan),
      cvv: encrypt(generateCvv()),
      last4: pan.slice(-4),
      expiryMonth,
      expiryYear,
      holderName: params.holderName.toUpperCase(),
      deliveryAddress: params.deliveryAddress,
      frozen: false,
    });
  } catch (err) {
    // The unique (userId, type) index is the real guard — two taps on a slow
    // connection both pass any "do they have one already?" check.
    if ((err as { code?: number }).code === 11000) {
      throw new ApiError(
        `You already have a ${params.type} card.`,
        409,
        "CARD_LIMIT_REACHED"
      );
    }
    throw err;
  }
}
