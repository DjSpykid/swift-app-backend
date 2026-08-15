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
| `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` | Avatar uploads and bank logos. Without them `/api/users/avatar` returns `503`; nothing else is affected |
| `BANK_LOGO_BASE_URL` | Where bank logos are served from. **Leave empty until the images are uploaded** — empty makes every `logoUrl` `null` so the app draws its colour fallback |
| `CARD_ENCRYPTION_KEY` | Encrypts card PANs and CVVs at rest. 32 bytes: `openssl rand -base64 32`. Without it, card issuing returns `503` rather than storing a PAN in the clear |
| `ADMIN_TOKEN` | The only credential for `/admin`. `openssl rand -base64 32`. Empty means the admin panel is unavailable, which is the correct default |

Only `MONGODB_URI` and `JWT_SECRET` are required. Every other variable degrades
one feature and leaves the rest working.

> `CARD_ENCRYPTION_KEY` is effectively permanent — changing it makes every
> existing card unreadable.

`.env` is gitignored; `.env.example` is committed.

Other scripts: `npm run typecheck`, `npm run build`, `npm start`,
`npm run banks:logos`.

Test suites (need a running server and the same environment):

```bash
npm run smoke:money     #  88 checks — accounts, transfers, bills, PIN
npm run smoke:phase3    #  75 checks — external transfers, notifications, history
npm run smoke:cards     # 105 checks — cards, statistics, disputes, admin
npm run smoke:phones    #  19 checks — the phone backfill migration
npm run smoke:avatar    #  14 checks — Cloudinary avatar upload (live keys)
npm run smoke:banklogos #  20 checks — admin logo upload reaching the app
npm run smoke:avatars   #  25 checks — counterparty photos on transactions
```

`smoke:cards` also needs `CARD_ENCRYPTION_KEY` and `ADMIN_TOKEN`. Each suite
creates its own throwaway users and never touches seeded or real data.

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

`phone` must be a Nigerian mobile number — `0` then one of `70 71 80 81 90 91`
then 8 digits. The prefix list is the set of codes actually in issue, so a
landline or a typo'd prefix is rejected rather than accepted and then failing at
the point someone tries to buy airtime for it. It is returned as `phone` on
`/api/auth/me`, and the app uses it to pre-fill "buy airtime for myself".

