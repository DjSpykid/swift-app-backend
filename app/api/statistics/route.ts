import { requireAuth } from "@/lib/auth";
import { ensureAccount } from "@/lib/ledger";
import { settleDueEntries } from "@/lib/settlement";
import { LedgerEntry, SPEND_CATEGORIES } from "@/models/LedgerEntry";
import { json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/** How many individual transactions the breakdown lists. */
const TOP_N = 8;

/**
 * The calendar month containing `date`, in UTC.
 *
 * UTC rather than local time on purpose: the server's timezone is a deployment
 * detail, and a month boundary that moves when the app is redeployed to another
 * region would silently reassign transactions between months.
 */
function monthBounds(date: Date) {
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
  const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
  return { start, end };
}

export const GET = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  const account = await ensureAccount(user._id);

  await settleDueEntries(account._id, user._id);

  const url = new URL(req.url);
  const requested = url.searchParams.get("month");
  const parsed = requested ? new Date(requested) : new Date();
  // An unparseable month falls back to the current one rather than erroring —
  // the screen should still render something.
  const { start, end } = monthBounds(Number.isNaN(parsed.getTime()) ? new Date() : parsed);

  /**
   * Successful DEBITS only.
   *
   * Credits are excluded because money coming in isn't spending — including
   * top-ups would make a month where someone funded their wallet look like
   * their biggest spending month of the year. Pending debits are excluded too:
   * this is a report of what happened, not what might.
   */
  const match = {
    accountId: account._id,
    direction: "debit" as const,
    status: "successful" as const,
    occurredAt: { $gte: start, $lt: end },
  };

  const [byCategory, top] = await Promise.all([
    LedgerEntry.aggregate<{ _id: string; total: number }>([
      { $match: match },
      { $group: { _id: "$category", total: { $sum: "$amountInKobo" } } },
    ]),
    LedgerEntry.find(match).sort({ amountInKobo: -1, _id: -1 }).limit(TOP_N),
  ]);

  const totals = new Map(byCategory.map((row) => [row._id, row.total]));

  /**
   * Every category is returned, including the ones at zero.
   *
   * The client renders a fixed set of bars, and a category that vanishes when
   * it happens to be empty makes the chart change shape between months — which
   * reads as a rendering bug rather than as "you spent nothing on transport".
   */
  const categories = SPEND_CATEGORIES.map((key) => ({
    key,
    amountInCents: totals.get(key) ?? 0,
  }));

  return json(
    {
      month: start.toISOString(),
      totalSpentInCents: categories.reduce((sum, c) => sum + c.amountInCents, 0),
      categories,
      transactions: top.map((entry) => ({
        id: entry._id.toString(),
        label: entry.counterpartyName,
        category: entry.category,
        amountInCents: entry.amountInKobo,
      })),
    },
    { origin: req.headers.get("origin") }
  );
});
