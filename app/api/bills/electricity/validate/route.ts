import { requireAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/rateLimit";
import { validateMeterSchema } from "@/lib/validation";
import { discoName, fakeMeterCustomer } from "@/lib/simulation";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

/**
 * Meter lookup, shown before payment so nobody tops up a stranger's meter.
 * Simulated — deterministic per meter number.
 */
export const POST = withErrorHandling(async (req) => {
  await requireAuth(req);
  await rateLimit(req, { name: "meter-validate", limit: 60, windowMs: 15 * 60 * 1000 });

  const { disco, meterNumber } = await parseBody(req, validateMeterSchema);

  if (!discoName(disco)) {
    throw new ApiError("We don't recognise that provider.", 404, "SERVICE_NOT_FOUND");
  }

  return json(fakeMeterCustomer(meterNumber), { origin: req.headers.get("origin") });
});
