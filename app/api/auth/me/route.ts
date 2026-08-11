import { requireAuth } from "@/lib/auth";
import { publicUser } from "@/models/User";
import { json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const GET = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  return json({ user: publicUser(user) }, { origin: req.headers.get("origin") });
});
