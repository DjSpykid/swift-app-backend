import { BANKS, publicBank } from "@/lib/banks";
import { json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";

export const OPTIONS = preflight;

export const GET = withErrorHandling(async (req) => {
  return json({ banks: BANKS.map(publicBank) }, { origin: req.headers.get("origin") });
});
