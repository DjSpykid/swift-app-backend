/**
 * Verifies the Cloudinary avatar upload against LIVE credentials.
 *
 *   node --env-file=.env.local scripts/smoke-avatar.mjs [baseUrl]
 *
 * Separate from the other suites because it needs real CLOUDINARY_* keys and
 * makes real network calls. Skips cleanly when they aren't configured.
 */
import mongoose from "mongoose";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { readFileSync } from "node:fs";

const BASE = process.argv[2] || "http://localhost:3000";
const IMAGE = process.env.AVATAR_TEST_IMAGE;
if (!process.env.MONGODB_URI) throw new Error("Set MONGODB_URI.");

if (!process.env.CLOUDINARY_CLOUD_NAME || !process.env.CLOUDINARY_API_KEY) {
  console.log("CLOUDINARY_* not set — skipping (this is not a failure).");
  process.exit(0);
}

let p = 0, f = 0;
const ck = (n, c, d) => { c ? (p++, console.log("  ok   " + n)) : (f++, console.log("  FAIL " + n + " — " + JSON.stringify(d))); };

const IP = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
await mongoose.connect(process.env.MONGODB_URI);
const db = mongoose.connection.db;

const email = `avatar.${Date.now()}@example.com`;
await fetch(`${BASE}/api/auth/signup`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-forwarded-for": IP },
  body: JSON.stringify({ fullName: "Avatar User", email, phone: "08031234567", password: "supersecret123" }),
});
await db.collection("verificationcodes").updateOne(
  { email, purpose: "login", consumedAt: null },
  { $set: { codeHash: await bcrypt.hash("424242", 12), attempts: 0 } },
  { sort: { createdAt: -1 } }
);
const verified = await (await fetch(`${BASE}/api/auth/verify-code`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-forwarded-for": IP },
  body: JSON.stringify({ email, code: "424242", purpose: "login" }),
})).json();
const token = verified.token;

async function upload(bytes, filename, type) {
  const form = new FormData();
  form.append("file", new File([bytes], filename, { type }));
  const res = await fetch(`${BASE}/api/users/avatar`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "x-forwarded-for": IP },
    body: form,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

console.log("\navatar upload — live Cloudinary");
{
  ck("starts with no avatar", verified.user?.avatarUrl === null, verified.user);

  // Wrong type is rejected before any bytes are read.
  const txt = await upload(Buffer.from("not an image"), "a.txt", "text/plain");
  ck("rejects a non-image → 415", txt.status === 415, txt.status);
  ck("uses UNSUPPORTED_MEDIA_TYPE", txt.body?.error?.code === "UNSUPPORTED_MEDIA_TYPE", txt.body?.error);

  // Oversize is rejected on the declared size, before buffering.
  const big = await upload(Buffer.alloc(6 * 1024 * 1024), "big.png", "image/png");
  ck("rejects over 5MB → 413", big.status === 413, big.status);

  const png = readFileSync(IMAGE);
  const ok = await upload(png, "me.png", "image/png");
  ck("uploads a real PNG → 200", ok.status === 200, ok.body);

  const url = ok.body?.user?.avatarUrl;
  ck("returns a Cloudinary URL", /^https:\/\/res\.cloudinary\.com\//.test(url ?? ""), url);
  ck("URL is https", url?.startsWith("https://"), url);

  // The image must actually exist at that URL — the bank-logo bug was exactly
  // this: a plausible URL that resolved to nothing.
  const head = await fetch(url, { method: "GET" });
  ck("the URL actually resolves (not a 404)", head.ok, head.status);
  ck("it serves an image", (head.headers.get("content-type") || "").startsWith("image/"), head.headers.get("content-type"));

  const me = await (await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${token}`, "x-forwarded-for": IP } })).json();
  ck("avatarUrl persists on /auth/me", me.user?.avatarUrl === url, me.user?.avatarUrl);

  // Re-upload overwrites rather than orphaning.
  const again = await upload(png, "me2.png", "image/png");
  ck("re-upload succeeds", again.status === 200, again.status);
  ck("re-upload reuses the same public id", (again.body?.user?.avatarUrl || "").includes(String(verified.user.id)), again.body?.user?.avatarUrl);

  const del = await fetch(`${BASE}/api/users/avatar`, { method: "DELETE", headers: { Authorization: `Bearer ${token}`, "x-forwarded-for": IP } });
  const delBody = await del.json();
  ck("DELETE → 200", del.status === 200, del.status);
  ck("avatarUrl cleared to null", delBody.user?.avatarUrl === null, delBody.user);
}

await db.collection("users").deleteOne({ email });
console.log(`\n${p} passed, ${f} failed`);
await mongoose.disconnect();
process.exit(f > 0 ? 1 : 0);
