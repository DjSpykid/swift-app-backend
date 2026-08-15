import Link from "next/link";
import "./admin.css";

const LINKS = [
  { href: "/admin/users", label: "Users", color: "#4FD39B" },
  { href: "/admin/cards", label: "Cards", color: "#6FB6F5" },
  { href: "/admin/terminal", label: "Terminal", color: "#F0B45C" },
  { href: "/admin/disputes", label: "Disputes", color: "#FF8672" },
  { href: "/admin/banks", label: "Bank logos", color: "#C58BF2" },
  { href: "/admin/topups", label: "Top-ups", color: "#7FD6B1" },
];

/** Formats kobo as naira. Admin pages never show raw minor units. */
export function naira(amountInKobo: number): string {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    minimumFractionDigits: 2,
  }).format(amountInKobo / 100);
}

/** A headline number. Used for the row of tiles at the top of a page. */
export function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string | number;
  tone?: "ok" | "warn" | "bad";
}) {
  return (
    <div className="stat">
      <div className="label">{label}</div>
      <div className={`value${tone ? ` ${tone}` : ""}`}>{value}</div>
    </div>
  );
}

export function AdminShell({
  active,
  title,
  subtitle,
  children,
}: {
  active: string;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="admin-shell">
      <nav className="admin-nav">
        <div className="admin-brand">
          Swift<span>Bank</span>
          <small>Operations</small>
        </div>

        {LINKS.map((link) => (
          <Link
            key={link.href}
            href={link.href}
            className={active === link.href ? "active" : ""}
          >
            <span className="dot" style={{ background: link.color }} />
            {link.label}
          </Link>
        ))}

        {/* A plain form post, so signing out works without client JavaScript. */}
        <form action="/admin/signout" method="post">
          <button className="ghost" type="submit">Sign out</button>
        </form>
      </nav>

      <main className="admin-main">
        <div className="page-head">
          <h1>{title}</h1>
          {subtitle ? <p className="sub">{subtitle}</p> : null}
        </div>
        {children}
      </main>
    </div>
  );
}
