import mongoose from "mongoose";
import { requireAdmin } from "@/lib/adminAuth";
import { connectDB } from "@/lib/db";
import { adminCardStatusSchema } from "@/lib/validation";
import { notify, cardShippedNotification, cardDeliveredNotification } from "@/lib/notifications";
import { Card, CARD_STATUS_TRANSITIONS, publicCard } from "@/models/Card";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

type Ctx = { params: Promise<{ id: string }> };

/**
 * Advances a physical card through delivery: requested → shipped → active.
 *
 * Admin-only, and it has to be. Card delivery status is a claim about the
 * physical world — that a courier has it, that it reached the customer. A
 * customer endpoint that set it would let anyone mark their own unposted card
 * as delivered and start using it.
 */
export const POST = withErrorHandling<Ctx>(async (req, ctx) => {
  await requireAdmin(req);

  const { id } = await ctx.params;
  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError("We couldn't find that card.", 404, "CARD_NOT_FOUND");
  }

  const { status } = await parseBody(req, adminCardStatusSchema);

  await connectDB();

  const card = await Card.findById(id);
  if (!card) {
    throw new ApiError("We couldn't find that card.", 404, "CARD_NOT_FOUND");
  }

  if (card.type !== "physical") {
    throw new ApiError(
      "Only physical cards have a delivery status.",
      422,
      "NOT_A_PHYSICAL_CARD"
    );
  }

  /**
   * Forwards only.
   *
   * A delivered card cannot go back to being in transit, and a card that never
   * shipped cannot arrive. Enforcing it here rather than trusting the UI means
   * a mis-fired request or a stale admin tab can't rewind a card's history —
   * and the transition table is the single place the rule lives.
   */
  const allowed = CARD_STATUS_TRANSITIONS[card.status];
  if (!allowed.includes(status)) {
    throw new ApiError(
      `A ${card.status} card can't be marked ${status}.`,
      422,
      "INVALID_STATUS_TRANSITION"
    );
  }

  card.status = status;
  await card.save();

  await notify({
    userId: card.userId,
    ...(status === "shipped"
      ? cardShippedNotification(card.last4)
      : cardDeliveredNotification(card.last4)),
  });

  return json({ card: publicCard(card) }, { origin: req.headers.get("origin") });
});
