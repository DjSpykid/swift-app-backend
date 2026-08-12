# SwiftBank API

Authentication backend for the SwiftBank Expo / React Native app.

Next.js (App Router) Route Handlers + MongoDB/Mongoose, TypeScript strict mode.

## The client is a mobile app

There are no cookies and no `next-auth` anywhere in this codebase. Authentication
is a **Bearer token** the app stores in the device keychain
(`expo-secure-store`) and sends on every authenticated request:

```
Authorization: Bearer <jwt>
```

CORS is enabled on every route, and each route exports an `OPTIONS` handler for
preflight requests.

## Setup

```bash
npm install
cp .env.example .env      # then fill in the values
npm run dev               # http://localhost:3000
```

| Variable | Purpose |
| --- | --- |
| `MONGODB_URI` | MongoDB connection string |
| `JWT_SECRET` | Signs access + reset tokens. Generate with `openssl rand -base64 48` |
| `JWT_EXPIRES_IN` | Access token lifetime (default `30d`) |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASSWORD` | Send through your own mailbox (see below) |
| `RESEND_API_KEY` | Send through Resend instead |
| `EMAIL_FROM` | From address, e.g. `SwiftBank <no-reply@yourdomain.com>` |
| `CORS_ALLOWED_ORIGINS` | Comma-separated origins, or `*` |

`.env` is gitignored; `.env.example` is committed.

Other scripts: `npm run typecheck`, `npm run build`, `npm start`.

## Auth flow

Email 2FA runs on **every** login, so neither signup nor login returns a token.
Both send a 6-digit code, and `verify-code` is what mints the session token.

```
signup ──► code emailed ──┐
                          ├──► verify-code (purpose: "login") ──► { token, user }
login  ──► code emailed ──┘

forgot-password ──► code emailed ──► verify-code (purpose: "reset") ──► { resetToken }
                                                                             │
                                                        reset-password ◄─────┘
```

## Response shape

Success returns the plain object documented per endpoint. Every error returns:

```json
{ "error": { "message": "That code has expired. Please request a new one.", "code": "CODE_EXPIRED" } }
```

`error.message` is written for a human — the mobile app displays it directly.
`error.code` is the stable identifier for the app to branch on.

## Endpoints

All bodies are JSON. Replace `$BASE` with e.g. `http://localhost:3000`.

### `POST /api/auth/signup`

Creates an unverified user and emails a login code. Returns **no token** — the
user must verify first. `409` if the email is already registered.

```bash
curl -X POST $BASE/api/auth/signup \
  -H 'Content-Type: application/json' \
  -d '{"fullName":"Ada Lovelace","email":"ada@example.com","password":"supersecret123"}'
# 201 { "message": "Verification code sent" }
```

### `POST /api/auth/login`

Checks the password, then emails a fresh login code. Returns **no token yet**.

```bash
curl -X POST $BASE/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"ada@example.com","password":"supersecret123"}'
# 200 { "message": "Verification code sent" }
```

A wrong password and an unregistered email return the identical response:
`401 { "error": { "message": "Invalid email or password" } }`.

### `POST /api/auth/verify-code`

Checks the newest unconsumed, unexpired code for that email + purpose, marks it
consumed on success, and rejects after 5 failed attempts (`429`).

```bash
# purpose: "login" → a session token
curl -X POST $BASE/api/auth/verify-code \
  -H 'Content-Type: application/json' \
  -d '{"email":"ada@example.com","code":"123456","purpose":"login"}'
# 200 { "token": "<jwt>", "user": { "id": "...", "fullName": "Ada Lovelace", "email": "ada@example.com" } }

# purpose: "reset" → a 15-minute token that authorises only a password reset
curl -X POST $BASE/api/auth/verify-code \
  -H 'Content-Type: application/json' \
  -d '{"email":"ada@example.com","code":"123456","purpose":"reset"}'
# 200 { "resetToken": "<jwt>" }
```

### `POST /api/auth/resend-code`

Re-sends a code, with a **server-side** 30-second cooldown per email + purpose.
The client's own timer is cosmetic; this is the one that counts.

