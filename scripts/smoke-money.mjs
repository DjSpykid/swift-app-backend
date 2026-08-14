/**
 * End-to-end tests for accounts, transfers, bills and PIN.
 *
 *   MONGODB_URI=... node scripts/smoke-money.mjs [baseUrl]
 *
 * Creates its own throwaway users, so it never touches seeded or real data.
 */
import mongoose from "mongoose";
import crypto from "node:crypto";

const BASE = process.argv[2] || "http://localhost:3000";
const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) throw new Error("Set MONGODB_URI to the same value the server uses.");

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.log(`  FAIL ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
  }
}

// Each run presents a distinct client IP so the per-IP rate limiter treats it
// as a fresh caller — otherwise back-to-back suites exhaust each other's budget.
const RUN_IP = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;

async function call(path, { method = "POST", body, token } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": RUN_IP,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, body: json };
}

await mongoose.connect(MONGODB_URI);
const db = mongoose.connection.db;
const uuid = () => crypto.randomUUID();

/** Signs up, verifies via the code in the DB, and returns a live token. */
async function newUser(label) {
  const email = `money.${label}.${Date.now()}.${crypto.randomInt(1e6)}@example.com`;
  const password = "supersecret123";
  await call("/api/auth/signup", { body: { fullName: `Money ${label}`, email, phone: "080" + String(crypto.randomInt(1e7, 1e8)), password } });

  const code = await db
    .collection("verificationcodes")
    .findOne({ email, purpose: "login", consumedAt: null }, { sort: { createdAt: -1 } });

  // The code is hashed in the DB, so verify by brute-forcing the 6 digits is not
  // viable — instead read the plaintext the server logged is also not available.
  // We re-issue a known code directly for test purposes.
  return { email, password, codeId: code?._id };
}

/**
 * The stored code is bcrypt-hashed and unrecoverable, so tests plant a known
 * code hash directly — the same trick the auth smoke test uses.
 */
async function verifyAndGetToken(email) {
  const bcrypt = (await import("bcryptjs")).default;
  const known = "424242";
  const hash = await bcrypt.hash(known, 12);
  await db.collection("verificationcodes").updateOne(
    { email, purpose: "login", consumedAt: null },
    { $set: { codeHash: hash, attempts: 0 } },
    { sort: { createdAt: -1 } }
  );
  const res = await call("/api/auth/verify-code", {
    body: { email, code: known, purpose: "login" },
  });
  return res.body?.token;
}

async function makeUser(label) {
  const { email, password } = await newUser(label);
  const token = await verifyAndGetToken(email);
  return { email, password, token };
}

/** Credits an account directly so tests have money to spend. */
async function fund(token, amountInKobo) {
  return call("/api/topups", { token, body: { amountInCents: amountInKobo } });
}

async function setPin(token, password, pin) {
  return call("/api/pin/set", { token, body: { pin, password } });
}

const alice = await makeUser("alice");
const bob = await makeUser("bob");

console.log("\naccounts");
{
  const acc = await call("/api/accounts/me", { method: "GET", token: alice.token });
  check("GET /accounts/me → 200", acc.status === 200, acc);
  check("account number is 10 digits", /^\d{10}$/.test(acc.body?.account?.accountNumber ?? ""), acc.body);
  check("no userId leaked", acc.body?.account?.userId === undefined, acc.body);
  alice.accountNumber = acc.body?.account?.accountNumber;

  const bobAcc = await call("/api/accounts/me", { method: "GET", token: bob.token });
  bob.accountNumber = bobAcc.body?.account?.accountNumber;

  const bal = await call("/api/accounts/balance", { method: "GET", token: alice.token });
  check("new account balance is 0", bal.body?.balance?.amountInCents === 0, bal.body);
  check("currency is NGN", bal.body?.balance?.currency === "NGN", bal.body);

  const noAuth = await call("/api/accounts/balance", { method: "GET" });
  check("balance without token → 401", noAuth.status === 401, noAuth);
}

console.log("\ntop-up + derived balance");
{
  const t = await fund(alice.token, 50_000_000); // ₦500,000
  check("topup → 201", t.status === 201, t);
  check("topup is a credit", t.body?.transaction?.direction === "credit", t.body);

  const bal = await call("/api/accounts/balance", { method: "GET", token: alice.token });
  check("balance reflects topup", bal.body?.balance?.amountInCents === 50_000_000, bal.body);

  const decimal = await call("/api/topups", { token: alice.token, body: { amountInCents: 1000.5 } });
  check("decimal amount rejected → 400", decimal.status === 400, decimal);

  const negative = await call("/api/topups", { token: alice.token, body: { amountInCents: -5000 } });
  check("negative amount rejected → 400", negative.status === 400, negative);
}

console.log("\npin");
{
  const status0 = await call("/api/pin/status", { method: "GET", token: alice.token });
  check("hasPin false before setup", status0.body?.hasPin === false, status0.body);

  const weak = await setPin(alice.token, alice.password, "1234");
  check("sequential PIN rejected → 422", weak.status === 422 && weak.body?.error?.code === "WEAK_PIN", weak);

  const weak2 = await setPin(alice.token, alice.password, "0000");
  check("repeated PIN rejected → 422", weak2.status === 422, weak2);

  const wrongPw = await call("/api/pin/set", { token: alice.token, body: { pin: "5382", password: "wrongpassword" } });
  check("wrong password can't set PIN → 401", wrongPw.status === 401, wrongPw);

  const ok = await setPin(alice.token, alice.password, "5382");
  check("valid PIN set → 200", ok.status === 200, ok);

  const status1 = await call("/api/pin/status", { method: "GET", token: alice.token });
  check("hasPin true after setup", status1.body?.hasPin === true, status1.body);
  check("no hash in status response", JSON.stringify(status1.body).includes("$2") === false, status1.body);

  const good = await call("/api/pin/verify", { token: alice.token, body: { pin: "5382" } });
  check("correct PIN → valid true", good.body?.valid === true, good.body);

  const bad = await call("/api/pin/verify", { token: alice.token, body: { pin: "9999" } });
  check("wrong PIN → 401 INVALID_PIN", bad.status === 401 && bad.body?.error?.code === "INVALID_PIN", bad);
  check("PIN error message is generic", bad.body?.error?.message === "Incorrect PIN", bad.body);

  await setPin(bob.token, bob.password, "8317");
}

console.log("\npin lockout");
{
  const victim = await makeUser("lock");
  await setPin(victim.token, victim.password, "7391");

  const r1 = await call("/api/pin/verify", { token: victim.token, body: { pin: "1111" } });
  const r2 = await call("/api/pin/verify", { token: victim.token, body: { pin: "1112" } });
  const r3 = await call("/api/pin/verify", { token: victim.token, body: { pin: "1113" } });

  check("attempts 1-2 → 401", r1.status === 401 && r2.status === 401, { r1, r2 });
  check("3rd wrong attempt → 423 PIN_LOCKED", r3.status === 423 && r3.body?.error?.code === "PIN_LOCKED", r3);
  check("lockedUntil returned", typeof r3.body?.lockedUntil === "string", r3.body);

  const correctNow = await call("/api/pin/verify", { token: victim.token, body: { pin: "7391" } });
  check("correct PIN still locked out → 423", correctNow.status === 423, correctNow);

  const st = await call("/api/pin/status", { method: "GET", token: victim.token });
  check("status reports lockedUntil", typeof st.body?.lockedUntil === "string", st.body);
}

console.log("\nbanks + name resolution");
{
  const banks = await call("/api/banks", { method: "GET", token: alice.token });
  check("GET /banks → 200", banks.status === 200, banks.status);
  check("banks have code + name", banks.body?.banks?.[0]?.code && banks.body?.banks?.[0]?.name, banks.body?.banks?.[0]);

  const r = await call("/api/transfers/resolve", { token: alice.token, body: { accountNumber: "0123456789", bankCode: "058" } });
  check("resolve external → accountName", typeof r.body?.accountName === "string" && r.body.accountName.length > 0, r.body);
  check("resolve returns bankName", r.body?.bankName === "GTBank", r.body);

  const again = await call("/api/transfers/resolve", { token: alice.token, body: { accountNumber: "0123456789", bankCode: "058" } });
  check("resolution is deterministic", again.body?.accountName === r.body?.accountName, { a: r.body, b: again.body });

  const internal = await call("/api/transfers/resolve", { token: alice.token, body: { accountNumber: bob.accountNumber, bankCode: "999" } });
  check("resolve internal → real name", internal.body?.accountName === "MONEY BOB", internal.body);

  const short = await call("/api/transfers/resolve", { token: alice.token, body: { accountNumber: "12345", bankCode: "058" } });
  check("non-10-digit rejected", short.status === 400 || short.status === 404, short);
}

console.log("\ntransfers");
{
  const noPin = await call("/api/transfers", {
    token: alice.token,
    body: { accountNumber: "0123456789", bankCode: "058", amountInCents: 1_000_000, pin: "9999", idempotencyKey: uuid() },
  });
  check("wrong PIN → 401", noPin.status === 401, noPin);

  const balAfterBadPin = await call("/api/accounts/balance", { method: "GET", token: alice.token });
  check("wrong PIN did not move money", balAfterBadPin.body?.balance?.amountInCents === 50_000_000, balAfterBadPin.body);

  const tooSmall = await call("/api/transfers", {
    token: alice.token,
    body: { accountNumber: "0123456789", bankCode: "058", amountInCents: 5_000, pin: "5382", idempotencyKey: uuid() },
  });
  check("below minimum → 422 AMOUNT_TOO_SMALL", tooSmall.status === 422 && tooSmall.body?.error?.code === "AMOUNT_TOO_SMALL", tooSmall);

  const tooBig = await call("/api/transfers", {
    token: alice.token,
    body: { accountNumber: "0123456789", bankCode: "058", amountInCents: 200_000_000, pin: "5382", idempotencyKey: uuid() },
  });
  check("above maximum → 422 AMOUNT_TOO_LARGE", tooBig.status === 422 && tooBig.body?.error?.code === "AMOUNT_TOO_LARGE", tooBig);

  const broke = await call("/api/transfers", {
    token: alice.token,
    body: { accountNumber: "0123456789", bankCode: "058", amountInCents: 99_000_000, pin: "5382", idempotencyKey: uuid() },
  });
  check("over balance → 422 INSUFFICIENT_FUNDS", broke.status === 422 && broke.body?.error?.code === "INSUFFICIENT_FUNDS", broke);

  const self = await call("/api/transfers", {
    token: alice.token,
    body: { accountNumber: alice.accountNumber, bankCode: "999", amountInCents: 1_000_000, pin: "5382", idempotencyKey: uuid() },
  });
  check("self transfer → 422 SELF_TRANSFER", self.status === 422 && self.body?.error?.code === "SELF_TRANSFER", self);

  // External transfer: ₦10,000 + ₦25 fee
  const ext = await call("/api/transfers", {
    token: alice.token,
    body: { accountNumber: "0123456789", bankCode: "058", amountInCents: 1_000_000, narration: "Lunch", pin: "5382", idempotencyKey: uuid() },
  });
  check("external transfer → 201", ext.status === 201, ext);
  check("fee is ₦25 (2500 kobo)", ext.body?.transaction?.fee?.amountInCents === 2_500, ext.body?.transaction);

  const balAfterExt = await call("/api/accounts/balance", { method: "GET", token: alice.token });
  check("balance = 50,000,000 - 1,000,000 - 2,500", balAfterExt.body?.balance?.amountInCents === 48_997_500, balAfterExt.body);
}

console.log("\nidempotency (the double-spend guard)");
{
  const key = uuid();
  const body = { accountNumber: "0123456789", bankCode: "058", amountInCents: 2_000_000, pin: "5382", idempotencyKey: key };

  const first = await call("/api/transfers", { token: alice.token, body });
  check("first send → 201", first.status === 201, first.status);

  const replay = await call("/api/transfers", { token: alice.token, body });
  check("replay → 200 (not 201)", replay.status === 200, replay.status);
  check("replay returns the SAME transaction", replay.body?.transaction?.id === first.body?.transaction?.id, {
    first: first.body?.transaction?.id,
    replay: replay.body?.transaction?.id,
  });

  const balAfter = await call("/api/accounts/balance", { method: "GET", token: alice.token });
  check("money moved exactly once", balAfter.body?.balance?.amountInCents === 46_995_000, balAfter.body);

  // The real-world case: several retries fire concurrently on a flaky connection.
  const key2 = uuid();
  const body2 = { accountNumber: "0123456789", bankCode: "058", amountInCents: 1_500_000, pin: "5382", idempotencyKey: key2 };
  const before = (await call("/api/accounts/balance", { method: "GET", token: alice.token })).body.balance.amountInCents;
  const results = await Promise.all([1, 2, 3, 4, 5].map(() => call("/api/transfers", { token: alice.token, body: body2 })));
  const after = (await call("/api/accounts/balance", { method: "GET", token: alice.token })).body.balance.amountInCents;

  const ids = new Set(results.map((r) => r.body?.transaction?.id).filter(Boolean));
  check("5 concurrent retries → 1 transaction", ids.size === 1, [...ids]);
  check("5 concurrent retries debit once", before - after === 1_500_000 + 2_500, { before, after, delta: before - after });
}

console.log("\ninternal transfer (double-entry)");
{
  const bobBefore = (await call("/api/accounts/balance", { method: "GET", token: bob.token })).body.balance.amountInCents;
  const aliceBefore = (await call("/api/accounts/balance", { method: "GET", token: alice.token })).body.balance.amountInCents;

  const tx = await call("/api/transfers", {
    token: alice.token,
    body: { accountNumber: bob.accountNumber, bankCode: "999", amountInCents: 3_000_000, pin: "5382", idempotencyKey: uuid() },
  });
  check("internal transfer → 201", tx.status === 201, tx);
  check("internal fee is 0", tx.body?.transaction?.fee?.amountInCents === 0, tx.body?.transaction);

  const bobAfter = (await call("/api/accounts/balance", { method: "GET", token: bob.token })).body.balance.amountInCents;
  const aliceAfter = (await call("/api/accounts/balance", { method: "GET", token: alice.token })).body.balance.amountInCents;

  check("recipient credited", bobAfter - bobBefore === 3_000_000, { bobBefore, bobAfter });
  check("sender debited the same", aliceBefore - aliceAfter === 3_000_000, { aliceBefore, aliceAfter });
  check("money is conserved", bobAfter - bobBefore === aliceBefore - aliceAfter, { bobAfter, aliceAfter });

  const unknown = await call("/api/transfers", {
    token: alice.token,
    body: { accountNumber: "9999999999", bankCode: "999", amountInCents: 1_000_000, pin: "5382", idempotencyKey: uuid() },
  });
  check("unknown internal account → 404 ACCOUNT_NOT_FOUND", unknown.status === 404 && unknown.body?.error?.code === "ACCOUNT_NOT_FOUND", unknown);
}

console.log("\ntransactions list");
{
  const list = await call("/api/transactions?limit=5", { method: "GET", token: alice.token });
  check("GET /transactions → 200", list.status === 200, list.status);
  check("returns at most 5", list.body?.transactions?.length <= 5, list.body?.transactions?.length);
  check("nextCursor present", typeof list.body?.nextCursor === "string", list.body?.nextCursor);

  const t0 = list.body?.transactions?.[0];
  check("amount is a Money object", typeof t0?.amount?.amountInCents === "number" && t0?.amount?.currency === "NGN", t0?.amount);
  check("amount is an integer", Number.isInteger(t0?.amount?.amountInCents), t0?.amount);
  check("has reference", /^SWB-[0-9A-F]{8}$/.test(t0?.reference ?? ""), t0?.reference);
  check("avatarUrl present (null ok)", "avatarUrl" in (t0 ?? {}), t0);

  const dates = list.body.transactions.map((t) => new Date(t.occurredAt).getTime());
  check("newest first", dates.every((d, i) => i === 0 || d <= dates[i - 1]), dates);

  const page2 = await call(`/api/transactions?limit=5&cursor=${list.body.nextCursor}`, { method: "GET", token: alice.token });
  const ids1 = new Set(list.body.transactions.map((t) => t.id));
  const overlap = page2.body?.transactions?.filter((t) => ids1.has(t.id)) ?? [];
  check("page 2 does not repeat page 1", overlap.length === 0, overlap.map((t) => t.id));

  const detail = await call(`/api/transactions/${t0.id}`, { method: "GET", token: alice.token });
  check("GET /transactions/:id → 200", detail.status === 200, detail.status);
  check("detail includes narration key", "narration" in (detail.body?.transaction ?? {}), detail.body);
  check("detail includes fee", typeof detail.body?.transaction?.fee?.amountInCents === "number", detail.body?.transaction);

  const other = await call(`/api/transactions/${t0.id}`, { method: "GET", token: bob.token });
  check("another user's transaction → 404", other.status === 404, other.status);
}

console.log("\nbills");
{
  await fund(bob.token, 20_000_000);

  let airtime = null;
  // ~5% simulated failure rate, so retry a few times to get a success.
  for (let i = 0; i < 8 && !airtime; i++) {
    const res = await call("/api/bills/airtime", {
      token: bob.token,
      body: { amountInCents: 200_000, pin: "8317", idempotencyKey: uuid(), meta: { network: "MTN", phone: "08031234567" } },
    });
    if (res.status === 201) airtime = res;
    else check(`airtime attempt ${i + 1} failed with SERVICE_UNAVAILABLE`, res.body?.error?.code === "SERVICE_UNAVAILABLE", res.body);
  }
  check("airtime purchase → 201", airtime?.status === 201, airtime);
  check("counterparty name is human", airtime?.body?.transaction?.name === "MTN Airtime — 08031234567", airtime?.body?.transaction?.name);
  check("type is airtime", airtime?.body?.transaction?.type === "airtime", airtime?.body?.transaction?.type);

  const badMeta = await call("/api/bills/airtime", {
    token: bob.token,
    body: { amountInCents: 200_000, pin: "8317", idempotencyKey: uuid(), meta: { network: "MTN", phone: "123" } },
  });
  check("invalid phone → 400", badMeta.status === 400, badMeta);

  const wrongPin = await call("/api/bills/airtime", {
    token: bob.token,
    body: { amountInCents: 200_000, pin: "0001", idempotencyKey: uuid(), meta: { network: "MTN", phone: "08031234567" } },
  });
  check("bill with wrong PIN → 401", wrongPin.status === 401, wrongPin);

  const unknownService = await call("/api/bills/cable", {
    token: bob.token,
    body: { amountInCents: 200_000, pin: "8317", idempotencyKey: uuid(), meta: {} },
  });
  check("unknown service → 404", unknownService.status === 404, unknownService);

  const meter = await call("/api/bills/electricity/validate", {
    token: bob.token,
    body: { disco: "ikeja", meterNumber: "04123456789" },
  });
  check("meter validate → customerName", typeof meter.body?.customerName === "string", meter.body);
  check("meter validate → address", typeof meter.body?.address === "string", meter.body);
}

console.log("\nbeneficiaries");
{
  const list = await call("/api/beneficiaries", { method: "GET", token: alice.token });
  check("transfer auto-saved the recipient", list.body?.beneficiaries?.length > 0, list.body);

  const created = await call("/api/beneficiaries", {
    token: alice.token,
    body: { name: "Test Person", accountNumber: "1112223334", bankName: "Zenith Bank" },
  });
  check("create beneficiary → 201", created.status === 201, created);

  const dup = await call("/api/beneficiaries", {
    token: alice.token,
    body: { name: "Test Person", accountNumber: "1112223334", bankName: "Zenith Bank" },
  });
  check("duplicate returns existing, not an error", dup.status === 201 && dup.body?.beneficiary?.id === created.body?.beneficiary?.id, {
    a: created.body?.beneficiary?.id,
    b: dup.body?.beneficiary?.id,
  });

  const sorted = await call("/api/beneficiaries", { method: "GET", token: alice.token });
  const times = sorted.body.beneficiaries.map((b) => new Date(b.lastUsedAt).getTime());
  check("sorted by lastUsedAt desc", times.every((t, i) => i === 0 || t <= times[i - 1]), times);

  const delOther = await call(`/api/beneficiaries/${created.body.beneficiary.id}`, { method: "DELETE", token: bob.token });
  check("can't delete another user's beneficiary → 404", delOther.status === 404, delOther.status);

  const del = await call(`/api/beneficiaries/${created.body.beneficiary.id}`, { method: "DELETE", token: alice.token });
  check("delete own beneficiary → 200", del.status === 200, del);
}

console.log("\nno secrets leaked");
{
  const responses = [
    await call("/api/accounts/me", { method: "GET", token: alice.token }),
    await call("/api/transactions", { method: "GET", token: alice.token }),
    await call("/api/pin/status", { method: "GET", token: alice.token }),
    await call("/api/beneficiaries", { method: "GET", token: alice.token }),
  ];
  const blob = JSON.stringify(responses);
  check("no passwordHash anywhere", !blob.includes("passwordHash"), null);
  check("no transactionPinHash anywhere", !blob.includes("transactionPinHash"), null);
  check("no bcrypt hash anywhere", !blob.includes("$2a$") && !blob.includes("$2b$"), null);
}

console.log("\nledger integrity");
{
  const account = await db.collection("accounts").findOne({ accountNumber: alice.accountNumber });
  check("account has no stored balance field", account && !("balance" in account), Object.keys(account ?? {}));

  const entries = await db.collection("ledgerentries").find({ accountId: account._id }).toArray();
  check("all amounts are integers", entries.every((e) => Number.isInteger(e.amountInKobo)), null);
  check("all amounts are positive", entries.every((e) => e.amountInKobo > 0), null);
  check("references are unique", new Set(entries.map((e) => e.reference)).size === entries.length, null);
}

// Clean up the throwaway users this run created.
const emails = [alice.email, bob.email];
const userDocs = await db.collection("users").find({ email: { $in: emails } }).toArray();
const accountIds = (await db.collection("accounts").find({ userId: { $in: userDocs.map((u) => u._id) } }).toArray()).map((a) => a._id);
await db.collection("ledgerentries").deleteMany({ accountId: { $in: accountIds } });
await db.collection("accounts").deleteMany({ _id: { $in: accountIds } });
await db.collection("beneficiaries").deleteMany({ userId: { $in: userDocs.map((u) => u._id) } });
await db.collection("users").deleteMany({ email: { $regex: "^money\\." } });
await db.collection("verificationcodes").deleteMany({ email: { $regex: "^money\\." } });

console.log(`\n${passed} passed, ${failed} failed`);
await mongoose.disconnect();
process.exit(failed > 0 ? 1 : 0);
