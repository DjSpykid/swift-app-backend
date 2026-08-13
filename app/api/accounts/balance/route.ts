import { requireAuth } from "@/lib/auth";
import { ensureAccount, getBalance } from "@/lib/ledger";
import { settleDueEntries } from "@/lib/settlement";
import { json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const GET = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  const account = await ensureAccount(user._id);

  /**
   * Settling here doesn't change the number — pending debits are already
   * subtracted, so the balance was right the whole time. It's done because the
   * home screen polls this endpoint, which makes it the cheapest place to keep
   * pending transfers moving without a background job.
   */
  await settleDueEntries(account._id, user._id);

  // Derived from the ledger on every call — never read from a stored field.
  const balance = await getBalance(account._id);

  return json({ balance }, { origin: req.headers.get("origin") });
});
