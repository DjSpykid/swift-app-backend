import { redirect } from "next/navigation";
import { isAdminSession } from "@/lib/adminAuth";
import { listUsers } from "@/lib/adminData";
import { AdminShell, naira } from "../AdminShell";
import { creditAccount } from "../actions";

export const dynamic = "force-dynamic";

export default async function AdminTopupsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  if (!(await isAdminSession())) redirect("/admin");

  const { ok, error } = await searchParams;
  const users = await listUsers(undefined, 100);

  return (
    <AdminShell
      active="/admin/topups"
      title="Top-ups"
      subtitle="Credits a demo account without a payment provider. This is the one operation in the system that creates money from nothing, which is exactly why it sits behind ADMIN_TOKEN."
    >
      {ok ? (
        <div className="alert ok">Credited {naira(Number(ok.replace(/\D/g, "")) || 0)}</div>
      ) : null}
      {error ? <div className="alert bad">{error}</div> : null}

      <div className="card" style={{ maxWidth: 520 }}>
        <h2>Credit an account</h2>
        <form action={creditAccount}>
          <label htmlFor="userId">User</label>
          <select id="userId" name="userId" required style={{ width: "100%" }}>
            <option value="">Choose a user…</option>
            {users.map((user) => (
              <option key={user.id} value={user.id}>
                {user.fullName} — {user.email} ({naira(user.balanceInKobo)})
              </option>
            ))}
          </select>

          <div style={{ height: 12 }} />

          <label htmlFor="amount">Amount (₦)</label>
          <input
            id="amount"
            name="amount"
            type="number"
            min="0.01"
            step="0.01"
            required
            placeholder="50000.00"
            style={{ width: "100%" }}
          />

          <div style={{ height: 12 }} />

          <label htmlFor="narration">Narration (optional)</label>
          <input
            id="narration"
            name="narration"
            placeholder="Wallet Top-Up"
            style={{ width: "100%" }}
          />

          <button type="submit" style={{ marginTop: 14 }}>Credit account</button>
        </form>
      </div>

      <div className="card">
        <h2>Balances</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Account</th>
                <th className="num">Balance</th>
              </tr>
            </thead>
            <tbody>
              {users.length === 0 ? (
                <tr><td colSpan={4} className="empty">No users yet.</td></tr>
              ) : (
                users.map((user) => (
                  <tr key={user.id}>
                    <td>{user.fullName}</td>
                    <td>{user.email}</td>
                    <td className="mono">{user.accountNumber ?? "—"}</td>
                    <td className="num">{naira(user.balanceInKobo)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </AdminShell>
  );
}
