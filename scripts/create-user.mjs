/**
 * Creates a ready-to-use test user, skipping the email verification round-trip.
 *
 *   npm run user:create -- <email> [password] [--name "Full Name"] [--pin 5382] [--fund 30000]
 *   npm run user:create -- test@swiftbank.ng --fund 30000
 *
 * Defaults: password "swiftbank123", PIN "5382", no funding.
 *
 * This is a TEST convenience. It marks the user verified and creates their
 * account directly — the real signup flow requires a code from an actual email.
 * Money still arrives as a ledger credit, exactly as it does everywhere else,
 * because there is no balance field to set.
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

const argv = process.argv.slice(2);

function flag(name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const value = argv[i + 1];
  if (!value || value.startsWith("--")) return fallback;
  argv.splice(i, 2);
  return value;
}

const name = flag("name", null);
const pin = flag("pin", "5382");
const fundArg = flag("fund", null);

const positional = argv.filter((a) => !a.startsWith("--"));
const email = (positional[0] ?? "").trim().toLowerCase();
const password = positional[1] ?? "swiftbank123";

if (!email || !email.includes("@")) {
  console.error(`
Usage: npm run user:create -- <email> [password] [--name "Full Name"] [--pin 5382] [--fund 30000]

  npm run user:create -- test@swiftbank.ng --fund 30000
  npm run user:create -- ada@example.com mypassword123 --name "Ada Obi" --fund 50000
`);
  process.exit(1);
}

/** Naira string -> integer kobo, without floating point. */
function toKobo(input) {
  const m = String(input).replace(/[₦,_\s]/g, "").match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "0").padEnd(2, "0"));
}

const fundInKobo = fundArg === null ? 0 : toKobo(fundArg);
if (fundArg !== null && (fundInKobo === null || fundInKobo <= 0)) {
  console.error(`\nCouldn't read "${fundArg}" as an amount. Use e.g. --fund 30000\n`);
  process.exit(1);
}

if (!/^\d{4}$/.test(pin)) {
  console.error(`\nPIN must be exactly 4 digits (got "${pin}").\n`);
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

if (await users.findOne({ email })) {
  console.error(`\nA user with "${email}" already exists in "${mongoose.connection.name}".`);
  console.error(`To add money to them instead:  npm run credit -- ${email} 30000\n`);
  await mongoose.disconnect();
  process.exit(1);
}

const now = new Date();
const fullName = name ?? email.split("@")[0].replace(/[._-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

const { insertedId: userId } = await users.insertOne({
  fullName,
  email,
  passwordHash: await bcrypt.hash(password, 12),
  transactionPinHash: await bcrypt.hash(pin, 12),
  // Verified directly — the real flow needs a code from a real inbox.
  isVerified: true,
  pinAttempts: 0,
  createdAt: now,
  updatedAt: now,
});

// 10 digits, never leading zero, same rule as lib/ledger.ts.
let accountNumber;
do {
  accountNumber = `${crypto.randomInt(1, 10)}${Array.from({ length: 9 }, () => crypto.randomInt(0, 10)).join("")}`;
} while (await accounts.findOne({ accountNumber }));

await accounts.insertOne({
  userId,
  accountNumber,
  currency: "NGN",
  status: "active",
  createdAt: now,
  updatedAt: now,
});
const account = await accounts.findOne({ userId });

if (fundInKobo > 0) {
  await ledger.insertOne({
    accountId: account._id,
    direction: "credit",
    amountInKobo: fundInKobo,
    type: "topup",
    counterpartyName: "Opening balance",
    reference: `SWB-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
    status: "successful",
    occurredAt: now,
    createdAt: now,
    updatedAt: now,
  });
}

console.log(`\ndatabase        ${mongoose.connection.name}`);
console.log(`email           ${email}`);
console.log(`password        ${password}`);
console.log(`transaction PIN ${pin}`);
console.log(`account number  ${accountNumber}`);
console.log(`balance         ${naira(fundInKobo)}`);
console.log(`\nThis user is already verified — sign in from the app with the email and`);
console.log(`password above. A code is still emailed on login (2FA is always on).\n`);

await mongoose.disconnect();
