import { requireAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/rateLimit";
import {
  ALLOWED_AVATAR_TYPES,
  MAX_AVATAR_BYTES,
  destroyAvatar,
  uploadAvatar,
} from "@/lib/cloudinary";
import { User, publicUser } from "@/models/User";
import { ApiError, json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

const MAX_MB = Math.round(MAX_AVATAR_BYTES / (1024 * 1024));

function isAllowedType(type: string): boolean {
  return (ALLOWED_AVATAR_TYPES as readonly string[]).includes(type);
}

export const POST = withErrorHandling(async (req) => {
  const user = await requireAuth(req);
  // Uploads cost storage and bandwidth, so they get a tighter budget than reads.
  await rateLimit(req, { name: "avatar-upload", limit: 10, windowMs: 15 * 60 * 1000 });

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new ApiError("We couldn't read that upload. Please try again.", 400, "INVALID_UPLOAD");
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    throw new ApiError("Please choose a photo to upload.", 400, "NO_FILE");
  }

  /**
   * Type and size are both checked BEFORE the bytes are read into memory.
   *
   * `file.size` comes from the multipart headers, so rejecting on it costs
   * nothing — whereas buffering a 500MB upload first and then measuring it is
   * how a single request exhausts a serverless function's memory.
   */
  if (!isAllowedType(file.type)) {
    throw new ApiError(
      "Please upload a JPEG, PNG or WebP image.",
      415,
      "UNSUPPORTED_MEDIA_TYPE"
    );
  }

  if (file.size > MAX_AVATAR_BYTES) {
    throw new ApiError(`That photo is too large. The limit is ${MAX_MB}MB.`, 413, "FILE_TOO_LARGE");
  }

  if (file.size === 0) {
    throw new ApiError("That file is empty. Please choose another photo.", 400, "EMPTY_FILE");
  }

  const bytes = Buffer.from(await file.arrayBuffer());

  // Re-checked after buffering: `file.size` is a claim made by the client's
  // multipart headers, and the actual byte count is the fact.
  if (bytes.byteLength > MAX_AVATAR_BYTES) {
    throw new ApiError(`That photo is too large. The limit is ${MAX_MB}MB.`, 413, "FILE_TOO_LARGE");
  }

  const { url } = await uploadAvatar(bytes, user._id.toString());

  const updated = await User.findByIdAndUpdate(
    user._id,
    { $set: { avatarUrl: url } },
    { new: true }
  );

  return json({ user: publicUser(updated ?? user) }, { origin: req.headers.get("origin") });
});

export const DELETE = withErrorHandling(async (req) => {
  const user = await requireAuth(req);

  await destroyAvatar(user._id.toString());

  // Unset rather than set-to-null, so the field is simply absent — `publicUser`
  // normalises both to null on the way out.
  const updated = await User.findByIdAndUpdate(
    user._id,
    { $unset: { avatarUrl: "" } },
    { new: true }
  );

  return json({ user: publicUser(updated ?? user) }, { origin: req.headers.get("origin") });
});
