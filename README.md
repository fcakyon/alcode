<p align="center">
  <a href="https://github.com/fcakyon/alcode">
    <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="AlCode logo" />
  </a>
</p>

<h1 align="center">AkyonLabs Code</h1>

> [!NOTE]
> AlCode is a fork of T3 Code. It is independent of T3 Tools, Inc.
> See the [AlCode changelog](./alcode-changelog.md) for features, refactors, fixes and deployment changes relative to upstream.

<p align="center">The open-source control plane for coding agents.</p>

<p align="center">
  <a href="https://github.com/fcakyon/alcode/releases/latest"><strong>Download for macOS and Windows</strong></a> ·
  <a href="https://testflight.apple.com/join/RPrt86Cp">iOS TestFlight</a> ·
  <a href="https://github.com/fcakyon/alcode/releases/download/android-nightly/AlCode-android.apk">Android APK</a> ·
  <a href="https://alcode.akyonlabs.com/">Web</a> ·
  <a href="./docs/user/README.md">Docs</a>
</p>

<p align="center">
  <a href="https://github.com/fcakyon/alcode">
    <img src="./.github/readme/hero.webp" width="100%" alt="Go touch grass. AlCode on desktop and phone standing in tall grass at night, with the phone asking to approve a command" />
  </a>
</p>

AlCode runs the coding agents on your machine and gives them one fast interface. Start a thread at your desk, then approve the next step from your phone.

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, AlCode can control it.

Use your existing agent subscription or API key. AlCode is free and open source.

## What AlCode adds

<p align="center">
  <img src="./.github/readme/alcode-features.webp" width="100%" alt="Six AlCode features in turn: agent status on iPhone and Android lock screens, usage pace widgets, the Mac menu bar panel, approvals with diffs for Claude and Antigravity edits, API and Google Dev credits, and Antigravity plugins in the $ menu" />
</p>

- **Agents on your lock screen.** [Live Activities](./docs/user/remote-access.md#mobile-notifications) on iPhone start while the app is closed. Android shows up to five threads in one live notification.
- **Usage pace on your home screen.** Matching widgets on iPhone and Android show how far each account is ahead of or behind its session and weekly limits.
- **Threads in the Mac menu bar.** See what needs you, what is running and what finished, then click a thread to open it.
- **Approvals you can read.** Claude and Antigravity edits show as a diff before you allow them. Antigravity commands and MCP calls start with a plain summary.
- **Credits beside your limits.** API balances and Google Dev credits read by [Kalan](https://github.com/fcakyon/kalan) sit under your subscription limits, and in `t3 usage limits`.
- **Antigravity plugins in the `$` menu.** [Plugins](./docs/user/providers-antigravity.md) you turn on once work in every Antigravity profile.

**Also in AlCode:**

- **[AlCode Connect](https://connect.akyonlabs.com)** reaches your computers from anywhere. Sign in with email, Google, GitHub, Apple or Hugging Face. The sign-in service and relay can be [self-hosted](./docs/operations/02_connect-setup.md).
- **[AgentCore](https://github.com/fcakyon/alcode/releases?q=agent-core)** runs Claude, ChatGPT, Antigravity, Pi and GitHub Copilot chats inside your own app, as one program for Apple silicon Macs, Linux and Windows.
- **MCP servers from a link.** An [install link](./docs/user/tools.md#add-a-server-from-a-link) opens the server's details filled in, and nothing is saved until you add it.
- **Webhooks that continue a thread.** Deliveries with the same `threadKey` go to the same open thread.
- **More for Antigravity.** Background commands show in Thread Details on web and desktop, linked Git worktrees work, and most permission changes apply mid-turn.

## Install

### Desktop

Open the [latest AlCode nightly](https://github.com/fcakyon/alcode/releases/latest) and choose your installer at the top.

- **macOS (Apple silicon)** · Open the `.dmg` and drag AlCode to Applications.
- **Windows (x64)** · Run the `.exe` installer.

### iPhone and iPad

[Join the AlCode beta on TestFlight](https://testflight.apple.com/join/RPrt86Cp), then [connect to your computer](./docs/user/remote-access.md). You can also use [AlCode on the web](https://alcode.akyonlabs.com/).

### Android

[Download the APK](https://github.com/fcakyon/alcode/releases/download/android-nightly/AlCode-android.apk), open it, and allow your browser to install apps if Android asks. Then [connect to your computer](./docs/user/remote-access.md). Install the newest APK over the old one to update.

### Command line

On macOS, use the signed desktop app to install the `t3` command from Settings.

For a standalone Linux or Windows install, open **Assets** in the [latest nightly](https://github.com/fcakyon/alcode/releases/latest). Extract the archive and open a terminal in the extracted folder.

- **Linux (x64)** · Download `t3-…-linux-x64.tar.gz` and run `./t3`.
- **Windows (x64)** · Download `t3-…-win32-x64.zip` and run `.\t3.exe` in PowerShell.

### Sign in to an agent

On the machine with your code, choose **Set up** on the Welcome page or open [Settings → Providers](./docs/user/install.md#providers). Sign in to one agent, open a folder and start a [new thread](./docs/user/thread-sidebar.md).

## Documentation

[All user guides](./docs/user/README.md#documentation-index) · [Permissions](./docs/user/permission-modes.md) · [Source control](./docs/user/source-control.md) · [Outside agents](./docs/user/outside-agents.md) · [FAQ](./docs/user/faq.md) · [Contributor docs](./docs/README.md#working-on-t3-code)

## Contributing

We have limited review capacity. Small, focused fixes are the most likely to be merged. Features need an approved discussion first.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Put feature requests in [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas).
- Build from source with the [development runbook](./docs/operations/00_development.md#first-checkout). The [architecture overview](./docs/internals/01_architecture.md) explains how it works.

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks and forks

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress, including the **T3 Code** name, wordmark, logos, and application icons.

If you fork, redistribute, or build on T3 Code's source code:

- **Use your own branding.** Replace the T3 Code name, wordmark, logos, and application icons in any public fork, redistributed build, website, package, or app store listing.
- **Be explicitly clear that your project is unofficial.** Do not use the T3 Code name, wordmark, logo, or branding in your own projects without making it unmistakably clear that your project is unofficial and not affiliated with or endorsed by T3 Tools, Inc.

Using our name, wordmark, logo, or branding in a way that suggests official status or affiliation is trademark infringement and unlawful. **Any project indicating or implying that it is an official version of T3 Code when it is not will be pursued to the full extent of the law.**

See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.
