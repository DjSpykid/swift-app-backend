import { connectDB } from "@/lib/db";
import { User } from "@/models/User";
import { verifyPassword } from "@/lib/auth";
import { issueCode } from "@/lib/codes";
import { rateLimit } from "@/lib/rateLimit";
import { loginSchema } from "@/lib/validation";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

// A bcrypt hash of a random string. Compared against when no user is found, so
// a missing account costs the same time as a wrong password (no user probing).
const DUMMY_HASH = "$2a$12$C6UzMDM.H6dfI/f/IKcEeO0iyG3HkVoTGmsHDMSuSZ0Pdb0dRk3Ii";

const GENERIC_CREDENTIALS_ERROR = "Invalid email or password";

export const POST = withErrorHandling(async (req) => {
  await rateLimit(req, { name: "login", limit: 10, windowMs: 15 * 60 * 1000 });

  const { email, password } = await parseBody(req, loginSchema);

  await connectDB();

  const user = await User.findOne({ email }).select("+passwordHash");
  const ok = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);

  if (!user || !ok) {
    throw new ApiError(GENERIC_CREDENTIALS_ERROR, 401, "INVALID_CREDENTIALS");
  }

  await issueCode(email, "login");

  return json({ message: "Verification code sent" }, { origin: req.headers.get("origin") });
});
