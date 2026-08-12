import { requireAuth } from "@/lib/auth";
import { User } from "@/models/User";
import { json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/** Lets the app decide between "Set up your PIN" and the PIN entry screen. */
export const GET = withErrorHandling(async (req) => {
  const user = await requireAuth(req);

  const withHash = await User.findById(user._id).select("+transactionPinHash pinLockedUntil");

  const lockedUntil = withHash?.pinLockedUntil;
  const stillLocked = lockedUntil && lockedUntil > new Date() ? lockedUntil : null;

  return json(
    {
      // A boolean, never the hash itself.
      hasPin: Boolean(withHash?.transactionPinHash),
      lockedUntil: stillLocked ? stillLocked.toISOString() : null,
    },
    { origin: req.headers.get("origin") }
  );
});
