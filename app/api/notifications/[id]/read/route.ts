import mongoose from "mongoose";
import { requireAuth } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { unreadCount } from "@/lib/notifications";
import { Notification, publicNotification } from "@/models/Notification";
import { ApiError, json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

type Ctx = { params: Promise<{ id: string }> };

const NOT_FOUND = "We couldn't find that notification.";

export const POST = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requireAuth(req);
  const { id } = await ctx.params;

  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(NOT_FOUND, 404, "NOTIFICATION_NOT_FOUND");
  }

  await connectDB();

  /**
   * Scoped to the owner, so an id from someone else's feed reads as "not found"
   * rather than letting one user mark another's notifications read.
   *
   * `readAt: null` in the filter keeps the first read's timestamp — tapping a
   * notification twice shouldn't move when it was read.
   */
  const updated = await Notification.findOneAndUpdate(
    { _id: id, userId: user._id, readAt: null },
    { $set: { readAt: new Date() } },
    { new: true }
  );

  // Already read is a success, not an error — the client's job is to show the
  // notification, not to track whether this particular tap was the first.
  const notification = updated ?? (await Notification.findOne({ _id: id, userId: user._id }));

  if (!notification) {
    throw new ApiError(NOT_FOUND, 404, "NOTIFICATION_NOT_FOUND");
  }

  return json(
    {
      notification: publicNotification(notification),
      // Returned so the badge updates without a second request.
      unreadCount: await unreadCount(user._id),
    },
    { origin: req.headers.get("origin") }
  );
});
