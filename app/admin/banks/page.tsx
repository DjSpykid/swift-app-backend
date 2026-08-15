import { redirect } from "next/navigation";
import { isAdminSession } from "@/lib/adminAuth";
import { connectDB } from "@/lib/db";
import { BANKS } from "@/lib/banks";
import { BankLogo } from "@/models/BankLogo";
import { AdminShell, Stat } from "../AdminShell";
import { uploadBankLogoAction, removeBankLogoAction } from "../actions";

export const dynamic = "force-dynamic";

/** The initials the app shows inside the coloured circle when there's no logo. */
function initials(name: string): string {
  return name
    .replace(/\b(bank|of|nigeria|plc|mfb|limited)\b/gi, "")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}

export default async function AdminBanksPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  if (!(await isAdminSession())) redirect("/admin");

  const { ok, error } = await searchParams;

  await connectDB();
  const rows = await BankLogo.find().select("slug url updatedAt").lean();
  const bySlug = new Map(rows.map((r) => [r.slug, r]));

  const withLogo = BANKS.filter((b) => bySlug.has(b.slug)).length;

  return (
    <AdminShell
      active="/admin/banks"
      title="Bank logos"
      subtitle="Upload a logo and it appears in the app immediately — on the bank picker, on saved recipients, and on every transaction row. Banks without one fall back to their brand colour, which is a deliberate design, not a gap."
    >
      {ok ? <div className="alert ok"><strong>Done.</strong> {ok}</div> : null}
      {error ? <div className="alert bad"><strong>Couldn&apos;t upload.</strong> {error}</div> : null}

      <div className="stats">
        <Stat label="Banks in registry" value={BANKS.length} />
        <Stat label="With a logo" value={withLogo} tone={withLogo > 0 ? "ok" : undefined} />
        <Stat
          label="Using colour fallback"
          value={BANKS.length - withLogo}
          tone={BANKS.length - withLogo > 0 ? "warn" : undefined}
        />
      </div>

      <div className="alert info">
        <span>
          PNG with a transparent background works best. Images are padded to a
          256&times;256 square rather than cropped, so a wide wordmark keeps its ends.
          Max 2MB.
        </span>
      </div>

      <div className="bank-grid">
        {BANKS.map((bank) => {
          const logo = bySlug.get(bank.slug);

          return (
            <div key={bank.code} className={`bank-tile${logo ? " has-logo" : ""}`}>
              <div className="bank-id">
                {/* Exactly what a customer sees: the real logo, or the brand
                    colour with initials when there isn't one. */}
                <div className="bank-mark" style={{ background: bank.color }}>
                  {logo ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={logo.url} alt={`${bank.name} logo`} />
                  ) : (
                    initials(bank.name)
                  )}
                </div>

                <div className="bank-meta">
                  <div className="name" title={bank.name}>{bank.name}</div>
                  <div className="code">{bank.code} · {bank.slug}</div>
                </div>
              </div>

              <div>
                {logo ? (
                  <span className="pill ok">Live in the app</span>
                ) : (
                  <span className="pill warn">Colour fallback</span>
                )}
              </div>

              <form action={uploadBankLogoAction}>
                <input type="hidden" name="slug" value={bank.slug} />
                <div className="field">
                  <label htmlFor={`file-${bank.slug}`} className="sr-label">
                    {logo ? "Replace logo" : "Upload logo"}
                  </label>
                  <input
                    id={`file-${bank.slug}`}
                    type="file"
                    name="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    required
                  />
                </div>
                <div className="bank-actions">
                  <button className="small" type="submit">
                    {logo ? "Replace" : "Upload"}
                  </button>
                </div>
              </form>

              {logo ? (
                <form action={removeBankLogoAction}>
                  <input type="hidden" name="slug" value={bank.slug} />
                  <button className="danger small" type="submit">Remove</button>
                </form>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="card" style={{ marginTop: 24 }}>
        <h2>How this reaches the app</h2>
        <p className="hint">
          The uploaded URL is stored against the bank&apos;s <code>slug</code> and served
          by <code>GET /api/banks</code> as <code>logoUrl</code>, plus on every transaction
          row as <code>counterpartyLogoUrl</code>. It&apos;s kept in the database rather than
          derived from an environment variable so an upload is visible without a redeploy —
          otherwise changing a logo would be an engineering task instead of an ops one.
          Banks with no logo return <code>null</code>, never a guessed URL: a link that
          404s leaves the app waiting for an image that never arrives, so it never draws
          the colour fallback.
        </p>
      </div>
    </AdminShell>
  );
}
