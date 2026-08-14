/**
 * End-to-end tests for phase 3: external transfers, notifications, history
 * filters, and the beneficiary bankCode fix.
 *
 *   node --env-file=.env.local scripts/smoke-phase3.mjs [baseUrl]
 *
 * Creates its own throwaway users, so it never touches seeded or real data.
 * Avatar upload is NOT covered — it needs live Cloudinary credentials.
 */
import mongoose from "mongoose";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The stored code is bcrypt-hashed and unrecoverable, so plant a known one. */
async function makeUser(label) {
  const email = `p3.${label}.${Date.now()}.${crypto.randomInt(1e6)}@example.com`;
  const password = "supersecret123";
  const fullName = `Phase3 ${label}`;
  await call("/api/auth/signup", { body: { fullName, email, phone: "080" + String(crypto.randomInt(1e7, 1e8)), password } });

  const known = "424242";
  await db.collection("verificationcodes").updateOne(
    { email, purpose: "login", consumedAt: null },
    { $set: { codeHash: await bcrypt.hash(known, 12), attempts: 0 } },
    { sort: { createdAt: -1 } }
  );

  const res = await call("/api/auth/verify-code", {
    body: { email, code: known, purpose: "login" },
  });

  return { email, password, fullName, token: res.body?.token, user: res.body?.user };
}

const PIN = "8317";

const alice = await makeUser("alice");
const bob = await makeUser("bob");

await call("/api/pin/set", { token: alice.token, body: { pin: PIN, password: alice.password } });
await call("/api/topups", { token: alice.token, body: { amountInCents: 50_000_000 } });

const bobAccount = (await call("/api/accounts/me", { method: "GET", token: bob.token })).body
  ?.account?.accountNumber;

