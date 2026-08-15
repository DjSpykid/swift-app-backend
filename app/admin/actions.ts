"use server";

import mongoose from "mongoose";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isAdminSession } from "@/lib/adminAuth";
import { connectDB } from "@/lib/db";
import { getBalanceInKobo, generateReference, requireAccount } from "@/lib/ledger";
import { postDebitWithFee } from "@/lib/transfers";
import {
  notify,
  cardShippedNotification,
  cardDeliveredNotification,
  cardPaymentNotification,
  topupNotification,
} from "@/lib/notifications";
import { BANKS, invalidateBankLogoCache } from "@/lib/banks";
import {
  ALLOWED_LOGO_TYPES,
  MAX_LOGO_BYTES,
  destroyBankLogo,
  uploadBankLogo,
} from "@/lib/cloudinary";
import { BankLogo } from "@/models/BankLogo";
import { Card, CARD_STATUS_TRANSITIONS, type CardStatus } from "@/models/Card";
import { Account } from "@/models/Account";
import { Dispute } from "@/models/Dispute";
import { LedgerEntry } from "@/models/LedgerEntry";

/**
 * Server actions behind the admin pages.
 *
 * Each one re-checks the admin session itself. A server action is a POST
 * endpoint that anyone can call once they know its id — it is NOT protected by
 * the fact that the page rendering it was, so treating the page's guard as
 * sufficient would leave every one of these open.
 */
async function assertAdmin(): Promise<void> {
  if (!(await isAdminSession())) redirect("/admin");
}

/** requested → shipped → active. Forwards only. */
export async function advanceCardStatus(formData: FormData): Promise<void> {
  await assertAdmin();

  const cardId = String(formData.get("cardId") ?? "");
  const status = String(formData.get("status") ?? "") as CardStatus;

  if (!mongoose.isValidObjectId(cardId)) redirect("/admin/cards?error=Unknown+card");

  await connectDB();
  const card = await Card.findById(cardId);
  if (!card) redirect("/admin/cards?error=Unknown+card");

  if (card.type !== "physical") {
    redirect("/admin/cards?error=Only+physical+cards+have+a+delivery+status");
  }

  // The same transition table the API route uses — one rule, one place.
  if (!CARD_STATUS_TRANSITIONS[card.status].includes(status)) {
    redirect(`/admin/cards?error=A+${card.status}+card+cannot+be+marked+${status}`);
  }

  card.status = status;
  await card.save();

  await notify({
    userId: card.userId,
    ...(status === "shipped"
      ? cardShippedNotification(card.last4)
      : cardDeliveredNotification(card.last4)),
  });

  revalidatePath("/admin/cards");
  redirect(`/admin/cards?ok=Card+ending+${card.last4}+marked+${status}`);
}

/**
 * The merchant terminal. Declines are the point — see the API route for why
 * this can never be a customer endpoint.
 */
export async function authorizeCardPayment(formData: FormData): Promise<void> {
  await assertAdmin();

  const cardId = String(formData.get("cardId") ?? "");
  const merchant = String(formData.get("merchant") ?? "").trim();
  const amount = Number(formData.get("amount"));
  const back = `/admin/terminal?userId=${String(formData.get("userId") ?? "")}`;

  if (!merchant) redirect(`${back}&error=Enter+a+merchant+name`);
  if (!Number.isFinite(amount) || amount <= 0) redirect(`${back}&error=Enter+an+amount`);

  // Naira in the form, kobo in the ledger. Rounded here, at the boundary, so no
  // fractional minor unit can reach the database.
  const amountInKobo = Math.round(amount * 100);

  if (!mongoose.isValidObjectId(cardId)) redirect(`${back}&error=Choose+a+card`);

  await connectDB();
  const card = await Card.findById(cardId);
  if (!card) redirect(`${back}&error=Unknown+card`);

  // The three declines. A freeze button that doesn't stop a payment is a
  // toggle that lies to the user.
  if (card.frozen) redirect(`${back}&declined=CARD_FROZEN`);
  if (card.status !== "active") redirect(`${back}&declined=CARD_INACTIVE`);

  const account = await Account.findOne({ userId: card.userId });
  if (!account) redirect(`${back}&error=That+cardholder+has+no+account`);
  if (account.status === "frozen") redirect(`${back}&declined=ACCOUNT_FROZEN`);

  const balance = await getBalanceInKobo(account._id);
  if (amountInKobo > balance) redirect(`${back}&declined=INSUFFICIENT_FUNDS`);

  await postDebitWithFee({
    accountId: account._id,
    userId: card.userId,
    amountInKobo,
    feeInKobo: 0,
    type: "card",
    counterpartyName: merchant.toUpperCase(),
    cardId: card._id,
    notification: cardPaymentNotification(amountInKobo, merchant, card.last4),
  });

  revalidatePath("/admin/terminal");
  redirect(`${back}&approved=${amountInKobo}&merchant=${encodeURIComponent(merchant)}`);
}