Accounts created before this field existed were backfilled — see
[Backfilling phone numbers](#backfilling-phone-numbers).

```bash
curl -X POST $BASE/api/auth/signup \
  -H 'Content-Type: application/json' \
  -d '{"fullName":"Ada Lovelace","email":"ada@example.com","phone":"08031234567","password":"supersecret123"}'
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

Filters, all optional and combinable:

| Query | Effect |
| --- | --- |
| `direction` | `credit` or `debit` |
| `type` | `transfer`, `topup`, `fee`, `airtime`, `data`, `electricity`, `voucher`, `card`, `reversal` |
| `cardId` | Only entries made on that card — the **card statement** |
| `q` | Case-insensitive substring of `counterpartyName` **or** `reference` |
| `from` / `to` | ISO dates, inclusive, on `occurredAt` |

```bash
curl "$BASE/api/transactions?direction=debit&type=transfer&q=gtbank" -H "$AUTH"
```

`q` is escaped before it becomes a regular expression, so a search for `.*`
matches the literal characters rather than every row.

`cardId` backs the Cards screen, which shows a card statement — a bank transfer
is not a card transaction and must not appear there. An unparseable id returns
an empty list rather than silently dropping the filter, which would show the
whole account under one card.

```bash
curl "$BASE/api/transactions?cardId=652f...&limit=20" -H "$AUTH"
```

Each row carries `fee`, `narration`, `counterpartyBankName`,
`counterpartyBankCode` and `counterpartyLogoUrl` — enough to render the bank's
logo on the row without a second request. Fees are fetched in one query for the
whole page, not one per row.

### `avatarUrl` — whose face goes on a row

A row shows a **person's photo** only when the counterparty is another SwiftBank
user. Everything else is `null`, and the client falls back to the bank logo or a
category icon:

| Transaction | `avatarUrl` | The app shows |
| --- | --- | --- |
| Transfer to/from a SwiftBank user | Their current photo | The person |
| Transfer to GTBank, Opay, … | `null` | The bank logo |
| Airtime, data, electricity, card | `null` | A category icon |
| Fee, top-up | `null` | A category icon |

**The link is stored at write time, the photo is read at read time.** An internal
transfer writes `counterpartyUserId` onto the ledger entry — the id, never the
URL — and reads resolve the photo through it with
`.populate("counterpartyUserId", "avatarUrl")`.

Both halves of that matter:

- **Storing the id** avoids a lookup per row, and survives account-number reuse.
  Resolving by account number on read means an old receipt could eventually show
  a different person's face.
- **Reading the photo live** means someone who changes their profile picture
  changes it everywhere at once, including on receipts from last year. A copied
  URL would freeze their old face into every list that saved them.

Note the deliberate asymmetry with the counterparty's **name**, which *is* frozen
onto the entry: a name is what the server vouched for when the money moved, a
photo is only decoration.

`populate` costs one extra query for the whole page — Mongoose batches the ids
into a single `$in` — and selects `avatarUrl` alone, so no email or hash can
leak through the join.

Rows written before the field existed are linked by
`npm run counterparties:backfill`, which resolves by account number once and
writes a permanent id.

### `GET /api/transactions/:id`

Full detail for one transaction — narration, fee, counterparty bank and account.
Scoped to the caller, so another user's id returns `404` rather than revealing
that it exists.

```bash
curl $BASE/api/transactions/652f... -H "$AUTH"
```

### `GET /api/banks`

```bash
curl $BASE/api/banks
# 200 { "banks": [ { "code": "058", "name": "GTBank", "slug": "gtbank",
#                    "logoUrl": "https://res.cloudinary.com/.../gtbank.png",
#                    "color": "#DD4F05" }, ... ] }
```

Includes the neobanks people actually transfer to — Opay, PalmPay, Kuda,
Moniepoint — alongside the commercial banks.

Bank code `SWIFT` is SwiftBank itself: transfers to it are internal, instant and
free. (`999`, the old internal code, still resolves — ledger rows and app builds
written against it keep working.)

`color` is the bank's brand colour, which the client paints as a fallback circle
when a logo fails to load.

**`logoUrl` is `null` until the images are actually hosted.** It is derived from
`slug` via `BANK_LOGO_BASE_URL`, and that variable has no default on purpose: a
guessed URL that 404s is worse than no URL at all, because the client cannot
tell "still loading" from "will never load" and so never falls back to the
colour. Leave it empty and every `logoUrl` is `null`; set it once the images are
up and they all resolve. Upload them with `npm run banks:logos` — see
[scripts/upload-bank-logos.mjs](scripts/upload-bank-logos.mjs).

### `POST /api/transfers/resolve`

Name enquiry. The client calls this **before** asking for an amount, so a typo
is caught while it's still free to fix.

```bash
curl -X POST $BASE/api/transfers/resolve -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"accountNumber":"0123456789","bankCode":"058"}'
# 200 { "accountName": "ADEBAYO OGUNDIMU", "bankName": "GTBank", "isInternal": false }
```

Works for **every** bank in the registry. Internal accounts resolve to the real
holder with `isInternal: true` — including when the user picked the wrong bank
in the dropdown, since a number that exists here is ours whatever they selected.

External names are simulated but **derived**, never random: seeded with a
SHA-256 of `accountNumber + bankCode` into a list of ~200 Nigerian names. The
same digits always give the same name, so a user who checks twice sees one
answer and the confirmation screen matches the receipt. The bank code is in the
seed, so the same ten digits at GTBank and at Access resolve to different
people — which is how real account numbers behave.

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

Works to **any** bank in the registry:

- **Internal** (`bankCode: "SWIFT"`, or any number that exists here) — the
  sender is debited and the recipient's account is credited, both inside one
  transaction. Free, and `successful` immediately.
- **External** (any other bank) — the sender is debited only. There is no
  counterparty account to credit, because nothing is really sent anywhere.
  Carries the ₦25 fee, and holds at `status: "pending"` for ~3 seconds before
  settling to `"successful"`, so the client's processing animation has somewhere
  to run — a transfer to another bank that succeeds instantly reads as fake.

There is no timer behind that hold. This deploys serverless, where nothing
survives the response, so the entry stores a `settlesAt` and the next read
applies whatever has come due (`settleDueEntries` in
[lib/settlement.ts](lib/settlement.ts)). The balance is right the whole time
regardless, because pending debits are already subtracted.

Order of operations, and why:

1. **PIN first — before the rest of the body is even validated.** A wrong PIN
   returns `401` and must not touch the ledger, or reveal anything about the
   recipient or your balance. Validating the whole body first meant an unrelated
   field error could win the race: a beneficiary saved without a bank code made
   a user typing the wrong PIN see *"please choose a bank"*.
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
  -d '{"name":"Adebayo Ogundimu","accountNumber":"0123456789","bankName":"GTBank","bankCode":"058"}'

curl -X DELETE $BASE/api/beneficiaries/652f... -H "$AUTH"
```