// ---------------------------------------------------------------------------
console.log("\nbanks");
{
  const res = await call("/api/banks", { method: "GET" });
  const banks = res.body?.banks ?? [];
  check("GET /banks → 200", res.status === 200, res.status);

  const gt = banks.find((b) => b.name === "GTBank");
  check("includes GTBank with slug + colour", gt?.slug === "gtbank" && /^#[0-9A-F]{6}$/i.test(gt?.color ?? ""), gt);
  // Null until the logos are actually hosted (BANK_LOGO_BASE_URL). A URL that
  // 404s is worse than none — the client can't fall back to the brand colour.
  check(
    "logoUrl is an absolute URL or null, never a broken guess",
    gt?.logoUrl === null || /^https?:\/\//.test(gt?.logoUrl ?? ""),
    gt?.logoUrl
  );

  for (const name of ["Opay", "PalmPay", "Kuda Bank", "Moniepoint MFB"]) {
    check(`includes ${name}`, banks.some((b) => b.name === name));
  }
  check("includes SWIFT internal code", banks.some((b) => b.code === "SWIFT"), banks.map((b) => b.code));
}

// ---------------------------------------------------------------------------
console.log("\nresolve — every bank");
{
  const internal = await call("/api/transfers/resolve", {
    token: alice.token,
    body: { accountNumber: bobAccount, bankCode: "SWIFT" },
  });
  check("internal resolves to the real owner", internal.body?.accountName === bob.fullName.toUpperCase(), internal.body);
  check("internal isInternal: true", internal.body?.isInternal === true, internal.body);

  const external = { accountNumber: "0123456789", bankCode: "058" };
  const first = await call("/api/transfers/resolve", { token: alice.token, body: external });
  const second = await call("/api/transfers/resolve", { token: alice.token, body: external });

  check("external resolves → 200", first.status === 200, first);
  check("external isInternal: false", first.body?.isInternal === false, first.body);
  check("external bankName is GTBank", first.body?.bankName === "GTBank", first.body);
  check(
    "DETERMINISTIC: same input → same name",
    first.body?.accountName === second.body?.accountName,
    [first.body?.accountName, second.body?.accountName]
  );

  const otherBank = await call("/api/transfers/resolve", {
    token: alice.token,
    body: { accountNumber: "0123456789", bankCode: "044" },
  });
  check(
    "same number at another bank → different name",
    otherBank.body?.accountName !== first.body?.accountName,
    [first.body?.accountName, otherBank.body?.accountName]
  );

  const bogus = await call("/api/transfers/resolve", {
    token: alice.token,
    body: { accountNumber: "9999999999", bankCode: "SWIFT" },
  });
  check("unknown SwiftBank number → 404", bogus.status === 404, bogus);
}

// ---------------------------------------------------------------------------
console.log("\ninternal transfer");
let internalTxn;
{
  const before = (await call("/api/accounts/balance", { method: "GET", token: bob.token })).body
    ?.balance?.amountInCents;

  const res = await call("/api/transfers", {
    token: alice.token,
    body: {
      accountNumber: bobAccount,
      bankCode: "SWIFT",
      amountInCents: 500_000,
      pin: PIN,
      idempotencyKey: uuid(),
    },
  });
  internalTxn = res.body?.transaction;

  check("internal transfer → 201", res.status === 201, res);
  check("settles immediately", internalTxn?.status === "successful", internalTxn?.status);
  check("no fee internally", internalTxn?.fee?.amountInCents === 0, internalTxn?.fee);

  const after = (await call("/api/accounts/balance", { method: "GET", token: bob.token })).body
    ?.balance?.amountInCents;
  check("recipient credited", after - before === 500_000, { before, after });
}

// ---------------------------------------------------------------------------
console.log("\nexternal transfer — debit only, pending then settled");
let externalTxn;
{
  const before = (await call("/api/accounts/balance", { method: "GET", token: alice.token })).body
    ?.balance?.amountInCents;

  const res = await call("/api/transfers", {
    token: alice.token,
    body: {
      accountNumber: "0123456789",
      bankCode: "058",
      amountInCents: 1_000_000,
      narration: "rent",
      pin: PIN,
      idempotencyKey: uuid(),
    },
  });
  externalTxn = res.body?.transaction;

  check("external transfer → 201", res.status === 201, res);
  check("starts pending", externalTxn?.status === "pending", externalTxn?.status);
  check("charges the ₦25 fee", externalTxn?.fee?.amountInCents === 2_500, externalTxn?.fee);
  check("carries bank code", externalTxn?.counterpartyBankCode === "058", externalTxn?.counterpartyBankCode);
  check("carries bank name", externalTxn?.counterpartyBankName === "GTBank", externalTxn?.counterpartyBankName);
  check(
    "logo url is a URL or null, never a broken guess",
    externalTxn?.counterpartyLogoUrl === null || /^https?:\/\//.test(externalTxn?.counterpartyLogoUrl ?? ""),
    externalTxn?.counterpartyLogoUrl
  );
  check("keeps the narration", externalTxn?.narration === "rent", externalTxn?.narration);

  // Balance must already reflect it: pending DEBITS are subtracted.
  const during = (await call("/api/accounts/balance", { method: "GET", token: alice.token })).body
    ?.balance?.amountInCents;
  check(
    "pending debit already reduces the balance (amount + fee)",
    before - during === 1_002_500,
    { before, during }
  );

  // No counterparty account exists, so nothing was credited anywhere.
  const credited = await db
    .collection("ledgerentries")
    .countDocuments({ counterpartyAccountNumber: "0123456789", direction: "credit" });
  check("no credit entry written for an external recipient", credited === 0, credited);

  console.log("  ..   waiting for settlement");
  await sleep(3500);

  const detail = await call(`/api/transactions/${externalTxn.id}`, {
    method: "GET",
    token: alice.token,
  });
  check("settles to successful on the next read", detail.body?.transaction?.status === "successful", detail.body?.transaction?.status);

  const after = (await call("/api/accounts/balance", { method: "GET", token: alice.token })).body
    ?.balance?.amountInCents;
  check("balance unchanged by settlement", after === during, { during, after });
}

// ---------------------------------------------------------------------------
console.log("\nidempotency still holds on the external path");
{
  const key = uuid();
  const body = {
    accountNumber: "0123456789",
    bankCode: "058",
    amountInCents: 300_000,
    pin: PIN,
    idempotencyKey: key,
  };
  const first = await call("/api/transfers", { token: alice.token, body });
  const replay = await call("/api/transfers", { token: alice.token, body });

  check("first → 201", first.status === 201, first.status);
  check("replay → 200", replay.status === 200, replay.status);
  check(
    "replay returns the same transaction",
    first.body?.transaction?.id === replay.body?.transaction?.id,
    [first.body?.transaction?.id, replay.body?.transaction?.id]
  );
}

// ---------------------------------------------------------------------------
console.log("\nPIN is validated before the rest of the body");
{
  // bankCode is empty — the old bug made THIS the error a wrong PIN produced.
  const res = await call("/api/transfers", {
    token: alice.token,
    body: {
      accountNumber: bobAccount,
      bankCode: "",
      amountInCents: 100_000,
      pin: "0000",
      idempotencyKey: uuid(),
    },
  });
  check(
    "wrong PIN + bad bankCode → PIN error, not a bank error",
    res.body?.error?.code === "INVALID_PIN",
    res.body?.error
  );
}

// ---------------------------------------------------------------------------
console.log("\nbeneficiaries carry bankCode");
{
  const res = await call("/api/beneficiaries", { method: "GET", token: alice.token });
  const saved = res.body?.beneficiaries ?? [];
  check("transfer auto-saved the recipient", saved.length > 0, saved.length);
  check("every beneficiary has a bankCode", saved.every((b) => Boolean(b.bankCode)), saved);
  check(
    "bankLogoUrl is a URL or null, never a broken guess",
    saved.every((b) => b.bankLogoUrl === null || /^https?:\/\//.test(b.bankLogoUrl)),
    saved.map((b) => b.bankLogoUrl)
  );

  const gt = saved.find((b) => b.bankName === "GTBank");
  check("external recipient stored code 058", gt?.bankCode === "058", gt);

  // A round trip: the code the list returns must be accepted by a transfer.
  const round = await call("/api/transfers", {
    token: alice.token,
    body: {
      accountNumber: gt.accountNumber,
      bankCode: gt.bankCode,
      amountInCents: 100_000,
      pin: PIN,
      idempotencyKey: uuid(),
    },
  });
  check("beneficiary's bankCode is accepted by /transfers", round.status === 201, round.body?.error);
}

// ---------------------------------------------------------------------------
console.log("\ntransaction history — search and filters");
{
  const all = await call("/api/transactions?limit=50", { method: "GET", token: alice.token });
  check("GET /transactions → 200", all.status === 200, all.status);

  const debits = await call("/api/transactions?direction=debit&limit=50", { method: "GET", token: alice.token });
  check("direction=debit returns only debits", debits.body?.transactions?.every((t) => t.direction === "debit"), debits.body?.transactions?.map((t) => t.direction));

  const credits = await call("/api/transactions?direction=credit&limit=50", { method: "GET", token: alice.token });
  check("direction=credit returns only credits", credits.body?.transactions?.every((t) => t.direction === "credit"));

  const transfers = await call("/api/transactions?type=transfer&limit=50", { method: "GET", token: alice.token });
  check("type=transfer returns only transfers", transfers.body?.transactions?.every((t) => t.type === "transfer"));

  const byRef = await call(`/api/transactions?q=${encodeURIComponent(externalTxn.reference)}`, { method: "GET", token: alice.token });
  check("q= finds by reference", byRef.body?.transactions?.length === 1 && byRef.body.transactions[0].reference === externalTxn.reference, byRef.body?.transactions?.length);

  const namePart = externalTxn.name.split(" ")[0].toLowerCase();
  const byName = await call(`/api/transactions?q=${encodeURIComponent(namePart)}`, { method: "GET", token: alice.token });
  check("q= finds by counterparty name, case-insensitively", (byName.body?.transactions?.length ?? 0) > 0, namePart);

  const regexInjection = await call("/api/transactions?q=" + encodeURIComponent(".*"), { method: "GET", token: alice.token });
  check("q= treats regex metacharacters literally", regexInjection.body?.transactions?.length === 0, regexInjection.body?.transactions?.length);

  const future = await call(`/api/transactions?from=${new Date(Date.now() + 86_400_000).toISOString()}`, { method: "GET", token: alice.token });
  check("from= in the future returns nothing", future.body?.transactions?.length === 0, future.body?.transactions?.length);

  const rows = all.body?.transactions ?? [];
  const withFee = rows.find((t) => t.fee?.amountInCents > 0);
  check("list rows carry their fee", Boolean(withFee), rows.map((t) => t.fee));
  check("list rows carry narration", rows.some((t) => t.narration === "rent"));

  // Search plus cursor: the bug this guards is `$or` being overwritten, which
  // would make page 2 of a search silently return unfiltered rows.
  const page1 = await call("/api/transactions?direction=debit&limit=2", { method: "GET", token: alice.token });
  const page2 = await call(`/api/transactions?direction=debit&limit=2&cursor=${page1.body?.nextCursor}`, { method: "GET", token: alice.token });
  check("filter survives pagination", page2.body?.transactions?.every((t) => t.direction === "debit"), page2.body?.transactions?.map((t) => t.direction));
  const overlap = page2.body?.transactions?.some((t) => page1.body?.transactions?.some((p) => p.id === t.id));
  check("pages don't repeat rows", !overlap);
}

// ---------------------------------------------------------------------------
console.log("\nnotifications");
{
  const res = await call("/api/notifications?limit=50", { method: "GET", token: alice.token });
  const items = res.body?.notifications ?? [];

  check("GET /notifications → 200", res.status === 200, res.status);
  check("unreadCount is present", typeof res.body?.unreadCount === "number", res.body?.unreadCount);
  check("unreadCount counts all unread, not just this page", res.body?.unreadCount === items.filter((n) => !n.read).length, { count: res.body?.unreadCount, page: items.length });

  check("sent-transfer notification exists", items.some((n) => n.type === "debit" && /^You sent ₦/.test(n.body)), items.map((n) => n.body));
  check("amount formatted as naira", items.some((n) => /₦[\d,]+\.\d{2}/.test(n.body)), items.map((n) => n.body));
  check("fee notification exists", items.some((n) => n.type === "fee" && /transfer fee/i.test(n.body)));
  check("topup notification exists", items.some((n) => n.type === "credit" && /added/i.test(n.body)));
  check("security notification for the PIN change", items.some((n) => n.type === "security"), items.map((n) => n.type));

  const bobNotifs = await call("/api/notifications", { method: "GET", token: bob.token });
  check("recipient got a 'money received' notification", bobNotifs.body?.notifications?.some((n) => n.type === "credit" && /^You received ₦/.test(n.body)), bobNotifs.body?.notifications?.map((n) => n.body));
  check("notifications are scoped per user", !bobNotifs.body?.notifications?.some((n) => /You sent/.test(n.body)));

  // Mark one read.
  const target = items.find((n) => !n.read);
  const before = res.body.unreadCount;
  const read = await call(`/api/notifications/${target.id}/read`, { token: alice.token });
  check("POST /:id/read → 200", read.status === 200, read.status);
  check("marks it read", read.body?.notification?.read === true, read.body?.notification);
  check("unreadCount drops by one", read.body?.unreadCount === before - 1, { before, after: read.body?.unreadCount });

  const readAgain = await call(`/api/notifications/${target.id}/read`, { token: alice.token });
  check("reading twice is idempotent", readAgain.status === 200 && readAgain.body?.unreadCount === before - 1, readAgain.body?.unreadCount);

  // Another user's notification must not be reachable.
  const stolen = await call(`/api/notifications/${target.id}/read`, { token: bob.token });
  check("can't read another user's notification", stolen.status === 404, stolen.status);

  const all = await call("/api/notifications/read-all", { token: alice.token });
  check("read-all → 200", all.status === 200, all.status);
  check("read-all zeroes the badge", all.body?.unreadCount === 0, all.body);

  const after = await call("/api/notifications", { method: "GET", token: alice.token });
  check("badge stays zero", after.body?.unreadCount === 0, after.body?.unreadCount);
  check("bob's badge is untouched", (await call("/api/notifications", { method: "GET", token: bob.token })).body?.unreadCount > 0);
}

// ---------------------------------------------------------------------------
console.log("\navatarUrl on user payloads");
{
  const me = await call("/api/auth/me", { method: "GET", token: alice.token });
  check("/auth/me includes avatarUrl", "avatarUrl" in (me.body?.user ?? {}), me.body?.user);
  check("verify-code included avatarUrl", "avatarUrl" in (alice.user ?? {}), alice.user);
  check("no passwordHash leaked", !JSON.stringify(me.body).includes("passwordHash"));
  check("no transactionPinHash leaked", !JSON.stringify(me.body).includes("transactionPinHash"));
}

console.log(`\n${passed} passed, ${failed} failed`);
await mongoose.disconnect();
process.exit(failed > 0 ? 1 : 0);
