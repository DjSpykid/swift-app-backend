/**
 * Counterparty avatars: only real SwiftBank people get a photo, and it is
 * always their CURRENT one.
 *
 *   node --env-file=.env.local scripts/smoke-avatars-counterparty.mjs [baseUrl]
 *
 * Sets avatars directly in the database so the suite runs without Cloudinary.
 */
import mongoose from "mongoose";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";

const BASE = process.argv[2] || "http://localhost:3000";
if (!process.env.MONGODB_URI) throw new Error("Set MONGODB_URI.");

let p = 0, f = 0;
const ck = (n, c, d) => { c ? (p++, console.log("  ok   " + n)) : (f++, console.log("  FAIL " + n + " — " + JSON.stringify(d))); };

const IP = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
const uuid = () => crypto.randomUUID();

await mongoose.connect(process.env.MONGODB_URI);
const db = mongoose.connection.db;

async function call(path, { method = "POST", body, token } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": IP,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function makeUser(label) {
  const email = `cp.${label}.${Date.now()}.${crypto.randomInt(1e6)}@example.com`;
  const fullName = `CP ${label}`;
  await call("/api/auth/signup", {
    body: { fullName, email, phone: "080" + String(crypto.randomInt(1e7, 1e8)), password: "supersecret123" },
  });
  await db.collection("verificationcodes").updateOne(
    { email, purpose: "login", consumedAt: null },
    { $set: { codeHash: await bcrypt.hash("424242", 12), attempts: 0 } },
    { sort: { createdAt: -1 } }
  );
  const v = await call("/api/auth/verify-code", { body: { email, code: "424242", purpose: "login" } });
  const acct = await call("/api/accounts/me", { method: "GET", token: v.body.token });
  return { email, fullName, token: v.body.token, id: v.body.user.id, accountNumber: acct.body.account.accountNumber };
}

const PIN = "8317";
const alice = await makeUser("alice");
const bob = await makeUser("bob");

const BOB_PHOTO = "https://res.cloudinary.com/demo/image/upload/bob-v1.png";
const ALICE_PHOTO = "https://res.cloudinary.com/demo/image/upload/alice-v1.png";
const setPhoto = (id, url) =>
  db.collection("users").updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { avatarUrl: url } });

await setPhoto(bob.id, BOB_PHOTO);
await setPhoto(alice.id, ALICE_PHOTO);

await call("/api/pin/set", { token: alice.token, body: { pin: PIN, password: "supersecret123" } });
await call("/api/topups", { token: alice.token, body: { amountInCents: 20_000_000 } });

const txns = (token, qs = "") => call(`/api/transactions?limit=50${qs}`, { method: "GET", token });

// ---------------------------------------------------------------------------
console.log("\ninternal transfer — both sides see a face");
let internalId;
{
  const res = await call("/api/transfers", {
    token: alice.token,
    body: { accountNumber: bob.accountNumber, bankCode: "SWIFT", amountInCents: 500_000, pin: PIN, idempotencyKey: uuid() },
  });
  internalId = res.body?.transaction?.id;

  ck("transfer → 201", res.status === 201, res.body);
  ck("the confirmation carries the recipient's photo", res.body?.transaction?.avatarUrl === BOB_PHOTO, res.body?.transaction?.avatarUrl);

  const stored = await db.collection("ledgerentries").findOne({ _id: new mongoose.Types.ObjectId(internalId) });
  ck("counterpartyUserId stored on the debit", stored?.counterpartyUserId?.toString() === bob.id, stored?.counterpartyUserId);
  ck("the PHOTO itself is not stored on the entry", !("avatarUrl" in (stored ?? {})), Object.keys(stored ?? {}));

  // Sender's list.
  const aliceRow = (await txns(alice.token)).body.transactions.find((t) => t.id === internalId);
  ck("sender's list shows the recipient's photo", aliceRow?.avatarUrl === BOB_PHOTO, aliceRow?.avatarUrl);

  // Detail.
  const detail = await call(`/api/transactions/${internalId}`, { method: "GET", token: alice.token });
  ck("detail shows it too", detail.body?.transaction?.avatarUrl === BOB_PHOTO, detail.body?.transaction?.avatarUrl);

  // Recipient's side — counterparty is the SENDER.
  const bobRow = (await txns(bob.token)).body.transactions.find((t) => t.direction === "credit" && t.type === "transfer");
  ck("recipient's list shows the SENDER's photo", bobRow?.avatarUrl === ALICE_PHOTO, bobRow?.avatarUrl);
}

