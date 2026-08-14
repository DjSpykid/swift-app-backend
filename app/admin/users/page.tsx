import { redirect } from "next/navigation";
import Link from "next/link";
import { isAdminSession } from "@/lib/adminAuth";
import { listUsers } from "@/lib/adminData";
import { AdminShell, naira } from "../AdminShell";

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
      <form className="card row" method="get">
        <div style={{ flex: "1 1 320px" }}>
          <label htmlFor="q">Search</label>
          <input
            id="q"
            name="q"
            defaultValue={q ?? ""}
            placeholder="email, name or account number"
            style={{ width: "100%" }}
          />
        </div>
        <div style={{ flex: "0 0 auto" }}>
          <button type="submit">Search</button>
        </div>
        {q ? (
          <div style={{ flex: "0 0 auto" }}>
            <Link href="/admin/users">
              <button className="ghost" type="button">Clear</button>
            </Link>
          </div>
        ) : null}
      </form>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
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
                <td colSpan={7} className="empty">
                  {q ? `No users match “${q}”.` : "No users yet."}
                </td>
              </tr>
            ) : (
              users.map((user) => (
                <tr key={user.id}>
                  <td>{user.fullName}</td>
                  <td>{user.email}</td>
                  <td className="mono">{user.phone ?? "—"}</td>
                  <td className="mono">{user.accountNumber ?? "—"}</td>
                  <td className="num">{naira(user.balanceInKobo)}</td>
                  <td>{new Date(user.createdAt).toLocaleDateString("en-NG")}</td>
                  <td>
                    <Link href={`/admin/terminal?userId=${user.id}`}>
                      <button className="ghost" type="button">Terminal</button>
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
