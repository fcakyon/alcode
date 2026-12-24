---
name: fork-nightly
description: Maintain the fcakyon/alcode fork and contribute upstream to pingdotgg/t3code. Use when syncing upstream into nightly, resolving fork merge conflicts, building or publishing a fork nightly release, deploying a release to the local T3 runtime, when GitHub Actions on the fork is disabled, or when preparing or reviewing upstream PRs, commits, or issues for pingdotgg/t3code.
---

# Fork nightly

Fork notes live here so the root `AGENTS.md` stays identical to upstream and merges never conflict on it.

- `main` mirrors `upstream/main` (pingdotgg/t3code) with no fork commits.
- Keep `alcode-changelog.md` focused on active differences between `nightly` and `upstream/main`. Group related commits by feature, refactor, fix or deployment change. Explain what AlCode changes and link the relevant setup guide, source or upstream work. Remove or narrow entries when upstream absorbs a patch or the fork drops it.
- Source keeps upstream's wording ("T3 Code", "T3 Connect", `app.t3.codes`). `scripts/apply-alcode-brand.ts` rebrands a checkout in place right before every release build, so never commit its output and never write "AlCode" into a file upstream owns. Text that must keep upstream's name goes in its `KEPT_FILES` or `KEPT_PHRASES`.
- Upstream's `apps/{web,mobile,desktop}/src/i18n/translations` stay byte-identical, so take upstream's side when they conflict. Never run `vp run i18n:generate` here, because it writes fork strings into those catalogs. Strings only the fork has live in `src/i18n/alcode`: `vp run i18n:check --write` adds and drops entries there, then translate the new ones and run `vp fmt` on the folder.
- Upstream owns the migration numbers. A fork migration goes in `apps/server/src/persistence/AlCodeMigrations`, which counts from 1 in its own table.
- Before fixing a bug or adding a workaround on `nightly`, search open issues and pull requests in `upstream` (`pingdotgg/t3code`). If a matching upstream issue or PR already exists, adopt or build on that upstream fix (and link it in `alcode-changelog.md`) instead of introducing a divergent workaround, so future upstream syncs merge cleanly. When you have live reproduction evidence for an open upstream issue or PR, add it there rather than opening duplicates.
- Before every push to `nightly`, run `/code-review --fix` on what the fork adds or changes: a merged fork branch, upstream PR, conflict resolutions, or fork-patch cleanup edits made during a `main` sync (upstream already reviewed `main`).
- `.github/workflows/fork-nightly.yml` builds Linux x64 CLI, Windows x64 CLI, and Windows x64 Desktop on public GitHub Actions `ubuntu-latest` runners, while `.openship/workflows/fork-nightly.yml` builds macOS arm64 Desktop and CLI on OpenShip (`m5max`) and publishes the combined release. The sync runs locally with the user's `gh` token because workflow tokens cannot push upstream changes to `.github/workflows/`.
- Run `agy acp` probes from a workspace under `$HOME`, never `/tmp`, where agy 1.6.0 skips edit prompts and its Auto commands fail DNS.

## Sync and release

The T3 Code maintenance task on akyon-server runs this every 6 hours from `/home/fatih/dev/alcode`. Never touch uncommitted changes in that checkout.

1. Fetch `origin` with pruning (`git fetch --prune origin`) and `upstream` (`main`). Fast-forward `main`: `git fetch . upstream/main:main && git push origin upstream/main:refs/heads/main`.
2. If `git merge-base --is-ancestor upstream/main origin/nightly` fails, merge in a detached temporary worktree (never create or leave extra local branches behind):
   - `git worktree add --detach .worktrees/nightly-sync origin/nightly`, then `git -C .worktrees/nightly-sync merge --no-edit main`.
   - Resolve conflicts while keeping the fork patches: `CLI_RELEASE_REPOSITORY = "fcakyon/alcode"`, the shared CLI and Desktop release URLs, the unsigned macOS zip installer fallback in `apps/desktop/src/electron/ElectronUpdater.ts`, `.github/workflows/fork-nightly.yml`, `.openship/workflows/fork-nightly.yml`, this skill, and the Antigravity plugins. Plugin preferences and manifests need bounded full-file JSON reads even when upstream skill discovery reads Markdown frontmatter only.
   - **Fork patch housekeeping:** Audit incoming commits (`git log --oneline <old-merge-base>..upstream/main`) against `alcode-changelog.md` and `git diff upstream/main..HEAD` even when the merge had no text conflicts. Treat linked PRs as leads. Check the current upstream implementation and tests for each overlapping behavior, including fixes that landed under a different PR or commit:
     - Drop clearly superseded, duplicated, or obsolete fork workarounds, version gates, and legacy compatibility shims whenever upstream ships an equivalent or better fix with no regression, switching to upstream's implementation instead of carrying parallel code.
     - Remove or update stale fork tests rather than hardcoding mock versions to keep superseded shims passing, keeping focused tests only for remaining unique fork behavior.
     - On akyon-server, run checks with `fnm exec --using "$(node -p 'require("./package.json").engines.node')" vp ...`. The login banner can show the pinned Node version while `~/.local/bin/node` takes precedence.
     - Trim `alcode-changelog.md` to match the remaining active fork-only diff, then verify cleanup edits with focused tests, `vp run check:changed origin/nightly`, and `/code-review --fix`.
     - Leave ambiguous product tradeoffs or unverified replacements untouched and flag the options briefly in the sync summary instead of guessing.
   - Push `HEAD:refs/heads/nightly`, remove the detached worktree (and prune any stale clean temporary sync worktrees), and fast-forward the checkout with `git merge --ff-only origin/nightly` when its uncommitted changes allow it.
