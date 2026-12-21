import type { ReactNode } from "react";

export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg className="connect-mark" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="#101113" />
      <path
        transform="translate(6 13) scale(.18)"
        d="M8 198 103 12h44L49 198Z M158 12h8v186h-38v-38H83l19-38h26V71Z M184 12h39v186h-39Z M235 161h51v37h-51Z"
        fill="#f4f4f5"
      />
    </svg>
  );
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
