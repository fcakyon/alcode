import { AuthCard } from "pocketbase-auth";
import {
  PBOAuthError,
  type ConsentDecision,
  type DeviceAuthorization,
  type DeviceConsentClient,
} from "pocketbase-auth/oauth";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BrandLockup } from "./Brand";
import { auth, oauth, pb, useUser } from "./pb";

const USER_CODE_LENGTH = 10;

/** normalizeUserCode keeps the letters and digits of a typed, pasted or linked code, uppercased and without its dash. */
export const normalizeUserCode = (raw: string) =>
  raw
    .replace(/[^a-z0-9]/gi, "")
    .toUpperCase()
    .slice(0, USER_CODE_LENGTH);

const formatUserCode = (code: string) =>
  code.length > 5 ? `${code.slice(0, 5)}-${code.slice(5)}` : code;

type Step =
  | { kind: "entry"; error?: string }
  | { kind: "checking" }
  | {
      kind: "review";
      request: DeviceAuthorization;
      label: string;
      confirmed: boolean;
      busy?: ConsentDecision;
      error?: string;
      labelError?: string;
    }
  | { kind: "done"; decision: ConsentDecision; clientName: string };

const isLabelError = (error: unknown): error is PBOAuthError =>
  error instanceof PBOAuthError &&
  error.code === "invalid_request" &&
  error.message.toLowerCase().startsWith("label ");

function messageOf(error: unknown): string {
  switch (error instanceof PBOAuthError ? error.code : undefined) {
    case "invalid_request":
      return "This code is invalid or has expired. Start signing in again on your device to get a new code.";
    case "access_denied":
      return "This account can't approve devices yet. Verify your email address, or use another account.";
    case "temporarily_unavailable":
      return "Too many attempts. Wait a minute, then try again.";
    default:
      return "Couldn't reach AlCode Connect. Check your connection and try again.";
  }
}