3. Keep the fork workflows active on `fcakyon/alcode` under `.github/workflows/` (`fork-ci.yml`, `fork-nightly.yml`, `fork-connect.yml` and `fork-web.yml`). Check `gh workflow list --all --limit 300 --repo fcakyon/alcode --json id,path,state` after a sync. Preserve the operator’s enabled or disabled setting for `mobile-nitro-cd.yml`, which the fork also customizes. Disable any newly active upstream workflows outside these exceptions with `gh workflow disable <id> --repo fcakyon/alcode`. A nightly release does not deploy Connect or the hosted web client.
4. Use the OpenShip MCP tools and GitHub CLI. Find the workflow ID for `.openship/workflows/fork-nightly.yml` on `fcakyon/alcode` with `get_actions_workflows`, then read its latest run with `get_actions_runs` (`query: {workflowId, limit: 1}`). Dispatch a build only when `origin/nightly` differs from that run's `revision` and from the latest release target (`gh api 'repos/fcakyon/alcode/releases?per_page=1' --jq '.[0].target_commitish'`), so running or failed builds of the same commit never repeat. An external failure waits for the next commit.
   - When a dispatch is due and the last run failed, read the failing job's events with `get_actions_jobs_by_id_events` (`id: <JOB_ID>`) first, and check the latest `.github/workflows/fork-nightly.yml` run with `gh run list --workflow fork-nightly.yml --repo fcakyon/alcode --limit 1`. If our code or workflow caused it, push a fix before dispatching.
   - Dispatch OpenShip once with `post_actions_workflows_by_id_dispatch` (`id: <WORKFLOW_ID>`, `body: {ref: "nightly", idempotencyKey: "fork-nightly-<shortSha>-1"}`). Wait for its `prepare` job to finish creating the draft release, then check whether `prepare` dispatched `.github/workflows/fork-nightly.yml` automatically (`gh run list --workflow fork-nightly.yml --repo fcakyon/alcode --limit 3`). If no run exists for `origin/nightly` yet (because `RELEASES_GITHUB_TOKEN` lacks `actions:write`), inspect the draft tag from `gh api 'repos/fcakyon/alcode/releases?per_page=1' --jq '.[0].tag_name'` and dispatch it with `gh workflow run fork-nightly.yml --repo fcakyon/alcode --ref nightly -f tag="$TAG" -f version="${TAG#v}" -f sha="$(git rev-parse origin/nightly)"`.
5. Upload the Nitro iOS app to TestFlight at most once a day, and only when code it is built from changed. Every attempt is a deployment to `akyon-testflight`. This prints `due` and the state of the last attempt when that attempt is over 23 hours old and the workflow's own `paths` changed after it:

   ```bash
   mapfile -t paths < <(git show origin/nightly:.github/workflows/mobile-nitro-cd.yml |
     sed -n '/^    paths:/,/^  [a-z]/s/^      - //p')
   read -r sha state < <(gh api graphql -f query='{ repository(owner: "fcakyon", name: "alcode") {
     deployments(environments: "akyon-testflight", last: 1) { nodes { commitOid createdAt state } } } }' \
     --jq '.data.repository.deployments.nodes[] | select((.createdAt | fromdate) < now - 82800) | "\(.commitOid) \(.state)"')
   [ -z "$sha" ] || git diff --quiet "$sha" origin/nightly -- "${paths[@]}" || echo "due, last attempt $state"
   ```

   When due, run `gh workflow run mobile-nitro-cd.yml --repo fcakyon/alcode --ref nightly -f platform=ios -f upload=true` once and do not wait for it. Skip it while the last attempt is still `QUEUED`, `WAITING`, `PENDING` or `IN_PROGRESS`. After `ERROR` or `FAILURE`, read that run's log first and report the cause in the sync summary. On every sync, if only the `iOS TestFlight public link` job of the latest upload run failed, the build is already uploaded, so rerun that job with `gh run rerun <run-id> --failed --repo fcakyon/alcode` instead of uploading again.

6. If `gh release list --repo fcakyon/alcode -L 1` shows a release newer than `/home/fatih/.local/bin/t3 --version`, or `/home/fatih/.local/bin/t3 service status` reports that the service still runs the previous version, make this the final step so the turn ends before `t3code.service` restarts: `XDG_RUNTIME_DIR=/run/user/$(id -u) systemd-run --user --on-active=5s /bin/bash -c 'T3CODE_RELEASE_BASE_URL=https://github.com/fcakyon/alcode/releases/download /home/fatih/.local/bin/t3 update <VER> --yes'`, with `<VER>` the newest release, or the current `t3 --version` when only the restart is pending. Never run `t3 update` without `--yes`, even to stage a release: outside a terminal it selects the new runtime but leaves the service on the old one until a restart.

