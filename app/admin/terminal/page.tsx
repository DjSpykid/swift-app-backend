import { redirect } from "next/navigation";
import { isAdminSession } from "@/lib/adminAuth";
import { balanceForUser, cardsForUser, listUsers } from "@/lib/adminData";
import { AdminShell, naira } from "../AdminShell";
import { authorizeCardPayment } from "../actions";

export const dynamic = "force-dynamic";

/** What each decline code means, in the words a terminal would print. */
const DECLINE_COPY: Record<string, string> = {
  CARD_FROZEN: "DECLINED — card frozen by cardholder",
  CARD_INACTIVE: "DECLINED — card not active",
  ACCOUNT_FROZEN: "DECLINED — account frozen",
  INSUFFICIENT_FUNDS: "DECLINED — insufficient funds",
};

export default async function AdminTerminalPage({
  searchParams,
}: {
  searchParams: Promise<{
    userId?: string;
    approved?: string;
    declined?: string;
    merchant?: string;
    error?: string;
  }>;
}) {
  if (!(await isAdminSession())) redirect("/admin");

  const { userId, approved, declined, merchant, error } = await searchParams;

  const users = await listUsers(undefined, 100);
  const selected = userId && users.some((u) => u.id === userId) ? userId : "";

  const [cards, balance] = selected
    ? await Promise.all([cardsForUser(selected), balanceForUser(selected)])
    : [[], 0];

  return (
    <AdminShell
      active="/admin/terminal"
      title="Merchant terminal"
      subtitle="Stands in for a POS talking to the card network. This is where a frozen card proves it actually stops a payment — the declines below are the product, not an error state."
    >
      {approved ? (
        <div className="alert ok">
          APPROVED — {naira(Number(approved))} at {merchant}
        </div>
      ) : null}
      {declined ? (
        <div className="alert bad">{DECLINE_COPY[declined] ?? `DECLINED — ${declined}`}</div>
      ) : null}
      {error ? <div className="alert bad">{error}</div> : null}

      <div className="grid-2">
        {/* Step 1: pick a cardholder. A plain GET so the page reloads with
            their cards, no client JavaScript involved. */}
        <div className="card">
          <h2>1 · Cardholder</h2>
          <form method="get" className="row">
            <div style={{ flex: "1 1 220px" }}>
              <label htmlFor="userId">User</label>
              <select id="userId" name="userId" defaultValue={selected} style={{ width: "100%" }}>
                <option value="">Choose a user…</option>
                {users.map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.fullName} — {user.email}
                  </option>
                ))}
              </select>
            </div>
            <div style={{ flex: "0 0 auto" }}>
              <button type="submit">Load cards</button>
            </div>
          </form>

          {selected ? (
            <p className="sub" style={{ margin: "14px 0 0" }}>
              Available balance: <strong>{naira(balance)}</strong>
            </p>
          ) : null}
        </div>

        {/* Step 2: authorise. */}
        <div className="card">
          <h2>2 · Authorise</h2>

          {!selected ? (
            <p className="sub" style={{ margin: 0 }}>Choose a cardholder first.</p>
          ) : cards.length === 0 ? (
            <p className="sub" style={{ margin: 0 }}>That user has no cards.</p>
          ) : (
            <form action={authorizeCardPayment}>
              <input type="hidden" name="userId" value={selected} />

              <label htmlFor="cardId">Card</label>
              <select id="cardId" name="cardId" required style={{ width: "100%" }}>
                {cards.map((card) => (
                  <option key={card._id.toString()} value={card._id.toString()}>
                    {card.scheme} •••• {card.last4} — {card.type}
                    {card.frozen ? " (frozen)" : ""}
                    {card.status !== "active" ? ` (${card.status})` : ""}
                  </option>
                ))}
              </select>

              <div style={{ height: 12 }} />

              <label htmlFor="merchant">Merchant</label>
              <input
                id="merchant"
                name="merchant"
                required
                placeholder="Shoprite Lekki"
                style={{ width: "100%" }}
              />

              <div style={{ height: 12 }} />

              <label htmlFor="amount">Amount (₦)</label>
              <input
                id="amount"
                name="amount"
                type="number"
                min="0.01"
                step="0.01"
                required
                placeholder="2500.00"
                style={{ width: "100%" }}
              />

              <button type="submit" style={{ marginTop: 14, width: "100%" }}>
                Authorise
              </button>
            </form>
          )}
        </div>
      </div>

      <div className="card">
        <h2>What this simulates</h2>
        <p className="sub" style={{ margin: 0 }}>
          A real terminal sends this request from the card scheme, not from the customer&apos;s
          phone — which is why it sits behind <code>ADMIN_TOKEN</code> and not a customer
          session. An endpoint that lets a signed-in user charge a card is an endpoint that
          lets them charge <em>any</em> card. On approval the debit goes through the same
          ledger path as every other movement: no card-specific write, no stored balance to
          adjust.
        </p>
      </div>
    </AdminShell>
  );
}
