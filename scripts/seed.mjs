/**
 * Seeds a test user whose data matches the mobile app's mock fixtures, so the
 * screens look right the moment they point at this backend.
 *
 *   npm run seed
 *
 * Re-running wipes and rebuilds only this user's data; other users are untouched.
 *
 * The balance is NOT written anywhere — it's the arithmetic result of the ledger
 * entries below. If the target and the derived total disagree, the script fails
 * rather than papering over it with an adjustment.
 */
import fs from "node:fs";
import crypto from "node:crypto";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";

const envFile = fs.existsSync(".env.local") ? ".env.local" : ".env";
for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m) process.env[m[1]] ??= m[2].replace(/^["']|["']$/g, "");
}

const URI = process.env.MONGODB_URI;
if (!URI) throw new Error("MONGODB_URI is not set.");

const EMAIL = process.env.SEED_EMAIL || "demo@swiftbank.ng";
const PASSWORD = process.env.SEED_PASSWORD || "swiftbank123";
const PIN = process.env.SEED_PIN || "5382"; // not sequential/repeated, so pin/set would accept it
const FULL_NAME = "Tems Opanuga";

/** ₦1,729,892.50 */
const TARGET_BALANCE = 172_989_250;

const ref = () => `SWB-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

await mongoose.connect(URI);
const db = mongoose.connection.db;
console.log(`connected to ${mongoose.connection.name}`);

const users = db.collection("users");
const accounts = db.collection("accounts");
const ledger = db.collection("ledgerentries");
const beneficiaries = db.collection("beneficiaries");

// ---------------------------------------------------------------------------
// User + account
// ---------------------------------------------------------------------------
const passwordHash = await bcrypt.hash(PASSWORD, 12);
const transactionPinHash = await bcrypt.hash(PIN, 12);
const now = new Date();

await users.updateOne(
  { email: EMAIL },
  {
    $set: {
      fullName: FULL_NAME,
      email: EMAIL,
      passwordHash,
      transactionPinHash,
      isVerified: true,
      pinAttempts: 0,
      updatedAt: now,
    },
    $setOnInsert: { createdAt: now },
    $unset: { pinLockedUntil: "" },
  },
  { upsert: true }
);

const user = await users.findOne({ email: EMAIL });

await accounts.updateOne(
  { userId: user._id },
  {
    $set: { currency: "NGN", status: "active", updatedAt: now },
    $setOnInsert: { userId: user._id, accountNumber: "0114523789", createdAt: now },
  },
  { upsert: true }
);

const account = await accounts.findOne({ userId: user._id });

// Rebuild from scratch so re-running doesn't double the balance.
await ledger.deleteMany({ accountId: account._id });
await beneficiaries.deleteMany({ userId: user._id });

// ---------------------------------------------------------------------------
// Beneficiaries
// ---------------------------------------------------------------------------
const beneficiaryRows = [
  { name: "ADEBAYO OGUNDIMU", accountNumber: "0123456789", bankName: "GTBank", daysAgo: 2 },
  { name: "CHIDINMA OKAFOR", accountNumber: "2233445566", bankName: "Access Bank", daysAgo: 9 },
  { name: "EMEKA NWACHUKWU", accountNumber: "3344556677", bankName: "Zenith Bank", daysAgo: 21 },
  { name: "FOLAKE ADEYEMI", accountNumber: "4455667788", bankName: "United Bank for Africa", daysAgo: 40 },
];

const daysAgo = (n) => new Date(now.getTime() - n * 24 * 60 * 60 * 1000);

await beneficiaries.insertMany(
  beneficiaryRows.map((b) => ({
    userId: user._id,
    name: b.name,
    accountNumber: b.accountNumber,
    bankName: b.bankName,
    lastUsedAt: daysAgo(b.daysAgo),
    createdAt: daysAgo(b.daysAgo),
    updatedAt: daysAgo(b.daysAgo),
  }))
);

// ---------------------------------------------------------------------------
// Ledger — ~20 entries across the last 3 months
// ---------------------------------------------------------------------------
const entry = (o) => ({
  accountId: account._id,
  direction: o.direction,
  amountInKobo: o.amount,
  type: o.type,
  counterpartyName: o.name,
  counterpartyAccountNumber: o.accountNumber,
  counterpartyBankName: o.bankName,
  reference: ref(),
  status: o.status || "successful",
  narration: o.narration,
  occurredAt: daysAgo(o.daysAgo),
  createdAt: daysAgo(o.daysAgo),
  updatedAt: daysAgo(o.daysAgo),
});

const debits = [
  { daysAgo: 2, type: "transfer", name: "ADEBAYO OGUNDIMU", amount: 4_466_100, accountNumber: "0123456789", bankName: "GTBank", narration: "Lunch", fee: true },
  { daysAgo: 4, type: "airtime", name: "MTN Airtime — 08031234567", amount: 200_000 },
  { daysAgo: 6, type: "electricity", name: "Ikeja Electric — 04123456789", amount: 1_500_000 },
  { daysAgo: 9, type: "transfer", name: "CHIDINMA OKAFOR", amount: 12_000_000, accountNumber: "2233445566", bankName: "Access Bank", narration: "Rent contribution", fee: true },
  { daysAgo: 13, type: "data", name: "Airtel Data — 08099887766", amount: 500_000 },
  { daysAgo: 17, type: "voucher", name: "Spotify Voucher", amount: 350_000 },
  { daysAgo: 21, type: "transfer", name: "EMEKA NWACHUKWU", amount: 7_500_000, accountNumber: "3344556677", bankName: "Zenith Bank", fee: true },
  { daysAgo: 26, type: "airtime", name: "Glo Airtime — 08055443322", amount: 100_000 },
  { daysAgo: 33, type: "transfer", name: "FOLAKE ADEYEMI", amount: 25_000_000, accountNumber: "4455667788", bankName: "United Bank for Africa", narration: "School fees", fee: true },
  { daysAgo: 40, type: "electricity", name: "Eko Electricity — 04555666777", amount: 2_000_000 },
  { daysAgo: 48, type: "data", name: "MTN Data — 08031234567", amount: 1_000_000 },
  { daysAgo: 55, type: "transfer", name: "IBRAHIM BELLO", amount: 5_000_000, accountNumber: "5566778899", bankName: "First Bank of Nigeria", fee: true },
  { daysAgo: 62, type: "voucher", name: "Netflix Voucher", amount: 750_000 },
  { daysAgo: 70, type: "airtime", name: "9mobile Airtime — 08091112233", amount: 150_000 },
  { daysAgo: 78, type: "transfer", name: "NGOZI OKONKWO", amount: 9_000_000, accountNumber: "6677889900", bankName: "Wema Bank", narration: "Birthday gift", fee: true },
  // One failed and one pending, so the app's non-success states have real data.
  { daysAgo: 11, type: "airtime", name: "MTN Airtime — 08031234567", amount: 500_000, status: "failed" },
  { daysAgo: 1, type: "transfer", name: "TUNDE SALAMI", amount: 3_000_000, accountNumber: "7788990011", bankName: "Polaris Bank", status: "pending" },
];

const rows = [];
for (const d of debits) {
  rows.push(entry({ ...d, direction: "debit" }));
  // External transfers carry a ₦25 fee, exactly as the live endpoint charges.
  if (d.fee) {
    rows.push(
      entry({
        daysAgo: d.daysAgo,
        direction: "debit",
        type: "fee",
        name: "Transfer fee",
        amount: 2_500,
      })
    );
  }
}

/**
 * A failed debit never moved money, so it must not count toward the balance.
 * Pending debits DO count — the money is committed.
 */
const spent = rows
  .filter((r) => r.status === "successful" || (r.status === "pending" && r.direction === "debit"))
  .reduce((sum, r) => sum + r.amountInKobo, 0);

// Credits are chosen to land exactly on the target balance, so the number the
// app displays is genuinely derived rather than asserted.
const salary = 45_000_000;
const salaryCount = 3;
const openingTopUp = TARGET_BALANCE + spent - salary * salaryCount;

if (openingTopUp <= 0) {
  throw new Error("Seed debits exceed the target balance — adjust the fixtures.");
}

rows.push(
  entry({
    daysAgo: 90,
    direction: "credit",
    type: "topup",
    name: "Wallet Top-Up",
    amount: openingTopUp,
  })
);

for (let i = 0; i < salaryCount; i++) {
  rows.push(
    entry({
      daysAgo: 75 - i * 30,
      direction: "credit",
      type: "topup",
      name: "Salary — Swift Technologies",
      amount: salary,
    })
  );
}

await ledger.insertMany(rows);

// ---------------------------------------------------------------------------
// Verify the derived balance rather than trusting the arithmetic above
// ---------------------------------------------------------------------------
const [agg] = await ledger
  .aggregate([
    {
      $match: {
        accountId: account._id,
        $or: [{ status: "successful" }, { status: "pending", direction: "debit" }],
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
  ])
  .toArray();

const derived = agg?.total ?? 0;
const naira = (k) => `₦${(k / 100).toLocaleString("en-NG", { minimumFractionDigits: 2 })}`;

console.log(`\nuser            ${EMAIL}`);
console.log(`password        ${PASSWORD}`);
console.log(`transaction PIN ${PIN}`);
console.log(`account number  ${account.accountNumber}`);
console.log(`ledger entries  ${rows.length}`);
console.log(`beneficiaries   ${beneficiaryRows.length}`);
console.log(`\nderived balance ${naira(derived)}`);
console.log(`target balance  ${naira(TARGET_BALANCE)}`);

await mongoose.disconnect();

if (derived !== TARGET_BALANCE) {
  console.error(`\nMISMATCH: derived ${derived} !== target ${TARGET_BALANCE}`);
  process.exit(1);
}
console.log("\nbalance matches — seed complete");
