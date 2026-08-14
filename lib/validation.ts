import { z } from "zod";
import { CODE_PURPOSES } from "@/models/VerificationCode";
import { PIN_LENGTH } from "./config";

// These rules mirror the mobile client's own validation exactly.
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, "Please enter your email address.")
  .email("Please enter a valid email address.");

export const passwordSchema = z
  .string()
  .min(8, "Your password must be at least 8 characters.");

export const fullNameSchema = z
  .string()
  .trim()
  .min(2, "Please enter your full name.")
  .max(100, "That name is too long.");

export const codeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "Please enter the 6-digit code we sent you.");

export const purposeSchema = z.enum(CODE_PURPOSES);

/**
 * Nigerian mobile number. The prefix list is the set of network codes actually
 * in issue — a plain 11-digit check would accept a landline or a typo'd prefix
 * that no network will ever deliver airtime to.
 */
export const phoneNumberSchema = z
  .string()
  .trim()
  .regex(/^0(70|71|80|81|90|91)\d{8}$/, "Please enter a valid Nigerian phone number.");

export const updatePhoneSchema = z.object({ phone: phoneNumberSchema });

export const signupSchema = z.object({
  fullName: fullNameSchema,
  email: emailSchema,
  phone: phoneNumberSchema,
  password: passwordSchema,
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, "Please enter your password."),
});

export const verifyCodeSchema = z.object({
  email: emailSchema,
  code: codeSchema,
  purpose: purposeSchema,
});

export const resendCodeSchema = z.object({
  email: emailSchema,
  purpose: purposeSchema,
});

export const forgotPasswordSchema = z.object({ email: emailSchema });

export const resetPasswordSchema = z.object({ password: passwordSchema });

// ---------------------------------------------------------------------------
// Phase 2 — money, transfers, bills
// ---------------------------------------------------------------------------

/**
 * Every amount crossing the wire is an integer of the minor unit (kobo).
 * `.int()` is the guard that stops a client sending 17298.92 and getting
 * floating-point drift into the ledger.
 */
export const amountInKoboSchema = z
  .number()
  .int("Amount must be a whole number of kobo.")
  .positive("Please enter an amount greater than zero.");

export const accountNumberSchema = z
  .string()
  .trim()
  .regex(/^\d{10}$/, "Please enter a valid 10-digit account number.");

export const pinSchema = z
  .string()
  .trim()
  .regex(new RegExp(`^\\d{${PIN_LENGTH}}$`), `Please enter your ${PIN_LENGTH}-digit PIN.`);

export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8, "Missing idempotency key.")
  .max(128, "Idempotency key is too long.");

export const narrationSchema = z
  .string()
  .trim()
  .max(100, "That note is too long.")
  .optional();

export const resolveAccountSchema = z.object({
  accountNumber: accountNumberSchema,
  bankCode: z.string().trim().min(1, "Please choose a bank."),
});

export const transferSchema = z.object({
  accountNumber: accountNumberSchema,
  bankCode: z.string().trim().min(1, "Please choose a bank."),
  amountInCents: amountInKoboSchema,
  narration: narrationSchema,
  pin: pinSchema,
  idempotencyKey: idempotencyKeySchema,
});

export const topupSchema = z.object({
  amountInCents: amountInKoboSchema,
  pin: pinSchema.optional(),
  idempotencyKey: idempotencyKeySchema.optional(),
});

export const setPinSchema = z.object({
  pin: pinSchema,
  password: z.string().min(1, "Please enter your password."),
});

export const verifyPinSchema = z.object({ pin: pinSchema });

export const beneficiarySchema = z.object({
  name: z.string().trim().min(2, "Please enter the recipient's name.").max(100, "That name is too long."),
  accountNumber: accountNumberSchema,
  bankName: z.string().trim().min(2, "Please choose a bank."),
  // Optional so a client that only knows the display name can still save a
  // recipient; the route resolves the code from the name in that case.
  bankCode: z.string().trim().min(1).optional(),
});

