/* oxlint-disable shadcn/no-arbitrary-values, shadcn/no-unknown-classes -- the demo stages share the palette and stylesheet of landing.css */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ANDROID_APP_URL,
  cliReleaseIndexPageUrl,
  CLI_RELEASE_REPOSITORY,
  CLI_RELEASES_PAGE_URL,
  IOS_APP_URL,
} from "@t3tools/shared/cliRelease";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, PauseIcon, PlayIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import approvalsUrl from "../../assets/alcode/approvals.mp4";
import approvalsPosterUrl from "../../assets/alcode/approvals.webp";
import creditsUrl from "../../assets/alcode/credits.mp4";
import creditsPosterUrl from "../../assets/alcode/credits.webp";
import desktopUrl from "../../assets/alcode/desktop.webp";
import pluginsUrl from "../../assets/alcode/plugins.mp4";
import pluginsPosterUrl from "../../assets/alcode/plugins.webp";
import markUrl from "../../../../../assets/alcode/mark.svg";
import { useCloudAuth } from "~/cloud/cloudAuth";
import { resolveCloudPublicConfig } from "~/cloud/publicConfig";
import { browserClientOs } from "~/connection/clientMetadata";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { isPageInView, subscribePageInView } from "~/lib/documentActivity";
import { observeIntersection } from "~/lib/observeIntersection";
import { cn } from "~/lib/utils";
import { CloudEnvironmentConnectRows } from "../cloud/CloudEnvironmentConnectList";
import {
  AndroidIcon,
  AntigravityIcon,
  AppleIcon,
  ClaudeAI,
  GitHubIcon,
  type Icon,
  KiroIcon,
  OpenAI,
} from "../Icons";
import { Button } from "../ui/button";
import {
  ActivityScene,
  APPROVAL_STEPS,
  HeroScene,
  MenuBarScene,
  PhoneScene,
  WidgetScene,
} from "./landingScenes";

/** The relay's own site, where people manage their account and devices. */
const CONNECT_URL = resolveCloudPublicConfig().relayUrl ?? undefined;
const REPOSITORY_URL = `https://github.com/${CLI_RELEASE_REPOSITORY}`;

const WindowsIcon: Icon = (props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...props}>
    <path d="M3 3h8.5v8.5H3zM12.5 3H21v8.5h-8.5zM3 12.5h8.5V21H3zM12.5 12.5H21V21h-8.5z" />
  </svg>
);

const AGENTS: ReadonlyArray<readonly [string, Icon]> = [
  ["Claude Code", ClaudeAI],
  ["Codex", OpenAI],
  ["Antigravity", AntigravityIcon],
  ["GitHub Copilot", GitHubIcon],
  ["Kiro", KiroIcon],
];

interface Clip {
  readonly src: string;
  readonly poster: string;
}

type Chapter = {
  readonly id: string;
  readonly title: string;
  readonly copy: string;
  readonly field: string;
} & (
  | {
      /** Milliseconds each step stays up. */
      readonly steps: ReadonlyArray<number>;
      readonly scene: (props: { readonly step: number }) => ReactNode;
    }
  | { readonly clip: Clip }
);

const CHAPTERS: ReadonlyArray<Chapter> = [
  {
    id: "activity",
    title: msg("Agents on your lock screen"),
    copy: msg(
      "Live Activities on iPhone start while the app is closed. Android lists each thread in one live notification.",
    ),
    field: "bg-[#bcd0ff]",
    steps: [1500, 2200, 1500, 1800, 2400],
    scene: ActivityScene,
  },
  {
    id: "widgets",
    title: msg("Usage pace on your home screen"),
    copy: msg(
      "Matching widgets on iPhone and Android show how far each account is ahead of or behind its limits.",
    ),
    field: "bg-[#ffd9a8]",
    steps: [500, 900, 4600],
    scene: WidgetScene,
  },
  {
    id: "menu-bar",
    title: msg("Every thread in the Mac menu bar"),
    copy: msg("See what needs you, what is running and what finished without opening the app."),
    field: "bg-[#2f6bff]",
    steps: [1100, 5600],
    scene: MenuBarScene,
  },
  {
    id: "approvals",
    title: msg("Approvals you can read"),
    copy: msg("Commands show in full and file edits show as a diff before you allow them."),
    field: "bg-[#ffc6bd]",
    clip: { src: approvalsUrl, poster: approvalsPosterUrl },
  },
  {
    id: "credits",
    title: msg("Credits beside your limits"),
    copy: msg("API balances and Google Dev credits sit under your session and weekly limits."),
    field: "bg-[#d9ccff]",
    clip: { src: creditsUrl, poster: creditsPosterUrl },
  },
  {
    id: "plugins",
    title: msg("Antigravity plugins in the $ menu"),
    copy: msg("Plugins you turn on once work in every Antigravity profile."),
    field: "bg-[#b9efd6]",
    clip: { src: pluginsUrl, poster: pluginsPosterUrl },
  },
];

