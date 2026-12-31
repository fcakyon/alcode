declare global {
  interface Window {
    /** Set by the hosted page itself, see vite/hostedPage.ts. Other builds always load the app. */
    readonly alcodeFirstVisit?: Promise<boolean>;
  }
}

/** Whether the landing page can show without the app. */
export async function isFirstHostedVisit(): Promise<boolean> {
  return (await window.alcodeFirstVisit) ?? false;
}
