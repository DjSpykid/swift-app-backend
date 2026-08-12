import { requireAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/rateLimit";
import { verifyPinSchema } from "@/lib/validation";
import { verifyPin } from "@/lib/pin";
import { json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const POST = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  await rateLimit(req, { name: "pin-verify", limit: 20, windowMs: 15 * 60 * 1000 });

  const { pin } = await parseBody(req, verifyPinSchema);

  // Throws 401 INVALID_PIN or 423 PIN_LOCKED; reaching the next line means valid.
  await verifyPin(user, pin);

  return json({ valid: true }, { origin: req.headers.get("origin") });
});
