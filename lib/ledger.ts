import crypto from "node:crypto";
import mongoose, { type ClientSession } from "mongoose";
import { connectDB } from "./db";
import { Account, type AccountDocument } from "@/models/Account";
import { LedgerEntry, type LedgerEntryDoc } from "@/models/LedgerEntry";
import { ApiError } from "./http";
import { money } from "./config";
import { logoUrlForCode } from "./banks";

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

/**
 * The counterparty's photo, read through a populated `counterpartyUserId`.
 *
 * Resolved live on every request rather than copied onto the entry at transfer
 * time: someone who changes their profile picture should change it everywhere,
 * including on receipts from last year. That's the opposite rule to their
 * *name*, which IS frozen onto the entry — the name is what the server vouched
 * for when the money moved, the photo is only decoration.
 *
 * Returns null when the query didn't populate, or when there's no counterparty
 * user at all — an external bank, a fee, a bill. Those are the cases where the
 * app falls back to the bank logo or a category icon.
 */
function populatedAvatar(entry: LedgerEntryDoc): string | null {
  const ref = entry.counterpartyUserId as unknown;
  if (!ref || ref instanceof mongoose.Types.ObjectId) return null;
  return (ref as { avatarUrl?: string | null }).avatarUrl ?? null;
}

/**
 * The list shape the mobile client renders.
 *
 * `feeInKobo` is passed in rather than looked up here: it needs a second
 * collection, and doing that per row would be a query per transaction. The
 * callers batch it for the whole page instead.
 */
export function publicTransaction(
  entry: LedgerEntryDoc,
  extras: { feeInKobo?: number; counterpartyAvatarUrl?: string | null } = {}
) {
  return {
    id: entry._id.toString(),
    name: entry.counterpartyName,
    direction: entry.direction,
    amount: money(entry.amountInKobo),
    occurredAt: entry.occurredAt.toISOString(),
    type: entry.type,
    status: entry.status,
    reference: entry.reference,
    narration: entry.narration ?? null,
    fee: money(extras.feeInKobo ?? 0),
    // The flat minor-unit form the receipt screen reads. Same number as
    // `fee.amountInCents`, kept alongside it so neither client shape breaks.
    feeInCents: extras.feeInKobo ?? 0,
    category: entry.category,
    cardId: entry.cardId?.toString() ?? null,
    counterpartyBankName: entry.counterpartyBankName ?? null,
    counterpartyBankCode: entry.counterpartyBankCode ?? null,
    counterpartyLogoUrl: logoUrlForCode(entry.counterpartyBankCode),
    // The counterparty's own photo, when they're a SwiftBank user. Distinct
    // from the bank logo: one is a person, the other is an institution, and a
    // row never has both.
    avatarUrl: populatedAvatar(entry) ?? extras.counterpartyAvatarUrl ?? null,
  };
}

/** The detail shape — everything above plus the fields a receipt needs. */
export function publicTransactionDetail(
  entry: LedgerEntryDoc,
  feeInKobo = 0,
  counterpartyAvatarUrl: string | null = null
) {
  return {
    ...publicTransaction(entry, { feeInKobo, counterpartyAvatarUrl }),
    counterpartyAccountNumber: entry.counterpartyAccountNumber ?? null,
    relatedEntryId: entry.relatedEntryId?.toString() ?? null,
    settlesAt: entry.settlesAt ? entry.settlesAt.toISOString() : null,
    createdAt: entry.createdAt.toISOString(),
  };
}
