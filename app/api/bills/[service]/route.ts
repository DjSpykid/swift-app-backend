import { requireAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/rateLimit";
import { billMetaSchemas, billSchemaFor } from "@/lib/validation";
import { verifyPin } from "@/lib/pin";
import { MAX_TRANSFER, MIN_TRANSFER } from "@/lib/config";
import { getBalanceInKobo, publicTransactionDetail, requireAccount } from "@/lib/ledger";
import { deliverService, discoName, type BillService } from "@/lib/simulation";
import { billPaidNotification } from "@/lib/notifications";
import { rememberBillBeneficiary } from "@/lib/billBeneficiaries";
import {
  assertSufficientFunds,
  findByIdempotencyKey,
  postDebitWithFee,
  respondWithExisting,
} from "@/lib/transfers";
import { ApiError, json, parseBody, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

type Ctx = { params: Promise<{ service: string }> };

function isBillService(value: string): value is BillService {
  return value in billMetaSchemas;
}

/** What the user sees in their transaction list. */
function counterpartyNameFor(service: BillService, meta: Record<string, unknown>): string {
  switch (service) {
    case "airtime":
      return `${meta.network} Airtime — ${meta.phone}`;
    case "data":
      return `${meta.network} Data — ${meta.phone}`;
    case "electricity": {
      const name = discoName(String(meta.disco)) ?? String(meta.disco);
      return `${name} — ${meta.meterNumber}`;
    }
    case "voucher":
      return `${meta.brand} Voucher`;
  }
}

export const POST = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requireAuth(req);
  await rateLimit(req, { name: "bills", limit: 30, windowMs: 15 * 60 * 1000 });

  const { service } = await ctx.params;
  const origin = req.headers.get("origin");

  if (!isBillService(service)) {
    throw new ApiError("We don't offer that service.", 404, "SERVICE_NOT_FOUND");
  }

  const body = await parseBody(req, billSchemaFor(service));
  const account = await requireAccount(user._id);

  // Same order as transfers: PIN first, then idempotency, then money.
  await verifyPin(user, body.pin);

  const replay = await findByIdempotencyKey(account._id, body.idempotencyKey);
  if (replay) {
    return json({ transaction: await respondWithExisting(replay) }, { status: 200, origin });
  }

  if (body.amountInCents < MIN_TRANSFER) {
    throw new ApiError(
      `The minimum amount is ₦${(MIN_TRANSFER / 100).toLocaleString("en-NG")}.`,
      422,
      "AMOUNT_TOO_SMALL"
    );
  }
  if (body.amountInCents > MAX_TRANSFER) {
    throw new ApiError(
      `The maximum amount is ₦${(MAX_TRANSFER / 100).toLocaleString("en-NG")}.`,
      422,
      "AMOUNT_TOO_LARGE"
    );
  }

  const balance = await getBalanceInKobo(account._id);
  assertSufficientFunds(balance, body.amountInCents);

  // Deliver BEFORE debiting. If the provider fails, the user keeps their money
  // and sees an error — the alternative leaves them charged for nothing and
  // needing a reversal to make whole.
  await deliverService(service, body.meta as Record<string, unknown>);

  const description = counterpartyNameFor(service, body.meta as Record<string, unknown>);

  const entry = await postDebitWithFee({
    accountId: account._id,
    userId: user._id,
    amountInKobo: body.amountInCents,
    feeInKobo: 0,
    type: service,
    counterpartyName: description,
    idempotencyKey: body.idempotencyKey,
    notification: billPaidNotification(body.amountInCents, description),
  });

  // Saved for next time, after the money moved — a failure here must never turn
  // a completed purchase into an error the user sees.
  await rememberBillBeneficiary(user._id, service, body.meta as Record<string, unknown>);

  return json({ transaction: publicTransactionDetail(entry) }, { status: 201, origin });
});
