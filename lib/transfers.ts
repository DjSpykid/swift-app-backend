import mongoose, { type ClientSession } from "mongoose";
import { connectDB } from "./db";
import { ApiError } from "./http";
import { Account } from "@/models/Account";
import { Beneficiary } from "@/models/Beneficiary";
import {
  LedgerEntry,
  categoryForType,
  type LedgerEntryDoc,
  type LedgerType,
} from "@/models/LedgerEntry";
import { generateReference, getBalanceInKobo, publicTransactionDetail } from "./ledger";
import { MAX_TRANSFER, MIN_TRANSFER } from "./config";
import { feeNotification, moneyReceivedNotification, notify } from "./notifications";
import type { NotificationType } from "@/models/Notification";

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
  /** The account owner, so their notifications can be addressed. */
  userId: mongoose.Types.ObjectId;
  amountInKobo: number;
  feeInKobo: number;
  type: LedgerType;
  counterpartyName: string;
  counterpartyAccountNumber?: string;
  counterpartyBankName?: string;
  counterpartyBankCode?: string;
  narration?: string;
  /** Set when the debit came from a card authorisation. */
  cardId?: mongoose.Types.ObjectId;
  idempotencyKey?: string;
  /** Set for internal transfers — the recipient's account gets the credit. */
  creditAccountId?: mongoose.Types.ObjectId;
  /** The recipient's user id, so they get a "money received" notification. */
  creditUserId?: mongoose.Types.ObjectId;
  /** What the recipient sees on their side of an internal transfer. */
  creditCounterpartyName?: string;
  /**
   * Holds the debit in `pending` for this long before it settles. Set for
   * external transfers; omitted means the entry is successful immediately.
   */
  holdMs?: number;
  /** Body text for the sender's notification. Omitted means don't write one. */
  notification?: { title: string; body: string; type: NotificationType };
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

      // An external transfer holds in `pending` so the client has a processing
      // state to show. The fee moves with it — charging a settled fee against
      // an unsettled transfer would show two different statuses for one action.
      const pending = Boolean(params.holdMs && params.holdMs > 0);
      const status = pending ? "pending" : "successful";
      const settlesAt = pending ? new Date(occurredAt.getTime() + params.holdMs!) : undefined;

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
            counterpartyBankCode: params.counterpartyBankCode,
            // The recipient, when they bank here. Undefined for external
            // transfers and for bills, which have no person on the other side.
            counterpartyUserId: params.creditUserId,
            category: categoryForType(params.type),
            cardId: params.cardId,
            reference: generateReference(),
            status,
            settlesAt,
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
              category: categoryForType("fee"),
              counterpartyBankName: params.counterpartyBankName,
              counterpartyBankCode: params.counterpartyBankCode,
              reference: generateReference(),
              status,
              settlesAt,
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
              // On the recipient's copy the counterparty is the SENDER.
              counterpartyUserId: params.userId,
              category: categoryForType(params.type),
              counterpartyBankName: params.counterpartyBankName,
              counterpartyBankCode: params.counterpartyBankCode,
              reference: generateReference(),
              // A credit only ever exists for an internal transfer, which never
              // holds — the money is already inside SwiftBank.
              status: "successful",
              relatedEntryId: debit!._id,
              narration: params.narration,
              occurredAt,
            },
          ],
          { session }
        );

        // The recipient learns about it the moment it lands.
        if (params.creditUserId) {
          const received = moneyReceivedNotification(
            params.amountInKobo,
            params.creditCounterpartyName ?? "a SwiftBank user"
          );
          await notify({
            userId: params.creditUserId,
            ...received,
            relatedTransactionId: debit!._id,
            session,
          });
        }
      }

      /**
       * The sender's own notifications, written inside the same session.
       *
       * A notification claiming money moved when the transaction rolled back is
       * worse than no notification at all — it sends someone to support over a
       * transfer that never happened. Tying them to the session means they can
       * only exist if the money actually moved.
       *
       * For a held transfer the caller passes no notification here; the
       * settlement sweep writes it when the transfer actually completes.
       */
      if (params.notification) {
        await notify({
          userId: params.userId,
          ...params.notification,
          relatedTransactionId: debit!._id,
          session,
        });
      }

      if (params.feeInKobo > 0) {
        await notify({
          userId: params.userId,
          ...feeNotification(params.feeInKobo),
          relatedTransactionId: debit!._id,
          session,
        });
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

/**
 * Records the recipient so they show up in the "recent" list next time.
 *
 * `bankCode` is written on every successful transfer, which also backfills it
 * onto rows saved before the field existed — the client sends it straight back
 * when paying the same person again, and an empty value fails bank validation.
 */
export async function upsertBeneficiary(
  userId: mongoose.Types.ObjectId,
  name: string,
  accountNumber: string,
  bankName: string,
  bankCode: string,
  counterpartyUserId?: mongoose.Types.ObjectId
): Promise<void> {
  try {
    await Beneficiary.updateOne(
      { userId, accountNumber, bankName },
      {
        $set: {
          name,
          bankCode,
          lastUsedAt: new Date(),
          // The id, never the photo — so the list always shows their current
          // picture rather than the one they had when you first paid them.
          ...(counterpartyUserId ? { counterpartyUserId } : {}),
        },
        $setOnInsert: { userId, accountNumber, bankName },
      },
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
