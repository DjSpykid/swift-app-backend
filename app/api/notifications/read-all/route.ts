import { requireAuth } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { Notification } from "@/models/Notification";
import { json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const POST = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  await connectDB();

  // Filtered on `readAt: null` so already-read rows keep their original
  // timestamp instead of all jumping to now.
  const result = await Notification.updateMany(
    { userId: user._id, readAt: null },
    { $set: { readAt: new Date() } }
  );

  return json(
    {
      message: "All notifications marked as read",
      markedRead: result.modifiedCount,
      // Always zero after this, but returned so the client has one consistent
      // place to read the badge from rather than assuming.
      unreadCount: 0,
    },
    { origin: req.headers.get("origin") }
  );
});
