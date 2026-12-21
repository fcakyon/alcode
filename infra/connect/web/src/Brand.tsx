import type { ReactNode } from "react";

/** BrandMark draws the Akyon Connect mark: two linked nodes on the brand tile. */
export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg className="connect-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="var(--connect-brand)" />
      <path
        d="M12.5 16h7"
        stroke="var(--connect-brand-ink)"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <circle
        cx="10"
        cy="16"
        r="4.2"
        fill="none"
        stroke="var(--connect-brand-ink)"
        strokeWidth="2.4"
      />
      <circle cx="22" cy="16" r="4.2" fill="var(--connect-brand-ink)" />
    </svg>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="connect" data-pbauth-theme="auto">
      <header className="connect__bar">
        <a className="connect__brand" href="/" translate="no">
          <BrandMark />
          <span>
            Akyon <strong>Connect</strong>
          </span>
        </a>
      </header>
      <main className="connect__main">{children}</main>
      <footer className="connect__footer">
        <span translate="no">Akyon Labs</span>
        <a href="mailto:support@akyonlabs.com">Support</a>
      </footer>
    </div>
  );
}
