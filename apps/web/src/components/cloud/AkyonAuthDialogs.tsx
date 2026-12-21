import { useAtomValue } from "@effect/atom-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { CheckIcon, CopyIcon, ExternalLinkIcon, LogOutIcon } from "lucide-react";

import {
  akyonAccountPageAtom,
  akyonAuthStateAtom,
  akyonIssuer,
  akyonSignInPromptAtom,
  closeAkyonSignIn,
  signOutAkyon,
  startAkyonSignIn,
} from "../../cloud/akyonAuth";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { ensureLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { T3_CONNECT_ACCOUNT_PAGES } from "../clerk/T3ConnectAccountPages";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";

/** The device-code sign-in and the account pages, rendered inside the app's providers. */
export function AkyonAuthDialogs() {
  return (
    <>
      <AkyonSignInDialog />
      <AkyonAccountDialog />
    </>
  );
}

function AkyonSignInDialog() {
  const gt = useGT();
  const prompt = useAtomValue(akyonSignInPromptAtom);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    target: {
      target: "sign-in code",
      unavailableMessage: msg("Clipboard API is unavailable while copying the sign-in code."),
      failureMessage: msg("Failed to copy the sign-in code to the clipboard."),
    },
  });
  return (
    <Dialog
      open={prompt !== null}
      onOpenChange={(open) => {
        if (!open) closeAkyonSignIn();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{gt`Sign in to AlCode Connect`}</DialogTitle>
          <DialogDescription>
            <T>Approve this device on the AlCode Connect page with the code below.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {prompt?.status === "starting" ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner size="sm" tone="muted" />
              <T>Starting the sign-in…</T>
            </p>
          ) : null}
          {prompt?.status === "code" ? (
            <div className="grid gap-4">
              <code
                aria-label={gt`Sign-in code`}
                className="block font-mono text-2xl tracking-widest text-foreground select-all"
              >
                {prompt.code}
              </code>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  onClick={() => void ensureLocalApi().shell.openExternal(prompt.url)}
                >
                  <ExternalLinkIcon aria-hidden />
                  {gt`Open ${{ host: new URL(prompt.url).host }}`}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => copyToClipboard(prompt.code, undefined)}
                >
                  {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                  <T>Copy code</T>
                </Button>
              </div>
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner size="sm" tone="muted" />
                <T>Waiting for approval…</T>
              </p>
            </div>
          ) : null}
          {prompt?.status === "failed" ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {prompt.message ?? gt`Could not sign in. Try again.`}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={closeAkyonSignIn}>
            <T>Cancel</T>
          </Button>
          {prompt?.status === "failed" ? (
            <Button onClick={startAkyonSignIn}>
              <T>Try again</T>
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function AkyonAccountDialog() {
  const gt = useGT();
  const m = useMessages();
  const page = useAtomValue(akyonAccountPageAtom);
  const auth = useAtomValue(akyonAuthStateAtom);
  const user = auth.status === "ready" ? auth.user : null;
  const current = T3_CONNECT_ACCOUNT_PAGES.find((entry) => entry.url === page);
  const close = () => appAtomRegistry.set(akyonAccountPageAtom, null);
  return (
    <Dialog
      open={user !== null && current !== undefined}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{user?.name ?? gt`Account`}</DialogTitle>
          {user ? <DialogDescription>{user.email}</DialogDescription> : null}
        </DialogHeader>
        <DialogPanel>
          <nav aria-label={gt`Account pages`} className="flex flex-wrap gap-1">
            {T3_CONNECT_ACCOUNT_PAGES.map((entry) => (
              <Button
                key={entry.url}
                size="sm"
                variant={entry.url === page ? "secondary" : "ghost"}
                aria-current={entry.url === page ? "page" : undefined}
                onClick={() => appAtomRegistry.set(akyonAccountPageAtom, entry.url)}
              >
                {entry.icon}
                {m(entry.label)}
              </Button>
            ))}
          </nav>
          {current?.content}
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button
            variant="ghost"
            onClick={() => void ensureLocalApi().shell.openExternal(akyonIssuer())}
          >
            <ExternalLinkIcon aria-hidden />
            <T>Manage Akyon account</T>
          </Button>
          <Button variant="outline" onClick={() => void signOutAkyon()}>
            <LogOutIcon aria-hidden />
            <T>Sign out</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