Saving someone you already saved refreshes them rather than erroring — re-adding
a known recipient is normal, not a mistake. A successful transfer upserts the
recipient automatically, bumps `lastUsedAt`, and writes `bankCode`.

Every beneficiary comes back with `bankCode`, `bankLogoUrl` and `avatarUrl`.
`bankCode` is the one that matters: the client sends it straight back on the next
transfer, and an empty value fails bank validation — which is what once made a
wrong PIN surface as *"please choose a bank"*. Rows saved before the field
existed have it resolved from the stored bank name on read, and backfilled the
next time they're paid. On `POST`, `bankCode` is optional: send only a name and
the server resolves the code, so a beneficiary can never be stored without one.

### Notifications

Real state behind the app's badge — never a hardcoded dot.

```bash
curl "$BASE/api/notifications?limit=20" -H "$AUTH"
curl "$BASE/api/notifications?limit=20&cursor=652e..." -H "$AUTH"
# 200 { "notifications": [ ... ], "nextCursor": "652e...", "unreadCount": 3 }

curl -X POST $BASE/api/notifications/652f.../read -H "$AUTH"
curl -X POST $BASE/api/notifications/read-all -H "$AUTH"
```

`unreadCount` is counted across **every** notification, not just the returned
page, and both write endpoints return it too so the badge updates without a
second request. The client must never derive it from a page of results.

Written automatically for: money received, transfer sent, fee charged, bill
paid, wallet funded, and security events (PIN set or changed, PIN locked out,
password changed).

A notification is a record of something that happened, written when it happens —
never rebuilt from the ledger at read time. The wording *"You received ₦5,000.00
from Adebayo Ogundimu"* is fixed at the moment the money lands; deriving it later
would let a user's history silently rewrite itself when the sender renamed
themselves.

Money notifications are written **inside the same transaction as the ledger
entries**, so one claiming money moved can't survive a rollback. The sender's
"you sent" notification for an external transfer is deferred to settlement, so it
can't claim the transfer went out while it was still processing.

### `POST /api/users/avatar`

`multipart/form-data`, field name `file`.

```bash
curl -X POST $BASE/api/users/avatar -H "$AUTH" -F "file=@me.jpg"
# 200 { "user": { "id": "...", "fullName": "...", "email": "...", "avatarUrl": "https://..." } }

curl -X DELETE $BASE/api/users/avatar -H "$AUTH"
```

JPEG, PNG or WebP, 5MB max. Anything else is `415`; too large is `413`. Both are
checked against the multipart headers *before* the bytes are buffered — reading a
500MB upload into memory and then measuring it is how one request exhausts a
serverless function.

Uploaded to Cloudinary and transformed at upload time to 400×400, face-cropped
(`c_fill,g_face`), so the stored URL already points at a finished image and a
phone never downloads a 4MB original. The public id is the user's id, so
re-uploading overwrites rather than orphaning the previous file.

Without `CLOUDINARY_*` credentials this returns `503` and the rest of the API is
unaffected. `avatarUrl` appears on every user payload — `/api/auth/me`,
`/api/auth/verify-code`, beneficiaries, and transaction counterparties — and is
always present, `null` when unset.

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

## Cards

Every card is **simulated**. The BINs are test ranges, no card network is ever
contacted, and nothing here can charge anyone. What the numbers *are* is
structurally valid, because the app formats and validates them exactly as a real
payment form would.

### One of each type

A user gets at most one virtual and one physical card, enforced by a unique
index on `(userId, type)`. The index is the guarantee, not a "do they have one
already?" check — two taps on a slow connection both pass that check, and only
the index stops the second insert.

| | Virtual | Physical |
| --- | --- | --- |
| Scheme | Mastercard (`5399…`) | Visa (`4539…`) |
| Status on creation | `active` | `requested` |
| Theme | `purple` | `dark` |
| Delivery address | — | Required |

