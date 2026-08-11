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

In MongoDB Atlas, allow access from anywhere (`0.0.0.0/0`) under Network
Access — Vercel's function IPs aren't fixed, so there's no narrower range to
allowlist on the standard plans.

Then point the Expo app at `https://<your-deployment>.vercel.app`.

## Layout

```
app/api/auth/*/route.ts   route handlers (one per endpoint)
app/api/health/route.ts   liveness + db check
lib/auth.ts               password hashing, JWTs, requireAuth() / requireResetAuth()
lib/codes.ts              generate, hash, issue, cooldown, invalidate codes
lib/email.ts              sendEmail() abstraction + code email template
lib/http.ts               JSON/error responses, CORS, zod body parsing, error wrapper
lib/rateLimit.ts          per-IP fixed-window limiter
lib/validation.ts         zod schemas shared by the routes
lib/db.ts                 cached Mongoose connection
models/                   User, VerificationCode
scripts/smoke.mjs         end-to-end test of every flow
```

## Smoke test

Exercises every endpoint against a running server, including the negative paths
(wrong code, replayed code, cross-use of reset and session tokens, user
enumeration). It reads codes from the database, since only their hashes are
stored.

```bash
npm run dev                                             # terminal 1
MONGODB_URI=<same as the server> node scripts/smoke.mjs # terminal 2
```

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
