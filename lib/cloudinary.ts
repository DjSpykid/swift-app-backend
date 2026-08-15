import { v2 as cloudinary } from "cloudinary";
import { env } from "./env";
import { ApiError } from "./http";

/**
 * The only place image storage is touched.
 *
 * Route handlers never import the Cloudinary SDK — they call `uploadAvatar` and
 * `destroyAvatar`. Moving to S3 or UploadThing later is a rewrite of this file
 * and nothing else.
 */

export const MAX_AVATAR_BYTES = 5 * 1024 * 1024; // 5MB

export const ALLOWED_AVATAR_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

const AVATAR_FOLDER = "swiftbank/avatars";

let configured = false;

function client() {
  if (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) {
    throw new ApiError(
      "Photo uploads aren't available right now. Please try again later.",
      503,
      "UPLOADS_UNAVAILABLE"
    );
  }

  if (!configured) {
    cloudinary.config({
      cloud_name: env.CLOUDINARY_CLOUD_NAME,
      api_key: env.CLOUDINARY_API_KEY,
      api_secret: env.CLOUDINARY_API_SECRET,
      secure: true,
    });
    configured = true;
  }

  return cloudinary;
}

export type UploadedAvatar = { url: string; publicId: string };

/**
 * Uploads an avatar and returns its secure URL.
 *
 * The transform is applied at upload (`eager` would defer it) so the URL we
 * store already points at a finished 400×400 image. The client never receives a
 * 4MB original to downscale on a phone.
 *
 * `g_face` centres the crop on a detected face and falls back to the image
 * centre when it finds none, so a portrait doesn't get cropped to a forehead.
 */
export async function uploadAvatar(
  bytes: Buffer,
  userId: string
): Promise<UploadedAvatar> {
  const api = client();

  const result = await new Promise<{ secure_url: string; public_id: string }>(
    (resolve, reject) => {
      const stream = api.uploader.upload_stream(
        {
          folder: AVATAR_FOLDER,
          // Deterministic id keyed to the user, so re-uploading overwrites the
          // previous avatar instead of orphaning it in the account.
          public_id: userId,
          overwrite: true,
          invalidate: true,
          resource_type: "image",
          transformation: [
            // 512×512 square. A phone camera sends a 4MB photo for what the app
            // renders in a 44pt circle, so the resize happens once here rather
            // than on every device that ever loads it.
            { width: 512, height: 512, crop: "fill", gravity: "face" },
            { quality: "auto", fetch_format: "auto" },
          ],
        },
        (error, uploaded) => {
          if (error || !uploaded) {
            reject(error ?? new Error("Cloudinary returned no result"));
            return;
          }
          resolve({ secure_url: uploaded.secure_url, public_id: uploaded.public_id });
        }
      );

      stream.end(bytes);
    }
  );

  return { url: result.secure_url, publicId: result.public_id };
}

const BANK_LOGO_FOLDER = "swiftbank/banks";

export const ALLOWED_LOGO_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/svg+xml",
] as const;

export const MAX_LOGO_BYTES = 2 * 1024 * 1024; // 2MB — a logo has no business being larger

/**
 * Uploads a bank logo.
 *
 * Padded rather than cropped to a square: a bank's mark is usually wider than
 * it is tall, and `crop: "fill"` would slice the ends off a wordmark. Padding
 * keeps the whole logo and centres it in the circle the client draws.
 *
 * The background is transparent so the same asset sits correctly on the app's
 * light and dark themes.
 */
export async function uploadBankLogo(
  bytes: Buffer,
  slug: string
): Promise<UploadedAvatar> {
  const api = client();

  const result = await new Promise<{ secure_url: string; public_id: string }>(
    (resolve, reject) => {
      const stream = api.uploader.upload_stream(
        {
          folder: BANK_LOGO_FOLDER,
          // The slug IS the public id, so re-uploading replaces the logo
          // instead of orphaning the old one.
          public_id: slug,
          overwrite: true,
          invalidate: true,
          resource_type: "image",
          format: "png",
          transformation: [
            { width: 256, height: 256, crop: "pad", background: "transparent" },
            { quality: "auto" },
          ],
        },
        (error, uploaded) => {
          if (error || !uploaded) {
            reject(error ?? new Error("Cloudinary returned no result"));
            return;
          }
          resolve({ secure_url: uploaded.secure_url, public_id: uploaded.public_id });
        }
      );

      stream.end(bytes);
    }
  );

  return { url: result.secure_url, publicId: result.public_id };
}

/** Removes a bank logo image. */
export async function destroyBankLogo(publicId: string): Promise<void> {
  try {
    await client().uploader.destroy(publicId, { invalidate: true });
  } catch (err) {
    // The database row is the source of truth for whether a logo exists. A
    // leftover file is a storage cost, not something the operator should see.
    console.error("[cloudinary] bank logo destroy failed:", err);
  }
}

/** Removes the stored avatar. Safe to call when there isn't one. */
export async function destroyAvatar(userId: string): Promise<void> {
  try {
    await client().uploader.destroy(`${AVATAR_FOLDER}/${userId}`, { invalidate: true });
  } catch (err) {
    // The database field is the source of truth for whether a user has an
    // avatar. A leftover file in Cloudinary is a storage cost, not a bug the
    // user should see — so this never fails the request.
    console.error("[cloudinary] destroy failed:", err);
  }
}
