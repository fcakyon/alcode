/* oxlint-disable shadcn/no-arbitrary-values, shadcn/no-unknown-classes -- the scenes have their own palette and stylesheet, landing.css */
// oxlint-disable t3code/no-untranslated-copy -- the scenes copy the shipped apps with sample threads and are hidden from assistive technology. The page names what each one shows
import { CircleCheckIcon, CirclePlayIcon, ShieldAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import menuBarUrl from "../../assets/alcode/menu-bar.webp";
import markUrl from "../../../../../assets/alcode/mark.svg";
import { cn } from "~/lib/utils";
import { AntigravityIcon, ClaudeAI, OpenAI } from "../Icons";
import "./landing.css";

type AgentState = "working" | "approval" | "done";
type Platform = "ios" | "android";

const STATES = [
  ["working", "Working", CirclePlayIcon],
  ["approval", "Approval", ShieldAlertIcon],
  ["done", "Done", CircleCheckIcon],
] as const;

function Scene({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div aria-hidden className={cn("al-scene", className)}>
      {children}
    </div>
  );
}

function AgentRow({
  title,
  detail,
  state,
}: {
  readonly title: string;
  readonly detail: string;
  readonly state: AgentState;
}) {
  const [, , StateIcon] = STATES.find(([id]) => id === state)!;
  return (
    <div className="al-row">
      <StateIcon className={`al-${state}`} />
      <div>
        <strong>{title}</strong>
        <small>{detail}</small>
      </div>
      <span className="al-state">
        {STATES.map(([id, label]) => (
          <span key={id} className={`al-${id}`} data-on={id === state || undefined}>
            {label}
          </span>
        ))}
      </span>
    </div>
  );
}

function Mark() {
  return <img alt="" className="al-mark" src={markUrl} />;
}

/** The Live Activity on iPhone, or the ongoing notification on Android. */
function ActivityCard({
  platform,
  first,
  second,
}: {
  readonly platform: Platform;
  readonly first: AgentState;
  readonly second: AgentState;
}) {
  const waiting = [first, second].filter((state) => state === "approval").length;
  const active = [first, second].filter((state) => state !== "done").length;
  const summary = waiting ? `${waiting} needs you` : active ? `${active} active` : "All done";
  const rows = (
    <>
      <AgentRow title="Rate limit search" detail="harbor-api" state={first} />
      <AgentRow title="Fix checkout test" detail="harbor" state={second} />
    </>
  );
  return platform === "ios" ? (
    <div className="al-card">
      {rows}
      <div className="al-foot">
        <Mark />
        <span className={waiting ? "al-approval" : undefined}>{summary}</span>
      </div>
    </div>
  ) : (
    <div className="al-card al-light">
      <div className="al-foot" style={{ margin: "0 0 1em", color: "#45464f" }}>
        <Mark />
        AlCode · <span className={waiting ? "al-approval" : undefined}>{summary}</span>
      </div>
      {rows}
    </div>
  );
}

function LockScreen({
  away,
  children,
  ...card
}: {
  readonly away?: boolean;
  readonly children: ReactNode;
  readonly style?: React.CSSProperties;
}) {
  return (
    <div className="al-lock" data-away={away || undefined}>
      <p className="al-date">Thursday, December 31</p>
      <p className="al-clock">9:41</p>
      <div {...card}>{children}</div>
    </div>
  );
}

/** A phone that gets an approval on its lock screen, opens the thread and allows the command. */
function ApprovalPhone({
  platform,
  step,
  style,
}: {
  readonly platform: Platform;
  readonly step: number;
  readonly style: React.CSSProperties;
}) {
  const allowed = step >= 4;
  return (
    <div className="al-phone" data-platform={platform} style={style}>
      <div className="al-status">
        <span>9:41</span>
        <span>100%</span>
      </div>
      <div className="al-app">
        <h4>Rate limit search</h4>
        <small style={{ fontSize: "1.1em", color: "#a1a1aa" }}>harbor-api · Workstation</small>
        <p className="al-bubble">
          Add a rate limit to public search. 60 requests a minute per key.
        </p>
        <p className="al-reply">
          I added a sliding window. The counters need a new table, so I have to run the migration.
        </p>
        <p className="al-reply al-line al-done" data-off={!allowed || undefined}>
          ✓ Migration applied
        </p>
        <p
          className="al-reply al-line"
          style={{ marginTop: "0.4em" }}
          data-off={step < 5 || undefined}
        >
          Done. 14 tests pass.
        </p>
        <div className="al-sheet" data-away={allowed || undefined}>
          <strong style={{ fontSize: "1.35em" }}>Run a command?</strong>
          <code>pnpm db:migrate</code>
          <div className="al-allow" data-pressed={step === 3 || undefined}>
            Allow once
          </div>
        </div>
      </div>
      <LockScreen away={step >= 2}>
        <ActivityCard
          platform={platform}
          first={step === 0 ? "working" : "approval"}
          second="working"
        />
      </LockScreen>
    </div>
  );
}

/** Milliseconds each step of the approval story stays up. */
export const APPROVAL_STEPS = [1500, 2100, 1900, 450, 1500, 2800];

/** One approval, from the desk to the phone and back. */
export function HeroScene({ step }: { readonly step: number }) {
  const state: AgentState = step === 0 || step === 4 ? "working" : step === 5 ? "done" : "approval";
  return (
    <Scene className="rounded-2xl bg-[#dbe5ff]">
      <div className="al-canvas" style={{ height: "70em" }}>
        <div
          className="al-window"
          style={{ left: "2.6em", top: "3.6em", width: "58em", height: "38em", fontSize: "1.45em" }}
        >
          <div className="al-side">
            <div className="al-foot" style={{ margin: "0 0 1.4em 0.8em", color: "#f4f4f5" }}>
              <Mark />
              AlCode
            </div>
            <div className="al-thread" data-open="">
              <AgentRow title="Rate limits" detail="harbor-api" state={state} />
            </div>
            <div className="al-thread">
              <AgentRow title="Fix checkout" detail="harbor" state="working" />
            </div>
            <div className="al-thread">
              <AgentRow title="Quickstart" detail="fieldnotes" state="done" />
            </div>
          </div>
          <div className="al-main" style={{ paddingRight: "17em" }}>
            <p className="al-bubble" style={{ marginLeft: "auto", width: "fit-content" }}>
              Add a rate limit to public search.
            </p>
            <p className="al-reply">I added a sliding window of 60 requests a minute.</p>
            <div className="al-term">
              <div>$ pnpm db:migrate</div>
              <div className="al-line al-approval" data-off={step === 0 || step >= 4 || undefined}>
                Waiting for approval
              </div>
              <div
                className="al-line al-done"
                style={{ marginTop: "-1.7em" }}
                data-off={step < 4 || undefined}
              >
                ✓ Migration applied
              </div>
              <div className="al-line" data-off={step < 5 || undefined}>
                ✓ 14 tests passed
              </div>
            </div>
            <p className="al-reply al-line" data-off={step < 5 || undefined}>
              Search now has a limit per API key.
            </p>
          </div>
        </div>
        <ApprovalPhone
          platform="ios"
          step={step}
          style={{ right: "3em", top: "4.2em", fontSize: "1.1em" }}
        />
      </div>
    </Scene>
  );
}

/** One phone app on its own, playing the same approval. */
export function PhoneScene({
  platform,
  step,
}: {
  readonly platform: Platform;
  readonly step: number;
}) {
  return (
    <Scene className={cn("rounded-2xl", platform === "ios" ? "bg-[#dbe5ff]" : "bg-[#c9f2df]")}>
      <div className="al-canvas" style={{ height: "112em" }}>
        <ApprovalPhone
          platform={platform}
          step={step}
          style={{ left: "13.8em", top: "3em", fontSize: "1.8em" }}
        />
      </div>
    </Scene>
  );
}

const ACTIVITY: ReadonlyArray<readonly [AgentState, AgentState]> = [
  ["working", "working"],
  ["approval", "working"],
  ["working", "working"],
  ["working", "done"],
  ["done", "done"],
];

/** The lock screens of both phones while two agents work. */
export function ActivityScene({ step }: { readonly step: number }) {
  const [first, second] = ACTIVITY[step] ?? ACTIVITY[0]!;
  return (
    <Scene>
      <div className="al-canvas al-rise" style={{ height: "62.5em" }}>
        {(["ios", "android"] as const).map((platform, index) => (
          <div
            key={platform}
            className="al-phone"
            data-platform={platform}
            style={{ left: `${8 + index * 32}em`, top: `${4 + index * 4}em`, fontSize: "1.3em" }}
          >
            <LockScreen style={{ inset: "17em 1.1em auto" }}>
              <ActivityCard platform={platform} first={first} second={second} />
            </LockScreen>
          </div>
        ))}
      </div>
    </Scene>
  );
}

const USAGE = [
  { name: "Codex", Icon: OpenAI, session: [48, 60, "-12%"], weekly: [72, 55, "+17%"] },
  { name: "Claude", Icon: ClaudeAI, session: [81, 57, "+24%"], weekly: [52, 40, "+12%"] },
  { name: "Antigravity", Icon: AntigravityIcon, session: [66, 58, "+8%"], weekly: [38, 42, "-4%"] },
] as const;

function UsageWidget({ light, filled }: { readonly light?: boolean; readonly filled: boolean }) {
  return (
    <div
      className={cn("al-card", light && "al-light")}
      style={{ padding: "2.2em 2.4em", borderRadius: "3em" }}
    >
      <div className="al-usage">
        <span>
          <Mark />
        </span>
        <small>Session</small>
        <small>Weekly</small>
        {USAGE.map(({ name, Icon, session, weekly }) => [
          <span key={name}>
            <Icon />
            {name}
          </span>,
          ...[session, weekly].map(([left, pace, label]) => (
            <div
              key={`${name}${label}`}
              className={label.startsWith("-") ? "al-approval" : "al-done"}
            >
              <em>{label}</em>
              <div className="al-bar">
                <i style={{ transform: `scaleX(${filled ? left / 100 : 0})` }} />
                <b style={{ left: `${pace}%` }} />
              </div>
            </div>
          )),
        ])}
      </div>
    </div>
  );
}

/** The usage widgets of both phones filling to the current pace. */
export function WidgetScene({ step }: { readonly step: number }) {
  return (
    <Scene>
      <div className="al-canvas al-rise" style={{ height: "62.5em" }}>
        <div
          className="al-widget"
          style={{
            left: "4em",
            top: "4.5em",
          }}
        >
          <UsageWidget filled={step > 0} />
        </div>
        <div
          className="al-widget"
          style={{
            right: "4em",
            top: "25em",
          }}
        >
          <UsageWidget light filled={step > 1} />
        </div>
      </div>
    </Scene>
  );
}

/** The Mac menu bar item opening its panel. The panel is a capture of the app. */
export function MenuBarScene({ step }: { readonly step: number }) {
  return (
    <Scene>
      <div className="al-canvas al-rise" style={{ height: "62.5em" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: "2em",
            height: "4.6em",
            padding: "0 3em",
            background: "#0d1b4d",
            fontSize: "1em",
          }}
        >
          <span
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.6em",
              padding: "0.3em 0.9em",
              borderRadius: "0.6em",
              fontSize: "1.45em",
              fontWeight: 600,
              background: step > 0 ? "rgb(255 255 255 / 0.2)" : undefined,
            }}
          >
            <Mark />3 active
          </span>
          <span style={{ fontSize: "1.45em" }}>Thu 9:41</span>
        </div>
        {step > 0 ? (
          <img
            alt=""
            className="al-drop"
            src={menuBarUrl}
            width={712}
            height={1044}
            style={{
              position: "absolute",
              right: "7em",
              top: "5.4em",
              width: "37em",
              height: "auto",
              borderRadius: "1.4em",
              boxShadow: "0 2.4em 5em rgb(8 10 24 / 0.38)",
            }}
          />
        ) : null}
      </div>
    </Scene>
  );
}
