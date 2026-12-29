import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage, findErrorTraceId } from "@t3tools/client-runtime/errors";
import {
  hostRequestObservedLabel,
  managedRelaySessionAtom,
  readManagedRelaySnapshotState,
  verifiedHostRequestCode,
  type HostRequestDecision,
} from "@t3tools/client-runtime/relay";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RelayClientEnvironmentRecord, RelayHostRequest } from "@t3tools/contracts/relay";
import { T3UIKit } from "app-t3uikit";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { type ReactNode, useRef, useState } from "react";
import { renderRoot, Text, View, ViewController } from "nitro-ui-renderer";

import { m as mNow, type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { RELAY_URL } from "../../cloud/config.ts";
import { copyText, openUrl, t3Platform } from "../../platform/native.ts";
import { formatRelativeTimeSentence, requestedAgo } from "@t3tools/client-runtime/relative-time";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";
import {
  cloudAccountAtom,
  decideManagedRelayHostRequestCommand,
  deregisterRelayEnvironment,
  useManagedRelayHostRequests,
  managedRelayQueries,
  relayEnvironmentDiscovery,
  signInToConnect,
  signOutOfConnect,
} from "../../state/cloud.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { useTheme } from "../../ui/theme.ts";
import { requestConnectOnboarding } from "./connectOnboarding.ts";
import { chooseOption, confirmAlert, impactHaptic, showAlert } from "../../ui/uikit.ts";

const linkedAtFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function linkedAtLabel(value: string, resolve: MessageResolver): string {
  const linkedAt = new Date(value);
  return Number.isNaN(linkedAt.getTime())
    ? resolve(msg("Link date unavailable"))
    : resolve(msg`Linked ${{ date: linkedAtFormatter.format(linkedAt) }}`);
}

function endpointLabel(
  environment: RelayClientEnvironmentRecord,
  resolve: MessageResolver,
): string {
  return environment.endpoint.providerKind === "cloudflare_tunnel"
    ? resolve(msg("Managed tunnel"))
    : resolve(msg("Activity publishing only"));
}

const EMPTY_ENVIRONMENTS_ATOM = Atom.make(
  AsyncResult.success<ReadonlyArray<RelayClientEnvironmentRecord>>([]),
).pipe(Atom.keepAlive, Atom.withLabel("nitro:managed-relay:environments:none"));

function useManagedRelayEnvironments() {
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  const result = useAtomValue(
    accountId === null ? EMPTY_ENVIRONMENTS_ATOM : managedRelayQueries.environmentsAtom(accountId),
  );
  return {
    ...readManagedRelaySnapshotState(result),
    accountId,
    refresh: () => {
      if (accountId !== null) managedRelayQueries.refreshEnvironments(appAtomRegistry, accountId);
    },
  };
}

/** The open account sheet: whether it opened signed in, fixed so signing in or out closes it. */
export const accountSheetOpenAtom = Atom.make<{
  readonly session: number;
  readonly signedIn: boolean;
} | null>(null).pipe(Atom.keepAlive, Atom.withLabel("nitro:t3-connect:account-sheet-open"));

/** apps/mobile's HostRequestsSection. Mounted only while the sheet is open, since it polls. */
function HostRequestRows() {
  const theme = useTheme();
  const typography = useAppearanceTypography();
  const m = useMessages();
  const now = useNowMinuteMs();
  const requests = useManagedRelayHostRequests();
  const [pendingId, setPendingId] = useState<string | null>(null);

  const list = requests.data ?? [];
  if (list.length === 0 && requests.error === null) return null;

  const run = async (request: RelayHostRequest, decision: HostRequestDecision) => {
    if (requests.accountId === null || pendingId !== null) return;
    setPendingId(request.requestId);
    const result = await runAtomCommand(appAtomRegistry, decideManagedRelayHostRequestCommand, {
      accountId: requests.accountId,
      request,
      decision,
    });
    setPendingId(null);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const cause = squashAtomCommandFailure(result);
    await showAlert(
      decision === "approve"
        ? mNow(msg("Could not add machine"))
        : mNow(msg("Could not reject machine")),
      cause instanceof Error
        ? (errorDisplayMessage(cause) ?? cause.message)
        : mNow(msg("Try again in a moment.")),
      [{ title: mNow(msg("OK")), style: "cancel" }],
    );
  };

  const muted = (key: string, text: string, color = theme.clerkForegroundMuted) => (
    <Text key={key} fontSize={14} color={color} numberOfLines={0}>
      {text}
    </Text>
  );
  const action = (key: string, label: string, onPress: () => void, primary = false) => (
    <Pressable
      key={key}
      onPress={onPress}
      layout={{ minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "center" }}
      style={{ opacity: pendingId === null ? 1 : 0.5 }}
    >
      <Text
        fontSize={16}
        fontWeight={primary ? "semibold" : "regular"}
        color={primary ? theme.clerkForeground : theme.clerkForegroundMuted}
      >
        {label}
      </Text>
    </Pressable>
  );

  return (
    <View key="host-requests">
      <ClerkSectionHeader>{m(msg("Machines waiting to join"))}</ClerkSectionHeader>
      {requests.error !== null ? (
        <ClerkCell key="host-requests-error">
          <View layout={{ flex: 1 }}>{muted("error", requests.error, theme.danger)}</View>
          {action("retry", m(msg("Retry")), requests.refresh, true)}
        </ClerkCell>
      ) : null}
      {list.map((request) => {
        const code = verifiedHostRequestCode(request);
        const observed = hostRequestObservedLabel(request);
        const { hostName, platform, arch, version } = request.reported;
        const requested = formatRelativeTimeSentence(request.createdAt, requestedAgo, m, now);
        return (
          <ClerkCell key={request.requestId}>
            <View layout={{ flex: 1, gap: 4 }}>
              <Text
                fontSize={16}
                color={theme.clerkForeground}
                numberOfLines={1}
                iosRenderer="label"
              >
                {hostName}
              </Text>
              {muted(
                "reported",
                m(
                  msg`Reported: ${{ platform }} ${{ arch }}, ${{ product: "T3 Code" }} ${{ version }}`,
                ),
              )}
              {observed ? muted("observed", m(msg`Seen from ${{ observed }}`)) : null}
              {requested ? muted("age", requested) : null}
              {code ? (
                <>
                  <Text
                    key="code"
                    fontSize={16}
                    color={theme.clerkForeground}
                    {...(typography.monoFont === undefined ? {} : { font: typography.monoFont })}
                  >
                    {code}
                  </Text>
                  {muted(
                    "hint",
                    request.status === "pending"
                      ? m(msg("Add it only if the machine shows this code."))
                      : m(msg("Waiting for the machine to connect")),
                  )}
                </>
              ) : (
                muted(
                  "mismatch",
                  m(msg("This request's key does not match. Reject it.")),
                  theme.danger,
                )
              )}
              <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 24 }}>
                {pendingId === request.requestId ? (
                  muted("working", m(msg("Working…")))
                ) : (
                  <>
                    {action("reject", m(msg("Reject")), () => void run(request, "reject"))}
                    {request.status === "pending" && code
                      ? action(
                          "approve",
                          m(msg("Add machine")),
                          () => void run(request, "approve"),
                          true,
                        )
                      : null}
                  </>
                )}
              </View>
            </View>
          </ClerkCell>
        );
      })}
    </View>
  );
}

