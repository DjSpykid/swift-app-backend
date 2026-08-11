import { connectDB } from "@/lib/db";
import { json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

export const GET = withErrorHandling(async (req) => {
  await connectDB();
  return json({ status: "ok" }, { origin: req.headers.get("origin") });
});
