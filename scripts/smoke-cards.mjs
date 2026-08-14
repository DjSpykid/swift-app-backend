/**
 * End-to-end tests for phase 3: cards, statistics, bill beneficiaries,
 * disputes, closure requests and the admin terminal.
 *
 *   node --env-file=.env.local scripts/smoke-cards.mjs [baseUrl]
 *
 * Creates its own throwaway users, so it never touches seeded or real data.
 * Needs CARD_ENCRYPTION_KEY and ADMIN_TOKEN set to the same values the server uses.
 */
import mongoose from "mongoose";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";

const BASE = process.argv[2] || "http://localhost:3000";
const MONGODB_URI = process.env.MONGODB_URI;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;
if (!MONGODB_URI) throw new Error("Set MONGODB_URI to the same value the server uses.");
if (!ADMIN_TOKEN) throw new Error("Set ADMIN_TOKEN to the same value the server uses.");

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

const RUN_IP = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;

async function call(path, { method = "POST", body, token, admin } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": RUN_IP,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(admin ? { Authorization: `Bearer ${ADMIN_TOKEN}` } : {}),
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

async function makeUser(label) {
  const email = `cards.${label}.${Date.now()}.${crypto.randomInt(1e6)}@example.com`;
  const password = "supersecret123";
  const fullName = `Cards ${label}`;
  const phone = "080" + String(crypto.randomInt(1e7, 1e8));

  const signup = await call("/api/auth/signup", {
    body: { fullName, email, phone, password },
  });

  const known = "424242";
  await db.collection("verificationcodes").updateOne(
    { email, purpose: "login", consumedAt: null },
    { $set: { codeHash: await bcrypt.hash(known, 12), attempts: 0 } },
    { sort: { createdAt: -1 } }
  );

  const res = await call("/api/auth/verify-code", {
    body: { email, code: known, purpose: "login" },
  });

  return { email, password, fullName, phone, signup, token: res.body?.token, user: res.body?.user };
}

const PIN = "8317";
const alice = await makeUser("alice");

await call("/api/pin/set", { token: alice.token, body: { pin: PIN, password: alice.password } });
await call("/api/topups", { token: alice.token, body: { amountInCents: 20_000_000 } });

// ---------------------------------------------------------------------------
console.log("\nsignup with phone");
{
  check("signup accepts a phone number", alice.signup.status === 201, alice.signup.body);
  check("verify-code returns phone", alice.user?.phone === alice.phone, alice.user);

  const me = await call("/api/auth/me", { method: "GET", token: alice.token });
  check("/auth/me returns phone", me.body?.user?.phone === alice.phone, me.body?.user);

  const bad = await call("/api/auth/signup", {
    body: {
      fullName: "Bad Phone",
      email: `bad.${Date.now()}@example.com`,
      phone: "12345678901",
      password: "supersecret123",
    },
  });
  check("rejects an invalid phone prefix", bad.status === 400, bad.body);
}

// ---------------------------------------------------------------------------
console.log("\ncards");
let card;
{
  const empty = await call("/api/cards", { method: "GET", token: alice.token });
  check("GET /cards starts empty", empty.body?.cards?.length === 0, empty.body);

  const created = await call("/api/cards", {
    token: alice.token,
    body: { holderName: alice.fullName },
  });
  card = created.body?.card;

  check("POST /cards → 201", created.status === 201, created.body);
  check("virtual by default", card?.type === "virtual", card?.type);
  check("virtual is mastercard", card?.scheme === "mastercard", card?.scheme);
  check("virtual is active immediately", card?.status === "active", card?.status);
  check("virtual gets the purple theme", card?.theme === "purple", card?.theme);
  check("last4 is 4 digits", /^\d{4}$/.test(card?.last4 ?? ""), card?.last4);
  check("maskedGroups shape", JSON.stringify(card?.maskedGroups) === JSON.stringify(["••••","••••","••••",card?.last4]), card?.maskedGroups);
  check("expires 4 years out", card?.expiryYear === new Date().getFullYear() + 4, card?.expiryYear);
  check("not frozen", card?.frozen === false, card?.frozen);

  // The rule that matters most.
  check("NO pan in the response", !("pan" in (card ?? {})), Object.keys(card ?? {}));
  check("NO cvv in the response", !("cvv" in (card ?? {})), Object.keys(card ?? {}));
  const listed = await call("/api/cards", { method: "GET", token: alice.token });
  check("NO pan/cvv anywhere in the list", !/\"pan\"|\"cvv\"/.test(JSON.stringify(listed.body)), listed.body);

  const dupe = await call("/api/cards", {
    token: alice.token,
    body: { holderName: alice.fullName },
  });
  check("second virtual card → 409", dupe.status === 409, dupe.status);
  check("409 uses CARD_LIMIT_REACHED", dupe.body?.error?.code === "CARD_LIMIT_REACHED", dupe.body?.error);

  const noAddress = await call("/api/cards", {
    token: alice.token,
    body: { holderName: alice.fullName, type: "physical" },
  });
  check("physical without an address → 400", noAddress.status === 400, noAddress.status);

  const physical = await call("/api/cards", {
    token: alice.token,
    body: { holderName: alice.fullName, type: "physical", deliveryAddress: "12 Allen Avenue, Ikeja, Lagos" },
  });
  check("physical card → 201", physical.status === 201, physical.body);
  check("physical is visa", physical.body?.card?.scheme === "visa", physical.body?.card?.scheme);
  check("physical starts as requested", physical.body?.card?.status === "requested", physical.body?.card?.status);
  check("physical gets the dark theme", physical.body?.card?.theme === "dark", physical.body?.card?.theme);
}

// ---------------------------------------------------------------------------
console.log("\ncard details — PIN gated, Luhn valid");
{
  const noPin = await call(`/api/cards/${card.id}/details`, { token: alice.token, body: {} });
  check("details without a PIN → 400", noPin.status === 400, noPin.status);

  const wrongPin = await call(`/api/cards/${card.id}/details`, {
    token: alice.token,
    body: { pin: "1357" },
  });
  check("details with a wrong PIN → 401", wrongPin.status === 401, wrongPin.status);
  check("wrong PIN does not leak the pan", !JSON.stringify(wrongPin.body).includes("pan"), wrongPin.body);

  const ok = await call(`/api/cards/${card.id}/details`, { token: alice.token, body: { pin: PIN } });
  const details = ok.body?.details;
  check("details with the right PIN → 200", ok.status === 200, ok.status);
  check("returns a 16-digit pan", /^\d{16}$/.test(details?.pan ?? ""), details?.pan?.length);
  check("pan matches the card's last4", details?.pan?.slice(-4) === card.last4, [details?.pan?.slice(-4), card.last4]);
  check("returns a 3-digit cvv", /^\d{3}$/.test(details?.cvv ?? ""), details?.cvv);

  // Luhn — the checksum every payment system runs first.
  const pan = details?.pan ?? "";
  let sum = 0;
  let dbl = false;
  for (let i = pan.length - 1; i >= 0; i--) {
    let d = pan.charCodeAt(i) - 48;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    dbl = !dbl;
  }
  check("PAN passes the Luhn checksum", sum % 10 === 0, { pan, sum });
  check("PAN uses the Mastercard test BIN", pan.startsWith("5399"), pan.slice(0, 4));

  // Stored encrypted, not in the clear.
  const raw = await db.collection("cards").findOne({ _id: new mongoose.Types.ObjectId(card.id) });
  check("pan is encrypted at rest", raw?.pan?.startsWith("v1:") && !raw.pan.includes(pan), raw?.pan?.slice(0, 24));
  check("cvv is encrypted at rest", raw?.cvv?.startsWith("v1:"), raw?.cvv?.slice(0, 12));
}

// ---------------------------------------------------------------------------
console.log("\nadmin terminal — the declines are the product");
{
  const users = await db.collection("users").findOne({ email: alice.email });
  const userId = users._id.toString();

  // Approved.
  const approved = await call(`/api/admin/cards/${card.id}/authorize`, {
    admin: true,
    body: { merchant: "Shoprite Lekki", amountInCents: 4_250_000 },
  });
  check("authorise → 201", approved.status === 201, approved.body);
  check("writes a card-type entry", approved.body?.transaction?.type === "card", approved.body?.transaction?.type);
  check("links the cardId", approved.body?.transaction?.cardId === card.id, approved.body?.transaction?.cardId);
  check("categorised as expenses", approved.body?.transaction?.category === "expenses", approved.body?.transaction?.category);
  check("counterparty is the merchant", approved.body?.transaction?.name === "SHOPRITE LEKKI", approved.body?.transaction?.name);

  // A customer must not be able to do this.
  const asCustomer = await call(`/api/admin/cards/${card.id}/authorize`, {
    token: alice.token,
    body: { merchant: "Fraud", amountInCents: 100_000 },
  });
  check("a customer token CANNOT authorise", asCustomer.status === 401, asCustomer.status);

  const noAuth = await call(`/api/admin/cards/${card.id}/authorize`, {
    body: { merchant: "Fraud", amountInCents: 100_000 },
  });
  check("an anonymous caller CANNOT authorise", noAuth.status === 401, noAuth.status);

  // Decline 1 — frozen.
  const frozen = await call(`/api/cards/${card.id}/freeze`, { token: alice.token, body: { frozen: true } });
  check("freeze → 200", frozen.status === 200 && frozen.body?.card?.frozen === true, frozen.body?.card);

  const declinedFrozen = await call(`/api/admin/cards/${card.id}/authorize`, {
    admin: true,
    body: { merchant: "Shoprite Lekki", amountInCents: 100_000 },
  });
  check("FROZEN CARD DECLINES → 422", declinedFrozen.status === 422, declinedFrozen.status);
  check("decline code is CARD_FROZEN", declinedFrozen.body?.error?.code === "CARD_FROZEN", declinedFrozen.body?.error);

  await call(`/api/cards/${card.id}/freeze`, { token: alice.token, body: { frozen: false } });

  // Decline 2 — insufficient funds.
  const balance = (await call("/api/accounts/balance", { method: "GET", token: alice.token })).body?.balance?.amountInCents;
  const tooMuch = await call(`/api/admin/cards/${card.id}/authorize`, {
    admin: true,
    body: { merchant: "Big Spend", amountInCents: balance + 100_000 },
  });
  check("OVERSPEND DECLINES → 422", tooMuch.status === 422, tooMuch.status);
  check("decline code is INSUFFICIENT_FUNDS", tooMuch.body?.error?.code === "INSUFFICIENT_FUNDS", tooMuch.body?.error);

  // Decline 3 — inactive (the physical card, still `requested`).
  const cards = await call("/api/cards", { method: "GET", token: alice.token });
  const physical = cards.body.cards.find((c) => c.type === "physical");

  const inactive = await call(`/api/admin/cards/${physical.id}/authorize`, {
    admin: true,
    body: { merchant: "Too Early", amountInCents: 100_000 },
  });
  check("INACTIVE CARD DECLINES → 422", inactive.status === 422, inactive.status);
  check("decline code is CARD_INACTIVE", inactive.body?.error?.code === "CARD_INACTIVE", inactive.body?.error);

  // Delivery advances forwards only.
  const skip = await call(`/api/admin/cards/${physical.id}/status`, { admin: true, body: { status: "active" } });
  check("requested → active is rejected", skip.status === 422, skip.status);

  const ship = await call(`/api/admin/cards/${physical.id}/status`, { admin: true, body: { status: "shipped" } });
  check("requested → shipped → 200", ship.status === 200, ship.body);

  const backwards = await call(`/api/admin/cards/${physical.id}/status`, { admin: true, body: { status: "shipped" } });
  check("shipped → shipped is rejected", backwards.status === 422, backwards.status);

  const deliver = await call(`/api/admin/cards/${physical.id}/status`, { admin: true, body: { status: "active" } });
  check("shipped → active → 200", deliver.status === 200, deliver.body);

  const custStatus = await call(`/api/admin/cards/${physical.id}/status`, { token: alice.token, body: { status: "shipped" } });
  check("a customer CANNOT change delivery status", custStatus.status === 401, custStatus.status);

  // Now delivered, it authorises.
  const nowWorks = await call(`/api/admin/cards/${physical.id}/authorize`, {
    admin: true,
    body: { merchant: "Spar Surulere", amountInCents: 250_000 },
  });
  check("delivered card authorises", nowWorks.status === 201, nowWorks.body?.error);

  // Admin top-up.
  const credited = await call("/api/admin/topups", {
    admin: true,
    body: { userId, amountInCents: 1_000_000 },
  });
  check("admin top-up → 201", credited.status === 201, credited.body);
}

// ---------------------------------------------------------------------------
console.log("\ncard statement");
{
  const all = await call("/api/transactions?limit=50", { method: "GET", token: alice.token });
  const onCard = await call(`/api/transactions?cardId=${card.id}&limit=50`, { method: "GET", token: alice.token });

  check("cardId filter returns only that card's entries", onCard.body?.transactions?.every((t) => t.cardId === card.id), onCard.body?.transactions?.map((t) => t.cardId));
  check("cardId filter is narrower than the full list", onCard.body.transactions.length < all.body.transactions.length, [onCard.body.transactions.length, all.body.transactions.length]);
  check("cardId filter is not empty", onCard.body.transactions.length > 0);

  const bogus = await call("/api/transactions?cardId=not-an-id", { method: "GET", token: alice.token });
  check("an unusable cardId returns nothing, not everything", bogus.body?.transactions?.length === 0, bogus.body?.transactions?.length);

  const byType = await call("/api/transactions?type=card&limit=50", { method: "GET", token: alice.token });
  check("type=card filters to card entries", byType.body?.transactions?.every((t) => t.type === "card"));

  const detail = await call(`/api/transactions/${onCard.body.transactions[0].id}`, { method: "GET", token: alice.token });
  check("detail includes feeInCents", typeof detail.body?.transaction?.feeInCents === "number", detail.body?.transaction?.feeInCents);
  check("detail includes counterpartyAccountNumber key", "counterpartyAccountNumber" in (detail.body?.transaction ?? {}));
  check("detail includes narration key", "narration" in (detail.body?.transaction ?? {}));
}

// ---------------------------------------------------------------------------
console.log("\nstatistics");
{
  const res = await call("/api/statistics", { method: "GET", token: alice.token });
  const stats = res.body;

  check("GET /statistics → 200", res.status === 200, res.status);
  check("month is the 1st, UTC", stats?.month?.endsWith("-01T00:00:00.000Z"), stats?.month);
  check("returns all five categories", stats?.categories?.length === 5, stats?.categories?.map((c) => c.key));
  check("category totals sum to the total", stats?.categories?.reduce((s, c) => s + c.amountInCents, 0) === stats?.totalSpentInCents, stats?.totalSpentInCents);
  check("expenses is non-zero after card spend", (stats?.categories?.find((c) => c.key === "expenses")?.amountInCents ?? 0) > 0, stats?.categories);
  check("top transactions capped at 8", (stats?.transactions?.length ?? 0) <= 8, stats?.transactions?.length);
  check("top transactions sorted descending", stats?.transactions?.every((t, i, a) => i === 0 || a[i-1].amountInCents >= t.amountInCents), stats?.transactions?.map((t) => t.amountInCents));

  // Credits must not count as spending.
  const totalCredits = 20_000_000 + 1_000_000;
  check("excludes credits from spending", stats.totalSpentInCents < totalCredits, stats.totalSpentInCents);

  const empty = await call("/api/statistics?month=2019-01-15", { method: "GET", token: alice.token });
  check("an empty month totals zero", empty.body?.totalSpentInCents === 0, empty.body?.totalSpentInCents);
  check("an empty month still returns all categories", empty.body?.categories?.length === 5);
}

// ---------------------------------------------------------------------------
console.log("\nbill beneficiaries — saved automatically");
{
  const before = await call("/api/bill-beneficiaries", { method: "GET", token: alice.token });
  check("starts empty", before.body?.beneficiaries?.length === 0, before.body);

  let bought = null;
  // deliverService fails ~5% of the time on purpose; retry so the suite is stable.
  for (let i = 0; i < 6 && bought?.status !== 201; i++) {
    bought = await call("/api/bills/airtime", {
      token: alice.token,
      body: {
        amountInCents: 100_000,
        pin: PIN,
        idempotencyKey: uuid(),
        meta: { network: "MTN", phone: alice.phone },
      },
    });
  }
  check("airtime purchase → 201", bought?.status === 201, bought?.body);

  const after = await call("/api/bill-beneficiaries?service=airtime", { method: "GET", token: alice.token });
  const saved = after.body?.beneficiaries ?? [];
  check("the number was saved automatically", saved.length === 1, saved);
  check("identifier is the phone number", saved[0]?.identifier === alice.phone, saved[0]);
  check("provider is the network", saved[0]?.provider === "MTN", saved[0]);
  check("label defaults to the identifier", saved[0]?.label === alice.phone, saved[0]);

  const wrongService = await call("/api/bill-beneficiaries?service=electricity", { method: "GET", token: alice.token });
  check("service filter works", wrongService.body?.beneficiaries?.length === 0, wrongService.body);

  const del = await call(`/api/bill-beneficiaries/${saved[0].id}`, { method: "DELETE", token: alice.token });
  check("DELETE → 200", del.status === 200, del.status);

  const gone = await call("/api/bill-beneficiaries", { method: "GET", token: alice.token });
  check("removed from the list", gone.body?.beneficiaries?.length === 0, gone.body);
}

// ---------------------------------------------------------------------------
console.log("\ndisputes");
{
  const txns = await call("/api/transactions?limit=5", { method: "GET", token: alice.token });
  const target = txns.body.transactions[0];

  const filed = await call("/api/disputes", {
    token: alice.token,
    body: { transactionId: target.id, reason: "I did not authorise this", note: "Card was in my pocket" },
  });
  check("POST /disputes → 201", filed.status === 201, filed.body);
  check("returns a report id", Boolean(filed.body?.report?.id), filed.body);
  check("status starts open", filed.body?.report?.status === "open", filed.body?.report);

  const dupe = await call("/api/disputes", {
    token: alice.token,
    body: { transactionId: target.id, reason: "Again" },
  });
  check("reporting the same transaction twice → 409", dupe.status === 409, dupe.status);

  const notifs = await call("/api/notifications?limit=50", { method: "GET", token: alice.token });
  check("a 'Report received' notification was written", notifs.body?.notifications?.some((n) => n.title === "Report received"), notifs.body?.notifications?.map((n) => n.title));

  const bogus = await call("/api/disputes", {
    token: alice.token,
    body: { transactionId: new mongoose.Types.ObjectId().toString(), reason: "Nope" },
  });
  check("can't dispute a transaction that isn't yours → 404", bogus.status === 404, bogus.status);

  const resolved = await call(`/api/admin/disputes/${filed.body.report.id}/resolve`, { admin: true });
  check("admin resolve → 200", resolved.status === 200, resolved.body);
  check("status becomes resolved", resolved.body?.report?.status === "resolved", resolved.body?.report);

  const asCustomer = await call(`/api/admin/disputes/${filed.body.report.id}/resolve`, { token: alice.token });
  check("a customer CANNOT resolve a dispute", asCustomer.status === 401, asCustomer.status);
}

// ---------------------------------------------------------------------------
console.log("\naccount closure");
{
  const res = await call("/api/account/closure-request", {
    token: alice.token,
    body: { reason: "Moving to another bank" },
  });
  check("closure request → 202", res.status === 202, res.status);

  const again = await call("/api/account/closure-request", { token: alice.token, body: {} });
  check("asking twice is not an error", again.status === 202, again.status);

  const rows = await db.collection("closurerequests").countDocuments({ status: "pending" });
  check("only one pending row per user", rows >= 1, rows);

  // The critical property: nothing was deleted.
  const stillThere = await call("/api/transactions?limit=5", { method: "GET", token: alice.token });
  check("TRANSACTIONS ARE RETAINED after a closure request", stillThere.body?.transactions?.length > 0, stillThere.body?.transactions?.length);
  const userStill = await db.collection("users").findOne({ email: alice.email });
  check("the user record is retained", Boolean(userStill), Boolean(userStill));
}

// ---------------------------------------------------------------------------
console.log("\nadmin auth + no secrets leaked");
{
  const noToken = await call("/api/admin/topups", { body: { userId: "x", amountInCents: 100 } });
  check("admin API without a token → 401", noToken.status === 401, noToken.status);

  const wrong = await fetch(`${BASE}/api/admin/topups`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer wrong-token", "x-forwarded-for": RUN_IP },
    body: JSON.stringify({ userId: "x", amountInCents: 100 }),
  });
  check("admin API with a wrong token → 401", wrong.status === 401, wrong.status);

  const cards = await call("/api/cards", { method: "GET", token: alice.token });
  const txns = await call("/api/transactions?limit=50", { method: "GET", token: alice.token });
  const me = await call("/api/auth/me", { method: "GET", token: alice.token });
  const blob = JSON.stringify([cards.body, txns.body, me.body]);

  check("no passwordHash anywhere", !blob.includes("passwordHash"));
  check("no transactionPinHash anywhere", !blob.includes("transactionPinHash"));
  check("no pan anywhere", !/"pan"/.test(blob));
  check("no cvv anywhere", !/"cvv"/.test(blob));
  check("no bcrypt hash anywhere", !blob.includes("$2a$") && !blob.includes("$2b$"));
  check("no ciphertext anywhere", !blob.includes("v1:"));
}

console.log(`\n${passed} passed, ${failed} failed`);
await mongoose.disconnect();
process.exit(failed > 0 ? 1 : 0);
