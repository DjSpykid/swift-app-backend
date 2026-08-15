import { redirect } from "next/navigation";
import { adminConfigured, isAdminSession } from "@/lib/adminAuth";
import "./admin.css";

export const dynamic = "force-dynamic";

export default async function AdminLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  if (await isAdminSession()) redirect("/admin/users");

  const { error } = await searchParams;
  const configured = adminConfigured();

  return (
    <div className="login-wrap">
      <div className="login-box">
        <div className="admin-brand">
          Swift<span>Bank</span>
          <small>Operations</small>
        </div>

        <div className="card">
          {!configured ? (
            <>
              <div className="alert bad"><strong>Not configured.</strong></div>
              <p className="hint">
                Set <code>ADMIN_TOKEN</code> in <code>.env.local</code> and restart the
                server. Generate one with <code>openssl rand -base64 32</code>.
              </p>
            </>
          ) : (
            <>
              {error ? (
                <div className="alert bad"><strong>That token isn&apos;t right.</strong></div>
              ) : null}

              <form action="/api/admin/session" method="post">
                <div className="field">
                  <label htmlFor="token">Admin token</label>
                  <input
                    id="token"
                    name="token"
                    type="password"
                    autoComplete="off"
                    autoFocus
                    required
                    placeholder="Paste your ADMIN_TOKEN"
                  />
                </div>
                <button className="block" type="submit">Sign in</button>
              </form>
            </>
          )}
        </div>

        <p className="foot">Internal tooling. Not a customer login.</p>
      </div>
    </div>
  );
}