const phoneSchema = z
  .string()
  .trim()
  .regex(/^0\d{10}$/, "Please enter a valid 11-digit phone number.");

/**
 * `meta` is service-specific, so it's validated per service rather than as one
 * loose record — an airtime purchase with a meter number is a client bug worth
 * surfacing, not something to quietly accept.
 */
export const billMetaSchemas = {
  airtime: z.object({
    network: z.enum(["MTN", "Airtel", "Glo", "9mobile"], {
      message: "Please choose a network.",
    }),
    phone: phoneSchema,
  }),
  data: z.object({
    network: z.enum(["MTN", "Airtel", "Glo", "9mobile"], {
      message: "Please choose a network.",
    }),
    phone: phoneSchema,
    plan: z.string().trim().max(50).optional(),
  }),
  electricity: z.object({
    disco: z.string().trim().min(2, "Please choose a provider."),
    meterNumber: z.string().trim().regex(/^\d{10,13}$/, "Please enter a valid meter number."),
    meterType: z.enum(["prepaid", "postpaid"]).optional(),
  }),
  voucher: z.object({
    brand: z.string().trim().min(2, "Please choose a voucher.").max(50),
    recipientEmail: emailSchema.optional(),
  }),
} as const;

export const validateMeterSchema = z.object({
  disco: z.string().trim().min(2, "Please choose a provider."),
  meterNumber: z.string().trim().regex(/^\d{10,13}$/, "Please enter a valid meter number."),
});

export function billSchemaFor(service: keyof typeof billMetaSchemas) {
  return z.object({
    amountInCents: amountInKoboSchema,
    pin: pinSchema,
    idempotencyKey: idempotencyKeySchema,
    meta: billMetaSchemas[service],
  });
}

// ---------------------------------------------------------------------------
// Phase 3 — cards, statistics, disputes, admin
// ---------------------------------------------------------------------------

export const createCardSchema = z.object({
  holderName: z
    .string()
    .trim()
    .min(2, "Please enter the name to print on the card.")
    .max(26, "That name is too long for a card."), // ISO/IEC 7813 caps the field at 26
  type: z.enum(["virtual", "physical"]).default("virtual"),
  deliveryAddress: z
    .string()
    .trim()
    .min(10, "Please enter a full delivery address.")
    .max(200, "That address is too long.")
    .optional(),
});

export const freezeCardSchema = z.object({
  // Not `.coerce`: a client sending the string "false" means it has a bug, and
  // coercing it to `true` would silently unfreeze a card someone froze on purpose.
  frozen: z.boolean({ message: "Please say whether the card should be frozen." }),
});

export const disputeSchema = z.object({
  transactionId: z.string().trim().min(1, "Please choose a transaction."),
  reason: z
    .string()
    .trim()
    .min(3, "Please tell us what went wrong.")
    .max(200, "Please keep the reason under 200 characters."),
  note: z.string().trim().max(1000, "That note is too long.").optional(),
});

export const closureRequestSchema = z.object({
  reason: z.string().trim().max(500, "That reason is too long.").optional(),
});

export const billBeneficiaryServiceSchema = z.enum([
  "airtime",
  "data",
  "electricity",
  "voucher",
]);

/** Admin: advancing a physical card through delivery. */
export const adminCardStatusSchema = z.object({
  status: z.enum(["shipped", "active"]),
});

/** Admin: the merchant terminal simulator. */
export const adminAuthorizeSchema = z.object({
  merchant: z
    .string()
    .trim()
    .min(2, "Enter a merchant name.")
    .max(60, "That merchant name is too long."),
  amountInCents: amountInKoboSchema,
});

/** Admin: crediting a demo account. */
export const adminTopupSchema = z.object({
  userId: z.string().trim().min(1, "Choose a user."),
  amountInCents: amountInKoboSchema,
  narration: z.string().trim().max(100).optional(),
});
