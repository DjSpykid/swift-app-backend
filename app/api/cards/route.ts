import { requireAuth } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { rateLimit } from "@/lib/rateLimit";
import { createCardSchema } from "@/lib/validation";
import { issueCard } from "@/lib/cardIssuing";
import { notify, cardCreatedNotification } from "@/lib/notifications";
import { Card, publicCard } from "@/models/Card";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const GET = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  await connectDB();

  // `pan` and `cvv` are select:false, so they aren't in these documents at all
  // — `publicCard` couldn't leak them even if it tried to.
  const cards = await Card.find({ userId: user._id }).sort({ createdAt: 1 });

  return json({ cards: cards.map(publicCard) }, { origin: req.headers.get("origin") });
});

export const POST = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  await rateLimit(req, { name: "cards-create", limit: 10, windowMs: 60 * 60 * 1000 });

  const { holderName, type, deliveryAddress } = await parseBody(req, createCardSchema);

  // A card that has to be posted needs somewhere to go. Checked here rather
  // than in the schema because it only applies to one of the two types.
  if (type === "physical" && !deliveryAddress) {
    throw new ApiError(
      "Please enter a delivery address for your physical card.",
      400,
      "DELIVERY_ADDRESS_REQUIRED"
    );
  }

  const card = await issueCard({
    userId: user._id,
    holderName,
    type,
    deliveryAddress,
  });

  await notify({ userId: user._id, ...cardCreatedNotification(type, card.last4) });

  return json({ card: publicCard(card) }, { status: 201, origin: req.headers.get("origin") });
});
