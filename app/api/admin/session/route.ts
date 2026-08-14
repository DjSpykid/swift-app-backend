import { ADMIN_COOKIE, adminConfigured, tokenMatches } from "@/lib/adminAuth";
import { ApiError, json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/**
 * Exchanges the admin token for a cookie, so the admin PAGES can authenticate.
 *
 * The token itself is what's stored — there's no session table and no second
 * secret to manage. That's acceptable precisely because the cookie is
 * httpOnly (JavaScript can't read it, so an XSS on an admin page can't steal
 * it), sameSite=strict (it isn't sent on cross-site requests, so no CSRF), and
 * the whole surface is one operator's browser rather than a public login.
 */
export const POST = withErrorHandling(async (req) => {
  if (!adminConfigured()) {
    throw new ApiError(
      "Admin access is not configured on this deployment.",
      503,
      "ADMIN_NOT_CONFIGURED"
    );
  }

  const form = await req.formData().catch(() => null);
  const token = String(form?.get("token") ?? "");

  if (!token || !tokenMatches(token)) {
    // Redirect rather than a JSON error: this is posted by a browser form.
    return new Response(null, {
      status: 303,
      headers: { Location: "/admin?error=1" },
    });
  }

  return new Response(null, {
    status: 303,
    headers: {
      Location: "/admin/users",
      "Set-Cookie": [
        `${ADMIN_COOKIE}=${encodeURIComponent(token)}`,
        "Path=/",
        "HttpOnly",
        "SameSite=Strict",
        // 8 hours — a working day, not a standing grant.
        "Max-Age=28800",
        ...(process.env.NODE_ENV === "production" ? ["Secure"] : []),
      ].join("; "),
    },
  });
});

/** Sign out — clears the cookie. */
export const DELETE = withErrorHandling(async () => {
  return new Response(null, {
    status: 303,
    headers: {
      Location: "/admin",
      "Set-Cookie": `${ADMIN_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
    },
  });
});
