import { redirect } from "next/navigation";
import { isAdminSession } from "@/lib/adminAuth";
import { listCards } from "@/lib/adminData";
import { AdminShell, Stat } from "../AdminShell";
import { advanceCardStatus } from "../actions";

export const dynamic = "force-dynamic";

const STATUS_PILL: Record<string, string> = {
  active: "ok",
  shipped: "warn",
  requested: "",
};

export default async function AdminCardsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  if (!(await isAdminSession())) redirect("/admin");

  const { ok, error } = await searchParams;
  const cards = await listCards();

  return (
    <AdminShell
      active="/admin/cards"
      title="Cards"
      subtitle="Every issued card. Physical cards advance through delivery here — requested, then shipped, then active. This is ops plus a courier webhook, never something a customer can call."
    >
      {ok ? <div className="alert ok"><strong>Done.</strong> {ok}</div> : null}
      {error ? <div className="alert bad"><strong>Blocked.</strong> {error}</div> : null}

      <div className="stats">
        <Stat label="Cards issued" value={cards.length} />
        <Stat label="Active" value={cards.filter((c) => c.status === "active" && !c.frozen).length} tone="ok" />
        <Stat label="Awaiting delivery" value={cards.filter((c) => c.status !== "active").length} tone={cards.some((c) => c.status !== "active") ? "warn" : undefined} />
        <Stat label="Frozen" value={cards.filter((c) => c.frozen).length} tone={cards.some((c) => c.frozen) ? "bad" : undefined} />
      </div>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Cardholder</th>
              <th>Type</th>
              <th>Scheme</th>
              <th>Number</th>
              <th>Status</th>
              <th>Frozen</th>
              <th>Delivery</th>
            </tr>
          </thead>
          <tbody>
            {cards.length === 0 ? (
              <tr>
                <td colSpan={7} className="empty">
                  <strong>No cards issued yet</strong>
                  A customer creates one from the Cards screen in the app.
                </td>
              </tr>
            ) : (
              cards.map((card) => {
                // The one legal next step, or none. Derived from the same
                // transition table the action enforces, so the UI can't offer a
                // button the server would reject.
                const next =
                  card.type === "physical"
                    ? card.status === "requested"
                      ? "shipped"
                      : card.status === "shipped"
                        ? "active"
                        : null
                    : null;

                return (
                  <tr key={card.id}>
                    <td>
                      {card.userName}
                      <span className="secondary">{card.userEmail}</span>
                    </td>
                    <td>{card.type}</td>
                    <td>{card.scheme}</td>
                    {/* Only ever the last four — the PAN is never loaded here. */}
                    <td className="mono">•••• {card.last4}</td>
                    <td>
                      <span className={`pill ${STATUS_PILL[card.status] ?? ""}`}>
                        {card.status}
                      </span>
                    </td>
                    <td>
                      {card.frozen ? (
                        <span className="pill bad">frozen</span>
                      ) : (
                        <span className="pill ok">active</span>
                      )}
                    </td>
                    <td>
                      {next ? (
                        <form action={advanceCardStatus}>
                          <input type="hidden" name="cardId" value={card.id} />
                          <input type="hidden" name="status" value={next} />
                          <button className="small" type="submit">Mark {next} →</button>
                        </form>
                      ) : (
                        <span style={{ color: "var(--muted)" }}>—</span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </AdminShell>
  );
}
