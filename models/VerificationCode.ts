import mongoose, { Schema, type Model, type InferSchemaType } from "mongoose";

export const CODE_PURPOSES = ["login", "reset"] as const;
export type CodePurpose = (typeof CODE_PURPOSES)[number];

const verificationCodeSchema = new Schema(
  {
    email: { type: String, required: true, lowercase: true, trim: true, index: true },
    codeHash: { type: String, required: true },
    purpose: { type: String, required: true, enum: CODE_PURPOSES },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    consumedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// Lookup path for "newest live code for this email + purpose".
verificationCodeSchema.index({ email: 1, purpose: 1, createdAt: -1 });

// TTL index: Mongo reaps documents once expiresAt passes. This is cleanup only —
// every read still checks expiresAt explicitly, since the reaper runs ~1/minute.
verificationCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type VerificationCodeDoc = InferSchemaType<typeof verificationCodeSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const VerificationCode: Model<VerificationCodeDoc> =
  (mongoose.models.VerificationCode as Model<VerificationCodeDoc>) ||
  mongoose.model<VerificationCodeDoc>("VerificationCode", verificationCodeSchema);
