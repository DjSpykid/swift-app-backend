import { requireAuth, verifyPassword } from "@/lib/auth";
import { rateLimit } from "@/lib/rateLimit";
import { setPinSchema } from "@/lib/validation";
import { hashPin, isWeakPin } from "@/lib/pin";
import { notify, pinChangedNotification } from "@/lib/notifications";
import { User } from "@/models/User";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const POST = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  await rateLimit(req, { name: "pin-set", limit: 10, windowMs: 15 * 60 * 1000 });

  const { pin, password } = await parseBody(req, setPinSchema);

  /**
   * The account password is required to set OR change a PIN. Without it, anyone
   * who picks up an unlocked phone with a live session could set their own PIN
   * and drain the account — the PIN would protect nothing.
   */
  const withHash = await User.findById(user._id).select("+passwordHash");
  const ok = await verifyPassword(password, withHash?.passwordHash ?? "");
  if (!ok) {
    throw new ApiError("That password isn't correct.", 401, "INVALID_CREDENTIALS");
  }

  if (isWeakPin(pin)) {
    throw new ApiError(
      "Please choose a less predictable PIN — avoid repeated or sequential digits.",
      422,
      "WEAK_PIN"
    );
  }

  await User.updateOne(
    { _id: user._id },
    {
      // Setting a new PIN clears any existing lockout.
      $set: { transactionPinHash: await hashPin(pin), pinAttempts: 0 },
      $unset: { pinLockedUntil: "" },
    }
  );

  /**
   * Written even though the user just did this themselves — the point is the
   * case where they didn't. A PIN change they don't recognise is the earliest
   * signal someone else has their session.
   */
  await notify({ userId: user._id, ...pinChangedNotification });

  return json({ message: "Transaction PIN set" }, { origin: req.headers.get("origin") });
});
