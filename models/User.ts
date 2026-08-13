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
export function publicUser(user: Pick<UserDoc, "_id" | "fullName" | "email" | "avatarUrl">) {
  return {
    id: user._id.toString(),
    fullName: user.fullName,
    email: user.email,
    // Always present, null when unset — an absent key and a null one mean the
    // same thing to a person and different things to a client decoder.
    avatarUrl: user.avatarUrl ?? null,
  };
}
