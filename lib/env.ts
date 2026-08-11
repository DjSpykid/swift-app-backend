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
};