```bash
curl -X POST $BASE/api/auth/resend-code \
  -H 'Content-Type: application/json' \
  -d '{"email":"ada@example.com","purpose":"login"}'
# 200 { "message": "Verification code sent" }
# 429 { "error": { "message": "Please wait 22 seconds before requesting another code.",
#                  "code": "COOLDOWN_ACTIVE" }, "retryAfterSeconds": 22 }
```

### `POST /api/auth/forgot-password`

Emails a reset code. **Always returns 200**, with a byte-identical body whether
or not the address is registered — otherwise the endpoint becomes a way to
discover who has an account.

```bash
curl -X POST $BASE/api/auth/forgot-password \
  -H 'Content-Type: application/json' \
  -d '{"email":"ada@example.com"}'
# 200 { "message": "If an account exists for that email, we've sent a reset code." }
```

### `POST /api/auth/reset-password`

Takes the `resetToken` from `verify-code`, not a session token. Sets the new
password and invalidates every outstanding code for that email.

```bash
curl -X POST $BASE/api/auth/reset-password \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $RESET_TOKEN" \
  -d '{"password":"brandnewpass456"}'
# 200 { "message": "Your password has been updated. Please sign in." }
```

### `GET /api/auth/me`

The app calls this on launch to check whether the stored token is still good.

```bash
curl $BASE/api/auth/me -H "Authorization: Bearer $TOKEN"
# 200 { "user": { "id": "...", "fullName": "Ada Lovelace", "email": "ada@example.com" } }
# 401 { "error": { "message": "Your session has expired. Please sign in again." } }
```

### `GET /api/health`

Liveness check that also confirms the database is reachable.

```bash
curl $BASE/api/health
# 200 { "status": "ok" }
```

## Money

Set `TOKEN` to a token from `verify-code` for everything below:

```bash
BASE=http://localhost:3000
TOKEN=eyJhbGci...
AUTH="Authorization: Bearer $TOKEN"
```

### How amounts work

**Every amount, everywhere, is an integer number of kobo.** ₦1,729,892.50 is
`172989250`. There are no decimals in this API — not in a request, not in a
response, not in the database. A decimal amount is rejected with `400`.

The JSON field is called `amountInCents` even though the unit is kobo, because
the client's `Money` type uses that name for every currency. Don't rename it.

Formatting is the client's job: divide by 100 at the point of display only.

### The balance is derived, never stored

There is no `balance` field on the account. `GET /api/accounts/balance`
aggregates the ledger every time: successful credits, minus successful debits,
minus **pending** debits (that money is committed and must not be spendable
twice).

A stored balance that you increment drifts the first time a request dies
halfway, and then nothing tells you whether the balance or the transactions are
right. Deriving it means the two can never disagree.

Pending *credits* are deliberately not counted — money that hasn't landed isn't
yours to spend. Both asymmetries favour the bank over an accidental overdraft.

### `GET /api/accounts/me`

```bash
curl $BASE/api/accounts/me -H "$AUTH"
# 200 { "account": { "accountNumber": "0114523789", "currency": "NGN", "status": "active" } }
```

### `GET /api/accounts/balance`

```bash
curl $BASE/api/accounts/balance -H "$AUTH"
# 200 { "balance": { "amountInCents": 172989250, "currency": "NGN" } }
```

### `GET /api/transactions`

Newest first, **cursor-paginated**. Page numbers would skip or repeat rows as
new transactions arrive at the top and shift everything down; seeking past a
known id is stable no matter what was inserted meanwhile.

```bash
curl "$BASE/api/transactions?limit=20" -H "$AUTH"
curl "$BASE/api/transactions?limit=20&cursor=652e..." -H "$AUTH"
# 200 { "transactions": [ ... ], "nextCursor": "652e..." }   # nextCursor null when done
```

### `GET /api/transactions/:id`

Full detail for one transaction — narration, fee, counterparty bank and account.
Scoped to the caller, so another user's id returns `404` rather than revealing
that it exists.

```bash
curl $BASE/api/transactions/652f... -H "$AUTH"
```

### `GET /api/banks`

```bash
curl $BASE/api/banks -H "$AUTH"
# 200 { "banks": [ { "code": "058", "name": "GTBank" }, ... ] }
```

Bank code `999` is SwiftBank itself — transfers to it are internal, and free.

### `POST /api/transfers/resolve`

