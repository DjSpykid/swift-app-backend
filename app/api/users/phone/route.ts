import { requireAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/rateLimit";
import { updatePhoneSchema } from "@/lib/validation";
import { User, publicUser } from "@/models/User";
import { json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/**
 * Sets the user's own phone number.
 *
 * This is what makes the backfill honest: accounts created before signup asked
 * for a number were given a generated one, and this is how their owner replaces
 * it with the real thing. Setting it clears `phonePlaceholder`, so the app stops
 * asking and starts trusting the value.
 *
 * No PIN. A phone number isn't a credential here — nothing is sent to it, and
 * no login or reset flow uses it. It's a convenience field for pre-filling
 * airtime purchases, and the user still confirms the recipient on the purchase
 * screen itself.
 */
export const PATCH = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  await rateLimit(req, { name: "update-phone", limit: 10, windowMs: 60 * 60 * 1000 });

  const { phone } = await parseBody(req, updatePhoneSchema);

  const updated = await User.findByIdAndUpdate(
    user._id,
    { $set: { phone, phonePlaceholder: false } },
    { new: true }
  );

  return json({ user: publicUser(updated ?? user) }, { origin: req.headers.get("origin") });
});
