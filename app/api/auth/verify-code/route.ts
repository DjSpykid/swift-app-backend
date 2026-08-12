import bcrypt from "bcryptjs";
import { connectDB } from "@/lib/db";
import { User, publicUser } from "@/models/User";
import { VerificationCode } from "@/models/VerificationCode";
import { signAccessToken, signResetToken } from "@/lib/auth";
import { MAX_ATTEMPTS } from "@/lib/codes";
import { rateLimit } from "@/lib/rateLimit";
import { ensureAccount } from "@/lib/ledger";
import { verifyCodeSchema } from "@/lib/validation";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

const INVALID_CODE = "That code isn't right. Please check it and try again.";

export const POST = withErrorHandling(async (req) => {
  await rateLimit(req, { name: "verify-code", limit: 20, windowMs: 15 * 60 * 1000 });

  const { email, code, purpose } = await parseBody(req, verifyCodeSchema);

  await connectDB();

  const record = await VerificationCode.findOne({
    email,
    purpose,
    consumedAt: null,
    expiresAt: { $gt: new Date() },
  }).sort({ createdAt: -1 });

  if (!record) {
    throw new ApiError(
      "That code has expired. Please request a new one.",
      400,
      "CODE_EXPIRED"
    );
  }

  // Count the attempt before checking, so an abandoned request still burns a try.
  record.attempts += 1;
  await record.save();

  if (record.attempts > MAX_ATTEMPTS) {
    record.consumedAt = new Date();
    await record.save();
    throw new ApiError(
      "Too many incorrect attempts. Please request a new code.",
      429,
      "TOO_MANY_ATTEMPTS"
    );
  }

  const matches = await bcrypt.compare(code, record.codeHash);
  if (!matches) {
    throw new ApiError(INVALID_CODE, 400, "INVALID_CODE");
  }

  const user = await User.findOne({ email });
  if (!user) {
    throw new ApiError(INVALID_CODE, 400, "INVALID_CODE");
  }

  record.consumedAt = new Date();
  await record.save();

  const origin = req.headers.get("origin");

  if (purpose === "login") {
    if (!user.isVerified) {
      user.isVerified = true;
      await user.save();
    }
    // Every verified user has exactly one account. Created here rather than at
    // signup so an address that never verifies leaves nothing behind.
    await ensureAccount(user._id);
    return json({ token: signAccessToken(user), user: publicUser(user) }, { origin });
  }

  return json({ resetToken: signResetToken(user) }, { origin });
});
