import mongoose from "mongoose";
import { requireAuth } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { rateLimit } from "@/lib/rateLimit";
import { verifyPinSchema } from "@/lib/validation";
import { verifyPin } from "@/lib/pin";
import { decrypt } from "@/lib/encryption";
import { Card } from "@/models/Card";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

type Ctx = { params: Promise<{ id: string }> };

const NOT_FOUND = "We couldn't find that card.";

/**
 * Reveals the full card number and CVV.
 *
 * A separate, PIN-protected call rather than a field on the card object. The
 * card list is fetched whenever a screen renders — if it carried the PAN, every
 * one of those responses would put live card numbers into logs, caches and the
 * app's memory. Here the plaintext exists only in the response to a request the
 * cardholder deliberately made and authenticated.
 */
export const POST = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requireAuth(req);
  // Tighter than a payment: there is no legitimate reason to read your own card
  // number dozens of times an hour, and this is the endpoint worth brute-forcing.
  await rateLimit(req, { name: "card-details", limit: 5, windowMs: 60 * 60 * 1000 });

  const { id } = await ctx.params;
  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(NOT_FOUND, 404, "CARD_NOT_FOUND");
  }

  const { pin } = await parseBody(req, verifyPinSchema);

  // The PIN is checked BEFORE the card is loaded, with the same lockout a
  // payment gets — otherwise this endpoint would be a way to guess a PIN
  // without the three-attempt limit that protects the money.
  await verifyPin(user, pin);

  await connectDB();

  // Scoped to the owner, and the only query in the app that asks for the
  // encrypted columns by name.
  const card = await Card.findOne({ _id: id, userId: user._id }).select("+pan +cvv");
  if (!card) {
    throw new ApiError(NOT_FOUND, 404, "CARD_NOT_FOUND");
  }

  return json(
    {
      details: {
        pan: decrypt(card.pan),
        cvv: decrypt(card.cvv),
        expiryMonth: card.expiryMonth,
        expiryYear: card.expiryYear,
        holderName: card.holderName,
      },
    },
    {
      origin: req.headers.get("origin"),
      // Belt and braces against an intermediary or the client caching a
      // response that contains a live card number.
      headers: { "Cache-Control": "no-store, private" },
    }
  );
});