## Runtime

- [Background service](../../../docs/user/background-service.md) covers `t3 update` and `t3 service install`. Keep `~/.local/bin/t3` as the launcher managed by `t3 install` and `t3 update`.
- Installed runtime directories are release artifacts. Never overwrite their executables with a local build or select versions through a custom `current.json` launcher. Local builds inherit the checkout's package version, which can differ from the release directory and stop the service at startup.
- After an update, verify `t3 --version`, `t3 service status`, HTTP on port 3773, and a saved client connection before reporting success. Do not edit service state by hand.

## Upstream PRs, commits, and issues (pingdotgg/t3code)

1. **Eligibility & limits (`CONTRIBUTING.md`):**
   - External PRs (including drafts) must fix a concrete bug (`#prior-approval`: crash, regression, or real performance problem). Do not submit features, UI overhauls, new providers, or architecture/auth/source-control/platform additions unless vouched in `.github/VOUCHED.td` (up to 3 small, focused feature PRs open at once under `#vouched-features`, while UI overhauls, new providers, architecture, source control, auth, and platforms remain closed) or explicitly requested by a maintainer listed in `.github/TRIAGE_EXEMPTIONS.td` (link the issue or request).
   - Strictly one underlying problem per PR (`#one-problem`): include every necessary change across contracts, server, clients, tests, and docs, and put cleanup, refactors, and unrelated fixes in separate PRs.
   - Max 3 open PRs at once until vouched (`#open-pr-limit`), keep PRs mergeable within the 7-day `needs-rebase` conflict window (`#conflict-window`), and never spam, ping repeatedly, fight closures, use secondary accounts, or ask to be added to `.github/VOUCHED.td` (`#bans`).
2. **Accepted models & attribution (`CONTRIBUTING.md#models`):**
   - Do not open or write PR code with disallowed models (Gemini models other than `Gemini 4 Neon`, such as `Argon`, or Muse Wonder models other than `Muse Wonder Full`). Allowed models include `Gemini 4 Neon`, `GPT-6.2 Astra`, `Claude Opus`/`Fable`, and `Muse Wonder Full`. Disallowed models used only as a reviewer are acceptable. If asked to file an upstream PR using a disallowed model, decline and cite this rule.
   - Always end PR bodies with an honest `Model: <exact model> (<harness>)` line. When `Gemini 4 Neon` wrote or contributed code, name `Gemini 4 Neon` verbatim (never bare `Gemini`).
3. **Commits & PR diff hygiene:**
   - Branch from the latest `upstream/main` with a minimal, clean diff. Prefer 1 squashed commit before review/merge, and never bundle unrelated fork patches, `alcode-changelog.md`, or temporary scripts/artifacts.
   - PR titles use plain-language conventional commit format with scope (`fix(server): ...`, `fix(antigravity): ...`).
   - Local repo commits follow the pre-tool/repo commit convention: plain type without scope (`fix:`, `feat:`, `refactor:`, `docs:`, `test:`), concise summary + short body explaining why, a blank line, and a lowercase `verification:` trailer.
4. **PR body format & voucher-level verification (`.github/pull_request_template.md` + `CONTRIBUTING.md#verification`):**
   - Strip HTML comment instructions and always use the four template sections: `## Problem` (failure + root cause + expected vs actual behavior + repro steps + `Fixes #<n>` when applicable), `## Change` (scannable bullets, noting behavioral parity with upstream/CLI), `## Scope` (why every changed file belongs to one problem, linking the issue or noting why a small, obvious bug needs none, or linking the maintainer request), and `## Verification`.
   - `"Tests pass"` is never enough. `## Verification` must include:
     - Exact `vp run check:changed upstream/main` stage results plus focused test counts.
     - Regression proof failing on `upstream/main` and passing on the branch.
     - Before/after comparison table against `upstream/main` AND live reproduction with the real provider/app (e.g. `agy acp`, `agy plugin validate --json`, local isolated `statev2.sqlite` dev server) whenever provider/runtime behavior is affected.
     - Explicit **Not checked** bullets for any untested OS, platform, or mode.
     - A collapsible `<details><summary>Reproduction script and output</summary>` with a self-contained runnable reproduction script and verbatim before/after outputs (never commit repro scripts into the branch), plus uploaded GitHub before/after screenshots or videos for UI, motion, or timing changes (never commit PR-only assets).
5. **Issues:**
   - Search existing open and closed issues and PRs first (`CONTRIBUTING.md#the-best-way-to-help`), preferring `+1`, testing an existing issue/PR, or noting fixed/duplicate links over opening duplicates. Put feature requests in Ideas discussions.
   - Include minimal reproduction steps, version/OS/environment, expected vs actual behavior, and verbatim output/logs.
