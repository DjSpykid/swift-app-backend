import crypto from "node:crypto";
import mongoose, { type ClientSession } from "mongoose";
import { connectDB } from "./db";
import { Account, type AccountDocument } from "@/models/Account";
import { LedgerEntry, type LedgerEntryDoc } from "@/models/LedgerEntry";
import { ApiError } from "./http";
import { money } from "./config";

/** e.g. SWB-8F3A2C91 — short enough to read aloud to support. */
export function generateReference(): string {
  return `SWB-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

/** 10 digits, never starting with 0 so it can't be mistaken for a shorter number. */
function randomAccountNumber(): string {
  const first = crypto.randomInt(1, 10);
  let rest = "";
  for (let i = 0; i < 9; i++) rest += crypto.randomInt(0, 10);
  return `${first}${rest}`;
}

/**
 * Creates the user's account. Called on first login rather than at signup, so an
 * unverified address never leaves an account behind.
 */
export async function ensureAccount(userId: mongoose.Types.ObjectId): Promise<AccountDocument> {
  await connectDB();

  const existing = await Account.findOne({ userId });
  if (existing) return existing;

  // Retry on the astronomically unlikely account-number collision; the unique
  // index is what actually decides, not the findOne above.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await Account.create({ userId, accountNumber: randomAccountNumber() });
    } catch (err) {
      const code = (err as { code?: number }).code;
      if (code !== 11000) throw err;
      // Lost a race on userId — the winner's account is the right one.
      const raced = await Account.findOne({ userId });
      if (raced) return raced;
    }
  }
  throw new ApiError("We couldn't set up your account. Please try again.", 500, "ACCOUNT_SETUP_FAILED");
}

export async function requireAccount(userId: mongoose.Types.ObjectId): Promise<AccountDocument> {
  const account = await ensureAccount(userId);
  if (account.status === "frozen") {
    throw new ApiError(
      "Your account is currently frozen. Please contact support.",
      403,
      "ACCOUNT_FROZEN"
    );
  }
  return account;
}

/**
 * The balance, derived from the ledger. Never stored.
 *
 * Pending DEBITS are subtracted: that money is already committed and must not
 * be spendable twice. Pending CREDITS are not added — money that hasn't landed
 * isn't yours to spend yet. Being asymmetric here is deliberate; both errors
 * favour the bank over an overdraft.
 */
export async function getBalanceInKobo(
  accountId: mongoose.Types.ObjectId,
  session?: ClientSession
): Promise<number> {
  await connectDB();

  const rows = await LedgerEntry.aggregate<{ _id: null; total: number }>(
    [
      {
        $match: {
          accountId,
          $or: [
            { status: "successful" },
            { status: "pending", direction: "debit" },
          ],
        },
      },
      {
        $group: {
          _id: null,
          total: {
            $sum: {
              $cond: [{ $eq: ["$direction", "credit"] }, "$amountInKobo", { $multiply: ["$amountInKobo", -1] }],
            },
          },
        },
      },
    ],
    session ? { session } : {}
  );

  return rows[0]?.total ?? 0;
}

export async function getBalance(accountId: mongoose.Types.ObjectId, session?: ClientSession) {
  return money(await getBalanceInKobo(accountId, session));
}

/** The list shape the mobile client renders. */
export function publicTransaction(entry: LedgerEntryDoc) {
  return {
    id: entry._id.toString(),
    name: entry.counterpartyName,
    direction: entry.direction,
    amount: money(entry.amountInKobo),
    occurredAt: entry.occurredAt.toISOString(),
    type: entry.type,
    status: entry.status,
    reference: entry.reference,
    avatarUrl: null as string | null,
  };
}

/** The detail shape — everything above plus the fields a receipt needs. */
export function publicTransactionDetail(entry: LedgerEntryDoc, feeInKobo = 0) {
  return {
    ...publicTransaction(entry),
    narration: entry.narration ?? null,
    counterpartyAccountNumber: entry.counterpartyAccountNumber ?? null,
    counterpartyBankName: entry.counterpartyBankName ?? null,
    fee: money(feeInKobo),
    relatedEntryId: entry.relatedEntryId?.toString() ?? null,
    createdAt: entry.createdAt.toISOString(),
  };
}
