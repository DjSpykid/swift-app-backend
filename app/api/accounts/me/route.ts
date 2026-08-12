import { requireAuth } from "@/lib/auth";
import { ensureAccount } from "@/lib/ledger";
import { publicAccount } from "@/models/Account";
import { json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const GET = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  const account = await ensureAccount(user._id);

  return json({ account: publicAccount(account) }, { origin: req.headers.get("origin") });
});
