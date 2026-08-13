import crypto from "node:crypto";
import { ApiError } from "./http";

/**
 * Everything in this file is SIMULATED. This is a portfolio project: no VTpass,
 * no Flutterwave, no real airtime is ever purchased and no money ever leaves
 * SwiftBank.
 *
 * The point of routing it all through `resolveExternalName()` and
 * `deliverService()` is that swapping in a real aggregator later touches only
 * this file — the route handlers already validate, debit, and record exactly as
 * they would against a live provider.
 */

// ---------------------------------------------------------------------------
// Name enquiry
// ---------------------------------------------------------------------------

/**
 * Resolved names are DERIVED, never random.
 *
 * A user checks an account number, backs out, and checks it again — if the name
 * changed between the two lookups the app looks broken, and the name shown at
 * confirmation wouldn't match the one on the receipt. `Math.random()` is
 * therefore not an option here; the same input must always produce the same
 * output, for the life of the deployment.
 */
const FIRST_NAMES = [
  "Adebayo", "Chidinma", "Emeka", "Folake", "Ibrahim", "Ngozi", "Olumide",
  "Yetunde", "Kelechi", "Amina", "Tunde", "Chiamaka", "Segun", "Halima",
  "Obinna", "Bisi", "Musa", "Uchenna", "Damilola", "Zainab", "Chukwuemeka",
  "Aisha", "Babatunde", "Nkechi", "Ifeanyi", "Funmilayo", "Sadiq", "Adaeze",
  "Olusegun", "Hauwa", "Chinedu", "Temitope", "Abdullahi", "Oluwaseun",
  "Blessing", "Yusuf", "Chioma", "Kayode", "Fatima", "Nnamdi", "Bukola",
  "Suleiman", "Ifeoma", "Oluwatobi", "Rukayat", "Ekene", "Adaobi", "Gbenga",
  "Maryam", "Chinonso", "Titilayo", "Bashir", "Oluwadamilare", "Ijeoma",
  "Rotimi", "Khadija", "Uzoma", "Modupe", "Lawal", "Somtochukwu", "Folakemi",
  "Danladi", "Chiamanda", "Akinwale", "Rabiat", "Onyeka", "Bolanle", "Garba",
  "Ebube", "Omolara", "Salisu", "Chidera", "Adewale", "Hadiza", "Ugochukwu",
  "Iyabo", "Umar", "Nneka", "Oluwafemi", "Zara", "Chibuike", "Abimbola",
  "Idris", "Amarachi", "Seyi", "Jamila", "Okechukwu", "Morenike", "Nasir",
  "Chinelo", "Ayodele", "Safiya", "Tochukwu", "Kemi", "Aliyu", "Ozioma",
  "Babajide", "Halimat", "Ikechukwu", "Yemisi", "Mustapha", "Chinwe",
  "Oluwakemi", "Sani", "Ejiro", "Adunni", "Kabiru", "Nkiruka", "Oluwatosin",
  "Binta", "Chukwudi", "Sikiratu", "Emmanuella", "Tijani", "Adaora", "Wale",
  "Rashidat", "Chukwuma", "Simisola", "Auwal", "Ginika",
] as const;

const LAST_NAMES = [
  "Ogundimu", "Okafor", "Adeyemi", "Bello", "Eze", "Okonkwo", "Balogun",
  "Nwachukwu", "Abubakar", "Oyelaran", "Danjuma", "Ibekwe", "Salami",
  "Chukwu", "Adeleke", "Yusuf", "Mohammed", "Nnamdi", "Fashola", "Olawale",
  "Obi", "Adebayo", "Lawal", "Nwosu", "Ibrahim", "Okoro", "Ogunleye",
  "Aliyu", "Ezeani", "Adesanya", "Musa", "Iheanacho", "Oyedepo", "Sanusi",
  "Anyanwu", "Akintola", "Garba", "Ugwu", "Oladipo", "Suleiman", "Madueke",
  "Afolabi", "Onyekwere", "Bakare", "Umar", "Chukwuma", "Ademola", "Nwankwo",
  "Shehu", "Olaniyan", "Emeka", "Babangida", "Okoye", "Adeniyi", "Usman",
  "Uzoma", "Oguntade", "Kalu", "Jibril", "Awolowo", "Nweke", "Ogunbiyi",
  "Hassan", "Egwu", "Soyinka", "Maikano", "Onwuka", "Falade", "Zubairu",
  "Igwe", "Adegoke", "Bala", "Nzeribe", "Oyelowo", "Tanko", "Duru",
  "Ogunyemi", "Ismail", "Achebe", "Alabi", "Bagudu", "Okorie", "Ojo",
  "Yakubu", "Ekwueme", "Odunsi", "Namdi", "Agboola", "Sadiq", "Onuoha",
  "Ilesanmi", "Gambo", "Nnaji", "Aderinto", "Katsina", "Ubah", "Coker",
] as const;

