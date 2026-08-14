/**
 * Seeds one fully-populated demo user, so every screen in the app has real data.
 *
 *   node --env-file=.env.local scripts/seed-demo.mjs
 *
 * Creates: a verified user with a PIN, an active virtual card, ~25 transactions
 * spread across three months and every category, 4 transfer beneficiaries,
 * 2 bill beneficiaries, and a handful of unread notifications.
 *
 * Idempotent — re-running wipes the demo user's data and rebuilds it, so it's
 * safe to run repeatedly while working on a screen. It only ever touches the
 * one demo account.
 */
import mongoose from "mongoose";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";

const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) throw new Error("Set MONGODB_URI (use --env-file=.env.local).");

const CARD_KEY = process.env.CARD_ENCRYPTION_KEY;

const EMAIL = "demo@swiftbank.ng";
const PASSWORD = "demo12345";
const PIN = "8317";
const FULL_NAME = "Adebayo Ogundimu";
const PHONE = "08031234567";

await mongoose.connect(MONGODB_URI);
const db = mongoose.connection.db;

const oid = () => new mongoose.Types.ObjectId();
const ref = () => `SWB-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
const naira = (n) => Math.round(n * 100); // naira -> kobo, always an integer

// ---------------------------------------------------------------------------
// Card helpers — mirrors lib/cards.ts + lib/encryption.ts. Duplicated because
// this is a plain .mjs script and the app source is TypeScript.
// ---------------------------------------------------------------------------

function luhnCheckDigit(partial) {
  let sum = 0;
  let double = true;
  for (let i = partial.length - 1; i >= 0; i--) {
    let d = partial.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return (10 - (sum % 10)) % 10;
}

function generatePan(bin) {
  let middle = "";
  for (let i = 0; i < 16 - bin.length - 1; i++) middle += crypto.randomInt(0, 10);
  const partial = `${bin}${middle}`;
  return `${partial}${luhnCheckDigit(partial)}`;
}

function encrypt(plaintext) {
  const raw = CARD_KEY;
  const keyBuf = /^[0-9a-f]{64}$/i.test(raw)
    ? Buffer.from(raw, "hex")
    : Buffer.from(raw, "base64");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyBuf, iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [
    "v1",
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    enc.toString("base64"),
  ].join(":");
}

// ---------------------------------------------------------------------------
// Wipe anything from a previous run
// ---------------------------------------------------------------------------

const existing = await db.collection("users").findOne({ email: EMAIL });
if (existing) {
  const account = await db.collection("accounts").findOne({ userId: existing._id });
  if (account) {
    await db.collection("ledgerentries").deleteMany({ accountId: account._id });
    await db.collection("accounts").deleteOne({ _id: account._id });
  }
  await Promise.all([
    db.collection("cards").deleteMany({ userId: existing._id }),
    db.collection("beneficiaries").deleteMany({ userId: existing._id }),
    db.collection("billbeneficiaries").deleteMany({ userId: existing._id }),
    db.collection("notifications").deleteMany({ userId: existing._id }),
    db.collection("disputes").deleteMany({ userId: existing._id }),
    db.collection("closurerequests").deleteMany({ userId: existing._id }),
    db.collection("users").deleteOne({ _id: existing._id }),
  ]);
  console.log("  cleared previous demo data");
}

// ---------------------------------------------------------------------------
// User + account
// ---------------------------------------------------------------------------

const now = new Date();
const userId = oid();
const accountId = oid();
const accountNumber = "8031234567";

await db.collection("users").insertOne({
  _id: userId,
  fullName: FULL_NAME,
  email: EMAIL,
  phone: PHONE,
  passwordHash: await bcrypt.hash(PASSWORD, 12),
  transactionPinHash: await bcrypt.hash(PIN, 12),
  pinAttempts: 0,
  isVerified: true,
  createdAt: new Date(now.getTime() - 120 * 86_400_000),
  updatedAt: now,
});

await db.collection("accounts").insertOne({
  _id: accountId,
  userId,
  accountNumber,
  currency: "NGN",
  status: "active",
  createdAt: new Date(now.getTime() - 120 * 86_400_000),
  updatedAt: now,
});

// ---------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------

let cardId = null;
if (CARD_KEY) {
  const pan = generatePan("5399");
  cardId = oid();
  await db.collection("cards").insertOne({
    _id: cardId,
    userId,
    type: "virtual",
    status: "active",
    scheme: "mastercard",
    pan: encrypt(pan),
    cvv: encrypt(crypto.randomInt(0, 1000).toString().padStart(3, "0")),
    last4: pan.slice(-4),
    expiryMonth: now.getMonth() + 1,
    expiryYear: now.getFullYear() + 4,
    holderName: FULL_NAME.toUpperCase(),
    frozen: false,
    theme: "purple",
    createdAt: new Date(now.getTime() - 60 * 86_400_000),
    updatedAt: now,
  });
  console.log(`  card issued ending ${pan.slice(-4)}`);
} else {
  console.log("  skipped card — set CARD_ENCRYPTION_KEY to seed one");
}

// ---------------------------------------------------------------------------
// Transactions — three months, every category
// ---------------------------------------------------------------------------

/** `monthsAgo` 0 = this month. Day is clamped so no date rolls into the next. */
function dateIn(monthsAgo, day) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo, 1));
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  d.setUTCHours(9 + (day % 10), (day * 7) % 60, 0, 0);
  return d;
}

const SPEC = [
  // [monthsAgo, day, direction, type, category, name, naira, useCard]
  [0, 2, "credit", "topup", "others", "Wallet Top-Up", 250_000, false],
  [0, 3, "debit", "card", "expenses", "SHOPRITE LEKKI", 42_500, true],
  [0, 5, "debit", "airtime", "utilities", "MTN Airtime — 08031234567", 2_000, false],
  [0, 6, "debit", "transfer", "others", "FOLAKEMI ADEYEMI", 75_000, false],
  [0, 6, "debit", "fee", "others", "Transfer fee", 25, false],
  [0, 9, "debit", "electricity", "utilities", "Ikeja Electric — 4512345678", 15_000, false],
  [0, 12, "debit", "card", "expenses", "NETFLIX", 5_500, true],
  [0, 14, "debit", "data", "utilities", "MTN Data — 08031234567", 5_000, false],
  [0, 17, "credit", "transfer", "others", "CHIDINMA OKAFOR", 120_000, false],
  [0, 19, "debit", "card", "expenses", "BOLT RIDE", 4_800, true],
  [0, 22, "debit", "voucher", "expenses", "Spotify Voucher", 3_600, false],

  [1, 4, "credit", "topup", "others", "Wallet Top-Up", 400_000, false],
  [1, 7, "debit", "transfer", "others", "EMEKA OKONKWO", 150_000, false],
  [1, 7, "debit", "fee", "others", "Transfer fee", 25, false],
  [1, 11, "debit", "card", "expenses", "JUMIA NG", 68_900, true],
  [1, 15, "debit", "airtime", "utilities", "Airtel Airtime — 08121234567", 1_000, false],
  [1, 18, "debit", "electricity", "utilities", "Eko Electricity — 3398765432", 22_000, false],
  [1, 23, "debit", "card", "expenses", "CHICKEN REPUBLIC", 9_400, true],
  [1, 26, "debit", "data", "utilities", "Glo Data — 08051234567", 8_000, false],

  [2, 3, "credit", "topup", "others", "Wallet Top-Up", 300_000, false],
  [2, 8, "debit", "transfer", "others", "NGOZI ANYANWU", 95_000, false],
  [2, 8, "debit", "fee", "others", "Transfer fee", 25, false],
  [2, 13, "debit", "card", "expenses", "UBER TRIP", 6_200, true],
  [2, 16, "debit", "voucher", "expenses", "Amazon Voucher", 25_000, false],
  [2, 21, "debit", "airtime", "utilities", "9mobile Airtime — 08091234567", 1_500, false],
  [2, 27, "debit", "card", "expenses", "SPAR SURULERE", 31_750, true],
];

const entries = SPEC.map(([m, day, direction, type, category, name, amount, onCard]) => {
  const occurredAt = dateIn(m, day);
  return {
    _id: oid(),
    accountId,
    direction,
    amountInKobo: naira(amount),
    type,
    category,
    counterpartyName: name,
    ...(type === "transfer" && direction === "debit"
      ? { counterpartyAccountNumber: "0123456789", counterpartyBankName: "GTBank", counterpartyBankCode: "058" }
      : {}),
    ...(onCard && cardId ? { cardId } : {}),
    reference: ref(),
    status: "successful",
    occurredAt,
    createdAt: occurredAt,
    updatedAt: occurredAt,
  };
});

await db.collection("ledgerentries").insertMany(entries);

const balance = entries.reduce(
  (sum, e) => sum + (e.direction === "credit" ? e.amountInKobo : -e.amountInKobo),
  0
);

// ---------------------------------------------------------------------------
// Beneficiaries
// ---------------------------------------------------------------------------

await db.collection("beneficiaries").insertMany(
  [
    ["FOLAKEMI ADEYEMI", "0123456789", "GTBank", "058", 6],
    ["EMEKA OKONKWO", "2233445566", "Access Bank", "044", 37],
    ["NGOZI ANYANWU", "3344556677", "Opay", "999992", 68],
    ["CHIDINMA OKAFOR", "8039876543", "SwiftBank", "SWIFT", 17],
  ].map(([name, accountNumber, bankName, bankCode, daysAgo]) => ({
    _id: oid(),
    userId,
    name,
    accountNumber,
    bankName,
    bankCode,
    lastUsedAt: new Date(now.getTime() - daysAgo * 86_400_000),
    createdAt: new Date(now.getTime() - (daysAgo + 30) * 86_400_000),
    updatedAt: now,
  }))
);

await db.collection("billbeneficiaries").insertMany([
  {
    _id: oid(),
    userId,
    service: "airtime",
    label: "My line",
    identifier: PHONE,
    provider: "MTN",
    lastUsedAt: new Date(now.getTime() - 5 * 86_400_000),
    createdAt: new Date(now.getTime() - 60 * 86_400_000),
    updatedAt: now,
  },
  {
    _id: oid(),
    userId,
    service: "electricity",
    label: "Lekki flat",
    identifier: "4512345678",
    provider: "ikeja",
    lastUsedAt: new Date(now.getTime() - 9 * 86_400_000),
    createdAt: new Date(now.getTime() - 90 * 86_400_000),
    updatedAt: now,
  },
]);

// ---------------------------------------------------------------------------
// Notifications — a few unread, so the bell has a badge
// ---------------------------------------------------------------------------

const fmt = (kobo) =>
  new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", minimumFractionDigits: 2 })
    .format(kobo / 100);

await db.collection("notifications").insertMany(
  [
    ["credit", "Money received", `You received ${fmt(naira(120_000))} from CHIDINMA OKAFOR`, 1, null],
    ["debit", "Card payment", `${fmt(naira(4_800))} at Bolt Ride on your card ending 4821`, 2, null],
    ["debit", "Transfer sent", `You sent ${fmt(naira(75_000))} to FOLAKEMI ADEYEMI`, 4, null],
    ["fee", "Transfer fee", `${fmt(naira(25))} transfer fee`, 4, 4],
    ["security", "Transaction PIN changed", "Your transaction PIN was changed. If this wasn't you, contact support immediately.", 30, 30],
    ["system", "Virtual card ready", "Your virtual card ending 4821 is active and ready to use.", 60, 60],
  ].map(([type, title, body, daysAgo, readDaysAgo]) => ({
    _id: oid(),
    userId,
    type,
    title,
    body,
    readAt: readDaysAgo === null ? null : new Date(now.getTime() - readDaysAgo * 86_400_000),
    createdAt: new Date(now.getTime() - daysAgo * 86_400_000),
    updatedAt: now,
  }))
);

// ---------------------------------------------------------------------------

console.log(`
Demo user seeded.

  email     ${EMAIL}
  password  ${PASSWORD}
  PIN       ${PIN}
  phone     ${PHONE}
  account   ${accountNumber}
  balance   ${fmt(balance)}

  ${entries.length} transactions across 3 months, 4 beneficiaries,
  2 bill beneficiaries, 3 unread notifications${cardId ? ", 1 virtual card" : ""}.

Sign in with the code flow: request a login code, then read it from the
verificationcodes collection (it is bcrypt-hashed, so plant a known one — see
scripts/smoke-phase3.mjs for how the tests do it).
`);

await mongoose.disconnect();
