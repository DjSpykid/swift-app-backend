import { env } from "./env";

/**
 * The bank registry.
 *
 * Static rather than fetched: a real deployment would pull this from the
 * transfer provider, but the list changes a few times a year and a network call
 * on every `GET /api/banks` would be a worse trade than a redeploy.
 *
 * `slug` is the stable key for assets — the logo filename is derived from it, so
 * renaming a bank's display name never breaks its image.
 * `color` is the brand colour the client paints as a fallback circle behind the
 * bank's initials when the logo fails to load.
 */
export type Bank = {
  code: string;
  name: string;
  slug: string;
  color: string;
};

/** The internal code. Transfers to it settle instantly and carry no fee. */
export const SWIFTBANK_CODE = "SWIFT";

/**
 * `999` was the internal code before banks got slugs. Kept as an alias so
 * ledger rows and mobile clients written against the old code keep resolving.
 */
const LEGACY_SWIFTBANK_CODE = "999";

const REGISTRY: readonly Bank[] = [
  // SwiftBank first — it's the one the client defaults to.
  { code: SWIFTBANK_CODE, name: "SwiftBank", slug: "swiftbank", color: "#0B6E4F" },

  // Neobanks and fintechs. Deliberately near the top: these are where most
  // person-to-person transfers in Nigeria actually go.
  { code: "999992", name: "Opay", slug: "opay", color: "#1DC071" },
  { code: "999991", name: "PalmPay", slug: "palmpay", color: "#6C2BD9" },
  { code: "50211", name: "Kuda Bank", slug: "kuda", color: "#40196D" },
  { code: "50515", name: "Moniepoint MFB", slug: "moniepoint", color: "#0357EE" },

  // Commercial banks, alphabetical.
  { code: "044", name: "Access Bank", slug: "access", color: "#F7941D" },
  { code: "023", name: "Citibank Nigeria", slug: "citibank", color: "#004685" },
  { code: "050", name: "Ecobank Nigeria", slug: "ecobank", color: "#00537F" },
  { code: "070", name: "Fidelity Bank", slug: "fidelity", color: "#00447C" },
  { code: "011", name: "First Bank of Nigeria", slug: "firstbank", color: "#00558F" },
  { code: "214", name: "First City Monument Bank", slug: "fcmb", color: "#711E32" },
  { code: "058", name: "GTBank", slug: "gtbank", color: "#DD4F05" },
  { code: "030", name: "Heritage Bank", slug: "heritage", color: "#4F9C2E" },
  { code: "301", name: "Jaiz Bank", slug: "jaiz", color: "#00594F" },
  { code: "082", name: "Keystone Bank", slug: "keystone", color: "#004B87" },
  { code: "076", name: "Polaris Bank", slug: "polaris", color: "#7B2D8E" },
  { code: "101", name: "Providus Bank", slug: "providus", color: "#B08A2E" },
  { code: "221", name: "Stanbic IBTC Bank", slug: "stanbic", color: "#0033A1" },
  { code: "232", name: "Sterling Bank", slug: "sterling", color: "#DB3B2C" },
  { code: "032", name: "Union Bank of Nigeria", slug: "union", color: "#00ADEF" },
  { code: "033", name: "United Bank for Africa", slug: "uba", color: "#D2202F" },
  { code: "035", name: "Wema Bank", slug: "wema", color: "#71227E" },
  { code: "057", name: "Zenith Bank", slug: "zenith", color: "#E60000" },
] as const;

/**
 * Uploaded logos, keyed by slug.
 *
 * Held in memory because the serialisers that need them — `publicTransaction`,
 * `publicBeneficiary` — are synchronous and run per row. Awaiting a lookup
 * inside them would mean a database round trip for every transaction on a page.
 *
 * Routes that emit logo URLs call `primeBankLogos()` once before serialising.
 * The TTL keeps a serverless instance from serving a stale set indefinitely
 * after another instance handles an upload.
 */
let logoCache: Map<string, string> = new Map();
let logoCacheExpiresAt = 0;

const LOGO_CACHE_TTL_MS = 60_000;

/**
 * Loads uploaded logos into the cache. Call once per request, before
 * serialising anything that carries a `logoUrl`.
 *
 * Never throws: a logo is decoration, and the client already handles a null by
 * drawing the bank's brand colour. Failing a transaction list because an image
 * lookup failed would trade something that matters for something that doesn't.
 */
export async function primeBankLogos(force = false): Promise<void> {
  if (!force && Date.now() < logoCacheExpiresAt) return;

  try {
    const { connectDB } = await import("./db");
    const { BankLogo } = await import("@/models/BankLogo");

    await connectDB();
    const rows = await BankLogo.find().select("slug url").lean();

    logoCache = new Map(rows.map((row) => [row.slug, row.url]));
    logoCacheExpiresAt = Date.now() + LOGO_CACHE_TTL_MS;
  } catch (err) {
    console.error("[banks] logo cache refresh failed:", err);
    // Keep whatever was cached and retry on the next request rather than
    // hammering a struggling database once per call.
    logoCacheExpiresAt = Date.now() + 5_000;
  }
}

/** Drops the cache so the next read reflects an upload immediately. */
export function invalidateBankLogoCache(): void {
  logoCacheExpiresAt = 0;
}

/**
 * Absolute logo URL for a slug, or null when there isn't one.
 *
 * Precedence:
 *   1. An admin-uploaded logo, so an upload is visible without a redeploy.
 *   2. `BANK_LOGO_BASE_URL`, for a whole set hosted elsewhere.
 *   3. null.
 *
 * Returning null rather than a guessed URL is the point: the app renders the
 * bank's brand colour as a fallback, and it can only do that if it's told there
 * is no logo. A URL that 404s leaves it waiting for an image that never comes.
 */
export function bankLogoUrl(slug: string): string | null {
  const uploaded = logoCache.get(slug);
  if (uploaded) return uploaded;

  const base = env.BANK_LOGO_BASE_URL;
  if (!base) return null;
  return `${base.replace(/\/+$/, "")}/${slug}.png`;
}

/** The wire shape. `GET /api/banks` returns exactly this. */
export function publicBank(bank: Bank) {
  return {
    code: bank.code,
    name: bank.name,
    slug: bank.slug,
    logoUrl: bankLogoUrl(bank.slug),
    color: bank.color,
  };
}

export const BANKS: readonly Bank[] = REGISTRY;

export function findBank(code: string): Bank | null {
  const wanted = code.trim();
  if (wanted === LEGACY_SWIFTBANK_CODE) return findBank(SWIFTBANK_CODE);
  return REGISTRY.find((b) => b.code === wanted) ?? null;
}

/**
 * Reverse lookup, used to backfill `bankCode` on beneficiaries saved before the
 * field existed. Name matching is a fallback, never the primary key — display
 * names change and codes don't.
 */
export function findBankByName(name: string): Bank | null {
  const wanted = name.trim().toLowerCase();
  return REGISTRY.find((b) => b.name.toLowerCase() === wanted) ?? null;
}

export function isInternalCode(code: string): boolean {
  return code === SWIFTBANK_CODE || code === LEGACY_SWIFTBANK_CODE;
}

/** Logo for a stored ledger row, which only kept the code. */
export function logoUrlForCode(code: string | null | undefined): string | null {
  if (!code) return null;
  const bank = findBank(code);
  return bank ? bankLogoUrl(bank.slug) : null;
}
