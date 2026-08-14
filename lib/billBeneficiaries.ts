import type mongoose from "mongoose";
import { connectDB } from "./db";
import { BillBeneficiary, type BillServiceName } from "@/models/BillBeneficiary";

/**
 * The identifier and provider for a bill payment, pulled out of the
 * service-specific `meta` the route already validated.
 *
 * One function rather than a branch at the call site, so adding a service means
 * adding a case here and nothing else.
 */
export function identifierFor(
  service: BillServiceName,
  meta: Record<string, unknown>
): { identifier: string; provider?: string } | null {
  switch (service) {
    case "airtime":
    case "data":
      return { identifier: String(meta.phone), provider: String(meta.network) };
    case "electricity":
      return { identifier: String(meta.meterNumber), provider: String(meta.disco) };
    case "voucher":
      // A voucher has no recurring recipient unless one was emailed — there's
      // nothing useful to save otherwise.
      return meta.recipientEmail
        ? { identifier: String(meta.recipientEmail), provider: String(meta.brand) }
        : null;
  }
}

/**
 * Records a number the user just paid, so it's offered next time.
 *
 * Never throws. This runs after the money has already moved, so a failure here
 * must not turn a successful purchase into an error — exactly the rule
 * `upsertBeneficiary` follows for transfer recipients.
 */
export async function rememberBillBeneficiary(
  userId: mongoose.Types.ObjectId,
  service: BillServiceName,
  meta: Record<string, unknown>
): Promise<void> {
  try {
    const details = identifierFor(service, meta);
    if (!details) return;

    await connectDB();

    await BillBeneficiary.updateOne(
      { userId, service, identifier: details.identifier },
      {
        $set: { provider: details.provider, lastUsedAt: new Date() },
        // The label is only set on insert: once a user renames a saved number
        // to "Mum", paying it again must not overwrite that with the digits.
        $setOnInsert: {
          userId,
          service,
          identifier: details.identifier,
          label: details.identifier,
        },
      },
      { upsert: true }
    );
  } catch (err) {
    console.error("[billBeneficiaries] upsert failed:", err);
  }
}
