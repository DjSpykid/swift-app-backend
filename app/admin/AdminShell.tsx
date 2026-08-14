import Link from "next/link";
import "./admin.css";

const LINKS = [
  { href: "/admin/users", label: "Users" },
  { href: "/admin/cards", label: "Cards" },
  { href: "/admin/terminal", label: "Terminal" },
  { href: "/admin/disputes", label: "Disputes" },
  { href: "/admin/topups", label: "Top-ups" },
];

/** Formats kobo as naira for display. Admin pages never show raw minor units. */
export function naira(amountInKobo: number): string {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    minimumFractionDigits: 2,
  }).format(amountInKobo / 100);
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
            {link.label}
          </Link>
        ))}

        {/* A plain form post, so signing out works without client JavaScript. */}
        <form action="/admin/signout" method="post">
          <button className="ghost" type="submit">
            Sign out
          </button>
        </form>
      </nav>

      <main className="admin-main">
        <h1>{title}</h1>
        {subtitle ? <p className="sub">{subtitle}</p> : null}
        {children}
      </main>
    </div>
  );
}
