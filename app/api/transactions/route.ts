import mongoose from "mongoose";
import { requireAuth } from "@/lib/auth";
import { ensureAccount, publicTransaction } from "@/lib/ledger";
import { LedgerEntry } from "@/models/LedgerEntry";
import { json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export const GET = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  const account = await ensureAccount(user._id);

  const url = new URL(req.url);
  const requested = Number(url.searchParams.get("limit"));
  const limit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, MAX_LIMIT) : DEFAULT_LIMIT;
  const cursor = url.searchParams.get("cursor");

  /**
   * Cursor pagination, not page numbers: new transactions arrive at the top, so
   * `skip=20` would re-show or skip rows that shifted between requests. Seeking
   * past a known _id is stable regardless of what was inserted meanwhile.
   *
   * The sort is (occurredAt desc, _id desc), so the cursor has to compare on
   * both — several entries from one transfer share an occurredAt.
   */
  const filter: Record<string, unknown> = { accountId: account._id };

  if (cursor && mongoose.isValidObjectId(cursor)) {
    const anchor = await LedgerEntry.findOne({ _id: cursor, accountId: account._id });
    if (anchor) {
      filter.$or = [
        { occurredAt: { $lt: anchor.occurredAt } },
        { occurredAt: anchor.occurredAt, _id: { $lt: anchor._id } },
      ];
    }
  }

  // Fetch one extra to learn whether another page exists without a second query.
  const rows = await LedgerEntry.find(filter)
    .sort({ occurredAt: -1, _id: -1 })
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  return json(
    {
      transactions: page.map(publicTransaction),
      nextCursor: hasMore ? page[page.length - 1]!._id.toString() : null,
    },
    { origin: req.headers.get("origin") }
  );
});