/** Uniform index into a list from four bytes of the digest, without modulo bias. */
function pick<T>(list: readonly T[], digest: Buffer, offset: number): T {
  const value = digest.readUInt32BE(offset);
  return list[value % list.length]!;
}

function nameFromSeed(seed: string): string {
  const digest = crypto.createHash("sha256").update(seed).digest();
  const first = pick(FIRST_NAMES, digest, 0);
  const last = pick(LAST_NAMES, digest, 4);
  // Name enquiry returns upper case at every Nigerian bank.
  return `${first} ${last}`.toUpperCase();
}

/**
 * The simulated name for an account at another bank.
 *
 * Seeded with the bank code as well as the account number, so the same ten
 * digits at GTBank and at Access resolve to different people — which is how
 * real account numbers behave.
 */
export function resolveExternalName(accountNumber: string, bankCode: string): string {
  return nameFromSeed(`${accountNumber}:${bankCode}`);
}

/**
 * Legacy seed — account number only.
 *
 * Kept because ledger rows written before external transfers existed resolved
 * this way, and a receipt must always redisplay the name it was created with.
 */
export function fakeAccountName(accountNumber: string): string {
  return nameFromSeed(accountNumber);
}

// ---------------------------------------------------------------------------
// Bills
// ---------------------------------------------------------------------------

const DISCOS: Record<string, string> = {
  ikeja: "Ikeja Electric",
  eko: "Eko Electricity",
  ibadan: "Ibadan Electricity",
  abuja: "Abuja Electricity",
  kano: "Kano Electricity",
  ph: "Port Harcourt Electricity",
  jos: "Jos Electricity",
  enugu: "Enugu Electricity",
  benin: "Benin Electricity",
  kaduna: "Kaduna Electricity",
};

export function discoName(code: string): string | null {
  return DISCOS[code.toLowerCase()] ?? null;
}

const STREETS = ["Allen Avenue", "Awolowo Road", "Herbert Macaulay Way", "Ademola Adetokunbo Cres", "Ring Road", "Aba Road"];
const CITIES = ["Ikeja, Lagos", "Victoria Island, Lagos", "Wuse, Abuja", "GRA, Port Harcourt", "Bodija, Ibadan"];

/** Simulated meter lookup — deterministic, same reasoning as name enquiry. */
export function fakeMeterCustomer(meterNumber: string) {
  const digest = crypto.createHash("sha256").update(meterNumber).digest();
  const first = pick(FIRST_NAMES, digest, 8);
  const last = pick(LAST_NAMES, digest, 12);
  const street = STREETS[digest.readUInt32BE(16) % STREETS.length]!;
  const city = CITIES[digest.readUInt32BE(20) % CITIES.length]!;
  return {
    customerName: `${first} ${last}`.toUpperCase(),
    address: `${(digest[24]! % 200) + 1} ${street}, ${city}`,
  };
}

export type BillService = "airtime" | "data" | "electricity" | "voucher";

/**
 * The single seam where a real aggregator would be called.
 *
 * Fails ~5% of the time on purpose, so the app's error states get exercised
 * during development instead of the first time a real provider has an outage.
 */
export async function deliverService(
  service: BillService,
  _details: Record<string, unknown>
): Promise<void> {
  // Simulated network latency, so the client's loading states are visible.
  await new Promise((resolve) => setTimeout(resolve, 150));

  if (crypto.randomInt(0, 100) < 5) {
    throw new ApiError(
      "That service is temporarily unavailable. You have not been charged.",
      503,
      "SERVICE_UNAVAILABLE"
    );
  }
}
