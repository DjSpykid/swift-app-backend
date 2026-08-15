/**
 * Verifies that an admin logo upload reaches the CUSTOMER side.
 *
 *   node --env-file=.env.local scripts/smoke-banklogos.mjs [baseUrl]
 *
 * The point of the feature is that uploading in /admin/banks changes what the
 * mobile app renders, with no redeploy — so this drives the admin API and then
 * reads the public endpoints back.
 *
 * Needs live CLOUDINARY_* keys and ADMIN_TOKEN. Skips cleanly without them.
 */
import mongoose from "mongoose";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { readFileSync } from "node:fs";

const BASE = process.argv[2] || "http://localhost:3000";
const ADMIN = process.env.ADMIN_TOKEN;
const IMAGE = process.env.LOGO_TEST_IMAGE;

if (!process.env.MONGODB_URI) throw new Error("Set MONGODB_URI.");
if (!ADMIN || !process.env.CLOUDINARY_CLOUD_NAME) {
  console.log("ADMIN_TOKEN or CLOUDINARY_* not set — skipping (not a failure).");
  process.exit(0);
}

let p = 0, f = 0;
const ck = (n, c, d) => { c ? (p++, console.log("  ok   " + n)) : (f++, console.log("  FAIL " + n + " — " + JSON.stringify(d))); };

const IP = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
const SLUG = "gtbank";
const CODE = "058";

await mongoose.connect(process.env.MONGODB_URI);
const db = mongoose.connection.db;

const banks = () => fetch(`${BASE}/api/banks`, { headers: { "x-forwarded-for": IP } }).then((r) => r.json());
const gt = (list) => list.banks.find((b) => b.slug === SLUG);

async function adminUpload(bytes, filename, type) {
  const form = new FormData();
  form.append("file", new File([bytes], filename, { type }));
  const res = await fetch(`${BASE}/api/admin/banks/${SLUG}/logo`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ADMIN}`, "x-forwarded-for": IP },
    body: form,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

// Start clean.
await fetch(`${BASE}/api/admin/banks/${SLUG}/logo`, {
  method: "DELETE",
  headers: { Authorization: `Bearer ${ADMIN}`, "x-forwarded-for": IP },
});

console.log("\nbefore upload — colour fallback");
{
  const before = gt(await banks());
  ck("logoUrl is null with no logo uploaded", before?.logoUrl === null, before?.logoUrl);
  ck("brand colour is still returned for the fallback", /^#[0-9A-F]{6}$/i.test(before?.color ?? ""), before?.color);
}

console.log("\nauthorisation");
{
  const png = readFileSync(IMAGE);
  const form = new FormData();
  form.append("file", new File([png], "l.png", { type: "image/png" }));

  const anon = await fetch(`${BASE}/api/admin/banks/${SLUG}/logo`, { method: "POST", body: form, headers: { "x-forwarded-for": IP } });
  ck("anonymous upload → 401", anon.status === 401, anon.status);

  // A customer token must not work either.
  const email = `logo.${Date.now()}@example.com`;
  await fetch(`${BASE}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-forwarded-for": IP },
    body: JSON.stringify({ fullName: "Logo User", email, phone: "08031234567", password: "supersecret123" }),
  });
  await db.collection("verificationcodes").updateOne(
    { email, purpose: "login", consumedAt: null },
    { $set: { codeHash: await bcrypt.hash("424242", 12), attempts: 0 } },
    { sort: { createdAt: -1 } }
  );
  const v = await (await fetch(`${BASE}/api/auth/verify-code`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-forwarded-for": IP },
    body: JSON.stringify({ email, code: "424242", purpose: "login" }),
  })).json();

  const form2 = new FormData();
  form2.append("file", new File([png], "l.png", { type: "image/png" }));
  const asCustomer = await fetch(`${BASE}/api/admin/banks/${SLUG}/logo`, {
    method: "POST",
    headers: { Authorization: `Bearer ${v.token}`, "x-forwarded-for": IP },
    body: form2,
  });
  ck("a customer token CANNOT upload a logo", asCustomer.status === 401, asCustomer.status);

  await db.collection("users").deleteOne({ email });
}

