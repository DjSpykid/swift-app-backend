import { connectDB } from "@/lib/db";
import { User } from "@/models/User";
import { cooldownRemainingSeconds, issueCode } from "@/lib/codes";
import { rateLimit } from "@/lib/rateLimit";
import { forgotPasswordSchema } from "@/lib/validation";
import { json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const POST = withErrorHandling(async (req) => {
  await rateLimit(req, { name: "forgot-password", limit: 5, windowMs: 15 * 60 * 1000 });

  const { email } = await parseBody(req, forgotPasswordSchema);

  await connectDB();

  const user = await User.findOne({ email });
  if (user) {
    // Silently honour the same 30s cooldown rather than 429-ing, so response
    // shape never differs between a known and an unknown address.
    const cooling = await cooldownRemainingSeconds(email, "reset");
    if (cooling === 0) await issueCode(email, "reset");
  }

  // Always 200, always the same body — this endpoint must not be usable to
  // discover who has an account.
  return json(
    { message: "If an account exists for that email, we've sent a reset code." },
    { origin: req.headers.get("origin") }
  );
});
