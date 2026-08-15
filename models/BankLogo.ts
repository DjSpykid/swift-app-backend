import mongoose, { Schema, type Model, type InferSchemaType } from "mongoose";

/**
 * A bank logo an admin uploaded.
 *
 * Stored in the database rather than derived from `BANK_LOGO_BASE_URL` alone,
 * because an upload has to be visible to customers immediately. Deriving the URL
 * from an environment variable means a new logo needs a redeploy, which makes
 * "upload a logo" an engineering task instead of an ops one.
 *
 * The env variable still works as a fallback for a whole set of logos hosted
 * elsewhere — see `bankLogoUrl` in lib/banks.ts for the precedence.
 */
const bankLogoSchema = new Schema(
  {
    /** The bank's stable key from the registry. Renaming a bank can't orphan it. */
    slug: { type: String, required: true, unique: true, trim: true, lowercase: true },
    url: { type: String, required: true, trim: true },
    /** Kept so the image can be removed from Cloudinary when the row is deleted. */
    publicId: { type: String, required: true, trim: true },
  },
  { timestamps: true }
);

export type BankLogoDoc = InferSchemaType<typeof bankLogoSchema> & {
  _id: mongoose.Types.ObjectId;
  updatedAt: Date;
};

export const BankLogo: Model<BankLogoDoc> =
  (mongoose.models.BankLogo as Model<BankLogoDoc>) ||
  mongoose.model<BankLogoDoc>("BankLogo", bankLogoSchema);
