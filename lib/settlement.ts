import type mongoose from "mongoose";
import { connectDB } from "./db";
import { LedgerEntry } from "@/models/LedgerEntry";
import { notify, transferSentNotification } from "./notifications";

/**
 * How long an external transfer sits in `pending` before it settles.
 *
 * Not a fake delay for its own sake: a transfer to another bank that reports
 * success the instant the request returns reads as fake, and the client has a
 * processing animation that needs somewhere to run. Three seconds is long
 * enough to see and short enough that nobody waits.
 */
export const EXTERNAL_SETTLEMENT_MS = 3_000;

/**
 * Flips this account's due `pending` entries to `successful`.
 *
 * There is no background job and no `setTimeout`. This deploys serverless,
 * where nothing survives the response — a timer would be killed the moment the
 * function froze, and the entry would be stuck pending forever. So settlement
 * happens lazily: whoever reads the ledger next applies whatever has come due.
 *
 * That is safe because the balance never depended on the flip. Pending debits
 * are already subtracted by `getBalanceInKobo`, so a row that is late to settle
 * shows the correct balance the whole time — only its displayed status is
 * behind, and only until the next read.
 *
 * Called on every path that shows transaction state: the list, the detail, the
 * balance, and the notification feed. `userId` is passed in because entries
 * carry only an account id, and every caller has already loaded the user.
 */
export async function settleDueEntries(
  accountId: mongoose.Types.ObjectId,
  userId: mongoose.Types.ObjectId
): Promise<void> {
  try {
    await connectDB();

    const due = await LedgerEntry.find({
      accountId,
      status: "pending",
      settlesAt: { $lte: new Date() },
    });

    for (const entry of due) {
      // Guarded on `status: "pending"` so two concurrent readers settling the
      // same row can't both succeed — the loser matches nothing, and only the
      // winner goes on to write the notification. Without this, refreshing
      // twice quickly would produce two "delivered" notifications.
      const result = await LedgerEntry.updateOne(
        { _id: entry._id, status: "pending" },
        { $set: { status: "successful" } }
      );

      if (result.modifiedCount === 0) continue;

      // The sender's "you sent" notification is deferred to here for external
      // transfers, so it can't claim the money went out while it was still
      // processing. Internal transfers wrote theirs at creation.
      if (entry.type === "transfer" && entry.direction === "debit") {
        const { title, body, type } = transferSentNotification(
          entry.amountInKobo,
          entry.counterpartyName
        );
        await notify({ userId, title, body, type, relatedTransactionId: entry._id });
      }
    }
  } catch (err) {
    // Settlement is catch-up work. If it fails the balance is still right and
    // the next read tries again — it must never break the request that
    // triggered it.
    console.error("[settlement] sweep failed:", err);
  }
}
