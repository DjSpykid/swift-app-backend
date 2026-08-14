import crypto from "node:crypto";

/**
 * Card number generation.
 *
 * These are SIMULATED cards — the BINs below are test ranges, no network is
 * ever contacted, and nothing here can be used to charge anyone. What the
 * numbers do have to be is *structurally* valid, because the mobile app formats
 * and validates them the same way a real payment form would.
 */

/** Test BINs. Mastercard numbers begin 51–55 or 2221–2720; Visa begin 4. */
export const BINS = {
  mastercard: "5399",
  visa: "4539",
} as const;

export type CardScheme = keyof typeof BINS;

const PAN_LENGTH = 16;

/**
 * The Luhn check digit for a partial number.
 *
 * Luhn is the checksum every payment system runs before it does anything else:
 * double every second digit from the right, subtract 9 from any result over 9,
 * sum the lot, and a valid number is divisible by 10. It catches single-digit
 * typos and most transpositions, which is why a mistyped card number is
 * rejected instantly rather than after a round trip to the bank.
 */
function luhnCheckDigit(partial: string): number {
  let sum = 0;
  // The check digit will sit at the end, so the rightmost digit of `partial`
  // occupies an even position counting from the right of the finished number.
  let double = true;

  for (let i = partial.length - 1; i >= 0; i--) {
    let digit = partial.charCodeAt(i) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }

  return (10 - (sum % 10)) % 10;
}

/** Validates a full PAN against its own check digit. */
export function isValidLuhn(pan: string): boolean {
  if (!/^\d+$/.test(pan)) return false;
  const body = pan.slice(0, -1);
  const check = pan.charCodeAt(pan.length - 1) - 48;
  return luhnCheckDigit(body) === check;
}

/** A 16-digit PAN on the scheme's test BIN, ending in a valid check digit. */
export function generatePan(scheme: CardScheme): string {
  const bin = BINS[scheme];
  const randomLength = PAN_LENGTH - bin.length - 1;

  let middle = "";
  // crypto.randomInt rather than Math.random: a predictable card number is a
  // card number someone else can guess.
  for (let i = 0; i < randomLength; i++) middle += crypto.randomInt(0, 10);

  const partial = `${bin}${middle}`;
  return `${partial}${luhnCheckDigit(partial)}`;
}

/** Three digits, zero-padded — `047` is a real CVV and `47` is not. */
export function generateCvv(): string {
  return crypto.randomInt(0, 1000).toString().padStart(3, "0");
}

/** Cards run to the last day of the month four years out. */
export function expiryFromNow(issuedAt = new Date()) {
  return {
    expiryMonth: issuedAt.getMonth() + 1, // getMonth() is 0-indexed
    expiryYear: issuedAt.getFullYear() + 4,
  };
}

/** `["••••","••••","••••","4821"]` — the shape the card face renders. */
export function maskedGroups(last4: string): string[] {
  return ["••••", "••••", "••••", last4];
}

/** Formats a PAN for display: `5399 1234 5678 9010`. */
export function formatPan(pan: string): string {
  return pan.replace(/(.{4})/g, "$1 ").trim();
}