A physical card starts as `requested` because a card that says "active" before
it is in someone's hand invites them to try using it. It advances only through
the admin panel — see [Admin](#admin-panel).

### The PAN passes Luhn

Luhn is the checksum every payment system runs before anything else: double
every second digit from the right, subtract 9 from any result over 9, sum, and a
valid number divides by 10. It catches single-digit typos and most
transpositions, which is why a mistyped card number is rejected instantly rather
than after a round trip. Generated in [lib/cards.ts](lib/cards.ts) with
`crypto.randomInt` — a predictable card number is one someone else can guess.

### PAN and CVV are encrypted, not hashed

These are the one kind of secret here that **cannot** be hashed. A password is
only ever compared, so bcrypt is right for it. A PAN has to be shown back to the
cardholder, so it must be recoverable — which means encryption, and means
`CARD_ENCRYPTION_KEY` is the only thing between a database dump and live card
numbers.

[lib/encryption.ts](lib/encryption.ts) uses **AES-256-GCM** with a fresh random
IV per value, stored as `v1:iv:tag:ciphertext`. GCM rather than CBC because it is
authenticated: tampering with stored ciphertext is detected on decrypt instead of
silently yielding different plaintext. The `v1` prefix means the key can be
rotated later without guessing how any given row was written.

Both columns are also `select: false`, so a query that doesn't name them gets
nothing back. Two independent barriers: a stray `Card.find()` returns no
ciphertext, and a database dump returns no plaintext.

> Changing `CARD_ENCRYPTION_KEY` makes every existing card unreadable. Treat it
> as permanent.

### `GET /api/cards`

```bash
curl $BASE/api/cards -H "$AUTH"
# 200 { "cards": [ { "id": "652f...", "type": "virtual", "status": "active",
#                    "scheme": "mastercard", "holderName": "ADEBAYO OGUNDIMU",
#                    "last4": "4821", "maskedGroups": ["••••","••••","••••","4821"],
#                    "expiryMonth": 12, "expiryYear": 2030,
#                    "frozen": false, "theme": "purple", "createdAt": "..." } ] }
```

**No `pan`, no `cvv`.** Not merely omitted by the serialiser — they aren't in the
document at all, because the schema marks them `select: false`. The list is
fetched whenever a card screen renders; if it carried the PAN, every one of those
responses would put live card numbers into logs, caches and app memory.

### `POST /api/cards`

```bash
curl -X POST $BASE/api/cards -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"holderName":"Adebayo Ogundimu"}'
# 201 { "card": { ... } }

curl -X POST $BASE/api/cards -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"holderName":"Adebayo Ogundimu","type":"physical",
       "deliveryAddress":"12 Allen Avenue, Ikeja, Lagos"}'
# 201 { "card": { "type": "physical", "status": "requested", ... } }
# 400 DELIVERY_ADDRESS_REQUIRED  — physical without an address
# 409 CARD_LIMIT_REACHED         — already has one of that type
```

`type` defaults to `virtual`. `holderName` is capped at 26 characters, the limit
ISO/IEC 7813 puts on the embossed name field.

### `POST /api/cards/:id/details`

Reveals the full number and CVV. A separate, PIN-protected call rather than a
field on the card object.

```bash
curl -X POST $BASE/api/cards/652f.../details -H "$AUTH" \
  -H 'Content-Type: application/json' -d '{"pin":"8317"}'
# 200 { "details": { "pan": "5399...", "cvv": "417",
#                    "expiryMonth": 12, "expiryYear": 2030, "holderName": "..." } }
# 401 INVALID_PIN
# 423 PIN_LOCKED
```

The PIN is verified **before** the card is loaded, with the same three-attempt
lockout a payment gets — otherwise this would be a way to guess a PIN without the
limit that protects the money. Rate-limited to **5 per hour**: there is no
legitimate reason to read your own card number dozens of times an hour, and this
is the endpoint worth brute-forcing. The response carries
`Cache-Control: no-store`.

### `POST /api/cards/:id/freeze`

```bash
curl -X POST $BASE/api/cards/652f.../freeze -H "$AUTH" \
  -H 'Content-Type: application/json' -d '{"frozen":true}'
# 200 { "card": { "frozen": true, ... } }
```

**No PIN, deliberately.** Freezing is what someone does the moment they think a
card is compromised, often in a hurry — a PIN prompt means a person who has
forgotten theirs cannot stop a card they believe is being used. It is also
self-limiting: the worst an attacker can do with it is stop the victim's own card
working, which is not a way to take money.

A frozen card genuinely declines — see [the terminal](#adminterminal--the-merchant-simulator).

---

## Statistics

### `GET /api/statistics?month=<ISO date>`

```bash
curl "$BASE/api/statistics?month=2026-08-01" -H "$AUTH"
# 200 { "month": "2026-08-01T00:00:00.000Z",
#       "totalSpentInCents": 124455000,
#       "categories": [ { "key": "expenses", "amountInCents": 65000000 }, ... ],
#       "transactions": [ { "id": "...", "label": "Shoprite Lekki",
#                           "category": "expenses", "amountInCents": 20000000 } ] }
```

Aggregates that calendar month's **successful debits**. `transactions` is the top
8 by amount, descending. Omit `month` for the current one; an unparseable value
falls back to it rather than erroring, because the screen should still render.

**Credits are excluded.** Money coming in isn't spending — counting top-ups would
make the month someone funded their wallet look like their biggest spending month
of the year. Pending debits are excluded too: this reports what happened, not
what might.

**All five categories are always returned, including zeroes.** The client draws a
fixed set of bars, and a category that vanishes when it happens to be empty makes
the chart change shape between months — which reads as a rendering bug rather
than as "you spent nothing on transport".

Month boundaries are UTC. The server's timezone is a deployment detail, and a
boundary that moved on redeploy would silently reassign transactions.

### Categories are stored, not derived

`category` is written onto the `LedgerEntry` when it is created:

| Type | Category |
| --- | --- |
| `electricity`, `airtime`, `data` | `utilities` |
| `voucher`, `card` | `expenses` |
| `transfer`, `fee`, `topup`, `reversal` | `others` |

Deriving it at read time would mean this month's statistics silently rewrite last
year's the moment the mapping changes. A category is a fact about how the
transaction was categorised *then*, not a view of it now. The mapping lives in
`categoryForType` in [models/LedgerEntry.ts](models/LedgerEntry.ts).

---

## Bill beneficiaries

Phone numbers and meter numbers the user has actually paid. **Saved
automatically after every successful bill payment** — there is no "save this
number" button, because nobody remembers to save a meter number before they need
it again, and the useful list is simply the ones they've used.

```bash
curl "$BASE/api/bill-beneficiaries?service=airtime" -H "$AUTH"
# 200 { "beneficiaries": [ { "id": "...", "service": "airtime", "label": "08031234567",
#                            "identifier": "08031234567", "provider": "MTN",
#                            "lastUsedAt": "..." } ] }

curl -X DELETE $BASE/api/bill-beneficiaries/652f... -H "$AUTH"
# 200 { "message": "Saved number removed" }
```

Unique on `(userId, service, identifier)` — paying the same number twice updates
one row. Keyed on the service too, because the same 11 digits can legitimately be
both an airtime and a data recipient, and users think of those as two saved
things. The label is set on insert only, so renaming one to "Mum" survives the
next payment.

The upsert never throws: it runs after the money has moved, so a failure there
must not turn a successful purchase into an error.

---

## Disputes, profile and closure

### `POST /api/disputes`

```bash
curl -X POST $BASE/api/disputes -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"transactionId":"652f...","reason":"I did not authorise this",
       "note":"Card was in my pocket"}'
# 201 { "report": { "id": "...", "reference": "SWB-8F3A2C91", "status": "open", ... } }
# 404 TRANSACTION_NOT_FOUND   — not yours, or doesn't exist
# 409 DISPUTE_ALREADY_OPEN    — same transaction reported twice
```

Scoped to the caller's own transactions, so another user's id reads as "not
found" rather than confirming it exists. Emits a "Report received" notification
carrying the reference. `GET /api/disputes` lists the caller's reports.

Filing a dispute deliberately **does not move money**. Whether a transaction was
fraudulent is a judgement about the world outside the database, and a system that
reverses on request is a system that refunds anyone who asks twice.

### `POST /api/account/closure-request`

```bash
curl -X POST $BASE/api/account/closure-request -H "$AUTH" \
  -H 'Content-Type: application/json' -d '{"reason":"Moving to another bank"}'
# 202 { "message": "We've received your request to close your account. ..." }
```

**Flags the account for review. It deletes nothing.** AML rules require
transaction records to be retained for years after an account closes, so "close
my account" can never mean "erase my history". It also shouldn't be automatic:
closing an account with a live balance, a pending transfer or an open dispute
would strand money, and only a human should decide that.

That is also what makes the endpoint safe — a stolen session can file a request,
but it cannot destroy the evidence of what it did.

`202`, not `200`: the request is accepted and nothing has happened yet. `200`
would imply the account is closed.

### `POST /api/users/avatar`

```bash
curl -X POST $BASE/api/users/avatar -H "$AUTH" -F 'file=@me.jpg'
# 200 { "user": { "id": "...", "fullName": "...", "email": "...",
#                 "phone": "08031234567", "avatarUrl": "https://res.cloudinary.com/..." } }
# 415 UNSUPPORTED_MEDIA_TYPE   — not JPEG, PNG or WebP
# 413 FILE_TOO_LARGE           — over 5MB
# 503 UPLOADS_UNAVAILABLE      — Cloudinary not configured

curl -X DELETE $BASE/api/users/avatar -H "$AUTH"
```

Transformed to **512×512, face-cropped** on upload. A phone camera sends a 4MB
photo for what the app renders in a 44pt circle, so the resize happens once here
rather than on every device that ever loads it. `g_face` centres on a detected
face and falls back to the image centre, so a portrait isn't cropped to a
forehead.

Type and size are checked **before** the bytes are buffered — `file.size` comes
from the multipart headers, so rejecting on it costs nothing, whereas buffering a
500MB upload and then measuring it is how one request exhausts a function's
memory. The byte count is re-checked after buffering, because the header is a
claim and the actual length is the fact.

`avatarUrl` appears on every user payload: `/api/auth/me`,
`/api/auth/verify-code`, transaction counterparties and beneficiaries.

---

## Admin panel

At **`/admin`**, behind `ADMIN_TOKEN`. These stand in for systems a bank has and
a customer never touches.

```bash
export ADMIN='Authorization: Bearer <ADMIN_TOKEN>'
```

### Why it is not a role on the User model

A customer JWT can never reach these endpoints, and no flag on a user record can
grant access. If admin power were a boolean on a customer document, then every
path that can write to a user document becomes a potential privilege escalation.
Here the only credential is an environment variable the application itself cannot
change.

The pages authenticate with an httpOnly, `SameSite=Strict`, 8-hour cookie set by
`POST /api/admin/session`. The token is compared in **constant time** —
`===` returns as soon as two bytes differ, and that timing difference is enough
to recover a token one character at a time.

Every server action behind the pages re-checks the session itself. A server
action is a POST endpoint anyone can call once they know its id; it is *not*
protected by the fact that the page rendering it was.

> This is the right shape for a portfolio project. A real deployment would put
> SSO, per-operator identity and an audit trail of who did what in front of it —
> a shared bearer token cannot tell you which operator credited an account.

### `/admin/users`

Name, email, phone, account number, derived balance, created date. Search by
name, email or account number. Balances are aggregated in one query for the whole
page, not one per row.

### `/admin/cards`

Every card with its owner, type, last4, status and frozen state. The PAN is never
loaded here — only `last4`, which is stored in the clear precisely so a list
doesn't need the encryption key.

Physical cards get a control to advance delivery:

```bash
curl -X POST $BASE/api/admin/cards/652f.../status -H "$ADMIN" \
  -H 'Content-Type: application/json' -d '{"status":"shipped"}'
# 200 { "card": { "status": "shipped", ... } }
# 422 INVALID_STATUS_TRANSITION
```

**Forwards only: `requested` → `shipped` → `active`.** A delivered card cannot go
back to being in transit, and one that never shipped cannot arrive. The rule is a
transition table in [models/Card.ts](models/Card.ts), so the API route, the server
action and the UI all read the same source — the page can't offer a button the
server would reject. Each change writes a notification to the cardholder.

A customer calling this gets `401`. Delivery status is a claim about the physical
world; an endpoint that let customers set it would let anyone mark their own
unposted card delivered and start using it.

### `/admin/terminal` — the merchant simulator

Pick a user, pick their card, enter a merchant and an amount, authorise. This
stands in for a POS terminal talking to the card network.

```bash
curl -X POST $BASE/api/admin/cards/652f.../authorize -H "$ADMIN" \
  -H 'Content-Type: application/json' \
  -d '{"merchant":"Shoprite Lekki","amountInCents":4250000}'
# 201 { "approved": true, "transaction": { "type": "card", "cardId": "652f...",
#                                          "category": "expenses", ... } }
```

**The declines are the product:**

| Condition | Status | Code |
| --- | --- | --- |
| Cardholder froze the card | 422 | `CARD_FROZEN` |
| Card not delivered yet | 422 | `CARD_INACTIVE` |
| Account frozen | 422 | `ACCOUNT_FROZEN` |
| Balance short | 422 | `INSUFFICIENT_FUNDS` |

The freeze button is meaningless unless a frozen card actually stops a payment.
That is the whole reason this page exists.

Admin-only for a reason that isn't cosmetic: a customer endpoint that charges a
card is a customer endpoint that can charge **any** card, and no amount of
validation makes that safe. In a real system this request arrives from the card
scheme, and the cardholder is not the one making it.

On approval the debit goes through the same `postDebitWithFee` path as every
other movement — no card-specific write, no stored balance to adjust. No
idempotency key either: each tap of a physical terminal is a genuinely separate
authorisation, and collapsing two identical ones would hide a real double charge
rather than prevent one.

### `/admin/banks` — logo management

Upload a bank's logo and it appears in the app immediately — on the bank picker,
on saved recipients, and on every transaction row. Each tile shows exactly what
a customer sees: the real logo, or the brand-colour circle with initials when
there isn't one.

```bash
curl -X POST $BASE/api/admin/banks/gtbank/logo -H "$ADMIN" -F 'file=@gtbank.png'
# 201 { "logo": { "slug": "gtbank", "url": "https://res.cloudinary.com/..." } }

curl -X DELETE $BASE/api/admin/banks/gtbank/logo -H "$ADMIN"
```

PNG, JPEG, WebP or SVG, max 2MB. Padded to a 256×256 transparent square rather
than cropped — `crop: "fill"` would slice the ends off a wide wordmark.

**The URL is stored in the database, not derived from `BANK_LOGO_BASE_URL`.**
A derived URL only changes on a redeploy, which would make "upload a logo" an
engineering task instead of an ops one. Precedence is: uploaded logo, then the
env variable for a set hosted elsewhere, then `null`.

Uploaded logos are cached in memory for 60 seconds because the serialisers that
read them (`publicTransaction`, `publicBeneficiary`) are synchronous and run per
row — awaiting a lookup inside them would be a round trip per transaction.
Routes that emit a `logoUrl` call `primeBankLogos()` once before serialising, and
an upload invalidates the cache so customers see it on their very next request.

### `/admin/disputes`

Open reports first, oldest first within that, with the disputed transaction
alongside.

```bash
curl -X POST $BASE/api/admin/disputes/652f.../resolve -H "$ADMIN"
# 200 { "report": { "status": "resolved", ... } }
```

Resolving closes the case and notifies the customer. It **does not move money**.
If an investigation concludes someone should be refunded, that is a separate
compensating ledger entry — keeping the two apart means closing a case can never
accidentally pay someone, and a refund always has its own auditable row.

Resolving an already-resolved report is a success, not an error: two operators
clicking the same row shouldn't produce a failure for the second one.

### `/admin/topups`

Credits an account without a payment provider — how a demo account gets money.

```bash
curl -X POST $BASE/api/admin/topups -H "$ADMIN" \
  -H 'Content-Type: application/json' \
  -d '{"userId":"652f...","amountInCents":5000000,"narration":"Demo funding"}'
# 201 { "transaction": { ... } }
```

This is the one operation in the system that creates money from nothing, which is
exactly why it sits behind `ADMIN_TOKEN`. A real deployment would make it a
treasury operation with dual authorisation — one person requests, another
approves.

---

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
| `BANK_NOT_FOUND` | 404 | Bank code isn't in the registry |
| `ACCOUNT_FROZEN` | 422 | Sender's or recipient's account is frozen |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | Avatar wasn't JPEG, PNG or WebP |
| `FILE_TOO_LARGE` | 413 | Avatar over 5MB |
| `UPLOADS_UNAVAILABLE` | 503 | Cloudinary isn't configured |
| `NOTIFICATION_NOT_FOUND` | 404 | No such notification for this user |
| `CARD_LIMIT_REACHED` | 409 | Already has a card of that type |
| `CARD_NOT_FOUND` | 404 | No such card for this user |
| `CARD_FROZEN` | 422 | Authorisation declined — cardholder froze the card |
| `CARD_INACTIVE` | 422 | Authorisation declined — card not delivered yet |
| `DELIVERY_ADDRESS_REQUIRED` | 400 | Physical card requested without an address |
| `INVALID_STATUS_TRANSITION` | 422 | Delivery status only moves forwards |
| `NOT_A_PHYSICAL_CARD` | 422 | Virtual cards have no delivery status |
| `ISSUING_UNAVAILABLE` | 503 | `CARD_ENCRYPTION_KEY` isn't configured |
| `DISPUTE_ALREADY_OPEN` | 409 | That transaction is already reported |
| `TRANSACTION_NOT_FOUND` | 404 | No such transaction for this user |
| `BILL_BENEFICIARY_NOT_FOUND` | 404 | No such saved number for this user |
| `ADMIN_UNAUTHORIZED` | 401 | Missing or wrong `ADMIN_TOKEN` |
| `VALIDATION_ERROR` | 400 | Body failed its schema; message is the first issue |
| `ADMIN_NOT_CONFIGURED` | 503 | `ADMIN_TOKEN` isn't set on this deployment |

### Shared constants

[lib/config.ts](lib/config.ts) holds `MIN_TRANSFER`, `MAX_TRANSFER`,
`EXTERNAL_TRANSFER_FEE`, `PIN_LENGTH` and `PIN_MAX_ATTEMPTS`. The mobile client
hard-codes the same numbers — change one here and change it there in the same
commit, or the client will accept an amount the server then rejects.

## Backfilling phone numbers

Signup collects a phone number, but accounts created before it did have none —
and the app pre-fills "buy airtime for myself" from that field, so those users
can't use the feature at all.

```bash
npm run phones:backfill -- --dry-run   # show what would change
npm run phones:backfill                # apply
```

### Generated numbers are flagged, not passed off as real

Every backfilled row gets `phonePlaceholder: true`, and that flag is the point of
the migration rather than a detail of it.

A generated number is a **plausible Nigerian number that belongs to somebody
else**. Writing one silently would leave an existing user one tap away from
topping up a stranger's line, with nothing on screen to suggest the number
wasn't theirs. Flagged, the client can show it but ask them to confirm before
spending anything.

`phonePlaceholder` is returned on every user payload — `/api/auth/me`,
`/api/auth/verify-code`, `PATCH /api/users/phone` — and is `false` for anyone who
signed up normally.

### It repairs invalid numbers too, not just missing ones

The migration rewrites any row whose phone fails `phoneNumberSchema`, whatever
put it there. A stored number the API rejects is worse than none: the user can't
use the airtime pre-fill and gets a validation error instead of a helpful
prompt, and nothing on the account hints at why.

The script proves its own generator against that regex before touching anything,
and reads each row back after writing it. A migration that writes values its own
validation rejects does silent damage that only surfaces much later.

Run `--dry-run` first — it reports how many rows are missing versus invalid.

### The number is derived, not random

It comes from a SHA-256 of the user's `_id`, so the same account always gets the
same number and re-running never reassigns anyone. The migration only touches
rows with no phone at all, so a user who has since set their own keeps it.

Generated numbers use the same prefixes `phoneNumberSchema` accepts, so a
backfilled value passes exactly the validation a user-entered one does — a
migration that writes values its own API would reject is a trap for later.

### `PATCH /api/users/phone`

How a user replaces the generated number with their real one. Setting it clears
`phonePlaceholder`, so the app stops asking.

```bash
curl -X PATCH $BASE/api/users/phone -H "$AUTH" \
  -H 'Content-Type: application/json' -d '{"phone":"08055512345"}'
# 200 { "user": { "id": "...", "phone": "08055512345", "phonePlaceholder": false, ... } }
# 400 VALIDATION_ERROR — not a valid Nigerian mobile number
```

No PIN: a phone number isn't a credential here. Nothing is sent to it, and no
login or reset flow uses it — it's a convenience field, and the user still
confirms the recipient on the purchase screen itself.

## Seed data

```bash
npm run seed:demo
```

Seeds one fully-populated demo user, so every screen has real data:

| | |
| --- | --- |
| email | `demo@swiftbank.ng` |
| password | `demo12345` |
| transaction PIN | `8317` |
| phone | `08031234567` |
| account number | `8031234567` |
| balance | ~₦497,775.00 |

Plus **26 transactions across three months** spanning every category, an active
virtual card, 4 transfer beneficiaries, 2 bill beneficiaries, and 3 unread
notifications so the bell has a badge.

The balance is **built from real ledger entries**, never written as a number —
the account has no balance field to write it to. Re-running wipes and rebuilds
only this user's data, so it's safe to run repeatedly while working on a screen.

The card is skipped unless `CARD_ENCRYPTION_KEY` is set.

The older `npm run seed` still creates the original fixture user.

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