Name enquiry. The client calls this **before** asking for an amount, so a typo
is caught while it's still free to fix.

```bash
curl -X POST $BASE/api/transfers/resolve -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"accountNumber":"0123456789","bankCode":"058"}'
# 200 { "accountName": "ADEBAYO OGUNDIMU", "bankName": "GTBank" }
```

Internal accounts resolve to the real holder. External ones return a
deterministic simulated name — the same number always gives the same name, so
what's shown at confirmation matches what lands on the receipt.

### `POST /api/transfers`

```bash
curl -X POST $BASE/api/transfers -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{
    "accountNumber": "0123456789",
    "bankCode": "058",
    "amountInCents": 4466100,
    "narration": "Lunch",
    "pin": "5382",
    "idempotencyKey": "'"$(uuidgen)"'"
  }'
# 201 { "transaction": { ... } }
```

Order of operations, and why:

1. **PIN first.** A wrong PIN returns `401` and must not touch the ledger — or
   reveal anything about the recipient or your balance.
2. **Idempotency key.** If a transfer with that key already exists, the original
   result comes back with `200` instead of `201`, and no new money moves. This
   is what stops a retry over a flaky mobile connection from sending twice. The
   client must generate one key per user intent — a fresh key per *retry* would
   defeat it entirely.
3. **Limits, fee, balance** — all recomputed server-side. The client sends
   intent; anything it claims about fees or its own balance is ignored.
4. **One MongoDB transaction** writes the debit, the fee, and (for internal
   transfers) the matching credit. All or nothing: a debit that commits without
   its credit destroys money; a credit without its debit creates it.

Fees: ₦0 internal, ₦25.00 (`2500`) external — see `calculateFee()` in
[lib/config.ts](lib/config.ts).

Concurrency is handled by a unique partial index on `(accountId, idempotencyKey)`,
so simultaneous retries collide at the database rather than racing past a
check-then-act. The verified behaviour: five concurrent identical requests
produce one transaction and one debit.

### `POST /api/topups`

Simulated funding. No PIN — adding money to your own account isn't a risk, and
requiring one just trains people to enter their PIN more often.

```bash
curl -X POST $BASE/api/topups -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"amountInCents": 50000000}'
```

### `POST /api/bills/:service`

`:service` is `airtime`, `data`, `electricity` or `voucher`.

```bash
curl -X POST $BASE/api/bills/airtime -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"amountInCents":200000,"pin":"5382","idempotencyKey":"'"$(uuidgen)"'",
       "meta":{"network":"MTN","phone":"08031234567"}}'

curl -X POST $BASE/api/bills/electricity -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"amountInCents":1500000,"pin":"5382","idempotencyKey":"'"$(uuidgen)"'",
       "meta":{"disco":"ikeja","meterNumber":"04123456789"}}'
```

`meta` is validated per service, so an airtime purchase carrying a meter number
is rejected rather than quietly accepted.

**Simulated** — nothing is really bought. Delivery fails ~5% of the time on
purpose so the app's error states get exercised in development rather than the
first time a real provider has an outage. Delivery is attempted *before* the
debit: a failure leaves the user with their money and an error, instead of
charged for nothing and needing a reversal.

### `POST /api/bills/electricity/validate`

```bash
curl -X POST $BASE/api/bills/electricity/validate -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"disco":"ikeja","meterNumber":"04123456789"}'
# 200 { "customerName": "NGOZI BALOGUN", "address": "12 Allen Avenue, Ikeja, Lagos" }
```

### Beneficiaries

```bash
curl $BASE/api/beneficiaries -H "$AUTH"                       # sorted by lastUsedAt desc

curl -X POST $BASE/api/beneficiaries -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"name":"Adebayo Ogundimu","accountNumber":"0123456789","bankName":"GTBank"}'

curl -X DELETE $BASE/api/beneficiaries/652f... -H "$AUTH"
```

Saving someone you already saved refreshes them rather than erroring — re-adding
a known recipient is normal, not a mistake. A successful transfer upserts the
recipient automatically and bumps `lastUsedAt`.

### PIN

```bash
curl -X POST $BASE/api/pin/set -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"pin":"5382","password":"swiftbank123"}'

curl -X POST $BASE/api/pin/verify -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"pin":"5382"}'
# 200 { "valid": true }

curl $BASE/api/pin/status -H "$AUTH"
# 200 { "hasPin": true, "lockedUntil": null }
```

