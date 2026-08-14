import { redirect } from "next/navigation";
import { isAdminSession } from "@/lib/adminAuth";
import { listDisputes } from "@/lib/adminData";
import { AdminShell, naira } from "../AdminShell";
import { resolveDispute } from "../actions";

export const dynamic = "force-dynamic";

export default async function AdminDisputesPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  if (!(await isAdminSession())) redirect("/admin");

  const { ok, error } = await searchParams;
  const disputes = await listDisputes();
  const open = disputes.filter((d) => d.status === "open").length;

  return (
    <AdminShell
      active="/admin/disputes"
      title="Disputes"
      subtitle={`${open} open. Resolving closes the case — it deliberately does not move money. A refund is a separate compensating ledger entry, so closing a case can never accidentally pay someone.`}
    >
      {ok ? <div className="alert ok">{ok}</div> : null}
      {error ? <div className="alert bad">{error}</div> : null}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Reported</th>
              <th>Customer</th>
              <th>Reference</th>
              <th>Transaction</th>
              <th className="num">Amount</th>
              <th>Reason</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {disputes.length === 0 ? (
              <tr>
                <td colSpan={8} className="empty">No reports.</td>
              </tr>
            ) : (
              disputes.map((d) => (
                <tr key={d.id}>
                  <td>{new Date(d.createdAt).toLocaleDateString("en-NG")}</td>
                  <td>
                    {d.userName}
                    <br />
                    <span style={{ color: "var(--muted)", fontSize: 12 }}>{d.userEmail}</span>
                  </td>
                  <td className="mono">{d.reference}</td>
                  <td>{d.counterpartyName ?? "—"}</td>
                  <td className="num">{d.amountInKobo === null ? "—" : naira(d.amountInKobo)}</td>
                  <td style={{ whiteSpace: "normal", maxWidth: 280 }}>
                    {d.reason}
                    {d.note ? (
                      <>
                        <br />
                        <span style={{ color: "var(--muted)", fontSize: 12 }}>{d.note}</span>
                      </>
                    ) : null}
                  </td>
                  <td>
                    <span className={`pill ${d.status === "open" ? "warn" : "ok"}`}>
                      {d.status}
                    </span>
                  </td>
                  <td>
                    {d.status === "open" ? (
                      <form action={resolveDispute}>
                        <input type="hidden" name="disputeId" value={d.id} />
                        <button type="submit">Resolve</button>
                      </form>
                    ) : (
                      <span style={{ color: "var(--muted)" }}>—</span>
                    )}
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
