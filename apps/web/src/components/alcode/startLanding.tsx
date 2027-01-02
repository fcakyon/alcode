import "../../i18n/initializeI18n";
import { GTProvider, setLocale } from "gt-react";
import { StrictMode, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import "@fontsource-variable/inter";
import "./startLanding.css";

import { DEFAULT_LOCALE, resolveWebLocaleSelection } from "../../i18n/locales";
import { HostedLanding, type HostedLandingProps } from "./HostedLanding";

const SettingsLink: HostedLandingProps["SettingsLink"] = (props) => (
  <a href="/settings/connections" {...props} />
);

function StandaloneLanding({ openApp }: { readonly openApp: () => Promise<void> }) {
  const [state, setState] = useState<"idle" | "opening" | "failed">("idle");
  const openSignIn = () => {
    // Browsers keep a failed import until the page reloads.
    if (state === "failed") {
      window.location.reload();
      return;
    }
    setState("opening");
    openApp().catch((error: unknown) => {
      console.error("Could not open the app.", error);
      setState("failed");
    });
  };
  return (
    <HostedLanding
      auth={{
        isLoaded: state === "idle",
        isSignedIn: false,
        loadFailed: state === "failed",
        openSignIn,
      }}
      SettingsLink={SettingsLink}
    />
  );
}

/** Renders the landing page alone. Signing in loads the app, which takes over the page. */
async function startLanding(): Promise<void> {
  const { catalogLocale } = resolveWebLocaleSelection("system", navigator.languages);
  await setLocale(catalogLocale).catch(() => setLocale(DEFAULT_LOCALE));

  // The app renders into #root itself, so this page gets an element of its own there.
  const container = document.createElement("div");
  document.getElementById("root")!.replaceChildren(container);
  const root = createRoot(container);

  const openApp = async () => {
    const { startup } = await import("../../main");
    await startup;
    root.unmount();
    const { restoreAkyonSession, startAkyonSignIn } = await import("../../cloud/akyonAuth");
    await restoreAkyonSession();
    startAkyonSignIn();
  };
  flushSync(() =>
    root.render(
      <StrictMode>
        <GTProvider>
          <StandaloneLanding openApp={openApp} />
        </GTProvider>
      </StrictMode>,
    ),
  );
  delete document.documentElement.dataset.landing;
}

export const startup = startLanding();
