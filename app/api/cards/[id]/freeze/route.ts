import mongoose from "mongoose";
import { requireAuth } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { freezeCardSchema } from "@/lib/validation";
import { Card, publicCard } from "@/models/Card";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

type Ctx = { params: Promise<{ id: string }> };

const NOT_FOUND = "We couldn't find that card.";

/**
 * Freezes or unfreezes a card.
 *
 * No PIN. Freezing is the thing a person does the moment they think their card
 * is compromised, often in a hurry — putting a PIN prompt in front of it means
 * someone who has forgotten theirs cannot stop a card they believe is being
 * used. The action is also self-limiting: the worst an attacker can do with it
 * is stop the victim's own card working, which is not a way to take money.
 *
 * Unfreezing is equally unguarded for the same reason it's safe: it restores a
 * card that was already the user's.
 */
export const POST = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requireAuth(req);
  const { id } = await ctx.params;

  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(NOT_FOUND, 404, "CARD_NOT_FOUND");
  }

  const { frozen } = await parseBody(req, freezeCardSchema);

  await connectDB();

  // Scoped to the owner, so one user can't freeze another's card.
  const card = await Card.findOneAndUpdate(
    { _id: id, userId: user._id },
    { $set: { frozen } },
    { new: true }
  );

  if (!card) {
    throw new ApiError(NOT_FOUND, 404, "CARD_NOT_FOUND");
  }

  return json({ card: publicCard(card) }, { origin: req.headers.get("origin") });
});