// ---------------------------------------------------------------------------
console.log("\nthe url is CURRENT, never a copy");
{
  const NEW_PHOTO = "https://res.cloudinary.com/demo/image/upload/bob-v2-changed.png";
  await setPhoto(bob.id, NEW_PHOTO);

  const row = (await txns(alice.token)).body.transactions.find((t) => t.id === internalId);
  ck("an OLD transaction now shows the NEW photo", row?.avatarUrl === NEW_PHOTO, row?.avatarUrl);

  const detail = await call(`/api/transactions/${internalId}`, { method: "GET", token: alice.token });
  ck("the receipt shows the new photo", detail.body?.transaction?.avatarUrl === NEW_PHOTO, detail.body?.transaction?.avatarUrl);

  const bens = await call("/api/beneficiaries", { method: "GET", token: alice.token });
  const saved = bens.body.beneficiaries.find((b) => b.accountNumber === bob.accountNumber);
  ck("the saved recipient shows the new photo", saved?.avatarUrl === NEW_PHOTO, saved?.avatarUrl);

  // And the name stays frozen — the opposite rule.
  await db.collection("users").updateOne({ _id: new mongoose.Types.ObjectId(bob.id) }, { $set: { fullName: "Renamed Person" } });
  const afterRename = (await txns(alice.token)).body.transactions.find((t) => t.id === internalId);
  ck("but the NAME stays as it was at transfer time", afterRename?.name === bob.fullName.toUpperCase(), [afterRename?.name, bob.fullName.toUpperCase()]);

  await setPhoto(bob.id, BOB_PHOTO);
}

// ---------------------------------------------------------------------------
console.log("\nno photo where there is no person");
{
  // External transfer → falls back to the bank logo.
  const ext = await call("/api/transfers", {
    token: alice.token,
    body: { accountNumber: "0123456789", bankCode: "058", amountInCents: 300_000, pin: PIN, idempotencyKey: uuid() },
  });
  ck("external transfer → avatarUrl null", ext.body?.transaction?.avatarUrl === null, ext.body?.transaction?.avatarUrl);
  ck("external transfer still names the bank", ext.body?.transaction?.counterpartyBankName === "GTBank", ext.body?.transaction?.counterpartyBankName);

  const extStored = await db.collection("ledgerentries").findOne({ _id: new mongoose.Types.ObjectId(ext.body.transaction.id) });
  ck("no counterpartyUserId stored for an external bank", !extStored?.counterpartyUserId, extStored?.counterpartyUserId);

  // Bills.
  let bill = null;
  for (let i = 0; i < 6 && bill?.status !== 201; i++) {
    bill = await call("/api/bills/airtime", {
      token: alice.token,
      body: { amountInCents: 100_000, pin: PIN, idempotencyKey: uuid(), meta: { network: "MTN", phone: "08031234567" } },
    });
  }
  ck("airtime → avatarUrl null", bill?.body?.transaction?.avatarUrl === null, bill?.body?.transaction?.avatarUrl);

  const all = (await txns(alice.token)).body.transactions;
  const fee = all.find((t) => t.type === "fee");
  const topup = all.find((t) => t.type === "topup");
  ck("fee → avatarUrl null", fee?.avatarUrl === null, fee?.avatarUrl);
  ck("top-up → avatarUrl null", topup?.avatarUrl === null, topup?.avatarUrl);

  // Every non-transfer row must be photo-free.
  const wrong = all.filter((t) => t.avatarUrl !== null && t.type !== "transfer");
  ck("ONLY transfers ever carry a photo", wrong.length === 0, wrong.map((t) => [t.type, t.avatarUrl]));
}

// ---------------------------------------------------------------------------
console.log("\na SwiftBank user with no photo yet");
{
  const carol = await makeUser("carol"); // never sets an avatar
  const res = await call("/api/transfers", {
    token: alice.token,
    body: { accountNumber: carol.accountNumber, bankCode: "SWIFT", amountInCents: 200_000, pin: PIN, idempotencyKey: uuid() },
  });
  ck("linked, but avatarUrl is null until they upload one", res.body?.transaction?.avatarUrl === null, res.body?.transaction?.avatarUrl);

  const stored = await db.collection("ledgerentries").findOne({ _id: new mongoose.Types.ObjectId(res.body.transaction.id) });
  ck("the link is still stored, ready for when they do", stored?.counterpartyUserId?.toString() === carol.id, stored?.counterpartyUserId);

  await setPhoto(carol.id, "https://res.cloudinary.com/demo/image/upload/carol.png");
  const row = (await txns(alice.token)).body.transactions.find((t) => t.id === res.body.transaction.id);
  ck("uploading later makes it appear on the old row", row?.avatarUrl === "https://res.cloudinary.com/demo/image/upload/carol.png", row?.avatarUrl);

  await db.collection("users").deleteOne({ email: carol.email });
}

// ---------------------------------------------------------------------------
console.log("\nno leakage through populate");
{
  const blob = JSON.stringify((await txns(alice.token)).body);
  ck("no email leaked via the populated user", !blob.includes(bob.email), bob.email);
  ck("no passwordHash", !blob.includes("passwordHash"));
  ck("no transactionPinHash", !blob.includes("transactionPinHash"));
  ck("counterparty user id is not exposed", !blob.includes(bob.id), bob.id);
}

for (const u of [alice, bob]) await db.collection("users").deleteOne({ email: u.email });
console.log(`\n${p} passed, ${f} failed`);
await mongoose.disconnect();
process.exit(f > 0 ? 1 : 0);
