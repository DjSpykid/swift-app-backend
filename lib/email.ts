import nodemailer, { type Transporter } from "nodemailer";
import { Resend } from "resend";
import { env } from "./env";
import type { CodePurpose } from "@/models/VerificationCode";

export type SendEmailArgs = {
  to: string;
  subject: string;
  html: string;
  text: string;
};

/**
 * Which transport is active is decided by which credentials are present, so
 * there's no separate provider switch to keep in sync with the secrets:
 *
 *   SMTP_HOST + SMTP_USER + SMTP_PASSWORD  -> smtp    (your own mailbox)
 *   RESEND_API_KEY                         -> resend
 *   neither                                -> console (codes print to terminal)
 */
export type EmailTransport = "smtp" | "resend" | "console";

export function activeTransport(): EmailTransport {
  if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASSWORD) return "smtp";
  if (env.RESEND_API_KEY) return "resend";
  return "console";
}

let resend: Resend | null = null;
let transporter: Transporter | null = null;

function getTransporter(): Transporter {
  // Reused across requests — creating one per email would open a new TLS
  // connection every time and get you throttled quickly.
  transporter ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    // 465 is implicit TLS; 587 starts plaintext and upgrades via STARTTLS.
    secure: env.SMTP_PORT === 465,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD },
  });
  return transporter;
}

/**
 * The single place email leaves this app. To add a provider (SES, Postmark),
 * add a branch here — no route handler references a provider.
 */
export async function sendEmail({ to, subject, html, text }: SendEmailArgs): Promise<void> {
  try {
    switch (activeTransport()) {
      case "smtp": {
        await getTransporter().sendMail({
          // Gmail rewrites From to the authenticated account anyway, so the
          // display name is the only part of EMAIL_FROM it will honour.
          from: env.EMAIL_FROM,
          to,
          subject,
          html,
          text,
        });
        return;
      }

      case "resend": {
        resend ??= new Resend(env.RESEND_API_KEY);
        const { error } = await resend.emails.send({
          from: env.EMAIL_FROM,
          to,
          subject,
          html,
          text,
        });
        if (error) throw new Error(JSON.stringify(error));
        return;
      }

      default: {
        console.log(`\n[email:dev] to=${to}\n[email:dev] subject=${subject}\n${text}\n`);
        return;
      }
    }
  } catch (err) {
    // Logged and swallowed on purpose: a provider outage must not tell the
    // caller whether an address is registered, and must not fail a request
    // whose database work already succeeded.
    console.error("[email] send failed:", err);
  }
}

/** Verifies the SMTP credentials and connection. Used by `npm run email:check`. */
export async function verifyEmailConfig(): Promise<void> {
  const transport = activeTransport();
  if (transport !== "smtp") {
    throw new Error(`Active transport is "${transport}", not smtp — nothing to verify.`);
  }
  await getTransporter().verify();
}

export async function sendVerificationCodeEmail(
  to: string,
  code: string,
  purpose: CodePurpose
): Promise<void> {
  const heading = purpose === "reset" ? "Reset your password" : "Confirm it's you";
  const blurb =
    purpose === "reset"
      ? "Use this code to reset your SwiftBank password."
      : "Use this code to finish signing in to SwiftBank.";

  const text = `${heading}\n\n${blurb}\n\nYour code is ${code}\n\nIt expires in 10 minutes. If you didn't request it, you can ignore this email.`;

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111827">
    <table role="presentation" style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px">
      <tr><td>
        <h1 style="margin:0 0 8px;font-size:20px">${heading}</h1>
        <p style="margin:0 0 24px;font-size:15px;line-height:1.5;color:#4b5563">${blurb}</p>
        <div style="font-size:32px;font-weight:700;letter-spacing:8px;text-align:center;padding:16px;background:#f4f5f7;border-radius:8px">${code}</div>
        <p style="margin:24px 0 0;font-size:13px;line-height:1.5;color:#6b7280">
          This code expires in 10 minutes. If you didn't request it, you can safely ignore this email.
        </p>
      </td></tr>
    </table>
  </body>
</html>`;

  await sendEmail({ to, subject: `${code} is your SwiftBank code`, html, text });
}