- bcrypt-hashed, exactly 4 digits, never returned by any endpoint
- **Setting or changing a PIN requires the account password.** Without that,
  anyone holding an unlocked phone with a live session could set their own PIN
  and drain the account — the PIN would protect nothing.
- Predictable PINs (`0000`, `1234`, `4321`) are rejected. With three attempts
  available, those few guesses would otherwise cover a real share of users.
- 3 wrong attempts → locked 15 minutes, `423` with `lockedUntil`
- The message is always `"Incorrect PIN"` — never "1 attempt remaining", which
  tells an attacker exactly how much room they have left.

### Error codes

The client branches on `error.code`:

| Code | Status | Meaning |
| --- | --- | --- |
| `INSUFFICIENT_FUNDS` | 422 | Amount + fee exceeds the derived balance |
| `INVALID_PIN` | 401 | Wrong transaction PIN |
| `PIN_LOCKED` | 423 | Too many attempts; response carries `lockedUntil` |
| `PIN_NOT_SET` | 403 | No PIN configured yet |
| `ACCOUNT_NOT_FOUND` | 404 | No such SwiftBank account |
| `SELF_TRANSFER` | 422 | Sending to your own account |
| `AMOUNT_TOO_SMALL` | 422 | Below ₦100 |
| `AMOUNT_TOO_LARGE` | 422 | Above ₦1,000,000 |
| `SERVICE_UNAVAILABLE` | 503 | Bill provider failed; not charged |

### Shared constants

[lib/config.ts](lib/config.ts) holds `MIN_TRANSFER`, `MAX_TRANSFER`,
`EXTERNAL_TRANSFER_FEE`, `PIN_LENGTH` and `PIN_MAX_ATTEMPTS`. The mobile client
hard-codes the same numbers — change one here and change it there in the same
commit, or the client will accept an amount the server then rejects.

## Seed data

```bash
npm run seed
```

Creates a demo user matching the app's mock fixtures, so the screens look right
the moment they point at this backend:

| | |
| --- | --- |
| email | `demo@swiftbank.ng` |
| password | `swiftbank123` |
| transaction PIN | `5382` |
| account number | `0114523789` |
| balance | ₦1,729,892.50 |
| | 4 beneficiaries, ~20 transactions over 3 months |

The balance is **built from real ledger entries**, not written as a number — the
script aggregates the ledger afterwards and exits non-zero if the derived total
doesn't equal the target. Re-running rebuilds only this user's data.

Override with `SEED_EMAIL`, `SEED_PASSWORD`, `SEED_PIN`.

## Managing test users and balances

These scripts talk to MongoDB directly. **Nothing needs to be pushed, deployed,
or even running** — they connect to whatever `MONGODB_URI` in `.env.local`
points at, which is the same cloud cluster a deployment uses. Each one prints
the database name it touched, so you can tell at a glance whether you were
pointed at the database you meant.

### Create a ready-to-use user

```bash
npm run user:create -- test@swiftbank.ng --fund 30000
npm run user:create -- ada@example.com mypass123 --name "Ada Obi" --pin 4917 --fund 50000
```

Defaults: password `swiftbank123`, PIN `5382`, no funding.

This marks the user verified and creates their account directly, skipping the
email round-trip. Signing in from the app still emails a login code — 2FA is on
for every login and this doesn't bypass that.

### Add money

```bash
npm run credit -- --list                                   # everyone + balances
npm run credit -- test@swiftbank.ng 30000
npm run credit -- test@swiftbank.ng 1729892.50 "Opening balance"
```

Amounts are in **naira**; they're parsed as a string and converted to integer
kobo, so `1729892.50` becomes exactly `172989250` with no floating-point drift.
The trailing text becomes the label shown in the transaction list.

There is no balance field to set — funding appends a credit entry, exactly as a
real deposit does. Running it twice gives two deposits, not a corrupted total.

### Fix a mistake

```bash
npm run credit -- test@swiftbank.ng --undo          # remove the newest entry
npm run credit -- test@swiftbank.ng --reset --yes   # remove ALL entries → ₦0.00
```