export function ActivatePage() {
  const user = useUser();
  // A CLI may link here with #user_code=, which keeps the code out of server logs and survives the sign-in redirect.
  const [code, setCode] = useState(() =>
    normalizeUserCode(new URLSearchParams(window.location.hash.slice(1)).get("user_code") ?? ""),
  );
  if (!user) {
    return (
      <AuthCard
        client={auth}
        brand={<BrandLockup />}
        title="Sign in to connect a device"
        description={
          code ? (
            <>
              Your device should show this code.
              <span className="connect-code-block">
                <CodeText code={code} />
              </span>
            </>
          ) : (
            "Then enter the code shown on your device."
          )
        }
        returnTo={`/activate${code ? `#user_code=${formatUserCode(code)}` : ""}`}
        onAuthenticated={() => {}}
      />
    );
  }
  return (
    <DeviceApproval
      key={user.id}
      client={oauth}
      account={user.email || user.name}
      code={code}
      onCodeChange={setCode}
      onSwitchAccount={() => pb.authStore.clear()}
    />
  );
}

const CodeText = ({ code }: { code: string }) => (
  <strong className="connect-code" translate="no" dir="ltr">
    {formatUserCode(code)}
  </strong>
);

type DeviceApprovalProps = {
  client: DeviceConsentClient;
  account: string;
  code: string;
  onCodeChange: (code: string) => void;
  onSwitchAccount: () => void;
};

/** DeviceApproval checks a device code, shows what the device asks for and sends the person's explicit decision. */
export function DeviceApproval({
  client,
  account,
  code,
  onCodeChange,
  onSwitchAccount,
}: DeviceApprovalProps) {
  const [step, setStep] = useState<Step>(() =>
    code.length === USER_CODE_LENGTH ? { kind: "checking" } : { kind: "entry" },
  );

  // StrictMode runs the effect twice on mount, so the second run joins the lookup the first one started.
  const lookup = useRef<{ code: string; promise: Promise<DeviceAuthorization> }>(undefined);

  useEffect(() => {
    if (step.kind !== "checking") return;
    if (lookup.current?.code !== code)
      lookup.current = { code, promise: client.previewDevice(code) };
    const current = lookup.current;
    let active = true;
    const settle = (next: Step) => {
      if (lookup.current === current) lookup.current = undefined;
      if (active) setStep(next);
    };
    current.promise.then(
      (request) =>
        settle({ kind: "review", request, label: request.label ?? "", confirmed: false }),
      (error) => settle({ kind: "entry", error: messageOf(error) }),
    );
    return () => {
      active = false;
    };
  }, [step.kind, client, code]);

  const decide = async (decision: ConsentDecision) => {
    if (step.kind !== "review") return;
    setStep({ ...step, busy: decision, error: undefined, labelError: undefined });
    try {
      if (decision === "approve") {
        await client.decideDevice(code, step.request, decision, { label: step.label });
      } else {
        await client.decideDevice(code, step.request, decision);
      }
      window.history.replaceState(null, "", window.location.pathname);
      const clientName =
        decision === "approve"
          ? step.label.trim() || step.request.client_name
          : step.request.client_name;
      setStep({ kind: "done", decision, clientName });
    } catch (error) {
      if (isLabelError(error)) {
        setStep({ ...step, busy: undefined, error: undefined, labelError: error.message });
        return;
      }
      const message = messageOf(error);
      setStep(
        error instanceof PBOAuthError && error.code === "invalid_request"
          ? { kind: "entry", error: message }
          : { ...step, busy: undefined, error: message, labelError: undefined },
      );
    }
  };

  const restart = () => {
    onCodeChange("");
    setStep({ kind: "entry" });
  };

  const accountRow = (
    <div className="pbauth-oauth-account">
      <p className="pbauth-oauth-account__info">
        Signed in as{" "}
        <strong className="pbauth-oauth-account__email" translate="no" dir="ltr">
          {account}
        </strong>
      </p>
      <button
        type="button"
        className="pbauth-oauth-account__switch"
        disabled={step.kind === "review" && step.busy !== undefined}
        onClick={onSwitchAccount}
      >
        Switch account
      </button>
    </div>
  );

  switch (step.kind) {
    case "entry":
      return (
        <Card title="Connect a device" subtitle="Enter the code shown on your device.">
          <form
            className="pbauth-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (code.length === USER_CODE_LENGTH) setStep({ kind: "checking" });
            }}
          >
            <div className="pbauth-field">
              <label className="pbauth-label" htmlFor="device-code">
                Device code
              </label>
              <input
                id="device-code"
                className="pbauth-input connect-code-input"
                value={formatUserCode(code)}
                onChange={(event) => onCodeChange(normalizeUserCode(event.target.value))}
                placeholder="XXXXX-XXXXX"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                translate="no"
                dir="ltr"
                autoFocus
                aria-invalid={step.error ? true : undefined}
              />
            </div>
            {step.error ? (
              <p className="pbauth-alert pbauth-alert--error" role="alert">
                {step.error}
              </p>
            ) : null}
            <button
              type="submit"
              className="pbauth-button pbauth-button--primary"
              disabled={code.length !== USER_CODE_LENGTH}
            >
              Continue
            </button>
          </form>
          {accountRow}
        </Card>
      );
    case "checking":
      return (
        <Card title="Connect a device" subtitle="Checking the code…">
          <p className="connect-checking" role="status">
            <span className="pbauth-spinner" aria-hidden="true" />
            <CodeText code={code} />
          </p>
        </Card>
      );
    case "done":
      return (
        <Card
          title={step.decision === "approve" ? "Device connected" : "Request denied"}
          subtitle={
            step.decision === "approve"
              ? `${step.clientName} is signed in. You can close this tab and return to your device.`
              : `${step.clientName} didn't get access to your account.`
          }
        >
          <button
            type="button"
            className="pbauth-button pbauth-button--secondary"
            onClick={restart}
          >
            Connect another device
          </button>
        </Card>
      );
    case "review": {
      const { request, label, confirmed, busy, error, labelError } = step;
      return (
        <Card
          title={
            <>
              <span translate="no">{request.client_name.replace(/^AlCode Connect /, "")}</span>{" "}
              sign-in
            </>
          }
        >
          <div className="connect-code-panel">
            <CodeText code={code} />
          </div>

          {request.scopes.length ? (
            <div className="pbauth-oauth-section">
              <h2 className="pbauth-oauth-section__title" id="device-scopes">
                Access requested
              </h2>
              <ul className="connect-scopes" aria-labelledby="device-scopes">
                {request.scopes.map((name) => {
                  const scope = request.scope_details?.find((item) => item.name === name);
                  return (
                    <li key={name} className="pbauth-badge">
                      {scope?.title ?? name}
                      {scope?.description && ` (${scope.description})`}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {accountRow}

          <div className="pbauth-field">
            <label className="pbauth-label" htmlFor="device-label">
              Device name <span className="pbauth-label__hint">(optional)</span>
            </label>
            <input
              id="device-label"
              className="pbauth-input"
              value={label}
              disabled={busy !== undefined}
              autoComplete="off"
              dir="auto"
              placeholder="e.g. Work MacBook or akyon-server"
              aria-invalid={labelError ? true : undefined}
              aria-describedby={labelError ? "device-label-error" : undefined}
              onChange={(event) =>
                setStep({
                  ...step,
                  label: event.target.value,
                  labelError: undefined,
                })
              }
            />
          </div>

          <label className="connect-confirm">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy !== undefined}
              onChange={(event) => setStep({ ...step, confirmed: event.target.checked })}
            />
            <span>I started this sign-in and the codes match.</span>
          </label>

          {labelError || error ? (
            <p
              id={labelError ? "device-label-error" : undefined}
              className="pbauth-alert pbauth-alert--error"
              role="alert"
            >
              {labelError ?? error}
            </p>
          ) : null}

          <div className="pbauth-oauth-actions">
            <button
              type="button"
              className="pbauth-button pbauth-button--secondary"
              disabled={busy !== undefined}
              aria-busy={busy === "deny" || undefined}
              onClick={() => void decide("deny")}
            >
              {busy === "deny" ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
              Deny
            </button>
            <button
              type="button"
              className="pbauth-button pbauth-button--primary"
              disabled={!confirmed || busy !== undefined}
              aria-busy={busy === "approve" || undefined}
              onClick={() => void decide("approve")}
            >
              {busy === "approve" ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
              Approve
            </button>
          </div>

          <details className="pbauth-oauth-details">
            <summary>
              Technical details
              <svg className="pbauth-oauth-details__chevron" viewBox="0 0 24 24" aria-hidden="true">
                <path d="m7 10 5 5 5-5" />
              </svg>
            </summary>
            <dl className="pbauth-oauth-tech" translate="no" dir="ltr">
              <div>
                <dt>Client ID</dt>
                <dd>{request.client_id}</dd>
              </div>
              <div>
                <dt>Resource</dt>
                <dd>{request.resource}</dd>
              </div>
              <div>
                <dt>Scopes</dt>
                <dd>{request.scopes.join(" ")}</dd>
              </div>
            </dl>
          </details>
        </Card>
      );
    }
  }
}

function Card({
  title,
  subtitle,
  children,
}: {
  title: ReactNode;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <section
      className="pbauth pbauth-card"
      data-pbauth-theme="auto"
      aria-labelledby="activate-title"
    >
      <header className="pbauth-card__header">
        <div className="pbauth-card__brand">
          <BrandLockup />
        </div>
        <h1 id="activate-title" className="pbauth-card__title">
          {title}
        </h1>
        {subtitle ? <p className="pbauth-card__subtitle">{subtitle}</p> : null}
      </header>
      <div className="pbauth-card__body">{children}</div>
    </section>
  );
}
