import { UserButton, useAuth } from "@clerk/react";
import { T, useGT, useMessages } from "gt-react";
import { LogInIcon, RotateCwIcon } from "lucide-react";

import { useCloudAuth } from "../../cloud/cloudAuth";
import { hasCloudPublicConfig, resolveCloudAuthProvider } from "../../cloud/publicConfig";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { T3_CONNECT_ACCOUNT_PAGES, useT3ConnectAccountPage } from "./T3ConnectAccountPages";

export function T3ConnectSidebarSignIn() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredT3ConnectSidebarSignIn />;
}

export function T3ConnectSidebarAvatar() {
  const provider = resolveCloudAuthProvider();
  if (provider === null) return null;

  return provider === "akyon" ? <AkyonSidebarAvatar /> : <ConfiguredT3ConnectSidebarAvatar />;
}

function AkyonSidebarAvatar() {
  const { user } = useCloudAuth();
  const { open } = useT3ConnectAccountPage();
  const gt = useGT();

  if (!user || !open) return null;
  const initial = (user.name ?? user.email ?? "?").trim().charAt(0).toUpperCase();

  return (
    <button
      type="button"
      aria-label={gt`Account`}
      className="mb-1 rounded-lg p-1 hover:bg-sidebar-row-hover"
      onClick={() => open()}
    >
      <span className="flex size-7 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
        {initial}
      </span>
    </button>
  );
}

function ConfiguredT3ConnectSidebarAvatar() {
  const { isLoaded, isSignedIn } = useAuth();
  const m = useMessages();

  if (!isLoaded || !isSignedIn) return null;

  return (
    <UserButton
      appearance={{
        elements: {
          avatarBox: "size-7",
          // Clerk's unlayered trigger reset (padding, radius, background) beats layered utilities.
          userButtonTrigger: "mb-1! rounded-lg! p-1! hover:bg-sidebar-row-hover!",
        },
      }}
    >
      {T3_CONNECT_ACCOUNT_PAGES.map((page) => (
        <UserButton.UserProfilePage
          key={page.url}
          label={m(page.label)}
          labelIcon={page.icon}
          url={page.url}
        >
          {page.content}
        </UserButton.UserProfilePage>
      ))}
    </UserButton>
  );
}

function ConfiguredT3ConnectSidebarSignIn() {
  const { isLoaded, isSignedIn, loadFailed, openSignIn } = useCloudAuth();

  if (loadFailed) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton onClick={openSignIn}>
            <RotateCwIcon />
            <span>
              <T>Retry AlCode Connect</T>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }
  if (!isLoaded || isSignedIn) return null;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton onClick={openSignIn}>
          <LogInIcon />
          <span>
            <T>Sign in to AlCode Connect</T>
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
