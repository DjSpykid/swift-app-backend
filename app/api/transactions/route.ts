import mongoose from "mongoose";
import { requireAuth } from "@/lib/auth";
import { ensureAccount, publicTransaction } from "@/lib/ledger";
import { settleDueEntries } from "@/lib/settlement";
import { primeBankLogos } from "@/lib/banks";
import { LEDGER_TYPES, LedgerEntry, type LedgerType } from "@/models/LedgerEntry";
import { json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/** Escapes a user's search term so it can't act as a regular expression. */
function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseDate(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export const GET = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  const account = await ensureAccount(user._id);

  // Apply anything that has come due before reading, so a transfer that settled
  // while the app was backgrounded doesn't still show as processing.
  await settleDueEntries(account._id, user._id);

  // Once for the page — the row serialiser reads logos synchronously.
  await primeBankLogos();

  const url = new URL(req.url);
  const requested = Number(url.searchParams.get("limit"));
  const limit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, MAX_LIMIT) : DEFAULT_LIMIT;
  const cursor = url.searchParams.get("cursor");

  /**
   * Filters are collected into `$and` rather than assigned onto the filter
   * object. The cursor and the search term both need `$or`, and a plain object
   * has one `$or` key — whichever was written second would silently replace the
   * first, and a search on page 2 would quietly return page 1's rows.
   */
  const conditions: Record<string, unknown>[] = [{ accountId: account._id }];

  const direction = url.searchParams.get("direction");
  if (direction === "credit" || direction === "debit") {
    conditions.push({ direction });
  }

  const type = url.searchParams.get("type");
  if (type && (LEDGER_TYPES as readonly string[]).includes(type)) {
    conditions.push({ type: type as LedgerType });
  }

  /**
   * The card statement. Without this the Cards screen would show bank transfers
   * alongside card purchases, which are not the same account activity at all.
   */
  const cardId = url.searchParams.get("cardId");
  if (cardId) {
    if (!mongoose.isValidObjectId(cardId)) {
      // An unusable id must return nothing, not everything — silently dropping
      // the filter would show the whole account under one card's statement.
      return json(
        { transactions: [], nextCursor: null },
        { origin: req.headers.get("origin") }
      );
    }
    conditions.push({ cardId: new mongoose.Types.ObjectId(cardId) });
  }

  const q = url.searchParams.get("q")?.trim();
  if (q) {
    // Case-insensitive substring across the two fields a person would search by:
    // who it was, and the reference from their receipt.
    const pattern = new RegExp(escapeRegex(q), "i");
    conditions.push({ $or: [{ counterpartyName: pattern }, { reference: pattern }] });
  }

  const from = parseDate(url.searchParams.get("from"));
  const to = parseDate(url.searchParams.get("to"));
  if (from || to) {
    conditions.push({
      occurredAt: { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) },
    });
  }

  /**
   * Cursor pagination, not page numbers: new transactions arrive at the top, so
   * `skip=20` would re-show or skip rows that shifted between requests. Seeking
   * past a known _id is stable regardless of what was inserted meanwhile.
   *
   * The sort is (occurredAt desc, _id desc), so the cursor compares on both —
   * several entries from one transfer share an occurredAt.
   */
  if (cursor && mongoose.isValidObjectId(cursor)) {
    const anchor = await LedgerEntry.findOne({ _id: cursor, accountId: account._id });
    if (anchor) {
      conditions.push({
        $or: [
          { occurredAt: { $lt: anchor.occurredAt } },
          { occurredAt: anchor.occurredAt, _id: { $lt: anchor._id } },
        ],
      });
    }
  }

  // Fetch one extra to learn whether another page exists without a second query.
  /**
   * `populate` resolves every counterparty photo in ONE extra query for the
   * page, not one per row — Mongoose batches the ids into a single `$in`.
   *
   * Only `avatarUrl` is selected: the row already carries the counterparty's
   * name, frozen at transfer time, and re-reading their current name here would
   * silently rewrite old receipts when someone changes it.
   */
  const rows = await LedgerEntry.find({ $and: conditions })
    .sort({ occurredAt: -1, _id: -1 })
    .limit(limit + 1)
    .populate("counterpartyUserId", "avatarUrl");

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  /**
   * Fees in one query for the whole page rather than one per row — a 20-row
   * page would otherwise be 21 round trips.
   */
  const feeByEntryId = new Map<string, number>();
  if (page.length > 0) {
    const fees = await LedgerEntry.find({
      accountId: account._id,
      type: "fee",
      relatedEntryId: { $in: page.map((r) => r._id) },
    });
    for (const fee of fees) {
      if (fee.relatedEntryId) {
        feeByEntryId.set(fee.relatedEntryId.toString(), fee.amountInKobo);
      }
    }
  }

  return json(
    {
      transactions: page.map((entry) =>
        publicTransaction(entry, { feeInKobo: feeByEntryId.get(entry._id.toString()) ?? 0 })
      ),
      nextCursor: hasMore ? page[page.length - 1]!._id.toString() : null,
    },
    { origin: req.headers.get("origin") }
  );
});
