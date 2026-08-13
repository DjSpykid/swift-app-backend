import bcrypt from "bcryptjs";
import { User, type UserDocument } from "@/models/User";
import { ApiError } from "./http";
import { PIN_LENGTH, PIN_LOCK_MINUTES, PIN_MAX_ATTEMPTS } from "./config";
import { notify, pinLockedNotification } from "./notifications";

const BCRYPT_ROUNDS = 12;

// Deliberately identical whether the PIN was wrong, or wrong-and-nearly-locked.
// "1 attempt remaining" tells an attacker exactly how much room they have.
const INCORRECT_PIN = "Incorrect PIN";

export function hashPin(pin: string): Promise<string> {
  return bcrypt.hash(pin, BCRYPT_ROUNDS);
}

/**
 * Rejects PINs that are trivially guessable. An attacker with three attempts
 * will try 1234, 0000 and 1111 first, so those three guesses would otherwise
 * cover a meaningful share of real users.
 */
export function isWeakPin(pin: string): boolean {
  if (/^(\d)\1*$/.test(pin)) return true; // 0000, 1111...

  const digits = pin.split("").map(Number);
  const ascending = digits.every((d, i) => i === 0 || d === (digits[i - 1]! + 1) % 10);
  const descending = digits.every((d, i) => i === 0 || d === (digits[i - 1]! + 9) % 10);
  return ascending || descending; // 1234, 4321, 9012...
}

function lockedError(lockedUntil: Date): ApiError {
  return new ApiError(
    "Too many incorrect PIN attempts. Please try again later.",
    423,
    "PIN_LOCKED",
    { lockedUntil: lockedUntil.toISOString() }
  );
}

/**
 * Verifies the transaction PIN, applying attempt counting and lockout.
 *
 * Throws on failure and returns nothing on success, so a caller can't
 * accidentally treat a falsy return as "verified".
 */
export async function verifyPin(user: UserDocument, pin: string): Promise<void> {
  // pinLockedUntil/pinAttempts may be absent if the caller loaded the user
  // without them; transactionPinHash is select:false so it needs an explicit read.
  const withHash = await User.findById(user._id).select(
    "+transactionPinHash pinAttempts pinLockedUntil"
  );

  if (!withHash?.transactionPinHash) {
    throw new ApiError(
      "Please set up your transaction PIN first.",
      403,
      "PIN_NOT_SET"
    );
  }

  const now = new Date();
  if (withHash.pinLockedUntil && withHash.pinLockedUntil > now) {
    throw lockedError(withHash.pinLockedUntil);
  }

  const ok = await bcrypt.compare(pin, withHash.transactionPinHash);

  if (!ok) {
    // A lock that has expired starts the count over rather than resuming at 2.
    const priorAttempts = withHash.pinLockedUntil && withHash.pinLockedUntil <= now
      ? 0
      : withHash.pinAttempts ?? 0;
    const attempts = priorAttempts + 1;

    if (attempts >= PIN_MAX_ATTEMPTS) {
      const lockedUntil = new Date(now.getTime() + PIN_LOCK_MINUTES * 60 * 1000);
      await User.updateOne(
        { _id: withHash._id },
        { $set: { pinAttempts: attempts, pinLockedUntil: lockedUntil } }
      );
      // Three wrong PINs is the clearest sign of someone else holding the
      // phone, so it's worth telling the owner even though they may be the one
      // who mistyped.
      await notify({ userId: withHash._id, ...pinLockedNotification(lockedUntil) });
      throw lockedError(lockedUntil);
    }

    await User.updateOne(
      { _id: withHash._id },
      { $set: { pinAttempts: attempts }, $unset: { pinLockedUntil: "" } }
    );
    throw new ApiError(INCORRECT_PIN, 401, "INVALID_PIN");
  }

  // Success clears the slate, so three wrong attempts spread over months don't
  // eventually lock someone out.
  if (withHash.pinAttempts || withHash.pinLockedUntil) {
    await User.updateOne(
      { _id: withHash._id },
      { $set: { pinAttempts: 0 }, $unset: { pinLockedUntil: "" } }
    );
  }
}

export function pinLength(): number {
  return PIN_LENGTH;
}
