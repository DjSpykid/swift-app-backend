import { requireAdmin } from "@/lib/adminAuth";
import { connectDB } from "@/lib/db";
import { BANKS, invalidateBankLogoCache } from "@/lib/banks";
import {
  ALLOWED_LOGO_TYPES,
  MAX_LOGO_BYTES,
  destroyBankLogo,
  uploadBankLogo,
} from "@/lib/cloudinary";
import { BankLogo } from "@/models/BankLogo";
import { ApiError, json, preflight, withErrorHandling } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const OPTIONS = preflight;

type Ctx = { params: Promise<{ slug: string }> };

const MAX_MB = Math.round(MAX_LOGO_BYTES / (1024 * 1024));

/** Only slugs in the registry — an upload can't invent a bank. */
function knownSlug(slug: string): boolean {
  return BANKS.some((b) => b.slug === slug);
}

export const POST = withErrorHandling<Ctx>(async (req, ctx) => {
  await requireAdmin(req);

  const { slug } = await ctx.params;
  if (!knownSlug(slug)) {
    throw new ApiError("We don't recognise that bank.", 404, "BANK_NOT_FOUND");
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new ApiError("We couldn't read that upload. Please try again.", 400, "INVALID_UPLOAD");
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    throw new ApiError("Please choose a logo to upload.", 400, "NO_FILE");
  }

  if (!(ALLOWED_LOGO_TYPES as readonly string[]).includes(file.type)) {
    throw new ApiError(
      "Please upload a PNG, JPEG, WebP or SVG image.",
      415,
      "UNSUPPORTED_MEDIA_TYPE"
    );
  }

  // Checked on the declared size before buffering, then again on the real byte
  // count — the header is a claim, the length is the fact.
  if (file.size > MAX_LOGO_BYTES) {
    throw new ApiError(`That image is too large. The limit is ${MAX_MB}MB.`, 413, "FILE_TOO_LARGE");
  }
  if (file.size === 0) {
    throw new ApiError("That file is empty. Please choose another image.", 400, "EMPTY_FILE");
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.byteLength > MAX_LOGO_BYTES) {
    throw new ApiError(`That image is too large. The limit is ${MAX_MB}MB.`, 413, "FILE_TOO_LARGE");
  }

  const { url, publicId } = await uploadBankLogo(bytes, slug);

  await connectDB();
  await BankLogo.updateOne(
    { slug },
    { $set: { url, publicId } },
    { upsert: true }
  );

  // Customers must see the new logo on their very next request, not up to a
  // minute later when the cache would have expired on its own.
  invalidateBankLogoCache();

  return json({ logo: { slug, url } }, { status: 201, origin: req.headers.get("origin") });
});

export const DELETE = withErrorHandling<Ctx>(async (req, ctx) => {
  await requireAdmin(req);

  const { slug } = await ctx.params;

  await connectDB();
  const existing = await BankLogo.findOne({ slug });

  if (existing) {
    await destroyBankLogo(existing.publicId);
    await BankLogo.deleteOne({ _id: existing._id });
    invalidateBankLogoCache();
  }

  // Removing a logo that isn't there is a success — the end state is what the
  // caller asked for either way.
  return json({ message: "Logo removed", slug }, { origin: req.headers.get("origin") });
});
