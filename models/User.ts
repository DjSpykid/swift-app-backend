import mongoose, { Schema, type Model, type InferSchemaType } from "mongoose";

const userSchema = new Schema(
  {
    fullName: { type: String, required: true, trim: true, minlength: 2, maxlength: 100 },
    email: {
      type: String,
      required: true,
      // `unique` creates the index; a separate `index: true` would duplicate it.
      unique: true,
      lowercase: true,
      trim: true,
    },
    // Never selected by default, so it can't leak through a stray `.find()`.
    passwordHash: { type: String, required: true, select: false },
    /**
     * Nigerian mobile number, stored as the user typed it (`0803…`).
     *
     * Not unique: one person legitimately opens an account for a dependant on
     * the same number, and a unique index here would block that with an error
     * they can do nothing about. Optional because accounts created before this
     * field existed don't have one.
     */
    phone: { type: String, trim: true },
    /**
     * True when the number was BACKFILLED, not given by the user.
     *
     * Accounts created before signup collected a phone number were assigned a
     * generated one so every account has the field. But a generated number is a
     * plausible Nigerian number that belongs to someone else, and the app
     * pre-fills "buy airtime for myself" from this field — so the client has to
     * be able to tell "they told us this" from "we made it up", and prompt for
     * the real one before spending money on it.
     *
     * Cleared the moment the user sets their own.
     */
    phonePlaceholder: { type: Boolean, default: false },
    isVerified: { type: Boolean, default: false },
    // Same treatment as passwordHash: a 4-digit PIN has only 10k possibilities,
    // so leaking the hash would be worth brute-forcing offline.
    transactionPinHash: { type: String, select: false },
    pinAttempts: { type: Number, default: 0 },
    pinLockedUntil: { type: Date },
    avatarUrl: { type: String },
  },
  { timestamps: true }
);

export type UserDoc = InferSchemaType<typeof userSchema> & { _id: mongoose.Types.ObjectId };

/** A user loaded from the DB — has `.save()` and the other document methods. */
export type UserDocument = mongoose.HydratedDocument<UserDoc>;

export const User: Model<UserDoc> =
  (mongoose.models.User as Model<UserDoc>) ||
  mongoose.model<UserDoc>("User", userSchema);

/** The only shape of a user any endpoint is allowed to return. */
export function publicUser(
  user: Pick<
    UserDoc,
    "_id" | "fullName" | "email" | "avatarUrl" | "phone" | "phonePlaceholder"
  >
) {
  return {
    id: user._id.toString(),
    fullName: user.fullName,
    email: user.email,
    // The app pre-fills "buy airtime for myself" from this.
    phone: user.phone ?? null,
    // ...but only silently when this is false. A backfilled number belongs to
    // someone else, so the client confirms it before spending money on it.
    phonePlaceholder: user.phonePlaceholder === true,
    // Always present, null when unset — an absent key and a null one mean the
    // same thing to a person and different things to a client decoder.
    avatarUrl: user.avatarUrl ?? null,
  };
}
