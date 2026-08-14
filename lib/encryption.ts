import crypto from "node:crypto";
import { env } from "./env";

/**
 * Reversible encryption for card numbers and CVVs.
 *
 * These are the one kind of secret in the system that CANNOT be hashed. A
 * password is only ever compared, so bcrypt is right for it. A PAN has to be
 * shown back to the cardholder when they tap "view card details", so it must be
 * recoverable — which means encryption, and means the key is the only thing
 * standing between a database dump and live card numbers.
 *
 * AES-256-GCM rather than AES-CBC: GCM is authenticated, so tampering with the
 * stored ciphertext is detected on decrypt instead of silently yielding
 * different plaintext.
 */

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12; // 96 bits, the size GCM is specified for
const KEY_BYTES = 32; // AES-256

let cachedKey: Buffer | null = null;

function key(): Buffer {
  if (cachedKey) return cachedKey;

  const raw = env.CARD_ENCRYPTION_KEY;
  if (!raw) {
    throw new Error(
      "CARD_ENCRYPTION_KEY is not set. Generate one with: openssl rand -base64 32"
    );
  }

  // Accept base64 or hex, so whichever way the key was generated works.
  const decoded = /^[0-9a-f]{64}$/i.test(raw)
    ? Buffer.from(raw, "hex")
    : Buffer.from(raw, "base64");

  if (decoded.length !== KEY_BYTES) {
    throw new Error(
      `CARD_ENCRYPTION_KEY must decode to ${KEY_BYTES} bytes, got ${decoded.length}. ` +
        "Generate one with: openssl rand -base64 32"
    );
  }

  cachedKey = decoded;
  return cachedKey;
}

/**
 * Returns `v1:iv:tag:ciphertext`, all base64.
 *
 * The version prefix is there so the key can be rotated later without guessing
 * how any given row was written — a `v2` reader knows exactly what it's looking
 * at, and old rows stay readable until they're re-encrypted.
 *
 * A fresh random IV per call is mandatory, not optional: reusing an IV under
 * the same key in GCM leaks the plaintext relationship between the two
 * messages, and here that would mean two cards with related numbers.
 */
export function encrypt(plaintext: string): string {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key(), iv);

  const enciphered = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    "v1",
    iv.toString("base64"),
    tag.toString("base64"),
    enciphered.toString("base64"),
  ].join(":");
}

export function decrypt(payload: string): string {
  const [version, iv, tag, ciphertext] = payload.split(":");

  if (version !== "v1" || !iv || !tag || !ciphertext) {
    throw new Error("Malformed ciphertext");
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, key(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));

  // Throws if the tag doesn't verify — i.e. if the stored value was altered.
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

/** Whether card issuing is available. Checked before a route promises a card. */
export function encryptionConfigured(): boolean {
  try {
    key();
    return true;
  } catch {
    return false;
  }
}
