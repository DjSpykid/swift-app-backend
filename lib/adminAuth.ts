import crypto from "node:crypto";
import { cookies } from "next/headers";
import { env } from "./env";
import { ApiError } from "./http";

/**
 * Admin authentication — completely separate from customer sessions.
 *
 * A customer JWT can never reach these endpoints, and no role flag on the User
 * model can grant access. That's deliberate: if admin power were a boolean on a
 * customer record, then every path that can write to a user document becomes a
 * potential privilege escalation. Here the only credential is an environment
 * variable the application itself cannot change.
 *
 * This is the right shape for a portfolio project standing in for a bank's
 * internal tooling. A real deployment would put SSO and per-operator audit
 * trails in front of it — see the README for what that would add.
 */

export const ADMIN_COOKIE = "swiftbank_admin";

/** Whether an admin token is configured at all. */
export function adminConfigured(): boolean {
  return env.ADMIN_TOKEN.length > 0;
}

/**
 * Constant-time comparison.
 *
 * `===` on secrets returns as soon as two bytes differ, and that timing
 * difference is enough to recover a token one character at a time. The digests
 * are compared rather than the raw values so the inputs are always the same
 * length — `timingSafeEqual` throws on a length mismatch, which would itself
 * leak the token's length.
 */
export function tokenMatches(candidate: string): boolean {
  if (!adminConfigured()) return false;

  const a = crypto.createHash("sha256").update(candidate).digest();
  const b = crypto.createHash("sha256").update(env.ADMIN_TOKEN).digest();

  return crypto.timingSafeEqual(a, b);
}

/**
 * Guards an admin API route. Accepts the token from either the `Authorization`
 * header (for curl and scripts) or the cookie the admin pages set.
 */
export async function requireAdmin(req: Request): Promise<void> {
  if (!adminConfigured()) {
    throw new ApiError(
      "Admin access is not configured on this deployment.",
      503,
      "ADMIN_NOT_CONFIGURED"
    );
  }

  const header = req.headers.get("authorization") || "";
  const [scheme, bearer] = header.split(" ");
  if (scheme?.toLowerCase() === "bearer" && bearer && tokenMatches(bearer)) return;

  const cookie = (await cookies()).get(ADMIN_COOKIE)?.value;
  if (cookie && tokenMatches(cookie)) return;

  // Deliberately identical whether the token was absent or wrong.
  throw new ApiError("Not authorised.", 401, "ADMIN_UNAUTHORIZED");
}

/** The same check for server components, which redirect rather than throw. */
export async function isAdminSession(): Promise<boolean> {
  if (!adminConfigured()) return false;
  const cookie = (await cookies()).get(ADMIN_COOKIE)?.value;
  return Boolean(cookie && tokenMatches(cookie));
}
