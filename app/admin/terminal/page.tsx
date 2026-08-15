import { redirect } from "next/navigation";
import { isAdminSession } from "@/lib/adminAuth";
import { balanceForUser, cardsForUser, listUsers } from "@/lib/adminData";
import { AdminShell, Stat, naira } from "../AdminShell";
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
          <strong>APPROVED</strong> {naira(Number(approved))} at {merchant} — debited and
          recorded on the ledger.
        </div>
      ) : null}
      {declined ? (
        <div className="alert bad">
          <strong>{DECLINE_COPY[declined] ?? declined}</strong>
          <span>No money moved.</span>
        </div>
      ) : null}
      {error ? <div className="alert bad"><strong>Check the form.</strong> {error}</div> : null}

      {selected ? (
        <div className="stats">
          <Stat label="Available balance" value={naira(balance)} tone={balance > 0 ? "ok" : "bad"} />
          <Stat label="Cards on file" value={cards.length} />
          <Stat
            label="Chargeable now"
            value={cards.filter((c) => !c.frozen && c.status === "active").length}
            tone={cards.some((c) => !c.frozen && c.status === "active") ? "ok" : "warn"}
          />
        </div>
      ) : null}

      <div className="grid-2">
        {/* Step 1: pick a cardholder. A plain GET so the page reloads with
            their cards, no client JavaScript involved. */}
        <div className="card">
          <h2><span className="step">1</span> Cardholder</h2>
          <form method="get" className="row">
            <div className="grow field">
              <label htmlFor="userId">User</label>
              <select id="userId" name="userId" defaultValue={selected}>
                <option value="">Choose a user…</option>
                {users.map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.fullName} — {user.email}
                  </option>
                ))}
              </select>
            </div>
            <button type="submit">Load cards</button>
          </form>

          {!selected ? (
            <p className="hint" style={{ marginTop: 14 }}>
              Pick a customer to load their cards.
            </p>
          ) : null}
        </div>

        {/* Step 2: authorise. */}
        <div className="card">
          <h2><span className="step">2</span> Authorise</h2>

          {!selected ? (
            <p className="hint">Choose a cardholder first.</p>
          ) : cards.length === 0 ? (
            <p className="hint">That user has no cards yet.</p>
          ) : (
            <form action={authorizeCardPayment}>
              <input type="hidden" name="userId" value={selected} />

              <div className="field">
              <label htmlFor="cardId">Card</label>
              <select id="cardId" name="cardId" required>
                {cards.map((card) => (
                  <option key={card._id.toString()} value={card._id.toString()}>
                    {card.scheme} •••• {card.last4} — {card.type}
                    {card.frozen ? " (frozen)" : ""}
                    {card.status !== "active" ? ` (${card.status})` : ""}
                  </option>
                ))}
              </select>
              </div>

              <div className="field">
                <label htmlFor="merchant">Merchant</label>
                <input id="merchant" name="merchant" required placeholder="Shoprite Lekki" />
              </div>

              <div className="field">
                <label htmlFor="amount">Amount (₦)</label>
                <input
                  id="amount"
                  name="amount"
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  placeholder="2500.00"
                />
              </div>

              <button className="block" type="submit">Authorise payment</button>
            </form>
          )}
        </div>
      </div>

      <div className="card">
        <h2>What this simulates</h2>
        <p className="hint">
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
