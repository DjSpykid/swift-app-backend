/**
 * Shared money + PIN constants.
 *
 * The mobile client hard-codes the same numbers. If you change one here, change
 * it there in the same commit — a mismatch shows up as the client accepting an
 * amount the server then rejects.
 *
 * Every amount is an integer number of KOBO (the minor unit). ₦100 = 10_000.
 */

/** ₦100.00 */
export const MIN_TRANSFER = 10_000;

/** ₦1,000,000.00 */
export const MAX_TRANSFER = 100_000_000;

/** ₦25.00, charged on external transfers only. */
export const EXTERNAL_TRANSFER_FEE = 2_500;

export const PIN_LENGTH = 4;
export const PIN_MAX_ATTEMPTS = 3;
export const PIN_LOCK_MINUTES = 15;

export const CURRENCY = "NGN" as const;

/**
 * The only place a transfer fee is decided. Callers must never accept a fee
 * from the client — it sends intent, the server decides truth.
 */
export function calculateFee(isInternal: boolean): number {
  return isInternal ? 0 : EXTERNAL_TRANSFER_FEE;
}

/** The client's `Money` shape. `amountInCents` is its name for any minor unit. */
export function money(amountInKobo: number) {
  return { amountInCents: amountInKobo, currency: CURRENCY };
}
