/**
 * Uploads bank logo images to Cloudinary so `GET /api/banks` can return
 * absolute URLs.
 *
 *   1. Put PNG files in ./assets/banks/ named after each bank's slug:
 *      gtbank.png, opay.png, kuda.png, access.png ...
 *      (run this script with no files present to print the exact list)
 *   2. npm run banks:logos
 *
 * The slug is the filename, so `bankLogoUrl()` in lib/banks.ts resolves without
 * storing a URL per bank. Re-running overwrites, so fixing one logo is just
 * replacing the file and running it again.
 *
 * Logos are trademarks of their respective banks — this script uploads files
 * you supply, it does not fetch them from anywhere.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { v2 as cloudinary } from "cloudinary";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = path.join(HERE, "..", "assets", "banks");
const FOLDER = "swiftbank/banks";

// Kept in step with lib/banks.ts by hand — this script runs rarely, and a build
// dependency on the TypeScript source would need a compile step first.
const SLUGS = [
  "swiftbank", "opay", "palmpay", "kuda", "moniepoint",
  "access", "citibank", "ecobank", "fidelity", "firstbank", "fcmb",
  "gtbank", "heritage", "jaiz", "keystone", "polaris", "providus",
  "stanbic", "sterling", "union", "uba", "wema", "zenith",
];

function loadEnv() {
  const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = process.env;
  if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
    console.error(
      "Missing Cloudinary credentials.\n" +
        "Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET in .env.local,\n" +
        "then run:  node --env-file=.env.local scripts/upload-bank-logos.mjs"
    );
    process.exit(1);
  }
  cloudinary.config({
    cloud_name: CLOUDINARY_CLOUD_NAME,
    api_key: CLOUDINARY_API_KEY,
    api_secret: CLOUDINARY_API_SECRET,
    secure: true,
  });
}

async function main() {
  loadEnv();

  let files = [];
  try {
    files = await readdir(ASSETS);
  } catch {
    console.error(`No such directory: ${ASSETS}`);
    console.error(`Create it and add one PNG per slug:\n  ${SLUGS.join(".png\n  ")}.png`);
    process.exit(1);
  }

  const images = files.filter((f) => /\.(png|jpe?g|webp|svg)$/i.test(f));
  if (images.length === 0) {
    console.error(`No images in ${ASSETS}. Expected one per slug:`);
    console.error(`  ${SLUGS.join(".png\n  ")}.png`);
    process.exit(1);
  }

  const uploaded = new Set();

  for (const file of images) {
    const slug = path.basename(file, path.extname(file));

    if (!SLUGS.includes(slug)) {
      console.warn(`  skip  ${file} — "${slug}" is not a known bank slug`);
      continue;
    }

    const bytes = await readFile(path.join(ASSETS, file));

    const result = await cloudinary.uploader.upload(
      `data:image/png;base64,${bytes.toString("base64")}`,
      {
        folder: FOLDER,
        // The public id IS the slug, with no random suffix — lib/banks.ts
        // builds the URL from the slug and never stores what came back.
        public_id: slug,
        overwrite: true,
        invalidate: true,
        format: "png",
        transformation: [
          // Square, transparent-padded, so every logo lands in the client's
          // circular avatar slot at the same size.
          { width: 128, height: 128, crop: "pad", background: "transparent" },
        ],
      }
    );

    uploaded.add(slug);
    console.log(`  ok    ${slug} → ${result.secure_url}`);
  }

  const missing = SLUGS.filter((s) => !uploaded.has(s));
  console.log(`\nUploaded ${uploaded.size}/${SLUGS.length}.`);
  if (missing.length > 0) {
    console.log(`Missing (client falls back to the bank's brand colour): ${missing.join(", ")}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
