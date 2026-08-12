import mongoose, { type ClientSession } from "mongoose";
import { connectDB } from "./db";
import { ApiError } from "./http";
import { Account } from "@/models/Account";
import { Beneficiary } from "@/models/Beneficiary";
import { LedgerEntry, type LedgerEntryDoc, type LedgerType } from "@/models/LedgerEntry";
import { generateReference, getBalanceInKobo, publicTransactionDetail } from "./ledger";
import { MAX_TRANSFER, MIN_TRANSFER } from "./config";

/** Enforces the per-transaction floor and ceiling. Amounts are kobo. */
export function assertWithinLimits(amountInKobo: number): void {
  if (amountInKobo < MIN_TRANSFER) {
    throw new ApiError(
      `The minimum amount is ₦${(MIN_TRANSFER / 100).toLocaleString("en-NG")}.`,
      422,
      "AMOUNT_TOO_SMALL"
    );
  }
  if (amountInKobo > MAX_TRANSFER) {
    throw new ApiError(
      `The maximum amount is ₦${(MAX_TRANSFER / 100).toLocaleString("en-NG")}.`,
      422,
      "AMOUNT_TOO_LARGE"
    );
  }
}

export function assertSufficientFunds(balanceInKobo: number, totalInKobo: number): void {
  if (totalInKobo > balanceInKobo) {
    throw new ApiError(
      "You don't have enough funds for this transaction.",
      422,
      "INSUFFICIENT_FUNDS"
    );
  }
}

/**
 * Returns the already-recorded result for an idempotency key, or null.
 *
 * This is what stops a retry over a flaky mobile connection from sending the
 * money twice: the client generates one key per user intent, and every replay
 * of that intent returns the original outcome instead of moving more money.
 */
export async function findByIdempotencyKey(
  accountId: mongoose.Types.ObjectId,
  idempotencyKey: string
): Promise<LedgerEntryDoc | null> {
  await connectDB();
  return LedgerEntry.findOne({ accountId, idempotencyKey });
}

/** Loads the fee entry recorded alongside a transfer, if there was one. */
export async function findFeeFor(entryId: mongoose.Types.ObjectId): Promise<LedgerEntryDoc | null> {
  return LedgerEntry.findOne({ relatedEntryId: entryId, type: "fee" });
}

export async function respondWithExisting(entry: LedgerEntryDoc) {
  const fee = await findFeeFor(entry._id);
  return publicTransactionDetail(entry, fee?.amountInKobo ?? 0);
}

export type DebitParams = {
  accountId: mongoose.Types.ObjectId;
  amountInKobo: number;
  feeInKobo: number;
  type: LedgerType;
  counterpartyName: string;
  counterpartyAccountNumber?: string;
  counterpartyBankName?: string;
  narration?: string;
  idempotencyKey?: string;
  /** Set for internal transfers — the recipient's account gets the credit. */
  creditAccountId?: mongoose.Types.ObjectId;
  /** What the recipient sees on their side of an internal transfer. */
  creditCounterpartyName?: string;
};

/**
 * Writes the debit, its fee, and any matching credit as one atomic unit.
 *
 * All three have to land together or not at all — a debit that commits without
 * its paired credit destroys money, and a credit without its debit creates it.
 * That's what the session is for.
 */
export async function postDebitWithFee(params: DebitParams): Promise<LedgerEntryDoc> {
  await connectDB();

  const session = await mongoose.startSession();
  try {
    let created: LedgerEntryDoc | null = null;

    await session.withTransaction(async () => {
      // Re-check inside the transaction: the balance may have moved between the
      // caller's check and here.
      const balance = await getBalanceInKobo(params.accountId, session);
      assertSufficientFunds(balance, params.amountInKobo + params.feeInKobo);

      const occurredAt = new Date();

      const [debit] = await LedgerEntry.create(
        [
          {
            accountId: params.accountId,
            direction: "debit",
            amountInKobo: params.amountInKobo,
            type: params.type,
            counterpartyName: params.counterpartyName,
            counterpartyAccountNumber: params.counterpartyAccountNumber,
            counterpartyBankName: params.counterpartyBankName,
            reference: generateReference(),
            status: "successful",
            narration: params.narration,
            idempotencyKey: params.idempotencyKey,
            occurredAt,
          },
        ],
        { session }
      );

      if (params.feeInKobo > 0) {
        await LedgerEntry.create(
          [
            {
              accountId: params.accountId,
              direction: "debit",
              amountInKobo: params.feeInKobo,
              type: "fee",
              counterpartyName: "Transfer fee",
              reference: generateReference(),
              status: "successful",
              relatedEntryId: debit!._id,
              occurredAt,
            },
          ],
          { session }
        );
      }

      if (params.creditAccountId) {
        await LedgerEntry.create(
          [
            {
              accountId: params.creditAccountId,
              direction: "credit",
              amountInKobo: params.amountInKobo,
              type: params.type,
              counterpartyName: params.creditCounterpartyName ?? "Transfer received",
              reference: generateReference(),
              status: "successful",
              relatedEntryId: debit!._id,
              narration: params.narration,
              occurredAt,
            },
          ],
          { session }
        );
      }

      created = debit!;
    });

    return created!;
  } catch (err) {
    // A replayed idempotency key races past the findOne check and collides on
    // the unique index. That's the guarantee working: return the original.
    if ((err as { code?: number }).code === 11000 && params.idempotencyKey) {
      const existing = await findByIdempotencyKey(params.accountId, params.idempotencyKey);
      if (existing) return existing;
    }
    throw err;
  } finally {
    await session.endSession();
  }
}

/** Records the recipient so they show up in the "recent" list next time. */
export async function upsertBeneficiary(
  userId: mongoose.Types.ObjectId,
  name: string,
  accountNumber: string,
  bankName: string
): Promise<void> {
  try {
    await Beneficiary.updateOne(
      { userId, accountNumber, bankName },
      { $set: { name, lastUsedAt: new Date() }, $setOnInsert: { userId, accountNumber, bankName } },
      { upsert: true }
    );
  } catch (err) {
    // Saving a beneficiary is a convenience. The money already moved, so this
    // must never turn a successful transfer into an error the user sees.
    console.error("[transfers] beneficiary upsert failed:", err);
  }
}

/** Finds an internal SwiftBank account by number. */
export async function findInternalAccount(accountNumber: string) {
  await connectDB();
  return Account.findOne({ accountNumber });
}
