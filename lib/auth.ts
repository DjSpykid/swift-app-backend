import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { env } from "./env";
import { connectDB } from "./db";
import { User, type UserDoc, type UserDocument } from "@/models/User";
import { ApiError } from "./http";

const BCRYPT_ROUNDS = 12;

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

type AccessPayload = { sub: string; email: string; typ: "access" };
type ResetPayload = { sub: string; email: string; typ: "reset" };

export function signAccessToken(user: Pick<UserDoc, "_id" | "email">): string {
  const payload: AccessPayload = {
    sub: user._id.toString(),
    email: user.email,
    typ: "access",
  };
  return jwt.sign(payload, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN,
  } as jwt.SignOptions);
}

/** Short-lived token that authorises a password reset and nothing else. */
export function signResetToken(user: Pick<UserDoc, "_id" | "email">): string {
  const payload: ResetPayload = {
    sub: user._id.toString(),
    email: user.email,
    typ: "reset",
  };
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: "15m" });
}

function bearerToken(req: Request): string {
  const header = req.headers.get("authorization") || "";
  const [scheme, token] = header.split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !token) {
    throw new ApiError("Please sign in to continue.", 401, "UNAUTHORIZED");
  }
  return token;
}

function verify<T extends { typ: string }>(token: string, expectedType: T["typ"]): T {
  let decoded: unknown;
  try {
    decoded = jwt.verify(token, env.JWT_SECRET);
  } catch {
    throw new ApiError("Your session has expired. Please sign in again.", 401, "INVALID_TOKEN");
  }

  const payload = decoded as T;
  // A reset token must never be usable as an access token, and vice versa.
  if (!payload || payload.typ !== expectedType) {
    throw new ApiError("Your session has expired. Please sign in again.", 401, "INVALID_TOKEN");
  }
  return payload;
}

/**
 * Verifies the Bearer access token on a request and loads the user.
 * Throws an ApiError (401) that withErrorHandling turns into a JSON response.
 */
export async function requireAuth(req: Request): Promise<UserDocument> {
  const payload = verify<AccessPayload>(bearerToken(req), "access");

  await connectDB();
  const user = await User.findById(payload.sub);
  if (!user) {
    throw new ApiError("Your session has expired. Please sign in again.", 401, "INVALID_TOKEN");
  }
  return user;
}

/** Same, but only accepts the single-purpose reset token. */
export async function requireResetAuth(req: Request): Promise<UserDocument> {
  const payload = verify<ResetPayload>(bearerToken(req), "reset");

  await connectDB();
  const user = await User.findById(payload.sub);
  if (!user) {
    throw new ApiError("This password reset link is no longer valid. Please start again.", 401, "INVALID_TOKEN");
  }
  return user;
}
