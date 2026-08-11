import { connectDB } from "@/lib/db";
import { User } from "@/models/User";
import { cooldownRemainingSeconds, issueCode } from "@/lib/codes";
import { rateLimit } from "@/lib/rateLimit";
import { resendCodeSchema } from "@/lib/validation";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

const SENT = { message: "Verification code sent" };

export const POST = withErrorHandling(async (req) => {
  await rateLimit(req, { name: "resend-code", limit: 10, windowMs: 15 * 60 * 1000 });

  const { email, purpose } = await parseBody(req, resendCodeSchema);

  await connectDB();

  // The cooldown is checked before the account lookup, so its timing doesn't
  // reveal whether the address is registered.
  const retryAfterSeconds = await cooldownRemainingSeconds(email, purpose);
  if (retryAfterSeconds > 0) {
    throw new ApiError(
      `Please wait ${retryAfterSeconds} seconds before requesting another code.`,
      429,
      "COOLDOWN_ACTIVE",
      { retryAfterSeconds }
    );
  }

  const user = await User.findOne({ email });
  // Unknown address: respond exactly as if we'd sent one.
  if (user) await issueCode(email, purpose);

  return json(SENT, { origin: req.headers.get("origin") });
});
