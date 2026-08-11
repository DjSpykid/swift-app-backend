/**
 * Verifies your SMTP settings and optionally sends a real test email.
 *
 *   npm run email:check                 # just verify the login works
 *   npm run email:check you@gmail.com   # verify, then send a test message
 *
 * Reads .env.local (falling back to .env), same as the dev server.
 */
import fs from "node:fs";
import nodemailer from "nodemailer";

const envFile = fs.existsSync(".env.local") ? ".env.local" : ".env";
if (!fs.existsSync(envFile)) {
  console.error(`No ${envFile} found. Copy .env.example to .env.local first.`);
  process.exit(1);
}

// Minimal .env parser — enough for KEY=value and KEY="value with spaces".
for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
  const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (!match) continue;
  const [, key, rawValue] = match;
  process.env[key] ??= rawValue.replace(/^["']|["']$/g, "");
}

const { SMTP_HOST, SMTP_PORT = "465", SMTP_USER, SMTP_PASSWORD, EMAIL_FROM } = process.env;

if (!SMTP_HOST || !SMTP_USER || !SMTP_PASSWORD) {
  console.error(
    `\n${envFile} is missing SMTP settings.\n` +
      `Need: SMTP_HOST, SMTP_USER, SMTP_PASSWORD (SMTP_PORT defaults to 465).\n`
  );
  process.exit(1);
}

if (/\s/.test(SMTP_PASSWORD)) {
  console.error(
    "\nSMTP_PASSWORD contains a space.\n" +
      "Gmail shows app passwords as 4 groups of 4 — remove the spaces, so it's\n" +
      "16 unbroken characters.\n"
  );
  process.exit(1);
}

const port = Number(SMTP_PORT);
console.log(`\nusing ${envFile}`);
console.log(`host   ${SMTP_HOST}:${port} (${port === 465 ? "implicit TLS" : "STARTTLS"})`);
console.log(`user   ${SMTP_USER}`);
console.log(`pass   ${"*".repeat(SMTP_PASSWORD.length)} (${SMTP_PASSWORD.length} chars)\n`);

const transporter = nodemailer.createTransport({
  host: SMTP_HOST,
  port,
  secure: port === 465,
  auth: { user: SMTP_USER, pass: SMTP_PASSWORD },
});

try {
  await transporter.verify();
  console.log("connection + login OK");
} catch (err) {
  console.error(`\nfailed: ${err.message}\n`);
  if (String(err.message).includes("Username and Password not accepted")) {
    console.error(
      "Gmail rejected the login. Almost always one of:\n" +
        "  - you used your normal Gmail password instead of a 16-char app password\n" +
        "  - 2-Step Verification isn't enabled on the account (app passwords need it)\n" +
        "  - the app password was revoked\n" +
        "Create one at https://myaccount.google.com/apppasswords\n"
    );
  }
  process.exit(1);
}

const to = process.argv[2];
if (!to) {
  console.log("\nPass an address to also send a test email:  npm run email:check you@gmail.com\n");
  process.exit(0);
}

const info = await transporter.sendMail({
  from: EMAIL_FROM || SMTP_USER,
  to,
  subject: "123456 is your SwiftBank code",
  text: "This is a test from your SwiftBank backend. If you got this, email works.",
  html: '<p>This is a test from your SwiftBank backend.</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">123456</p>',
});

console.log(`sent to ${to} (id ${info.messageId})`);
console.log("Not in the inbox? Check spam — that's expected from a raw Gmail sender.\n");
