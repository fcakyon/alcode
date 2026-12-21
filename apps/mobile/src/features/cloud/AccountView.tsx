import { T, useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";

import { Button } from "../../components/ui/Button";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { signInToAkyon, useAkyonAccount } from "./akyonAccount";
import { T3ConnectProfilePage } from "./T3ConnectProfilePage";

/** Sign-in or the profile. Signing in or out finishes its job, so it closes. */
export function AccountView(props: { readonly onClose: () => void }) {
  const { isLoaded, isSignedIn } = useAkyonAccount();
  // Fixed once the session restores, so signing out closes the profile instead of flashing the
  // sign-in form, and signing in closes before onboarding presents its own sheet.
  const [shownSignedIn, setShownSignedIn] = useState<boolean | null>(null);
  if (isLoaded && shownSignedIn === null) setShownSignedIn(isSignedIn === true);
  const { onClose } = props;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the sheet when the Akyon session reports a sign-in or sign-out
  useEffect(() => {
    if (shownSignedIn !== null && isLoaded && (isSignedIn === true) !== shownSignedIn) onClose();
  }, [isLoaded, isSignedIn, onClose, shownSignedIn]);

  return (
    <View collapsable={false} className="flex-1 overflow-hidden bg-sheet">
      {shownSignedIn === null ? null : shownSignedIn ? <T3ConnectProfilePage /> : <SignIn />}
    </View>
  );
}

type SignInState =
  | { readonly _tag: "Idle" }
  | { readonly _tag: "Starting" }
  | { readonly _tag: "Waiting"; readonly url: string; readonly code: string }
  | { readonly _tag: "Failed"; readonly message: string };

/** Device sign-in: the system browser approves the code shown here. */
function SignIn() {
  const gt = useGT();
  const [state, setState] = useState<SignInState>({ _tag: "Idle" });
  const attempt = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops waiting on the issuer once the sheet closes mid sign-in
  useEffect(() => () => attempt.current?.abort(), []);

  const start = async () => {
    attempt.current?.abort();
    const controller = new AbortController();
    attempt.current = controller;
    setState({ _tag: "Starting" });
    try {
      await signInToAkyon(async (url, code) => {
        setState({ _tag: "Waiting", url, code });
        await tryOpenExternalUrl(url, "provider-auth");
      }, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      setState({
        _tag: "Failed",
        message: error instanceof Error ? error.message : gt`Sign-in did not finish.`,
      });
    }
  };
  const cancel = () => {
    attempt.current?.abort();
    setState({ _tag: "Idle" });
  };

  return (
    <ScrollView
      className="flex-1"
      contentContainerClassName="gap-5 px-6 pt-8 pb-8"
      contentInsetAdjustmentBehavior="automatic"
    >
      <View className="gap-2">
        <Text className="text-2xl font-semibold text-foreground">
          {gt`Sign in to ${{ product: "AlCode Connect" }}`}
        </Text>
        <Text className="text-base leading-normal text-foreground-muted">
          <T>Reach your servers from anywhere and get notified when agents need you.</T>
        </Text>
      </View>

      {state._tag === "Waiting" ? (
        <>
          <View className="items-center gap-2 rounded-2xl border border-border px-4 py-5">
            <Text className="text-sm text-foreground-muted">
              <T>Check that your browser shows this code</T>
            </Text>
            <Text
              selectable
              accessibilityLabel={state.code.split("").join(" ")}
              className="font-mono text-3xl font-semibold tracking-[4px] text-foreground"
            >
              {state.code}
            </Text>
          </View>
          <Button
            label={gt`Open browser again`}
            icon="safari"
            fullWidth
            onPress={() => void tryOpenExternalUrl(state.url, "provider-auth")}
          />
          <Button label={gt`Cancel`} tone="text" fullWidth onPress={cancel} />
        </>
      ) : (
        <>
          {state._tag === "Failed" ? (
            <Text
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              className="text-sm text-danger-foreground"
            >
              {state.message}
            </Text>
          ) : null}
          <Button
            label={state._tag === "Failed" ? gt`Try again` : gt`Continue in browser`}
            tone="primary"
            fullWidth
            loading={state._tag === "Starting"}
            disabled={state._tag === "Starting"}
            onPress={() => void start()}
          />
        </>
      )}
    </ScrollView>
  );
}
