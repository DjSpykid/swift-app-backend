function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export const env = {
  get MONGODB_URI() {
    return required("MONGODB_URI");
  },
  get JWT_SECRET() {
    return required("JWT_SECRET");
  },
  get JWT_EXPIRES_IN() {
    return process.env.JWT_EXPIRES_IN || "30d";
  },
  get RESEND_API_KEY() {
    return process.env.RESEND_API_KEY || "";
  },
  get SMTP_HOST() {
    return process.env.SMTP_HOST || "";
  },
  get SMTP_PORT() {
    return Number(process.env.SMTP_PORT || 465);
  },
  get SMTP_USER() {
    return process.env.SMTP_USER || "";
  },
  get SMTP_PASSWORD() {
    return process.env.SMTP_PASSWORD || "";
  },
  get EMAIL_FROM() {
    return process.env.EMAIL_FROM || "SwiftBank <no-reply@example.com>";
  },
  get CORS_ALLOWED_ORIGINS() {
    return process.env.CORS_ALLOWED_ORIGINS || "*";
  },

  /**
   * Encrypts card PANs and CVVs at rest. 32 bytes, base64 or hex.
   * Generate with: openssl rand -base64 32
   *
   * Empty means card issuing refuses rather than storing a PAN in the clear.
   */
  get CARD_ENCRYPTION_KEY() {
    return process.env.CARD_ENCRYPTION_KEY || "";
  },

  /**
   * The admin panel's only credential. Empty means /admin is unavailable —
   * which is the correct default, not a broken one.
   */
  get ADMIN_TOKEN() {
    return process.env.ADMIN_TOKEN || "";
  },

  get CLOUDINARY_CLOUD_NAME() {
    return process.env.CLOUDINARY_CLOUD_NAME || "";
  },
  get CLOUDINARY_API_KEY() {
    return process.env.CLOUDINARY_API_KEY || "";
  },
  get CLOUDINARY_API_SECRET() {
    return process.env.CLOUDINARY_API_SECRET || "";
  },

  /**
   * Where bank logo images live. Derived rather than stored per-bank so the
   * whole set can move to another host by changing one variable.
   *
   * NO DEFAULT, deliberately. Guessing a Cloudinary path produced `logoUrl`
   * values that 404 — and a URL that resolves to nothing is worse than no URL,
   * because the client can't tell "still loading" from "will never load" and
   * never falls back to the bank's brand colour. Empty here means every
   * `logoUrl` comes back null and the fallback engages immediately.
   *
   * Set it once the logos are actually uploaded — see `npm run banks:logos`.
   */
  get BANK_LOGO_BASE_URL() {
    return process.env.BANK_LOGO_BASE_URL || "";
  },
};
