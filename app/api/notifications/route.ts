import mongoose from "mongoose";
import { requireAuth } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { ensureAccount } from "@/lib/ledger";
import { settleDueEntries } from "@/lib/settlement";
import { unreadCount } from "@/lib/notifications";
import { Notification, publicNotification } from "@/models/Notification";
import { json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

export const GET = withErrorHandling(async (req) => {
  const user = await requireAuth(req);

  // Opening the notification screen is the most likely moment for a transfer to
  // have settled since the last read, and settling writes a notification — so
  // sweep before counting, or the badge is one behind.
  const account = await ensureAccount(user._id);
  await settleDueEntries(account._id, user._id);

  await connectDB();

  const url = new URL(req.url);
  const requested = Number(url.searchParams.get("limit"));
  const limit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, MAX_LIMIT) : DEFAULT_LIMIT;
  const cursor = url.searchParams.get("cursor");

  // Same cursor scheme as transactions, for the same reason: notifications
  // arrive at the top, so an offset would skip or repeat rows.
  const conditions: Record<string, unknown>[] = [{ userId: user._id }];

  if (cursor && mongoose.isValidObjectId(cursor)) {
    const anchor = await Notification.findOne({ _id: cursor, userId: user._id });
    if (anchor) {
      conditions.push({
        $or: [
          { createdAt: { $lt: anchor.createdAt } },
          { createdAt: anchor.createdAt, _id: { $lt: anchor._id } },
        ],
      });
    }
  }

  const rows = await Notification.find({ $and: conditions })
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  return json(
    {
      notifications: page.map(publicNotification),
      nextCursor: hasMore ? page[page.length - 1]!._id.toString() : null,
      /**
       * Counted across every notification, not just this page. The badge is the
       * whole point of this endpoint, and a client counting unread rows in a
       * 20-row page would show "20" to someone with 200.
       */
      unreadCount: await unreadCount(user._id),
    },
    { origin: req.headers.get("origin") }
  );
});
