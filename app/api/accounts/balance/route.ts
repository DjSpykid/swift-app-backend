import { requireAuth } from "@/lib/auth";
import { ensureAccount, getBalance } from "@/lib/ledger";
import { json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const GET = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  const account = await ensureAccount(user._id);

  // Derived from the ledger on every call — never read from a stored field.
  const balance = await getBalance(account._id);

  return json({ balance }, { origin: req.headers.get("origin") });
});