`--reset` refuses to run without `--yes`, printing what it would delete first —
a mistyped email would otherwise wipe a different person's history silently.

A real bank never deletes a ledger row; it posts an opposing `reversal` entry so
both the mistake and its correction stay visible. These delete outright, because
a mistyped seed amount is noise rather than history.

## Validation

Mirrors the mobile client exactly. Failures return `400` with a
human-readable `error.message`.

- Password — minimum 8 characters
- Email — lowercased and trimmed before storing or looking up
- Full name — 2–100 characters
- Code — exactly 6 digits

## Security notes

- Passwords are bcrypt-hashed (12 rounds). `passwordHash` has `select: false`,
  so it can't leak through a stray query, and no endpoint returns it.
- **Verification codes are hashed too** — the plain 6-digit code exists only in
  the email. Codes are generated with `crypto.randomInt` (no modulo bias).
- Codes expire after 10 minutes (enforced on read, plus a TTL index for
  cleanup), are single-use, and issuing a new one retires the previous one.
- After 5 failed attempts a code is burned and returns `429`.
- Login runs bcrypt against a dummy hash when no user is found, so a missing
  account takes the same time as a wrong password.
- Access tokens and reset tokens carry a `typ` claim and are checked against it.
  A reset token can't be used on `/api/auth/me`, and a session token can't be
  used to reset a password.
- `login`, `signup`, `forgot-password`, `verify-code`, `resend-code` and
  `reset-password` are IP rate-limited.
- Unexpected errors are logged server-side and return a generic message — never
  a stack trace.

### Rate limiting

[lib/rateLimit.ts](lib/rateLimit.ts) is a fixed-window per-IP limiter whose
counters live in MongoDB (the `ratelimits` collection, TTL-reaped). The counter
is shared deliberately: on a serverless platform each request may land on a
different short-lived instance, so an in-process counter would let a caller
reset their own budget just by being routed elsewhere.

If the limiter itself errors, the request is allowed through and the failure is
logged — an outage in the limiter shouldn't take down authentication.

The IP comes from the left-most entry of `x-forwarded-for`. That's correct on
Vercel, which overwrites the header. If you move behind a proxy that merely
appends to it, verify the value can't be spoofed by the client.

## Deploying to Vercel

Set these in **Project Settings → Environment Variables** — Vercel never reads
your local `.env.local`:

`MONGODB_URI`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `SMTP_HOST`, `SMTP_PORT`,
`SMTP_USER`, `SMTP_PASSWORD`, `EMAIL_FROM`, `CORS_ALLOWED_ORIGINS`

`MONGODB_URI` must point at a **replica set** (any Atlas cluster is one).
Transfers write the debit, fee and credit inside a MongoDB transaction, and
transactions aren't available on a standalone `mongod`.

In MongoDB Atlas, allow access from anywhere (`0.0.0.0/0`) under Network
Access — Vercel's function IPs aren't fixed, so there's no narrower range to
allowlist on the standard plans.

Then point the Expo app at `https://<your-deployment>.vercel.app`.

## Layout

```
app/api/auth/*/route.ts   auth route handlers
app/api/accounts/*        account details + derived balance
app/api/transactions/*    cursor-paginated list + detail
app/api/transfers/*       name enquiry + the transfer endpoint
app/api/bills/*           simulated airtime / data / electricity / voucher
app/api/beneficiaries/*   saved recipients
app/api/pin/*             set / verify / status
app/api/banks             static bank list
app/api/health            liveness + db check

lib/auth.ts               password hashing, JWTs, requireAuth() / requireResetAuth()
lib/codes.ts              generate, hash, issue, cooldown, invalidate codes
lib/config.ts             shared money + PIN constants, calculateFee()
lib/ledger.ts             account creation, DERIVED balance, response shapes
lib/transfers.ts          limits, idempotency, atomic debit+fee+credit
lib/pin.ts                PIN hashing, weak-PIN rules, attempts + lockout
lib/simulation.ts         the ONLY simulated seam — deliverService(), fake names
lib/banks.ts              static bank list
lib/email.ts              sendEmail() abstraction + code email template
lib/http.ts               JSON/error responses, CORS, zod body parsing, error wrapper
lib/rateLimit.ts          per-IP fixed-window limiter (MongoDB-backed)
lib/validation.ts         zod schemas shared by the routes
lib/db.ts                 cached Mongoose connection
models/                   User, VerificationCode, Account, LedgerEntry,
                          Beneficiary, RateLimit

scripts/smoke.mjs         end-to-end test of the auth flows
scripts/smoke-money.mjs   end-to-end test of accounts/transfers/bills/PIN
scripts/seed.mjs          demo user with a ledger-derived balance
scripts/check-email.mjs   verify SMTP credentials
```

