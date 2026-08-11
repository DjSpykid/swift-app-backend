import { z } from "zod";
import { CODE_PURPOSES } from "@/models/VerificationCode";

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

export const signupSchema = z.object({
  fullName: fullNameSchema,
  email: emailSchema,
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