/** Whether the element is on screen in a visible tab, so motion runs only while someone can see it. */
function useOnScreen() {
  const ref = useRef<HTMLDivElement>(null);
  const [onScreen, setOnScreen] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the element's intersection and the tab's visibility
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    let intersecting = false;
    const sync = () => setOnScreen(intersecting && isPageInView(window));
    const stopObserving = observeIntersection(
      element,
      (entry) => {
        intersecting = entry.isIntersecting;
        sync();
      },
      { threshold: 0.3 },
    );
    const stopWatchingPage = subscribePageInView(sync, window);
    return () => {
      stopObserving();
      stopWatchingPage();
    };
  }, []);
  return [ref, onScreen] as const;
}

/** Walks through `steps` while `playing`, then calls `onEnd` or starts over. */
function useSteps(steps: ReadonlyArray<number>, playing: boolean, onEnd?: () => void) {
  const [step, setStep] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer advances the scene
  useEffect(() => {
    if (!playing) return;
    const timer = window.setTimeout(() => {
      if (step + 1 < steps.length) setStep(step + 1);
      else if (onEnd) onEnd();
      else setStep(0);
    }, steps[step]);
    return () => window.clearTimeout(timer);
  }, [onEnd, playing, step, steps]);
  return step;
}

type Installers = ReturnType<typeof useInstallers>;

