/**
 * Gives a phone number to accounts created before signup collected one.
 *
 *   node --env-file=.env.local scripts/backfill-phones.mjs --dry-run
 *   node --env-file=.env.local scripts/backfill-phones.mjs
 *
 * Every backfilled row is flagged `phonePlaceholder: true`. That flag is the
 * whole point of the migration rather than a detail of it:
 *
 * A generated number is a PLAUSIBLE NIGERIAN NUMBER THAT BELONGS TO SOMEBODY
 * ELSE. The app pre-fills "buy airtime for myself" from this field, so without
 * the flag an existing user would be one tap away from topping up a stranger's
 * line. Flagged, the client can show the number but ask them to confirm it
 * before spending anything — and `PATCH /api/users/phone` clears the flag the
 * moment they do.
 *
 * Deterministic and idempotent: the number is derived from the user's _id, so
 * re-running never reassigns anyone, and it only ever touches rows that have no
 * phone at all.
 */
import mongoose from "mongoose";
import crypto from "node:crypto";

const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) throw new Error("Set MONGODB_URI (use --env-file=.env.local).");

const DRY_RUN = process.argv.includes("--dry-run");

/**
 * The network prefixes actually in issue. Matches `phoneNumberSchema`, so a
 * backfilled number passes the same validation a user-entered one does — a
 * migration that writes values its own API would reject is a trap for later.
 */
const PREFIXES = ["70", "71", "80", "81", "90", "91"];

/** The same rule `phoneNumberSchema` enforces on signup. */
const VALID_PHONE = /^0(70|71|80|81|90|91)\d{8}$/;

/** Derived from the _id: same user, same number, every run. */
function phoneFor(userId) {
  const digest = crypto.createHash("sha256").update(userId.toString()).digest();
  const prefix = PREFIXES[digest.readUInt32BE(0) % PREFIXES.length];
  // 8 digits, zero-padded, from four more bytes of the digest.
  const rest = String(digest.readUInt32BE(4) % 100_000_000).padStart(8, "0");
  return `0${prefix}${rest}`;
}

/**
 * Self-check before touching anything.
 *
 * The generator's whole job is to produce values the API would accept, so it
 * proves that against the real regex rather than trusting it. A migration that
 * writes rows its own validation rejects is worse than one that does nothing —
 * the damage is silent and only surfaces when a user tries to use the field.
 */
function assertGeneratorSound() {
  for (let i = 0; i < 20_000; i++) {
    const candidate = phoneFor(crypto.randomBytes(12).toString("hex"));
    if (!VALID_PHONE.test(candidate)) {
      throw new Error(`Generator produced an invalid number: ${candidate}`);
    }
  }
}

assertGeneratorSound();

await mongoose.connect(MONGODB_URI);
const users = mongoose.connection.db.collection("users");

/**
 * Two kinds of row need fixing, and the second is the one that bites.
 *
 *   MISSING — no phone at all, the original reason for this migration.
 *   INVALID — a phone the API would reject. However it got there, a user whose
 *             stored number fails validation cannot use the airtime pre-fill and
 *             gets a confusing error rather than a helpful one.
 *
 * Checking validity in JS rather than with a `$not` regex query keeps this one
 * rule in one place — the same constant the generator checks itself against.
 */
const all = await users.find({}).project({ email: 1, fullName: 1, phone: 1 }).toArray();

const broken = all.filter((u) => !u.phone || !VALID_PHONE.test(u.phone));

if (broken.length === 0) {
  console.log(`All ${all.length} accounts have a valid phone number. Nothing to do.`);
  await mongoose.disconnect();
  process.exit(0);
}

const missingCount = broken.filter((u) => !u.phone).length;
const invalidCount = broken.length - missingCount;

console.log(
  `${broken.length} of ${all.length} accounts need a phone number ` +
    `(${missingCount} missing, ${invalidCount} invalid):\n`
);

const missing = broken;

const seen = new Set();
let assigned = 0;

for (const user of missing) {
  const phone = phoneFor(user._id);

  // Collisions are astronomically unlikely but not impossible, and two users
  // sharing a number would make the airtime pre-fill wrong for one of them.
  if (seen.has(phone)) {
    console.log(`  SKIP  ${user.email} — generated a duplicate, assign manually`);
    continue;
  }
  seen.add(phone);

  const why = user.phone ? `replaces invalid ${user.phone}` : "was missing";
  console.log(
    `  ${DRY_RUN ? "would set" : "set     "}  ${phone}  ${user.email}  (${why})`
  );

  if (!DRY_RUN) {
    await users.updateOne(
      { _id: user._id },
      { $set: { phone, phonePlaceholder: true, updatedAt: new Date() } }
    );

    // Read back rather than trust the write. This script exists because rows
    // ended up in a state the API rejects, so it verifies its own output.
    const after = await users.findOne({ _id: user._id }, { projection: { phone: 1 } });
    if (!VALID_PHONE.test(after?.phone ?? "")) {
      throw new Error(
        `Wrote an invalid number for ${user.email}: ${after?.phone}. Stopping.`
      );
    }
    assigned++;
  }
}

if (DRY_RUN) {
  console.log(`\nDry run — nothing written. Re-run without --dry-run to apply.`);
} else {
  console.log(`\n${assigned} account${assigned === 1 ? "" : "s"} updated.`);
  console.log(
    `\nAll of them are flagged \`phonePlaceholder: true\`, which the API returns on
every user payload. These numbers were GENERATED, not given — the app should
show them but ask the user to confirm before pre-filling an airtime purchase.
They clear the flag by calling PATCH /api/users/phone.`
  );
}

await mongoose.disconnect();
