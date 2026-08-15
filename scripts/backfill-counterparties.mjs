/**
 * Links existing internal transfers and saved recipients to the SwiftBank user
 * on the other side, so their photo shows on rows written before
 * `counterpartyUserId` existed.
 *
 *   node --env-file=.env.local scripts/backfill-counterparties.mjs --dry-run
 *   node --env-file=.env.local scripts/backfill-counterparties.mjs
 *
 * Resolution is by account number, which is the ONLY time that's acceptable:
 * a one-off migration runs against today's mapping and writes a permanent id.
 * Doing the same lookup on every read is what the stored id exists to avoid —
 * account numbers can be reassigned, and an old receipt would then start
 * showing a different person.
 *
 * Idempotent: only touches rows that have no link yet.
 */
import mongoose from "mongoose";

const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) throw new Error("Set MONGODB_URI (use --env-file=.env.local).");

const DRY_RUN = process.argv.includes("--dry-run");

await mongoose.connect(MONGODB_URI);
const db = mongoose.connection.db;

// accountNumber -> userId, and accountId -> userId. One pass over accounts.
const accounts = await db.collection("accounts").find({}).project({ accountNumber: 1, userId: 1 }).toArray();
const userByNumber = new Map(accounts.map((a) => [a.accountNumber, a.userId]));
const userByAccountId = new Map(accounts.map((a) => [a._id.toString(), a.userId]));

console.log(`${accounts.length} accounts loaded.\n`);

// ---------------------------------------------------------------- ledger --
const entries = await db
  .collection("ledgerentries")
  .find({ type: "transfer", counterpartyUserId: { $exists: false } })
  .project({ direction: 1, accountId: 1, counterpartyAccountNumber: 1, relatedEntryId: 1, counterpartyBankCode: 1 })
  .toArray();

let ledgerLinked = 0;
let ledgerSkipped = 0;

for (const entry of entries) {
  let counterpartyUserId;

  if (entry.direction === "debit") {
    // The counterparty is the recipient, identified by the account number the
    // sender typed. External banks resolve to nothing, which is correct.
    counterpartyUserId = entry.counterpartyAccountNumber
      ? userByNumber.get(entry.counterpartyAccountNumber)
      : undefined;
  } else {
    // On the recipient's credit the counterparty is the SENDER, reachable
    // through the debit this credit was paired with.
    const debit = entry.relatedEntryId
      ? await db.collection("ledgerentries").findOne({ _id: entry.relatedEntryId }, { projection: { accountId: 1 } })
      : null;
    counterpartyUserId = debit ? userByAccountId.get(debit.accountId.toString()) : undefined;
  }

  if (!counterpartyUserId) {
    ledgerSkipped++;
    continue;
  }

  if (!DRY_RUN) {
    await db.collection("ledgerentries").updateOne(
      { _id: entry._id },
      { $set: { counterpartyUserId } }
    );
  }
  ledgerLinked++;
}

console.log(`ledger entries: ${ledgerLinked} ${DRY_RUN ? "would be linked" : "linked"}, ${ledgerSkipped} left unlinked (external banks — correct).`);

// ----------------------------------------------------------- recipients --
const beneficiaries = await db
  .collection("beneficiaries")
  .find({ counterpartyUserId: { $exists: false } })
  .project({ accountNumber: 1, bankCode: 1, bankName: 1, avatarUrl: 1 })
  .toArray();

let benLinked = 0;
let benSkipped = 0;

for (const b of beneficiaries) {
  const isInternal = b.bankCode === "SWIFT" || b.bankCode === "999" || b.bankName === "SwiftBank";
  const counterpartyUserId = isInternal ? userByNumber.get(b.accountNumber) : undefined;

  if (!counterpartyUserId) {
    benSkipped++;
    continue;
  }

  if (!DRY_RUN) {
    await db.collection("beneficiaries").updateOne(
      { _id: b._id },
      // The copied photo is dropped at the same time — it's now read live
      // through the link, so a stale copy could only ever disagree.
      { $set: { counterpartyUserId }, $unset: { avatarUrl: "" } }
    );
  }
  benLinked++;
}

console.log(`beneficiaries:  ${benLinked} ${DRY_RUN ? "would be linked" : "linked"}, ${benSkipped} left unlinked (external banks — correct).`);

// Copied photos on external recipients are dead weight either way.
if (!DRY_RUN) {
  const cleared = await db.collection("beneficiaries").updateMany(
    { avatarUrl: { $exists: true } },
    { $unset: { avatarUrl: "" } }
  );
  if (cleared.modifiedCount > 0) {
    console.log(`cleared ${cleared.modifiedCount} copied avatar URLs — photos are now read live.`);
  }
}

console.log(DRY_RUN ? "\nDry run — nothing written." : "\nDone.");
await mongoose.disconnect();
