/**
 * Credits an existing user's account directly in the database.
 *
 *   npm run credit -- <email> <amount-in-naira> [narration]
 *   npm run credit -- femi@example.com 50000 "Opening balance"
 *
 * The amount is in NAIRA for convenience (50000 = ₦50,000.00); it's converted
 * to integer kobo before being written.
 *
 * There is no balance field to edit — the balance is derived by summing the
 * ledger. So "adding money" means appending a credit entry, exactly as a real
 * deposit would. That's also why this is safe to run twice: you get two
 * deposits, not a corrupted total.
 */
import fs from "node:fs";
import crypto from "node:crypto";
import mongoose from "mongoose";

const envFile = fs.existsSync(".env.local") ? ".env.local" : ".env";
for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m) process.env[m[1]] ??= m[2].replace(/^["']|["']$/g, "");
}

const rawArgs = process.argv.slice(2);
const UNDO = rawArgs.includes("--undo");
const RESET = rawArgs.includes("--reset");
const CONFIRMED = rawArgs.includes("--yes");
const LIST = rawArgs.includes("--list");

const [emailArg, amountArg, ...narrationParts] = rawArgs.filter((a) => !a.startsWith("--"));

const needsAmount = !UNDO && !RESET;

if (!LIST && (!emailArg || (needsAmount && !amountArg))) {
  console.error(`
Usage: npm run credit -- <email> <amount-in-naira> [narration]

  npm run credit -- femi@example.com 50000
  npm run credit -- femi@example.com 1729892.50 "Opening balance"

Fixing a mistake:
  npm run credit -- femi@example.com --undo          remove the most recent entry
  npm run credit -- femi@example.com --reset --yes   remove ALL entries (balance -> 0)

Pass --list to see every user and their current balance.
`);
  process.exit(1);
}

const URI = process.env.MONGODB_URI;
if (!URI) throw new Error("MONGODB_URI is not set.");

await mongoose.connect(URI);
const db = mongoose.connection.db;
const users = db.collection("users");
const accounts = db.collection("accounts");
const ledger = db.collection("ledgerentries");

const naira = (k) => `₦${(k / 100).toLocaleString("en-NG", { minimumFractionDigits: 2 })}`;

/** Sums the ledger the same way GET /api/accounts/balance does. */
async function balanceOf(accountId) {
  const [row] = await ledger
    .aggregate([
      {
        $match: {
          accountId,
          $or: [{ status: "successful" }, { status: "pending", direction: "debit" }],
        },
      },
      {
        $group: {
          _id: null,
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
    ])
    .toArray();
  return row?.total ?? 0;
}

// --list: show everyone, so you don't have to guess the email.
if (LIST) {
  const all = await users.find({}).toArray();
  console.log(`\n${all.length} user(s) in "${mongoose.connection.name}":\n`);
  for (const u of all) {
    const acc = await accounts.findOne({ userId: u._id });
    const bal = acc ? await balanceOf(acc._id) : 0;
    console.log(
      `  ${u.email.padEnd(32)} ${(acc?.accountNumber ?? "no account").padEnd(12)} ${naira(bal)}`
    );
  }
  console.log();
  await mongoose.disconnect();
  process.exit(0);
}

const email = emailArg.trim().toLowerCase();

// Parse naira -> kobo without floating point. "1729892.50" -> 172989250.
// Skipped for --undo/--reset, which take no amount.
let amountInKobo = 0;
if (!UNDO && !RESET) {
  const match = String(amountArg).replace(/[₦,_\s]/g, "").match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) {
    console.error(`\nCouldn't read "${amountArg}" as an amount. Use e.g. 50000 or 1729892.50\n`);
    process.exit(1);
  }
  amountInKobo = Number(match[1]) * 100 + Number((match[2] ?? "0").padEnd(2, "0"));

  if (amountInKobo <= 0) {
    console.error("\nAmount must be greater than zero.\n");
    process.exit(1);
  }
}

const user = await users.findOne({ email });
if (!user) {
  console.error(`\nNo user with email "${email}" in database "${mongoose.connection.name}".`);
  console.error(`Run  npm run credit -- --list  to see who exists.\n`);
  await mongoose.disconnect();
  process.exit(1);
}

// A user who never completed email verification has no account yet, because
// accounts are created at first successful verification.
let account = await accounts.findOne({ userId: user._id });
if (!account) {
  const first = crypto.randomInt(1, 10);
  let rest = "";
  for (let i = 0; i < 9; i++) rest += crypto.randomInt(0, 10);
  const now = new Date();
  await accounts.insertOne({
    userId: user._id,
    accountNumber: `${first}${rest}`,
    currency: "NGN",
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  account = await accounts.findOne({ userId: user._id });
  console.log(`(created an account for this user: ${account.accountNumber})`);
}

/**
 * Undo helpers.
 *
 * A real bank never deletes a ledger row — it posts an opposing entry, so the
 * mistake and its correction both stay visible. That's what the `reversal` type
 * is for. But for seeding your own test data, a mistyped amount is noise rather
 * than history, so these delete outright and keep the list clean.
 */
if (UNDO || RESET) {
  const before = await balanceOf(account._id);

  if (UNDO) {
    const last = await ledger.findOne({ accountId: account._id }, { sort: { occurredAt: -1, _id: -1 } });
    if (!last) {
      console.log(`\n${email} has no ledger entries — nothing to undo.\n`);
      await mongoose.disconnect();
      process.exit(0);
    }

    await ledger.deleteOne({ _id: last._id });
    const after = await balanceOf(account._id);

    console.log(`\ndatabase   ${mongoose.connection.name}`);
    console.log(`user       ${email}`);
    console.log(`removed    ${last.direction} ${naira(last.amountInKobo)} — "${last.counterpartyName}" (${last.reference})`);
    console.log(`balance    ${naira(before)}  ->  ${naira(after)}\n`);
    await mongoose.disconnect();
    process.exit(0);
  }

  // --reset wipes everything, so it needs an explicit --yes. Getting the email
  // wrong here would silently erase a different person's history.
  const count = await ledger.countDocuments({ accountId: account._id });
  if (!CONFIRMED) {
    console.log(`\nThis would delete ALL ${count} ledger entries for ${email}`);
    console.log(`and set their balance to ₦0.00 (currently ${naira(before)}).`);
    console.log(`\nRe-run with --yes to confirm:`);
    console.log(`  npm run credit -- ${email} --reset --yes\n`);
    await mongoose.disconnect();
    process.exit(1);
  }

  await ledger.deleteMany({ accountId: account._id });
  console.log(`\ndatabase   ${mongoose.connection.name}`);
  console.log(`user       ${email}`);
  console.log(`removed    ${count} entries`);
  console.log(`balance    ${naira(before)}  ->  ${naira(await balanceOf(account._id))}\n`);
  await mongoose.disconnect();
  process.exit(0);
}

const before = await balanceOf(account._id);
const now = new Date();

await ledger.insertOne({
  accountId: account._id,
  direction: "credit",
  amountInKobo,
  type: "topup",
  counterpartyName: narrationParts.length ? narrationParts.join(" ") : "Wallet Top-Up",
  reference: `SWB-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
  status: "successful",
  occurredAt: now,
  createdAt: now,
  updatedAt: now,
});

const after = await balanceOf(account._id);

console.log(`\ndatabase   ${mongoose.connection.name}`);
console.log(`user       ${user.email}`);
console.log(`account    ${account.accountNumber}`);
console.log(`credited   ${naira(amountInKobo)}`);
console.log(`balance    ${naira(before)}  ->  ${naira(after)}\n`);

await mongoose.disconnect();

if (after - before !== amountInKobo) {
  console.error("MISMATCH: the derived balance did not move by the credited amount.");
  process.exit(1);
}
