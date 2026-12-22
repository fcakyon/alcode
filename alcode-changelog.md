# AlCode changelog

AlCode tracks [T3 Code](https://github.com/pingdotgg/t3code) on `nightly`. This page lists the features, refactors, fixes and deployment changes the fork still carries. [Compare the upstream mirror with nightly](https://github.com/fcakyon/alcode/compare/main...nightly) for the full diff since their last common commit.

## AlCode Connect

Upstream provides device linking, remote access, webhooks and push notifications. AlCode changes the identity provider and where Connect runs. See [Connect setup](./docs/operations/02_connect-setup.md) for deployment and verification.

- **Sign-in** uses [PocketBase and pbauth](./infra/connect/auth/main.go) in place of Clerk. Users can sign in with a password, an email code, Google, GitHub, Apple or [Hugging Face](https://github.com/fcakyon/alcode/commit/3117f496b87). The [Connect pages](./infra/connect/web/src) remember the last login in that browser and preserve the device code through sign-in for explicit approval. Desktop sends its origin to Connect for device sign-in and account requests. The approval card groups permissions under the code and asks once whether it matches.
- **Session refactor** gives web, desktop and mobile a [shared device authorization and refresh flow](./packages/client-runtime/src/relay/akyonSession.ts). The relay verifies [Connect identity claims](./packages/shared/src/akyonIdentity.ts) and distinguishes CLI grants from app sessions.
- **Sign-in fix** keeps the account and device approval pages visible after an OAuth redirect. React now updates from pbauth session changes instead of repeatedly reading a fresh PocketBase record.
- **Relay refactor** runs upstream handlers on [Netcup](./infra/relay/src/netcup). SQLite stores offline webhook inboxes. PostgreSQL stores relay data and queues push deliveries and tunnel cleanup. Managed connections still use Cloudflare Tunnel.
- **OpenShip deployment** uses the [Connect workflow](./.github/workflows/fork-connect.yml) and [openship.json](./openship.json) to deploy the gateway, PocketBase, relay and PostgreSQL on Netcup for [connect.akyonlabs.com](https://connect.akyonlabs.com). The [web workflow](./.github/workflows/fork-web.yml) publishes [t3.akyonlabs.com](https://t3.akyonlabs.com) to Cloudflare independently. Both run on manual dispatch.
- **Branding** follows the [upstream sign-in layout](https://github.com/fcakyon/alcode/commit/506446004e9) with the [navy AlCode mark](https://github.com/fcakyon/alcode/commit/24424551bb5) on the account, activation and consent pages and their favicons.

## Release and fork maintenance

- fix: Point the iPhone and iPad links and QR codes in Settings, the Welcome page and the user docs at the [AlCode TestFlight beta](https://testflight.apple.com/join/RPrt86Cp) instead of the upstream App Store app.
- build: Archive Nitro iOS on manual nightly runs. Upload to TestFlight only when requested and choose the next build number from App Store Connect ([`516b56b3685`](https://github.com/fcakyon/alcode/commit/516b56b3685)).
- feat: Brand the apps as AlCode and sign and notarize macOS nightlies with `com.akyonlabs.alcode` as the shared macOS, iOS and Android app ID ([`8f94cf02d97`](https://github.com/fcakyon/alcode/commit/8f94cf02d97)).
- feat: Dispatch-only nightly builds splitting Linux x64 CLI and Windows x64 Desktop + CLI onto public GitHub Actions (`ubuntu-latest`) and macOS arm64 Desktop + CLI onto OpenShip Actions (`m5max`), `fcakyon/alcode` update feeds, and a macOS `.zip` update swap for existing ad hoc installs in `ElectronUpdater` ([`2f3beb5f72`](https://github.com/fcakyon/alcode/commit/2f3beb5f72), [`aa3e7435e4`](https://github.com/fcakyon/alcode/commit/aa3e7435e4)).
- docs: Remove the root `CLAUDE.md` shim.
- test: Keep the default Akyon relay out of browser tests that mount the app without the Connect sign-in provider.
- test: Move the old directory aside before renaming its replacement into place so the directory-watcher fixture works on Windows. [Upstream #52149](https://github.com/pingdotgg/t3code/pull/52149) renames the replacement over the existing directory.

## Antigravity

- fix: Mirror machine `allowNonWorkspaceAccess` and `permissions` into `antigravity-acp/settings.json` (stripping CLI mode flags `enableTerminalSandbox` and `toolPermission`), mirror the user's `~/.gemini/config/config.json` permission grants into `<profile>/config/config.json` (`userSettings.globalPermissionGrants`), and seed the default ACP profile from a file-backed Google sign-in on first setup ([#51189](https://github.com/pingdotgg/t3code/issues/51189)).
- fix: Trust Antigravity Auto's `t3-code` `tool_call` by server identity (including `Run call_mcp_tool?`) so a call with a missing or wrong `name` fails fast in T3's handler instead of asking, and accept and unwrap PascalCase `Name`/`Arguments` on `tool_call` ([#54552](https://github.com/pingdotgg/t3code/issues/54552), related [#47766](https://github.com/pingdotgg/t3code/issues/47766), [PR #47775](https://github.com/pingdotgg/t3code/pull/47775)).
- fix: Grant access to verified linked Git worktrees (including subdirectories) by passing the common `.git` directory via `--add-dir`, checking registration, pinning inodes, and using bounded no-follow reads ([#39076](https://github.com/pingdotgg/t3code/issues/39076), [PR #39078](https://github.com/pingdotgg/t3code/pull/39078)).
- fix: Link enabled global plugins from `~/.gemini/config/plugins` into each profile, accept `null` plugin preferences in `config.json` for discovery and MCP startup, and guard text generation when plugin hooks or MCP servers are configured ([#28116](https://github.com/pingdotgg/t3code/issues/28116), [PR #39082](https://github.com/pingdotgg/t3code/pull/39082), [PR #44785](https://github.com/pingdotgg/t3code/pull/44785)).
- fix: Run Auto-accept edits threads in agy's own `accept-edits` mode, which approves edits in its workspace itself (including a linked worktree's shared `.git`, as Auto already does) and still asks about other edits and commands, and run Full access in `default`, since agy has no mode that skips approval.
- fix: Allow read-only Antigravity requests without prompting in Auto ([#40127](https://github.com/pingdotgg/t3code/issues/40127)).
- fix: Keep Auto offered until sign-out or an account change once an Antigravity session advertises it, because agy lists its modes without Auto while it cannot load the account (a DNS failure at sign-in), and that one session used to turn every Auto thread Supervised ([#50263](https://github.com/pingdotgg/t3code/issues/50263), covers what [PR #50528](https://github.com/pingdotgg/t3code/pull/50528) does not).
- fix: Place running `edit_file` previews and approval diffs (`Target` and `Replacement`, or several in `Edits`) and use whole-file diffs for final line numbers ([#39051](https://github.com/pingdotgg/t3code/issues/39051), [PR #39073](https://github.com/pingdotgg/t3code/pull/39073)).
- feat: Show Antigravity background commands in Thread Details using agy's conversation database, including commands it does not report as ACP terminals ([`e8a84f972e`](https://github.com/fcakyon/alcode/commit/e8a84f972e), [`f58a00e58b`](https://github.com/fcakyon/alcode/commit/f58a00e58b), upstream declined [#39898](https://github.com/pingdotgg/t3code/issues/39898)).
- fix: Treat detached Antigravity subagents stopped before writing a transcript or read receipt as stopped unless a post-stop message wakes them.
- fix: Refresh Antigravity limits without an ACP handshake, match readings to the signed-in account, discard the previous account’s quota on a switch and omit rolling resets on full buckets ([`749831f05fa`](https://github.com/fcakyon/alcode/commit/749831f05fa)).

## Approvals & UI

- feat: Show agy's action summary as the Antigravity shell approval headline, with the working directory and command in expandable details, across web and React Native (upstream [PR #49833](https://github.com/pingdotgg/t3code/pull/49833) shows the command, closed [PR #39070](https://github.com/pingdotgg/t3code/pull/39070)).
- feat: Show proposed Antigravity edits and workspace approval reasons in approval cards on web and React Native, keep filenames visible in collapsed web edit rows and truncated tool labels, and apply workspace policy to Kiro turn-review paths (upstream [PR #49833](https://github.com/pingdotgg/t3code/pull/49833) names the file, closed [PR #42047](https://github.com/pingdotgg/t3code/pull/42047)).
- fix: Show the proposed diff in Claude edit approvals and while a Claude file edit runs, even when [upstream tool streaming](https://github.com/pingdotgg/t3code/pull/58583) sends the filename first ([#42390](https://github.com/pingdotgg/t3code/issues/42390), [PR #43334](https://github.com/pingdotgg/t3code/pull/43334)).
- fix: Format Antigravity MCP approvals (direct, `call_mcp_tool` proxy, unwrapped/malformed `t3-code` `tool_call`, `_meta.is_mcp_tool_call`) with `<server>.<tool>`, bounded head+tail JSON arguments, `appName`, optional `commandSummary`, and `"permission"` request kind across web and mobile, inheriting tracked `_meta` on ID-only requests ([#47766](https://github.com/pingdotgg/t3code/issues/47766), [PR #47775](https://github.com/pingdotgg/t3code/pull/47775), [PR #49825](https://github.com/pingdotgg/t3code/pull/49825), [PR #49833](https://github.com/pingdotgg/t3code/pull/49833)).
- fix: Remove unbounded inline workflow cards above the Nitro mobile composer so finished workflows no longer cover the thread transcript (workflows remain in the Agents screen via the floating Agents pill and inline timeline rows).
- fix: Track Nitro-managed children explicitly in iOS `KeyboardInsetHostView` so UIKit system subviews inserted during text editing cannot displace the composer behind the keyboard ([#55288](https://github.com/pingdotgg/t3code/issues/55288), [PR #59216](https://github.com/pingdotgg/t3code/pull/59216)).

## Codex

- fix: Preserve Codex's configured `workspace-write` sandbox in Auto and Auto-accept-edits, and cache the last successful turn settings per session `cwd` against transient config reads ([#13987](https://github.com/pingdotgg/t3code/issues/13987), [PR #35449](https://github.com/pingdotgg/t3code/pull/35449)).

## Usage, MCP & other providers

- fix: Keep [usage events and agent feedback](./docs/user/telemetry.md) local unless the operator configures both an analytics host and key.
- fix: Keep usage notices in English on the server so missing provider limits cannot interrupt orchestration, config subscriptions or `t3 usage limits`. Clients still translate their own notices.
- feat: Show [Kalan](https://github.com/fcakyon/kalan) browser-session API balances below the existing limits on desktop and both mobile clients, report active `apiCredits` in `t3 usage limits`, pace annual Antigravity benefits on their monthly grant cycle, forward `--refresh` on unscoped limits-only manual refreshes, and expose them in `UsageLimitSources.current`. Show a renewal countdown only when Kalan reports one.
- fix: Strip the trailing runtime block when an attachment follows the wrapped ACP prompt during replay. [Upstream #60470](https://github.com/pingdotgg/t3code/pull/60470) handles plain follow-ups.
- feat: Share native provider usage pace with clients, expose non-Fable weekly usage windows to agents, refresh stale delegation capability data, and open selected metrics from desktop `/usage` deep links ([`f96aad41f0`](https://github.com/fcakyon/alcode/commit/f96aad41f0), [`84b933553c`](https://github.com/fcakyon/alcode/commit/84b933553c), [`abeb40096f`](https://github.com/fcakyon/alcode/commit/abeb40096f)).
- fix: Let Auto threads on Auto-capable providers pass HTML paths to `html_preview` and `html_render`, and hide OpenCode Auto while it lacks automatic review ([#37077](https://github.com/pingdotgg/t3code/issues/37077), [#11458](https://github.com/pingdotgg/t3code/issues/11458), [`7beaec6580`](https://github.com/fcakyon/alcode/commit/7beaec6580)).
