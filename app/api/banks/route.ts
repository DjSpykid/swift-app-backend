import { BANKS } from "@/lib/banks";
import { json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";

export const OPTIONS = preflight;

export const GET = withErrorHandling(async (req) => {
  return json({ banks: BANKS }, { origin: req.headers.get("origin") });
});
