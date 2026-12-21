import { AuthCard, LinkedAccounts } from "pocketbase-auth";
import { ConnectedApps } from "pocketbase-auth/oauth";
import { BrandLockup } from "./Brand";
import { auth, oauth, pb, useUser } from "./pb";

export function AccountPage() {
  const user = useUser();
  if (!user) {
    // Link-mode emails open this page with ?verify= or ?reset=.
    const query = new URLSearchParams(window.location.search);
    return (
      <AuthCard
        client={auth}
        brand={<BrandLockup />}
        title="Sign in to AlCode Connect"
        returnTo="/"
        verifyToken={query.get("verify") ?? undefined}
        resetToken={query.get("reset") ?? undefined}
        onAuthenticated={() => window.history.replaceState(null, "", "/")}
      />
    );
  }
  return (
    <div className="connect-account">
      <BrandLockup />
      <section className="connect-identity" aria-labelledby="account-title">
        <div className="connect-identity__text">
          <h1 id="account-title">Account</h1>
          <p translate="no" dir="ltr">
            {user.email || user.name}
          </p>
        </div>
        <button
          type="button"
          className="pbauth-button pbauth-button--secondary"
          onClick={() => pb.authStore.clear()}
        >
          Sign out
        </button>
      </section>
      <LinkedAccounts client={auth} title="Sign-in methods" />
      <ConnectedApps client={oauth} title="Connected apps and devices" />
    </div>
  );
}
