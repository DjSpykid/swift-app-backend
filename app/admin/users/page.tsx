import { redirect } from "next/navigation";
import Link from "next/link";
import { isAdminSession } from "@/lib/adminAuth";
import { listUsers } from "@/lib/adminData";
import { AdminShell, Stat, naira } from "../AdminShell";

export const dynamic = "force-dynamic";

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  if (!(await isAdminSession())) redirect("/admin");

  const { q } = await searchParams;
  const users = await listUsers(q);

  return (
    <AdminShell
      active="/admin/users"
      title="Users"
      subtitle="Every customer, with the balance derived from their ledger. Search by name, email or account number."
    >
      <div className="stats">
        <Stat label={q ? "Matching users" : "Total users"} value={users.length} />
        <Stat label="Combined balance" value={naira(users.reduce((sum, u) => sum + u.balanceInKobo, 0))} tone="ok" />
        <Stat label="Without an account" value={users.filter((u) => !u.accountNumber).length} />
      </div>

      <form className="card row" method="get">
        <div className="grow field">
          <label htmlFor="q">Search</label>
          <input
            id="q"
            name="q"
            defaultValue={q ?? ""}
            placeholder="email, name or account number"
          />
        </div>
        <button type="submit">Search</button>
        {q ? (
          <Link href="/admin/users">
            <button className="ghost" type="button">Clear</button>
          </Link>
        ) : null}
      </form>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Phone</th>
              <th>Account</th>
              <th className="num">Balance</th>
              <th>Created</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {users.length === 0 ? (
              <tr>
                <td colSpan={6} className="empty">
                  <strong>{q ? `No users match “${q}”` : "No users yet"}</strong>
                  {q ? "Try an email, a full name, or a 10-digit account number." : "They'll appear here after the first signup."}
                </td>
              </tr>
            ) : (
              users.map((user) => (
                <tr key={user.id}>
                  <td>
                    {user.fullName}
                    <span className="secondary">{user.email}</span>
                  </td>
                  <td className="mono">{user.phone ?? "—"}</td>
                  <td className="mono">{user.accountNumber ?? <span className="pill warn">none</span>}</td>
                  <td className="num">{naira(user.balanceInKobo)}</td>
                  <td>{new Date(user.createdAt).toLocaleDateString("en-NG")}</td>
                  <td>
                    <Link href={`/admin/terminal?userId=${user.id}`}>
                      <button className="ghost small" type="button">Terminal →</button>
                    </Link>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </AdminShell>
  );
}
