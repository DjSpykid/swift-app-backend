import { BANKS, primeBankLogos, publicBank } from "@/lib/banks";
import { json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";

export const OPTIONS = preflight;

export const GET = withErrorHandling(async (req) => {
  // Load uploaded logos once before serialising the whole list.
  await primeBankLogos();

  return json({ banks: BANKS.map(publicBank) }, { origin: req.headers.get("origin") });
});
