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
        <div className="admin-brand" style={{ borderBottom: "none", marginBottom: 8 }}>
          Swift<span>Bank</span>
          <small>Operations</small>
        </div>

        <div className="card">
          {!configured ? (
            <>
              <div className="alert bad">Admin access isn&apos;t configured.</div>
              <p className="sub" style={{ margin: 0 }}>
                Set <code>ADMIN_TOKEN</code> in <code>.env.local</code> and restart the
                server. Generate one with <code>openssl rand -base64 32</code>.
              </p>
            </>
          ) : (
            <>
              {error ? <div className="alert bad">That token isn&apos;t right.</div> : null}

              <form action="/api/admin/session" method="post">
                <label htmlFor="token">Admin token</label>
                <input
                  id="token"
                  name="token"
                  type="password"
                  autoComplete="off"
                  autoFocus
                  required
                  style={{ width: "100%" }}
                />
                <button type="submit">Sign in</button>
              </form>
            </>
          )}
        </div>

        <p className="sub" style={{ fontSize: 12, marginTop: 14, textAlign: "center" }}>
          Internal tooling. Not a customer login.
        </p>
      </div>
    </div>
  );
}