/** The newest installers, or the releases page while they are unknown. */
function useInstallers() {
  const [installers, setInstallers] = useState({
    macOS: CLI_RELEASES_PAGE_URL,
    Windows: CLI_RELEASES_PAGE_URL,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the current installer addresses once from GitHub
  useEffect(() => {
    const controller = new AbortController();
    fetch(cliReleaseIndexPageUrl(1, 20), { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const releases = (await response.json()) as ReadonlyArray<{
          assets: ReadonlyArray<{ name: string; browser_download_url: string }>;
        }>;
        // AgentCore and Android have releases of their own, without installers.
        const assets = releases.flatMap((release) => release.assets);
        const find = (suffix: string) =>
          assets.find(({ name }) => name.endsWith(suffix))?.browser_download_url ??
          CLI_RELEASES_PAGE_URL;
        setInstallers({ macOS: find("-arm64.dmg"), Windows: find("-x64.exe") });
      })
      // Offline or rate limited: the releases page still lists every installer.
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  return installers;
}

/** How the page's demos move. One pause holds all of them. */
interface Motion {
  /** The visitor asked for reduced motion, so scenes rest on a finished frame. */
  readonly still: boolean;
  readonly paused: boolean;
  readonly togglePaused: () => void;
}

function PauseButton({ motion }: { readonly motion: Motion }) {
  const gt = useGT();
  if (motion.still) return null;
  return (
    <Button
      size="icon-xl"
      variant="outline"
      aria-label={gt`Pause demos`}
      aria-pressed={motion.paused}
      onClick={motion.togglePaused}
    >
      {motion.paused ? <PlayIcon /> : <PauseIcon />}
    </Button>
  );
}

function SceneStage({
  steps,
  scene: Scene,
  playing,
  still,
  onEnd,
}: Extract<Chapter, { scene: unknown }> & StageProps) {
  const step = useSteps(steps, playing, onEnd);
  return <Scene step={still ? steps.length - 1 : step} />;
}

function ClipStage({ clip, playing, still, onEnd }: { readonly clip: Clip } & StageProps) {
  const video = useRef<HTMLVideoElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the media element, which owns its own clock
  useEffect(() => {
    // A browser that blocks autoplay keeps the poster.
    if (playing) video.current?.play().catch(() => undefined);
    else video.current?.pause();
  }, [playing]);
  const frame = { className: "h-auto w-full rounded-xl shadow-2xl", width: 960, height: 600 };
  return (
    <div className="al-rise absolute inset-x-[6%] top-[9%]">
      {still ? (
        <img alt="" src={clip.poster} {...frame} />
      ) : (
        <video
          ref={video}
          aria-hidden
          src={clip.src}
          poster={clip.poster}
          muted
          playsInline
          onEnded={onEnd}
          onError={onEnd}
          {...frame}
        />
      )}
    </div>
  );
}

interface StageProps {
  readonly playing: boolean;
  readonly still: boolean;
  readonly onEnd: () => void;
}

function Additions({ motion }: { readonly motion: Motion }) {
  const gt = useGT();
  const m = useMessages();
  const [ref, onScreen] = useOnScreen();
  const [index, setIndex] = useState(0);
  const [previous, setPrevious] = useState(0);
  const open = (next: number) => {
    setPrevious(index);
    setIndex((next + CHAPTERS.length) % CHAPTERS.length);
  };
  const chapter = CHAPTERS[index]!;
  const stage = {
    playing: onScreen && !motion.paused && !motion.still,
    still: motion.still,
    onEnd: () => open(index + 1),
  };

  return (
    <section ref={ref} aria-labelledby="landing-additions" className="scroll-mt-20">
      <h2 id="landing-additions" className="max-w-xl text-3xl font-semibold tracking-tight">
        <T>What AlCode adds</T>
      </h2>
      <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:gap-12">
        <div className="order-2 lg:order-1">
          <ol>
            {CHAPTERS.map(({ id, title, copy }, position) => (
              <li key={id} className="border-t border-border first:border-t-0">
                <button
                  type="button"
                  aria-current={position === index ? "step" : undefined}
                  aria-controls="landing-stage"
                  className={cn(
                    "min-h-11 w-full py-2.5 text-left text-base outline-none focus-visible:underline",
                    position === index
                      ? "font-semibold text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  onClick={() => open(position)}
                >
                  {m(title)}
                </button>
                {position === index ? (
                  <p className="pb-4 text-sm text-muted-foreground">{m(copy)}</p>
                ) : null}
              </li>
            ))}
          </ol>
          <div className="mt-4 flex gap-2">
            <PauseButton motion={motion} />
            <Button
              size="icon-xl"
              variant="outline"
              aria-label={gt`Previous demo`}
              onClick={() => open(index - 1)}
            >
              <ChevronLeftIcon />
            </Button>
            <Button
              size="icon-xl"
              variant="outline"
              aria-label={gt`Next demo`}
              onClick={() => open(index + 1)}
            >
              <ChevronRightIcon />
            </Button>
          </div>
        </div>
        <div
          id="landing-stage"
          className={cn(
            "relative order-1 aspect-[100/62.5] self-start overflow-hidden rounded-2xl lg:order-2",
            CHAPTERS[previous]!.field,
          )}
        >
          <div key={chapter.id} className={cn("al-field", chapter.field)}>
            {"clip" in chapter ? (
              <ClipStage clip={chapter.clip} {...stage} />
            ) : (
              <SceneStage {...chapter} {...stage} />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function Download({
  title,
  demo,
  children,
}: {
  readonly title: ReactNode;
  readonly demo: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <li className="min-w-0">
      {demo}
      <h3 className="mt-4 text-lg font-semibold">{title}</h3>
      <div className="mt-3 flex flex-wrap gap-2">{children}</div>
    </li>
  );
}

function Downloads({
  installers,
  motion,
}: {
  readonly installers: Installers;
  readonly motion: Motion;
}) {
  const [ref, onScreen] = useOnScreen();
  const { still, paused } = motion;
  const step = useSteps(APPROVAL_STEPS, onScreen && !still && !paused);
  return (
    <section ref={ref} id="download" aria-labelledby="landing-download" className="scroll-mt-20">
      <div className="flex items-center justify-between gap-4">
        <h2 id="landing-download" className="text-3xl font-semibold tracking-tight">
          <T>Get AlCode</T>
        </h2>
        <PauseButton motion={motion} />
      </div>
      <ul className="mt-8 grid gap-10 md:grid-cols-2 lg:grid-cols-3 lg:gap-6">
        <Download
          title={<T>Desktop</T>}
          demo={
            <div className="aspect-[100/112] overflow-hidden rounded-2xl bg-[#ffd9a8] pt-[10%] pl-[10%]">
              <img
                alt=""
                className="h-full w-auto max-w-none rounded-tl-lg"
                src={desktopUrl}
                width={1488}
                height={1204}
                loading="lazy"
              />
            </div>
          }
        >
          <Button size="touch" variant="outline" render={<a href={installers.macOS} />}>
            <AppleIcon />
            macOS
          </Button>
          <Button size="touch" variant="outline" render={<a href={installers.Windows} />}>
            <WindowsIcon />
            Windows
          </Button>
        </Download>
        {/* The phones tell the same story half a loop apart, so only one of them asks at a time. */}
        <Download
          title={<T>iPhone and iPad</T>}
          demo={<PhoneScene platform="ios" step={still ? 2 : step} />}
        >
          <Button size="touch" variant="outline" render={<a href={IOS_APP_URL} />}>
            <AppleIcon />
            <T>Join on TestFlight</T>
          </Button>
        </Download>
        <Download
          title="Android"
          demo={
            <PhoneScene platform="android" step={still ? 5 : (step + 3) % APPROVAL_STEPS.length} />
          }
        >
          <Button size="touch" variant="outline" render={<a href={ANDROID_APP_URL} />}>
            <AndroidIcon />
            <T>Download APK</T>
          </Button>
        </Download>
      </ul>
    </section>
  );
}

function SignInButton({
  size,
  children,
}: {
  readonly size: "default" | "touch";
  readonly children?: ReactNode;
}) {
  const { isLoaded, loadFailed, openSignIn } = useCloudAuth();
  return (
    <Button
      size={size}
      variant={size === "touch" ? "default" : "outline"}
      disabled={!isLoaded && !loadFailed}
      onClick={openSignIn}
    >
      {loadFailed ? <T>Retry sign-in</T> : (children ?? <T>Sign in</T>)}
    </Button>
  );
}

function Connect() {
  const { isSignedIn } = useCloudAuth();
  // The connection runtime adds compatible computers by itself, which unmounts this page.
  // A checkbox adds one it left out: a computer removed on this device earlier.
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<EnvironmentId>>(() => new Set());
  return (
    <section
      id="connect"
      aria-labelledby="landing-connect"
      className="grid scroll-mt-20 gap-8 lg:grid-cols-2 lg:gap-12"
    >
      <h2 id="landing-connect" className="max-w-md text-3xl font-semibold tracking-tight">
        <T>Use your computer from this browser</T>
      </h2>
      <ol className="list-decimal space-y-5 pl-5 text-base marker:text-muted-foreground">
        <li className="pl-2">
          <T>
            Install AlCode on the computer with your code. On Linux, use the{" "}
            <a className="underline underline-offset-2" href={`${REPOSITORY_URL}#command-line`}>
              command line version
            </a>
            .
          </T>
        </li>
        <li className="pl-2">
          <T>
            There, open <strong>Settings → Sharing & access</strong>, sign in and turn on{" "}
            <strong>AlCode Connect</strong>. From the command line, run <code>t3 connect</code>.
          </T>
        </li>
        <li className="pl-2">
          {isSignedIn ? (
            <CloudEnvironmentConnectRows
              primaryEnvironmentId={null}
              savedEnvironments={[]}
              refreshWhileEmpty
              selection={{
                selectedIds,
                onChange: (environmentId, selected) =>
                  setSelectedIds((current) => {
                    const next = new Set(current);
                    if (selected) next.add(environmentId);
                    else next.delete(environmentId);
                    return next;
                  }),
              }}
              empty={
                <p className="text-muted-foreground">
                  <T>Waiting for your computer…</T>
                </p>
              }
            />
          ) : (
            <>
              <p>
                <T>Sign in here with the same account.</T>
              </p>
              <div className="mt-3">
                <SignInButton size="touch" />
              </div>
            </>
          )}
        </li>
      </ol>
      <p className="text-sm text-muted-foreground lg:col-start-2">
        <T>
          No account?{" "}
          <Link className="underline underline-offset-2" to="/settings/connections">
            Add a pairing link
          </Link>{" "}
          instead.
        </T>
      </p>
    </section>
  );
}

/** The download for the visitor's own device, or the list of all of them. */
function PrimaryDownload({ installers }: { readonly installers: Installers }) {
  const downloads: Record<string, readonly [string, Icon, ReactNode]> = {
    iOS: [IOS_APP_URL, AppleIcon, <T key="iOS">Join on TestFlight</T>],
    Android: [ANDROID_APP_URL, AndroidIcon, <T key="Android">Download APK</T>],
    macOS: [installers.macOS, AppleIcon, <T key="macOS">Download for macOS</T>],
    Windows: [installers.Windows, WindowsIcon, <T key="Windows">Download for Windows</T>],
  };
  const own = downloads[browserClientOs(navigator) ?? ""];
  if (own === undefined) {
    return (
      <Button size="touch" render={<a href="#download" />}>
        <T>See all downloads</T>
      </Button>
    );
  }
  const [href, OsIcon, label] = own;
  return (
    <Button size="touch" render={<a href={href} />}>
      <OsIcon />
      {label}
    </Button>
  );
}

/** Front page of the hosted app for a browser that has no computer yet. */
export default function HostedLanding() {
  const { isSignedIn } = useCloudAuth();
  const installers = useInstallers();
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [heroRef, heroOnScreen] = useOnScreen();
  const [paused, setPaused] = useState(false);
  const step = useSteps(APPROVAL_STEPS, heroOnScreen && !still && !paused);
  const motion: Motion = { still, paused, togglePaused: () => setPaused(!paused) };

  return (
    <main className="h-dvh w-full scrollbar-gutter-both overflow-x-hidden overflow-y-auto bg-background text-foreground">
      <header className="mx-auto flex max-w-6xl items-center gap-2 px-5 py-4 sm:px-8">
        <span className="flex flex-1 items-center gap-2.5 text-lg font-semibold">
          <img alt="" className="size-7 rounded-md" src={markUrl} width={28} height={28} />
          AlCode
        </span>
        <Button
          size="icon"
          variant="ghost"
          aria-label="GitHub"
          render={<a href={REPOSITORY_URL} />}
        >
          <GitHubIcon />
        </Button>
        <Button variant="ghost" className="max-sm:hidden" render={<a href={CONNECT_URL} />}>
          AlCode Connect
        </Button>
        {isSignedIn ? (
          <Button variant="outline" render={<Link to="/settings/connections" />}>
            <T>Settings</T>
          </Button>
        ) : (
          <SignInButton size="default">
            <T>Open web app</T>
          </SignInButton>
        )}
      </header>

      <div className="mx-auto max-w-6xl space-y-24 px-5 pb-20 sm:px-8 lg:space-y-32">
        <section
          ref={heroRef}
          className="grid items-center gap-10 pt-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-12 lg:pt-16"
        >
          <div>
            <h1 className="text-4xl leading-none font-semibold tracking-tight text-balance sm:text-5xl">
              <T>Start at your desk. Approve from your phone.</T>
            </h1>
            <p className="mt-5 max-w-md text-lg text-muted-foreground">
              <T>
                AlCode runs coding agents on your computer with the subscriptions you already have.
              </T>
            </p>
            <div className="mt-7 flex flex-wrap gap-2">
              <PrimaryDownload installers={installers} />
              <Button size="touch" variant="outline" render={<a href="#connect" />}>
                <T>Connect a computer</T>
              </Button>
            </div>
          </div>
          <div className="relative">
            <HeroScene step={still ? 5 : step} />
            <div className="mt-3 w-fit rounded-lg bg-background sm:absolute sm:bottom-3 sm:left-3 sm:mt-0">
              <PauseButton motion={motion} />
            </div>
          </div>
          <ul className="flex flex-wrap gap-x-7 gap-y-3 text-sm text-muted-foreground lg:col-span-2">
            {AGENTS.map(([name, AgentIcon]) => (
              <li key={name} className="flex items-center gap-2">
                <AgentIcon className="size-4 shrink-0 text-foreground" />
                {name}
              </li>
            ))}
          </ul>
        </section>
        <Additions motion={motion} />
        <Downloads installers={installers} motion={motion} />
        <Connect />
      </div>

      <footer className="mx-auto max-w-6xl px-5 sm:px-8">
        <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-border py-8 text-sm text-muted-foreground">
          <p className="flex-1 basis-72">
            <T>
              AlCode is a fork of{" "}
              <Var>
                <a className="hover:text-foreground" href="https://github.com/pingdotgg/t3code">
                  pingdotgg/t3code
                </a>
              </Var>
              . It is independent of <Var>T3 Tools, Inc.</Var>
            </T>
          </p>
          <a
            className="hover:text-foreground"
            href={`${REPOSITORY_URL}/blob/nightly/docs/user/README.md`}
          >
            <T>Docs</T>
          </a>
          <a className="hover:text-foreground" href={CONNECT_URL}>
            AlCode Connect
          </a>
          <a className="hover:text-foreground" href={CLI_RELEASES_PAGE_URL}>
            <T>Release notes</T>
          </a>
        </div>
      </footer>
    </main>
  );
}