console.log("\nvalidation");
{
  const txt = await adminUpload(Buffer.from("nope"), "a.txt", "text/plain");
  ck("rejects a non-image → 415", txt.status === 415, txt.status);

  const big = await adminUpload(Buffer.alloc(3 * 1024 * 1024), "big.png", "image/png");
  ck("rejects over 2MB → 413", big.status === 413, big.status);

  const unknown = await fetch(`${BASE}/api/admin/banks/not-a-bank/logo`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ADMIN}`, "x-forwarded-for": IP },
    body: (() => { const fd = new FormData(); fd.append("file", new File([readFileSync(IMAGE)], "l.png", { type: "image/png" })); return fd; })(),
  });
  ck("an unknown bank slug → 404", unknown.status === 404, unknown.status);
}

console.log("\nupload — and it must reach the customer side");
let uploadedUrl;
{
  const res = await adminUpload(readFileSync(IMAGE), "gtbank.png", "image/png");
  ck("admin upload → 201", res.status === 201, res.body);
  uploadedUrl = res.body?.logo?.url;
  ck("returns a Cloudinary URL", /^https:\/\/res\.cloudinary\.com\//.test(uploadedUrl ?? ""), uploadedUrl);

  // THE POINT OF THE FEATURE: visible to customers with no redeploy.
  const after = gt(await banks());
  ck("GET /api/banks now returns the logo", after?.logoUrl === uploadedUrl, after?.logoUrl);

  const img = await fetch(after.logoUrl);
  ck("the URL actually resolves (not a 404)", img.ok, img.status);
  ck("it serves an image", (img.headers.get("content-type") || "").startsWith("image/"), img.headers.get("content-type"));

  ck("stored against the slug in the database", Boolean(await db.collection("banklogos").findOne({ slug: SLUG })));
}

console.log("\nit shows on transactions and beneficiaries too");
{
  const email = `logo2.${Date.now()}@example.com`;
  await fetch(`${BASE}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-forwarded-for": IP },
    body: JSON.stringify({ fullName: "Logo Two", email, phone: "08031234567", password: "supersecret123" }),
  });
  await db.collection("verificationcodes").updateOne(
    { email, purpose: "login", consumedAt: null },
    { $set: { codeHash: await bcrypt.hash("424242", 12), attempts: 0 } },
    { sort: { createdAt: -1 } }
  );
  const v = await (await fetch(`${BASE}/api/auth/verify-code`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-forwarded-for": IP },
    body: JSON.stringify({ email, code: "424242", purpose: "login" }),
  })).json();
  const token = v.token;
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "x-forwarded-for": IP };

  await fetch(`${BASE}/api/pin/set`, { method: "POST", headers: H, body: JSON.stringify({ pin: "8317", password: "supersecret123" }) });
  await fetch(`${BASE}/api/topups`, { method: "POST", headers: H, body: JSON.stringify({ amountInCents: 5_000_000 }) });

  const tx = await (await fetch(`${BASE}/api/transfers`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      accountNumber: "0123456789",
      bankCode: CODE,
      amountInCents: 500_000,
      pin: "8317",
      idempotencyKey: crypto.randomUUID(),
    }),
  })).json();

  ck("a GTBank transfer carries the logo", tx.transaction?.counterpartyLogoUrl === uploadedUrl, tx.transaction?.counterpartyLogoUrl);

  const list = await (await fetch(`${BASE}/api/transactions?limit=5`, { headers: H })).json();
  const row = list.transactions.find((t) => t.counterpartyBankCode === CODE);
  ck("the transaction list carries it", row?.counterpartyLogoUrl === uploadedUrl, row?.counterpartyLogoUrl);

  const bens = await (await fetch(`${BASE}/api/beneficiaries`, { headers: H })).json();
  const ben = bens.beneficiaries.find((b) => b.bankCode === CODE);
  ck("the saved recipient carries it", ben?.bankLogoUrl === uploadedUrl, ben?.bankLogoUrl);

  await db.collection("users").deleteOne({ email });
}

console.log("\nremoval falls back to the colour again");
{
  const del = await fetch(`${BASE}/api/admin/banks/${SLUG}/logo`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${ADMIN}`, "x-forwarded-for": IP },
  });
  ck("DELETE → 200", del.status === 200, del.status);

  const after = gt(await banks());
  ck("logoUrl is null again immediately", after?.logoUrl === null, after?.logoUrl);
  ck("row removed from the database", !(await db.collection("banklogos").findOne({ slug: SLUG })));

  const again = await fetch(`${BASE}/api/admin/banks/${SLUG}/logo`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${ADMIN}`, "x-forwarded-for": IP },
  });
  ck("deleting a missing logo is still a success", again.status === 200, again.status);
}

console.log(`\n${p} passed, ${f} failed`);
await mongoose.disconnect();
process.exit(f > 0 ? 1 : 0);
