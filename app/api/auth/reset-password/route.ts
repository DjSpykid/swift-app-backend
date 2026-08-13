import { hashPassword, requireResetAuth } from "@/lib/auth";
import { invalidateCodes } from "@/lib/codes";
import { notify, passwordChangedNotification } from "@/lib/notifications";
import { rateLimit } from "@/lib/rateLimit";
import { resetPasswordSchema } from "@/lib/validation";
import { json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const POST = withErrorHandling(async (req) => {
  await rateLimit(req, { name: "reset-password", limit: 10, windowMs: 15 * 60 * 1000 });

  const user = await requireResetAuth(req);
  const { password } = await parseBody(req, resetPasswordSchema);

  user.passwordHash = await hashPassword(password);
  await user.save();

  // Nothing outstanding should survive a password change.
  await invalidateCodes(user.email);

  await notify({ userId: user._id, ...passwordChangedNotification });

  return json(
    { message: "Your password has been updated. Please sign in." },
    { origin: req.headers.get("origin") }
  );
});
