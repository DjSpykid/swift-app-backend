import mongoose from "mongoose";
import { connectDB } from "./db";
import { getBalanceInKobo } from "./ledger";
import { User } from "@/models/User";
import { Account } from "@/models/Account";
import { Card } from "@/models/Card";
import { Dispute } from "@/models/Dispute";
import { LedgerEntry } from "@/models/LedgerEntry";

/**
 * Read models for the admin pages.
 *
 * Kept out of the page components so a server component renders data it was
 * handed rather than building queries inline — and so the same shapes back both
 * the pages and the admin API.
 */

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export type AdminUserRow = {
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
  accountNumber: string | null;
  balanceInKobo: number;
  createdAt: string;
};

/** Users with their account number and derived balance. Search by email or number. */
export async function listUsers(query?: string, limit = 50): Promise<AdminUserRow[]> {
  await connectDB();

  let userFilter: Record<string, unknown> = {};

  if (query?.trim()) {
    const term = query.trim();
    const pattern = new RegExp(escapeRegex(term), "i");

    // An account number lives on Account, not User, so searching by one means
    // resolving it to a user id first.
    const byAccount = await Account.find({ accountNumber: pattern }).select("userId");
    const ids = byAccount.map((a) => a.userId);

    userFilter = {
      $or: [{ email: pattern }, { fullName: pattern }, ...(ids.length ? [{ _id: { $in: ids } }] : [])],
    };
  }

  const users = await User.find(userFilter).sort({ createdAt: -1 }).limit(limit);
  if (users.length === 0) return [];

  const accounts = await Account.find({ userId: { $in: users.map((u) => u._id) } });
  const accountByUser = new Map(accounts.map((a) => [a.userId.toString(), a]));

  /**
   * Balances are aggregated per account, in one query for the whole page.
   * Calling `getBalanceInKobo` per row would be one aggregation per user — fine
   * for five, painful for fifty.
   */
  const totals = await LedgerEntry.aggregate<{ _id: mongoose.Types.ObjectId; total: number }>([
    {
      $match: {
        accountId: { $in: accounts.map((a) => a._id) },
        $or: [{ status: "successful" }, { status: "pending", direction: "debit" }],
      },
    },
    {
      $group: {
        _id: "$accountId",
        total: {
          $sum: {
            $cond: [
              { $eq: ["$direction", "credit"] },
              "$amountInKobo",
              { $multiply: ["$amountInKobo", -1] },
            ],
          },
        },
      },
    },
  ]);

  const balanceByAccount = new Map(totals.map((t) => [t._id.toString(), t.total]));

  return users.map((user) => {
    const account = accountByUser.get(user._id.toString());
    return {
      id: user._id.toString(),
      fullName: user.fullName,
      email: user.email,
      phone: user.phone ?? null,
      accountNumber: account?.accountNumber ?? null,
      balanceInKobo: account ? balanceByAccount.get(account._id.toString()) ?? 0 : 0,
      createdAt: (user as unknown as { createdAt: Date }).createdAt.toISOString(),
    };
  });
}

export type AdminCardRow = {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  type: string;
  scheme: string;
  last4: string;
  status: string;
  frozen: boolean;
  deliveryAddress: string | null;
};

/** Every card, with its owner. `pan`/`cvv` are select:false and never loaded. */
export async function listCards(limit = 100): Promise<AdminCardRow[]> {
  await connectDB();

  const cards = await Card.find().sort({ createdAt: -1 }).limit(limit);
  if (cards.length === 0) return [];

  const users = await User.find({ _id: { $in: cards.map((c) => c.userId) } });
  const userById = new Map(users.map((u) => [u._id.toString(), u]));

  return cards.map((card) => {
    const owner = userById.get(card.userId.toString());
    return {
      id: card._id.toString(),
      userId: card.userId.toString(),
      userName: owner?.fullName ?? "(deleted user)",
      userEmail: owner?.email ?? "—",
      type: card.type,
      scheme: card.scheme,
      last4: card.last4,
      status: card.status,
      frozen: card.frozen,
      deliveryAddress: card.deliveryAddress ?? null,
    };
  });
}

export type AdminDisputeRow = {
  id: string;
  userName: string;
  userEmail: string;
  reference: string;
  reason: string;
  note: string | null;
  status: string;
  createdAt: string;
  amountInKobo: number | null;
  counterpartyName: string | null;
};

/** The dispute queue, open first and oldest first within that. */
export async function listDisputes(limit = 100): Promise<AdminDisputeRow[]> {
  await connectDB();

  const disputes = await Dispute.find().sort({ status: 1, createdAt: 1 }).limit(limit);
  if (disputes.length === 0) return [];

  const [users, entries] = await Promise.all([
    User.find({ _id: { $in: disputes.map((d) => d.userId) } }),
    LedgerEntry.find({ _id: { $in: disputes.map((d) => d.transactionId) } }),
  ]);

  const userById = new Map(users.map((u) => [u._id.toString(), u]));
  const entryById = new Map(entries.map((e) => [e._id.toString(), e]));

  return disputes.map((d) => {
    const owner = userById.get(d.userId.toString());
    const entry = entryById.get(d.transactionId.toString());
    return {
      id: d._id.toString(),
      userName: owner?.fullName ?? "(deleted user)",
      userEmail: owner?.email ?? "—",
      reference: d.reference,
      reason: d.reason,
      note: d.note ?? null,
      status: d.status,
      createdAt: d.createdAt.toISOString(),
      amountInKobo: entry?.amountInKobo ?? null,
      counterpartyName: entry?.counterpartyName ?? null,
    };
  });
}

/** One user's cards, for the terminal's card picker. */
export async function cardsForUser(userId: string) {
  await connectDB();
  if (!mongoose.isValidObjectId(userId)) return [];
  return Card.find({ userId }).sort({ createdAt: 1 });
}

export async function balanceForUser(userId: string): Promise<number> {
  await connectDB();
  if (!mongoose.isValidObjectId(userId)) return 0;
  const account = await Account.findOne({ userId });
  return account ? getBalanceInKobo(account._id) : 0;
}
