/**
 * End-to-end smoke test against a running dev server.
 *
 *   node scripts/smoke.mjs [baseUrl]
 *
 * Verification codes are read straight from the database, which is exactly what
 * the dev-mode console logger would show you.
 */
import mongoose from "mongoose";

const BASE = process.argv[2] || "http://localhost:3000";
const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) throw new Error("Set MONGODB_URI to the same value the server uses.");

const email = `smoke.${Date.now()}@example.com`;
const password = "supersecret123";

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.log(`  FAIL ${name}${detail ? ` — ${JSON.stringify(detail)}` : ""}`);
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

// The plain code is never stored, so mint a known one by overwriting the hash.
async function plantCode(targetEmail, purpose, code = "123456") {
  const bcrypt = (await import("bcryptjs")).default;
  const codes = mongoose.connection.collection("verificationcodes");
  const doc = await codes.findOne(
    { email: targetEmail, purpose, consumedAt: null },
    { sort: { createdAt: -1 } }
  );
  if (!doc) return null;
  await codes.updateOne({ _id: doc._id }, { $set: { codeHash: await bcrypt.hash(code, 10) } });
  return code;
}

await mongoose.connect(MONGODB_URI);

console.log(`\nsmoke test → ${BASE}\nuser: ${email}\n`);

console.log("signup");
const signup = await call("/api/auth/signup", { body: { fullName: "Smoke Test", email, password } });
check("returns 201", signup.status === 201, signup);
check("returns no token", !signup.body?.token, signup.body);
check("says code sent", signup.body?.message === "Verification code sent", signup.body);

const dup = await call("/api/auth/signup", { body: { fullName: "Smoke Test", email, password } });
check("duplicate email → 409", dup.status === 409, dup);

const shortPw = await call("/api/auth/signup", {
  body: { fullName: "Smoke Test", email: `x.${email}`, password: "short" },
});
check("password under 8 chars → 400", shortPw.status === 400, shortPw);

console.log("\nverify-code (login)");
const wrongCode = await call("/api/auth/verify-code", { body: { email, code: "000000", purpose: "login" } });
check("wrong code → 400", wrongCode.status === 400, wrongCode);

const loginCode = await plantCode(email, "login");
check("a login code exists in db", loginCode !== null);

const verified = await call("/api/auth/verify-code", { body: { email, code: loginCode, purpose: "login" }});
check("correct code → 200", verified.status === 200, verified);
check("returns a token", typeof verified.body?.token === "string", verified.body);
check("returns user id/name/email", !!verified.body?.user?.id && !!verified.body?.user?.email, verified.body);
check("never returns passwordHash", !JSON.stringify(verified.body ?? {}).includes("passwordHash"));

const token = verified.body?.token;

const replay = await call("/api/auth/verify-code", { body: { email, code: loginCode, purpose: "login" } });
check("code is single-use (replay rejected)", replay.status !== 200, replay);

console.log("\nme");
const me = await call("/api/auth/me", { method: "GET", token });
check("valid token → 200", me.status === 200, me);
check("returns the right user", me.body?.user?.email === email, me.body);

const noAuth = await call("/api/auth/me", { method: "GET" });
check("no token → 401", noAuth.status === 401, noAuth);

const badAuth = await call("/api/auth/me", { method: "GET", token: "not-a-jwt" });
check("garbage token → 401", badAuth.status === 401, badAuth);

console.log("\nlogin");
const login = await call("/api/auth/login", { body: { email, password } });
check("correct password → 200", login.status === 200, login);
check("returns no token yet (2FA)", !login.body?.token, login.body);

const badPw = await call("/api/auth/login", { body: { email, password: "wrongpassword" } });
check("wrong password → 401", badPw.status === 401, badPw);
check("generic message", badPw.body?.error?.message === "Invalid email or password", badPw.body);

const noUser = await call("/api/auth/login", { body: { email: "nobody@example.com", password } });
check("unknown email → same 401", noUser.status === 401, noUser);
check("same generic message (no user enumeration)",
  noUser.body?.error?.message === badPw.body?.error?.message, noUser.body);

console.log("\nresend-code cooldown");
const resend = await call("/api/auth/resend-code", { body: { email, purpose: "login" } });
check("immediate resend → 429", resend.status === 429, resend);
check("includes retryAfterSeconds", typeof resend.body?.retryAfterSeconds === "number", resend.body);

console.log("\nforgot-password / reset-password");
const forgotUnknown = await call("/api/auth/forgot-password", { body: { email: "nobody@example.com" } });
check("unknown email → 200", forgotUnknown.status === 200, forgotUnknown);

const forgot = await call("/api/auth/forgot-password", { body: { email } });
check("known email → 200", forgot.status === 200, forgot);
check("identical body for both (no enumeration)",
  JSON.stringify(forgot.body) === JSON.stringify(forgotUnknown.body), forgot.body);

const resetCode = await plantCode(email, "reset", "654321");
check("a reset code exists in db", resetCode !== null);

const resetVerify = await call("/api/auth/verify-code", { body: { email, code: resetCode, purpose: "reset" } });
check("verify reset code → 200", resetVerify.status === 200, resetVerify);
check("returns resetToken, not a session token",
  typeof resetVerify.body?.resetToken === "string" && !resetVerify.body?.token, resetVerify.body);

const resetToken = resetVerify.body?.resetToken;

const crossUse = await call("/api/auth/me", { method: "GET", token: resetToken });
check("reset token rejected by /me (single-purpose)", crossUse.status === 401, crossUse);

const newPassword = "brandnewpass456";
const reset = await call("/api/auth/reset-password", { body: { password: newPassword }, token: resetToken });
check("reset with reset token → 200", reset.status === 200, reset);

const accessOnReset = await call("/api/auth/reset-password", { body: { password: newPassword }, token });
check("access token rejected by reset-password", accessOnReset.status === 401, accessOnReset);

const oldPw = await call("/api/auth/login", { body: { email, password } });
check("old password no longer works", oldPw.status === 401, oldPw);

const newPw = await call("/api/auth/login", { body: { email, password: newPassword } });
check("new password works", newPw.status === 200, newPw);

console.log(`\n${passed} passed, ${failed} failed\n`);
await mongoose.disconnect();
process.exit(failed === 0 ? 0 : 1);
