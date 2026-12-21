import type { ReactNode } from "react";
import markUrl from "./mark.svg";

export function BrandMark({ size = 28 }: { size?: number }) {
  return <img className="connect-mark" src={markUrl} width={size} height={size} alt="" />;
}

/** BrandLockup is the AlCode Connect wordmark that opens each card, as the product mark does on upstream Connect. */
export function BrandLockup() {
  return (
    <span className="connect-lockup" translate="no">
      <BrandMark size={20} />
      AlCode Connect
    </span>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="connect" data-pbauth-theme="auto">
      <main className="connect__main">{children}</main>
      <footer className="connect__footer">
        <span translate="no">Akyon Labs</span>
        <a href="mailto:support@akyonlabs.com">Support</a>
      </footer>
    </div>
  );
}
