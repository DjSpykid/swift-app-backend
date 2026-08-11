import mongoose, { Schema, type Model, type InferSchemaType } from "mongoose";

/**
 * One fixed window of request counts, keyed by "<endpoint>:<ip>".
 *
 * This lives in the database rather than in process memory because serverless
 * platforms run many short-lived instances — an in-memory counter would be
 * per-instance and reset constantly, so the limit wouldn't really hold.
 */
const rateLimitSchema = new Schema({
  key: { type: String, required: true, unique: true },
  count: { type: Number, required: true, default: 0 },
  expiresAt: { type: Date, required: true },
});

// TTL index reaps finished windows; reads check expiresAt directly, since the
// reaper only runs about once a minute.
rateLimitSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type RateLimitDoc = InferSchemaType<typeof rateLimitSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const RateLimit: Model<RateLimitDoc> =
  (mongoose.models.RateLimit as Model<RateLimitDoc>) ||
  mongoose.model<RateLimitDoc>("RateLimit", rateLimitSchema);