/** apps/mobile's T3ConnectProfilePage: the account, its machine requests and registered servers. */
function T3ConnectProfilePage() {
  const theme = useTheme();
  const m = useMessages();
  const environmentsState = useManagedRelayEnvironments();
  const [deregisteringId, setDeregisteringId] = useState<EnvironmentId | null>(null);
  const pending = useRef(false);
  // Hide cached rows by linkedAt until refresh; re-linking changes linkedAt and restores them.
  const [removed, setRemoved] = useState<{
    readonly accountId: string | null;
    readonly linkedAtById: ReadonlyMap<EnvironmentId, string>;
  }>({ accountId: null, linkedAtById: new Map() });

  const deregister = async (environment: RelayClientEnvironmentRecord) => {
    const accountId = environmentsState.accountId;
    if (accountId === null || pending.current) return;
    pending.current = true;
    setDeregisteringId(environment.environmentId);
    const result = await runAtomCommand(appAtomRegistry, deregisterRelayEnvironment, {
      accountId,
      environmentId: environment.environmentId,
      linkedAt: environment.linkedAt,
    });
    pending.current = false;
    setDeregisteringId(null);
    // Also after a failure: the relay may have removed it first, or another device did.
    environmentsState.refresh();
    void runAtomCommand(appAtomRegistry, relayEnvironmentDiscovery.refreshAfterMutation, undefined);
    if (result._tag === "Success") {
      setRemoved((current) => {
        const linkedAtById = new Map(current.accountId === accountId ? current.linkedAtById : []);
        linkedAtById.set(environment.environmentId, environment.linkedAt);
        return { accountId, linkedAtById };
      });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const cause = squashAtomCommandFailure(result);
    const message =
      cause instanceof Error
        ? (errorDisplayMessage(cause) ?? cause.message)
        : mNow(msg("Could not deregister the server."));
    const traceId = findErrorTraceId(cause);
    const ok = { title: mNow(msg("OK")), style: "cancel" as const };
    const choice = await showAlert(
      mNow(msg("Could not deregister server")),
      traceId
        ? mNow(msg`${{ message }}

Trace ID: ${{ traceId }}`)
        : message,
      traceId ? [{ title: mNow(msg("Copy trace ID")) }, ok] : [ok],
    );
    if (traceId && choice === 0) copyText(traceId);
  };

  const openActions = async (environment: RelayClientEnvironmentRecord) => {
    if (deregisteringId !== null) return;
    const index = await chooseOption(environment.label, [
      { title: mNow(msg("Deregister")), selected: false },
    ]);
    if (index !== 0) return;
    const confirmed = await confirmAlert({
      title: mNow(msg("Deregister server?")),
      message: mNow(
        msg`“${{ environment: environment.label }}” will be removed from this account. ${{ product: "T3 Connect" }} access will be revoked, any managed tunnel will be removed, and a host space will become available. Local connections on your devices are not changed.`,
      ),
      confirmTitle: mNow(msg("Deregister")),
      destructive: true,
    });
    if (confirmed) void deregister(environment);
  };

  const removedLinkedAt =
    removed.accountId === environmentsState.accountId
      ? removed.linkedAtById
      : new Map<EnvironmentId, string>();
  const environments = (environmentsState.data ?? []).filter(
    (environment) => removedLinkedAt.get(environment.environmentId) !== environment.linkedAt,
  );
  const initialLoad =
    environmentsState.accountId === null ||
    (environmentsState.data === null && environmentsState.error === null);
  const errorTraceId = environmentsState.errorTraceId;

  const rows: ReactNode[] = [];
  if (environmentsState.error !== null) {
    rows.push(
      <ClerkRow
        key="error"
        title={m(msg`Could not load ${{ product: "T3 Connect" }} environments`)}
        subtitle={environmentsState.error}
      />,
    );
    if (errorTraceId !== null) {
      rows.push(
        <ClerkButtonRow
          key="trace"
          label={m(msg("Copy trace ID"))}
          onPress={() => copyText(errorTraceId)}
        />,
      );
    }
  } else if (initialLoad) {
    rows.push(
      <ClerkCell key="loading">
        <Text fontSize={16} color={theme.clerkForegroundMuted}>
          {m(msg("Loading environments"))}
        </Text>
      </ClerkCell>,
    );
  } else if (environments.length === 0) {
    rows.push(
      <ClerkRow
        key="empty"
        title={m(msg("No servers registered"))}
        subtitle={m(
          msg`Link a server from its local Settings to reach it through ${{ product: "T3 Connect" }}.`,
        )}
      />,
    );
  } else {
    for (const environment of environments) {
      const busy = deregisteringId === environment.environmentId;
      rows.push(
        <ClerkRow
          key={environment.environmentId}
          title={environment.label}
          subtitle={`${linkedAtLabel(environment.linkedAt, m)} · ${endpointLabel(environment, m)}`}
          accessory={
            busy ? (
              <Text fontSize={14} color={theme.clerkForegroundMuted}>
                {m(msg("Deregistering…"))}
              </Text>
            ) : (
              <Pressable
                onPress={() => void openActions(environment)}
                layout={{ width: 30, height: 30, alignItems: "center", justifyContent: "center" }}
                style={{ opacity: deregisteringId === null ? 1 : 0.5 }}
              >
                <Icon name="ellipsis" size={18} color={theme.clerkForegroundMuted} />
              </Pressable>
            )
          }
        />,
      );
    }
  }

  return (
    <ScrollPage
      paddingBottom={32}
      background={theme.clerkPage}
      refreshControl={{
        refreshing: environmentsState.isPending && environmentsState.data !== null,
        onRefresh: () => {
          environmentsState.refresh();
          if (environmentsState.accountId !== null) {
            managedRelayQueries.refreshHostRequests(appAtomRegistry, environmentsState.accountId);
          }
        },
      }}
    >
      <AccountRows key="account" />
      <HostRequestRows key="host-requests" />
      <ClerkSectionHeader key="header">{m(msg("Registered servers"))}</ClerkSectionHeader>
      {rows}
      <Text
        key="footer"
        fontSize={12}
        lineHeight={18}
        color={theme.clerkForegroundMuted}
        numberOfLines={0}
        layout={{ paddingLeft: 24, paddingRight: 24, paddingTop: 24 }}
      >
        {m(msg("Connections on this device are managed in Settings."))}
      </Text>
    </ScrollPage>
  );
}

/** Who is signed in, where the account is managed, and the way out. */
function AccountRows() {
  const m = useMessages();
  const account = useAtomValue(cloudAccountAtom);
  const [signingOut, setSigningOut] = useState(false);
  if (account === null) return null;

  const signOut = async () => {
    const confirmed = await confirmAlert({
      title: mNow(msg("Sign out?")),
      message: mNow(
        msg`This device stops reaching servers through ${{ product: "T3 Connect" }} and stops getting its notifications. Local connections stay.`,
      ),
      confirmTitle: mNow(msg("Sign out")),
      destructive: true,
    });
    if (!confirmed) return;
    setSigningOut(true);
    try {
      await signOutOfConnect();
      uikit().dismissSheet();
    } catch (cause) {
      await showAlert(
        mNow(msg("Could not sign out")),
        cause instanceof Error ? cause.message : mNow(msg("Try again in a moment.")),
        [{ title: mNow(msg("OK")), style: "cancel" }],
      );
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <View>
      <ClerkSectionHeader>{m(msg("Account"))}</ClerkSectionHeader>
      <ClerkRow title={account.name || (account.email ?? "")} subtitle={account.email ?? ""} />
      <ClerkButtonRow label={m(msg("Manage account"))} onPress={() => openUrl(RELAY_URL)} />
      <ClerkButtonRow
        label={signingOut ? m(msg("Signing out…")) : m(msg("Sign out"))}
        destructive
        disabled={signingOut}
        onPress={() => void signOut()}
      />
    </View>
  );
}

type SignInState =
  | { readonly _tag: "Idle" }
  | { readonly _tag: "Starting" }
  | { readonly _tag: "Waiting"; readonly url: string; readonly code: string }
  | { readonly _tag: "Failed"; readonly message: string };

let signInAttempt: AbortController | undefined;

/** apps/mobile's device sign-in: the system browser approves the code shown here. */
function SignIn() {
  const theme = useTheme();
  const typography = useAppearanceTypography();
  const m = useMessages();
  const [state, setState] = useState<SignInState>({ _tag: "Idle" });

  const start = async () => {
    signInAttempt?.abort();
    const controller = new AbortController();
    signInAttempt = controller;
    setState({ _tag: "Starting" });
    try {
      await signInToConnect(async (url, code) => {
        setState({ _tag: "Waiting", url, code });
        await t3Platform().openURL(url);
      }, controller.signal);
      impactHaptic();
      uikit().dismissSheet();
    } catch (cause) {
      if (controller.signal.aborted) return;
      setState({
        _tag: "Failed",
        message: cause instanceof Error ? cause.message : mNow(msg("Sign-in did not finish.")),
      });
    }
  };
  const cancel = () => {
    signInAttempt?.abort();
    setState({ _tag: "Idle" });
  };

  return (
    <ScrollPage
      gap={20}
      paddingTop={32}
      paddingBottom={32}
      paddingHorizontal={24}
      background={theme.clerkPage}
    >
      <View key="intro" layout={{ gap: 8 }}>
        <Text fontSize={24} fontWeight="semibold" color={theme.clerkForeground} numberOfLines={0}>
          {m(msg`Sign in to ${{ product: "T3 Connect" }}`)}
        </Text>
        <Text fontSize={16} lineHeight={22} color={theme.clerkForegroundMuted} numberOfLines={0}>
          {m(msg("Reach your servers from anywhere and get notified when agents need you."))}
        </Text>
      </View>
      {state._tag === "Waiting" ? (
        <>
          <View
            key="code"
            layout={{
              alignItems: "center",
              gap: 8,
              paddingTop: 20,
              paddingBottom: 20,
              paddingLeft: 16,
              paddingRight: 16,
            }}
            style={{ cornerRadius: 16, borderColor: theme.clerkBorder }}
          >
            <Text fontSize={14} color={theme.clerkForegroundMuted}>
              {m(msg("Check that your browser shows this code"))}
            </Text>
            <Text
              fontSize={30}
              fontWeight="semibold"
              color={theme.clerkForeground}
              {...(typography.monoFont === undefined ? {} : { font: typography.monoFont })}
            >
              {state.code}
            </Text>
          </View>
          <Button
            key="reopen"
            label={m(msg("Open browser again"))}
            icon="globe"
            fullWidth
            onPress={() => openUrl(state.url)}
          />
          <Button key="cancel" label={m(msg("Cancel"))} tone="text" fullWidth onPress={cancel} />
        </>
      ) : (
        <>
          {state._tag === "Failed" ? (
            <Text key="error" fontSize={14} color={theme.danger} numberOfLines={0}>
              {state.message}
            </Text>
          ) : null}
          <Button
            key="start"
            label={state._tag === "Failed" ? m(msg("Try again")) : m(msg("Continue in browser"))}
            tone="primary"
            fullWidth
            disabled={state._tag === "Starting"}
            onPress={() => void start()}
          />
        </>
      )}
    </ScrollPage>
  );
}

function ClerkSectionHeader(props: { readonly children: string }) {
  const theme = useTheme();
  return (
    <View>
      <Text
        fontSize={12}
        fontWeight="medium"
        color={theme.clerkForegroundMuted}
        layout={{ paddingLeft: 24, paddingRight: 24, paddingTop: 32, paddingBottom: 16 }}
      >
        {props.children.toUpperCase()}
      </Text>
      <View layout={{ height: 1 }} style={{ background: theme.clerkBorder }} />
    </View>
  );
}

function ClerkButtonRow(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={props.onPress}
      disabled={props.disabled === true}
      style={{ opacity: props.disabled === true ? 0.5 : 1 }}
    >
      <ClerkCell>
        <Text
          fontSize={16}
          fontWeight="semibold"
          color={props.destructive === true ? theme.danger : theme.clerkForeground}
        >
          {props.label}
        </Text>
      </ClerkCell>
    </Pressable>
  );
}

function ClerkCell(props: { readonly children: ReactNode }) {
  const theme = useTheme();
  return (
    <View>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingLeft: 24,
          paddingRight: 24,
          paddingTop: 16,
          paddingBottom: 16,
        }}
      >
        {props.children}
      </View>
      <View layout={{ height: 1 }} style={{ background: theme.clerkBorder }} />
    </View>
  );
}

