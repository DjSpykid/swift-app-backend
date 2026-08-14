import { connectDB } from "@/lib/db";
import { User } from "@/models/User";
import { hashPassword } from "@/lib/auth";
import { issueCode } from "@/lib/codes";
import { rateLimit } from "@/lib/rateLimit";
import { signupSchema } from "@/lib/validation";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const POST = withErrorHandling(async (req) => {
  await rateLimit(req, { name: "signup", limit: 5, windowMs: 15 * 60 * 1000 });

  const { fullName, email, phone, password } = await parseBody(req, signupSchema);

  await connectDB();

  const existing = await User.findOne({ email });
  if (existing) {
    throw new ApiError(
      "An account with this email already exists. Try signing in instead.",
      409,
      "EMAIL_IN_USE"
    );
  }

  const passwordHash = await hashPassword(password);

  try {
    await User.create({ fullName, email, phone, passwordHash, isVerified: false });
  } catch (err) {
    // The unique index is the real guard — two concurrent signups can both pass
    // the findOne check above.
    if ((err as { code?: number }).code === 11000) {
      throw new ApiError(
        "An account with this email already exists. Try signing in instead.",
        409,
        "EMAIL_IN_USE"
      );
    }
    throw err;
  }

  await issueCode(email, "login");

  return json({ message: "Verification code sent" }, { status: 201, origin: req.headers.get("origin") });
});
