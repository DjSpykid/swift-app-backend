import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { VerificationCode, type CodePurpose } from "@/models/VerificationCode";
import { sendVerificationCodeEmail } from "./email";

export const CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const RESEND_COOLDOWN_MS = 30 * 1000; // 30 seconds
export const MAX_ATTEMPTS = 5;

const CODE_BCRYPT_ROUNDS = 10;

/** Cryptographically uniform 6-digit code (no modulo bias). */
export function generateCode(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
}

/**
 * How long the caller must wait before another code may be issued for this
 * email + purpose, in seconds. 0 means "go ahead".
 */
export async function cooldownRemainingSeconds(
  email: string,
  purpose: CodePurpose
): Promise<number> {
  const latest = await VerificationCode.findOne({ email, purpose })
    .sort({ createdAt: -1 })
    .lean();

  if (!latest) return 0;

  const createdAt = (latest as { createdAt?: Date }).createdAt;
  if (!createdAt) return 0;

  const elapsed = Date.now() - createdAt.getTime();
  if (elapsed >= RESEND_COOLDOWN_MS) return 0;

  return Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000);
}

/** Creates a fresh code, stores only its hash, and emails the plain code. */
export async function issueCode(email: string, purpose: CodePurpose): Promise<void> {
  const code = generateCode();
  const codeHash = await bcrypt.hash(code, CODE_BCRYPT_ROUNDS);

  // Any older live code for this email + purpose is retired, so only the most
  // recently emailed code ever works.
  await VerificationCode.updateMany(
    { email, purpose, consumedAt: null },
    { $set: { consumedAt: new Date() } }
  );

  await VerificationCode.create({
    email,
    codeHash,
    purpose,
    expiresAt: new Date(Date.now() + CODE_TTL_MS),
    attempts: 0,
    consumedAt: null,
  });

  await sendVerificationCodeEmail(email, code, purpose);
}

/** Retires every outstanding code for an email — used after a password reset. */
export async function invalidateCodes(email: string): Promise<void> {
  await VerificationCode.updateMany(
    { email, consumedAt: null },
    { $set: { consumedAt: new Date() } }
  );
}
