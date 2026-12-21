import "pocketbase-auth/pbauth.css";
import "./connect.css";
import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AccountPage } from "./AccountPage";
import { ActivatePage } from "./ActivatePage";
import { AuthorizePage } from "./AuthorizePage";
import { Shell } from "./Brand";

const pages: Record<string, () => ReactNode> = {
  "/activate": ActivatePage,
  "/oauth/authorize": AuthorizePage,
};
const Page = pages[window.location.pathname.replace(/\/+$/, "")] ?? AccountPage;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Shell>
      <Page />
    </Shell>
  </StrictMode>,
);
