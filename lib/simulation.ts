import crypto from "node:crypto";
import { ApiError } from "./http";

/**
 * Everything in this file is SIMULATED. This is a portfolio project: no VTpass,
 * no Flutterwave, no real airtime is ever purchased.
 *
 * The point of routing it all through `deliverService()` and `resolveExternalName()`
 * is that swapping in a real aggregator later touches only this file — the
 * route handlers already validate, debit, and record exactly as they would
 * against a live provider.
 */

/**
 * Derives a stable fake name from an account number.
 *
 * Deterministic on purpose: the same number must resolve to the same name every
 * time, or the name shown at confirmation wouldn't match the one on the receipt.
 */
const FIRST_NAMES = [
  "Adebayo", "Chidinma", "Emeka", "Folake", "Ibrahim", "Ngozi", "Olumide",
  "Yetunde", "Kelechi", "Amina", "Tunde", "Chiamaka", "Segun", "Halima",
  "Obinna", "Bisi", "Musa", "Uchenna", "Damilola", "Zainab",
];

const LAST_NAMES = [
  "Ogundimu", "Okafor", "Adeyemi", "Bello", "Eze", "Okonkwo", "Balogun",
  "Nwachukwu", "Abubakar", "Oyelaran", "Danjuma", "Ibekwe", "Salami",
  "Chukwu", "Adeleke", "Yusuf", "Mohammed", "Nnamdi", "Fashola", "Olawale",
];

export function fakeAccountName(accountNumber: string): string {
  const digest = crypto.createHash("sha256").update(accountNumber).digest();
  const first = FIRST_NAMES[digest[0]! % FIRST_NAMES.length]!;
  const last = LAST_NAMES[digest[1]! % LAST_NAMES.length]!;
  // Name enquiry returns upper case at every Nigerian bank.
  return `${first} ${last}`.toUpperCase();
}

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

/** Simulated meter lookup — deterministic, same as name enquiry. */
export function fakeMeterCustomer(meterNumber: string) {
  const digest = crypto.createHash("sha256").update(meterNumber).digest();
  const first = FIRST_NAMES[digest[2]! % FIRST_NAMES.length]!;
  const last = LAST_NAMES[digest[3]! % LAST_NAMES.length]!;
  const street = STREETS[digest[4]! % STREETS.length]!;
  const city = CITIES[digest[5]! % CITIES.length]!;
  return {
    customerName: `${first} ${last}`.toUpperCase(),
    address: `${(digest[6]! % 200) + 1} ${street}, ${city}`,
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