function ClerkRow(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly accessory?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <ClerkCell>
      <View layout={{ flex: 1, gap: 2 }}>
        <Text fontSize={16} color={theme.clerkForeground} numberOfLines={1} iosRenderer="label">
          {props.title}
        </Text>
        <Text fontSize={14} color={theme.clerkForegroundMuted} numberOfLines={2}>
          {props.subtitle}
        </Text>
      </View>
      {props.accessory}
    </ClerkCell>
  );
}

let sheet: ViewController | undefined;
let native: T3UIKit | undefined;
let sessions = 0;
const uikit = () => (native ??= new T3UIKit());

function AccountSheet() {
  const open = useAtomValue(accountSheetOpenAtom);
  if (open === null) return null;
  return open.signedIn ? (
    <T3ConnectProfilePage key={open.session} />
  ) : (
    <SignIn key={open.session} />
  );
}

/**
 * apps/mobile's T3 Account sheet: device sign-in while signed out, else the account and its
 * servers. Its React root is made once and reused. Signing in or out closes it.
 */
export function openAccount(): void {
  if (sheet === undefined) {
    sheet = new ViewController();
    renderRoot(
      <RegistryContext.Provider value={appAtomRegistry}>
        <AccountSheet />
      </RegistryContext.Provider>,
      sheet,
    );
  }
  const accountId = appAtomRegistry.get(managedRelaySessionAtom)?.accountId ?? null;
  if (accountId !== null) {
    managedRelayQueries.refreshHostRequests(appAtomRegistry, accountId);
    managedRelayQueries.refreshEnvironments(appAtomRegistry, accountId);
  }
  const before = appAtomRegistry.get(cloudAccountAtom)?.userId ?? null;
  appAtomRegistry.set(accountSheetOpenAtom, { session: ++sessions, signedIn: before !== null });
  uikit().presentSheet(
    sheet,
    mNow(msg("T3 Account")),
    "",
    false,
    () => {},
    () => {
      signInAttempt?.abort();
      appAtomRegistry.set(accountSheetOpenAtom, null);
      const after = appAtomRegistry.get(cloudAccountAtom)?.userId ?? null;
      if (after !== null && after !== before) {
        void requestConnectOnboarding(after).catch(() => undefined);
      }
    },
  );
}