### Swapping simulation for a real provider

Everything simulated lives in [lib/simulation.ts](lib/simulation.ts):
`deliverService()` for bills, and the deterministic fake name/meter lookups.
The route handlers already validate, check the PIN, enforce idempotency, debit
and record exactly as they would against a live aggregator — so going real means
replacing the bodies in that one file.

## Smoke tests

Two suites, 123 checks, run against a live server and database. Both create
their own throwaway users and clean up after themselves, so they never touch
seeded or real data.

```bash
npm run dev                                                    # terminal 1

# terminal 2 — MONGODB_URI must match the server's
MONGODB_URI=<same as the server> node scripts/smoke.mjs        # 35 auth checks
MONGODB_URI=<same as the server> node scripts/smoke-money.mjs  # 88 money checks
```

The auth suite covers wrong and replayed codes, cross-use of reset and session
tokens, and user enumeration. The money suite covers the parts that are
expensive to get wrong:

- **Double-spend** — five *concurrent* identical transfers must produce one
  transaction and one debit
- **Idempotent replay** — returns the original transaction with `200`, no new money
- **Double-entry** — an internal transfer credits the recipient exactly what it
  debits the sender; money is conserved
- **PIN lockout** — three wrong attempts lock for 15 minutes, and the correct
  PIN stays locked out
- **Integrity** — no stored `balance` field, every ledger amount a positive
  integer, references unique
- **Leakage** — no `passwordHash`, `transactionPinHash` or bcrypt string in any
  response

Each run presents a distinct `x-forwarded-for`, so back-to-back suites don't
exhaust each other's rate-limit budget.

## Email

Every email leaves through `sendEmail()` in [lib/email.ts](lib/email.ts). No
route handler references a provider. The transport is chosen by whichever
credentials are present, so there's no separate switch to keep in sync:

| Credentials in env | Transport |
| --- | --- |
| `SMTP_HOST` + `SMTP_USER` + `SMTP_PASSWORD` | SMTP — your own mailbox |
| `RESEND_API_KEY` | Resend |
| neither | console — codes print to the terminal |

The console fallback means the full signup / login / reset flow is testable
locally with no email provider at all.

### Sending from your own Gmail (SMTP)

Gmail's SMTP server needs an **app password** — a 16-character credential
separate from your account password, which Google only offers once 2-Step
Verification is on.

1. Enable 2-Step Verification — https://myaccount.google.com/security
2. Create an app password — https://myaccount.google.com/apppasswords
3. Put it in `.env.local` **with the spaces removed** (Google displays it as
   four groups of four; it should end up 16 unbroken characters):

```
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=you@gmail.com
SMTP_PASSWORD=abcdefghijklmnop
EMAIL_FROM="SwiftBank <you@gmail.com>"
```

Check it before wiring the app to it:

```bash
npm run email:check                  # verify connection + login
npm run email:check you@gmail.com    # ...and send yourself a test message
```

Port `465` uses implicit TLS; `587` starts plaintext and upgrades via STARTTLS.
Both work — the code picks the right mode from the port number.

Gmail rewrites the From address to the authenticated account no matter what
`EMAIL_FROM` says, so only the display name (`SwiftBank`) actually carries over.

**Gmail's limits.** Roughly 500 recipients/day on a free account, and it isn't
a transactional sender: verification codes sent this way often land in spam,
because the message comes from a consumer mailbox with no DKIM alignment to a
domain you own. That's fine for development and early testing. Before real
users depend on receiving codes, move to a transactional provider (Resend, SES,
Postmark) on a domain you control — set `RESEND_API_KEY` and clear the `SMTP_*`
vars, no code change.

### Swapping in another provider

Add a branch to the `switch` in `sendEmail()`. Nothing else in the codebase
needs to know.