/** Closes a dispute. Deliberately does not move money — see the API route. */
export async function resolveDispute(formData: FormData): Promise<void> {
  await assertAdmin();

  const id = String(formData.get("disputeId") ?? "");
  if (!mongoose.isValidObjectId(id)) redirect("/admin/disputes?error=Unknown+report");

  await connectDB();
  const dispute = await Dispute.findOneAndUpdate(
    { _id: id, status: "open" },
    { $set: { status: "resolved", resolvedAt: new Date() } },
    { new: true }
  );

  if (dispute) {
    await notify({
      userId: dispute.userId,
      title: "Report resolved",
      body: `Your report on ${dispute.reference} has been reviewed and closed.`,
      type: "system",
      relatedTransactionId: dispute.transactionId,
    });
  }

  revalidatePath("/admin/disputes");
  redirect("/admin/disputes?ok=Report+resolved");
}

/** Credits a demo account. The one endpoint that creates money from nothing. */
export async function creditAccount(formData: FormData): Promise<void> {
  await assertAdmin();

  const userId = String(formData.get("userId") ?? "");
  const amount = Number(formData.get("amount"));
  const narration = String(formData.get("narration") ?? "").trim();

  if (!mongoose.isValidObjectId(userId)) redirect("/admin/topups?error=Choose+a+user");
  if (!Number.isFinite(amount) || amount <= 0) redirect("/admin/topups?error=Enter+an+amount");

  const amountInKobo = Math.round(amount * 100);

  await connectDB();
  const account = await requireAccount(new mongoose.Types.ObjectId(userId));

  const entry = await LedgerEntry.create({
    accountId: account._id,
    direction: "credit",
    amountInKobo,
    type: "topup",
    category: "others",
    counterpartyName: narration || "Wallet Top-Up",
    reference: generateReference(),
    status: "successful",
    occurredAt: new Date(),
  });

  await notify({
    userId: new mongoose.Types.ObjectId(userId),
    ...topupNotification(amountInKobo),
    relatedTransactionId: entry._id,
  });

  revalidatePath("/admin/topups");
  revalidatePath("/admin/users");
  redirect(`/admin/topups?ok=Credited+${amountInKobo}`);
}

// ---------------------------------------------------------------------------
// Bank logos
// ---------------------------------------------------------------------------

/**
 * Uploads a bank's logo and makes it live for customers immediately.
 *
 * The URL is stored on a `BankLogo` row rather than derived from
 * `BANK_LOGO_BASE_URL`, because a derived URL only changes on a redeploy —
 * which would make "upload a logo" an engineering task rather than an ops one.
 */
export async function uploadBankLogoAction(formData: FormData): Promise<void> {
  await assertAdmin();

  const slug = String(formData.get("slug") ?? "");
  const bank = BANKS.find((b) => b.slug === slug);
  if (!bank) redirect("/admin/banks?error=Unknown+bank");

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    redirect("/admin/banks?error=Choose+an+image+for+" + encodeURIComponent(bank.name));
  }

  if (!(ALLOWED_LOGO_TYPES as readonly string[]).includes(file.type)) {
    redirect("/admin/banks?error=" + encodeURIComponent(`${file.type || "That file"} isn't a PNG, JPEG, WebP or SVG`));
  }

  if (file.size > MAX_LOGO_BYTES) {
    redirect("/admin/banks?error=" + encodeURIComponent("That image is over 2MB"));
  }

  let url: string;
  try {
    const bytes = Buffer.from(await file.arrayBuffer());
    ({ url } = await uploadBankLogo(bytes, slug));
  } catch (err) {
    console.error("[admin] bank logo upload failed:", err);
    redirect("/admin/banks?error=" + encodeURIComponent("Upload failed — check the Cloudinary keys"));
  }

  await connectDB();
  await BankLogo.updateOne(
    { slug },
    { $set: { url, publicId: `swiftbank/banks/${slug}` } },
    { upsert: true }
  );

  // Customers see it on their very next request, not whenever the cache expires.
  invalidateBankLogoCache();

  revalidatePath("/admin/banks");
  redirect("/admin/banks?ok=" + encodeURIComponent(`${bank.name} logo updated`));
}

export async function removeBankLogoAction(formData: FormData): Promise<void> {
  await assertAdmin();

  const slug = String(formData.get("slug") ?? "");
  const bank = BANKS.find((b) => b.slug === slug);
  if (!bank) redirect("/admin/banks?error=Unknown+bank");

  await connectDB();
  const existing = await BankLogo.findOne({ slug });

  if (existing) {
    await destroyBankLogo(existing.publicId);
    await BankLogo.deleteOne({ _id: existing._id });
    invalidateBankLogoCache();
  }

  revalidatePath("/admin/banks");
  redirect("/admin/banks?ok=" + encodeURIComponent(`${bank.name} logo removed`));
}
