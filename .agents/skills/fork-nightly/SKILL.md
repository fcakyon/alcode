---
name: fork-nightly
description: Maintain the fcakyon/alcode fork and contribute upstream to pingdotgg/t3code. Use when syncing upstream into nightly, resolving fork merge conflicts, building or publishing a fork nightly release, updating the local T3 runtime, disabling upstream GitHub workflows on the fork, or preparing/reviewing upstream PRs, commits, or issues for pingdotgg/t3code.
---

# Fork nightly

Fork notes live here so root `AGENTS.md` keeps a minimal diff against upstream (aside from omitting upstream's PR model and harness attribution line).

## Fork rules

- **Branches:** `main` mirrors `upstream/main` (`pingdotgg/t3code`) with no fork commits. Fork work lives on `nightly`.
- **Changelog:** Keep [alcode-changelog.md](../../../alcode-changelog.md) limited to active differences from `upstream/main`, grouped by feature, refactor, fix, or deployment change, with links to setup guides, source, or upstream work. Remove or narrow entries when upstream absorbs, replaces, or drops a patch.
- **Build-time branding:** Source keeps upstream wording (`T3 Code`, `T3 Connect`, `app.t3.codes`). `scripts/apply-alcode-brand.ts` rebrands a checkout in place right before each release build. Never commit its output and never write `AlCode` in upstream-owned files. Exceptions go in its `KEPT_FILES` or `KEPT_PHRASES`.
- **i18n:** Upstream `apps/{web,mobile,desktop}/src/i18n/translations` stay byte-identical (take upstream on conflicts). Fork-only strings live in `src/i18n/alcode`: run `node scripts/check-alcode-i18n.ts --write` (updates all three apps, or pass specific app dirs) to add/drop entries there, never in `translations`, translate new ones, then `vp fmt` the folder.
- **Migrations:** Upstream owns migration numbers. Put fork migrations in `apps/server/src/persistence/AlCodeMigrations` (counts from 1 in its own table).
- **Upstream first:** Before fixing a bug or adding a workaround on `nightly`, search open and closed `pingdotgg/t3code` issues and PRs. If a matching open upstream PR exists, align the fork fix with it and link it in `alcode-changelog.md`. If a matching upstream issue exists (open, or closed without a fix), post live reproduction evidence on that thread instead of opening duplicates. If none exists, file a minimal bug issue on `pingdotgg/t3code` (do not open an upstream PR unless asked). Implement the minimal fix on `fcakyon/alcode` `nightly` through a PR, and track both the upstream issue and the fork fix PR or commit in `alcode-changelog.md`.
- **Pre-push review:** Before every push to `nightly`, run `/code-review --fix` on what the fork adds or changes (fork branch, upstream PR adoption, conflict resolutions, or fork-patch cleanup, since upstream already reviewed `main`).
- **Antigravity probes:** Run `agy acp` probes from a workspace under `$HOME`, never `/tmp` (agy 1.6.0 skips edit prompts and Auto commands fail DNS under `/tmp`).
- **Small patches:** Add lines to upstream files instead of re-indenting, renaming or deleting upstream code, and never reword upstream comments. Put larger additions and their tests in fork-only files.

## Sync and release

The 6-hourly maintenance task on `akyon-server` runs from `/home/fatih/dev/alcode` (sync runs locally with the user's `gh` token because workflow tokens cannot push `.github/workflows/`). Never touch uncommitted changes in that checkout.

1. **Fetch & mirror `main`:**
   `git fetch --prune origin && git fetch upstream main`. When `upstream/main` differs from `origin/main`, run `git fetch . upstream/main:main && git push origin upstream/main:refs/heads/main`.

2. **Merge & audit (when `git merge-base --is-ancestor upstream/main origin/nightly` fails):**
   - Merge in a detached temporary worktree (never leave extra local branches):
     `git worktree add --detach .worktrees/nightly-sync origin/nightly && git -C .worktrees/nightly-sync merge --no-edit main`
   - **Conflict resolution:** Keep fork patches: `CLI_RELEASE_REPOSITORY = "fcakyon/alcode"`, shared CLI/Desktop release URLs, the unsigned macOS `.zip` fallback in `apps/desktop/src/electron/ElectronUpdater.ts`, the omitted PR model and harness attribution line in `AGENTS.md` and `.github/pull_request_template.md`, fork workflows, this skill, and Antigravity plugins (plugin preferences and manifests need bounded full-file JSON reads even when upstream skill discovery reads Markdown frontmatter only).
   - **Agent context budget:** `agentContextBudget.json` stays identical to upstream. AlCode's extra bytes go in `agentContextBudget.alcode.json`.
   - **Fork patch housekeeping:** Even with zero text conflicts, audit `git log --oneline <old-merge-base>..upstream/main` against `alcode-changelog.md` and `git diff --stat upstream/main..HEAD` (load full diffs only for overlapping files). Treat linked PRs as leads and inspect upstream's current implementation and tests:
     - Drop superseded workarounds, version gates, and compatibility shims when upstream ships an equivalent or better fix with no regression. Remove or update stale fork tests instead of mocking around removed shims, keeping focused tests only for remaining unique fork behavior.
     - Trim `alcode-changelog.md` to match the remaining fork-only diff.
     - Leave ambiguous product tradeoffs or unverified replacements untouched and flag the options briefly in the summary instead of guessing.
   - **Verify & push:** On `akyon-server`, run `vp` with `fnm exec --using "$(node -p 'require("./package.json").engines.node')" vp ...` (the login banner can show the pinned Node while `~/.local/bin/node` shadows it). Run focused tests, `vp run check:changed origin/nightly`, and `/code-review --fix` per **Pre-push review** above. Push `HEAD:refs/heads/nightly`, remove `.worktrees/nightly-sync` (and prune any stale clean sync worktrees), then fast-forward `/home/fatih/dev/alcode` with `git merge --ff-only origin/nightly` when uncommitted edits allow it.

3. **Check GitHub workflows (after a merge or `.github/workflows/` change):**
   Run `gh workflow list --all --limit 300 --repo fcakyon/alcode --json id,path,state`. Keep every `.github/workflows/fork-*.yml` active and preserve the operator's enabled/disabled setting for `mobile-nitro-cd.yml`, which the fork also customizes. Disable any newly active upstream workflow outside these exceptions with `gh workflow disable <id> --repo fcakyon/alcode`. Nightly releases do not deploy Connect or hosted web.

4. **Dispatch nightly release build (if needed):**
   `.openship/workflows/fork-nightly.yml` builds macOS arm64 (Desktop + CLI) on OpenShip (`m5max`) and publishes the combined release. `.github/workflows/fork-nightly.yml` builds Linux x64 CLI and Windows x64 (Desktop + CLI) on GitHub `ubuntu-latest`.
   - Query the latest nightly target and published tag once (ignoring `alcore-v*`):
     ```bash
     read -r latest_target latest_published < <(
       gh api 'repos/fcakyon/alcode/releases?per_page=50' \
         --jq '[.[] | select((.tag_name // "") | test("^v[0-9]+\\.[0-9]+\\.[0-9]+-nightly\\.[0-9]{8}\\.[0-9]+$"))] | sort_by(.tag_name | capture("^v(?<M>[0-9]+)\\.(?<m>[0-9]+)\\.(?<p>[0-9]+)-nightly\\.(?<d>[0-9]{8})\\.(?<n>[0-9]+)$") | [.M, .m, .p, .d, .n] | map(tonumber)) | reverse as $r | "\($r[0].target_commitish // "-") \([$r[] | select(.draft == false)][0].tag_name // "-")"'
     )
     ```
   - Skip OpenShip if `origin/nightly` matches `$latest_target`. Otherwise look up the workflow ID for `.openship/workflows/fork-nightly.yml` on `fcakyon/alcode` via `get_actions_workflows` and its latest run via `get_actions_runs` (`query: {workflowId, limit: 1}`).
   - Dispatch only when `origin/nightly` also differs from that run's `revision`. Never re-dispatch a running or failed commit, and wait for the next commit after external failures.
   - If a dispatch is due and the last run failed, inspect its failing job via `get_actions_jobs_by_id_events` (`id: <JOB_ID>`) and check `gh run list --workflow fork-nightly.yml --repo fcakyon/alcode --limit 1`. Push a fix first if our code or workflow caused it.
   - Dispatch once via `post_actions_workflows_by_id_dispatch` (`id: <WORKFLOW_ID>`, `body: {ref: "nightly", idempotencyKey: "fork-nightly-<shortSha>-1"}`). Wait for `prepare` to succeed (creating the draft release), then check `gh run list --workflow fork-nightly.yml --repo fcakyon/alcode --limit 3`. If `prepare` did not trigger GitHub Actions automatically (e.g., `RELEASES_GITHUB_TOKEN` lacks `actions:write`), run `gh workflow run fork-nightly.yml --repo fcakyon/alcode --ref nightly -f sha="$(git rev-parse origin/nightly)"` (the workflow locates the draft release and derives `version` itself).
   - Release notes list commit subjects, so write fork PR titles for users. To rewrite a published nightly's notes:
     `GITHUB_REPOSITORY=fcakyon/alcode node .github/scripts/fork-release-notes.cjs "$TAG" > notes.md && gh release edit "$TAG" --repo fcakyon/alcode --notes-file notes.md`

5. **Daily Nitro iOS TestFlight upload:**
   Upload at most once per 23 hours, only when `mobile-nitro-cd.yml`'s `paths` changed after the last `akyon-testflight` deployment:

   ```bash
   mapfile -t paths < <(git show origin/nightly:.github/workflows/mobile-nitro-cd.yml \
     | sed -n '/^    paths:/,/^  [a-z]/s/^      - //p')
   deploy="$(gh api graphql -f query='{ repository(owner: "fcakyon", name: "alcode") {
     deployments(environments: "akyon-testflight", last: 1) { nodes { commitOid createdAt state } } } }' \
     --jq '.data.repository.deployments.nodes[0] | select(.) | "\(.commitOid) \(.state) \((.createdAt | fromdate) < now - 82800)"')"
   if [ -n "$deploy" ]; then
     read -r sha state stale <<< "$deploy"
     if [ "$stale" = true ] && ! git diff --quiet "$sha" origin/nightly -- "${paths[@]}"; then
       echo "due, last attempt $state"
     fi
   fi
   ```

   - When due, run `gh workflow run mobile-nitro-cd.yml --repo fcakyon/alcode --ref nightly -f platform=ios -f upload=true` once and do not wait for it.
   - Skip while `$state` is `QUEUED`, `WAITING`, `PENDING`, or `IN_PROGRESS`. When `$state` is `ERROR` or `FAILURE`, inspect the run log first and report the cause: `fork-testflight-retry.yml` already reruns an upload that no Mac picked up, up to 3 attempts. If only the `iOS TestFlight public link` job failed, the build is already uploaded, so rerun failed jobs with `gh run rerun <run-id> --failed --repo fcakyon/alcode` instead of uploading again.

6. **Update local `akyon-server` runtime (final step):**
   Compare `/home/fatih/.local/bin/t3 --version` and `/home/fatih/.local/bin/t3 service status` against `$latest_published` from Step 4 (ignore `-`). If a newer nightly is published or the service is still on an older version, schedule the update as the very last action so the turn ends before `t3code.service` restarts (strip the leading `v` from `$latest_published`, or the leading `t3 v` from `t3 --version` when only a restart is pending):
   `XDG_RUNTIME_DIR=/run/user/$(id -u) systemd-run --user --on-active=5s /bin/bash -c 'T3CODE_RELEASE_BASE_URL=https://github.com/fcakyon/alcode/releases/download /home/fatih/.local/bin/t3 update <VER> --yes'`
   Never run `t3 update` without `--yes` (outside a TTY it stages the new runtime without restarting the service).

## Runtime

- [Background service](../../../docs/user/background-service.md) covers `t3 update` and `t3 service install`. Keep `~/.local/bin/t3` managed by `t3 install`/`t3 update` and do not edit service state by hand.
- Installed runtime directories are release artifacts. Never overwrite them with a local build or swap versions via a custom `current.json` (version mismatch stops startup).
- After a manual update (or once a scheduled restart completes), verify `t3 --version`, `t3 service status`, HTTP on port 3773, and a saved client connection.

## Upstream PRs, commits, and issues (`pingdotgg/t3code`)

Follow [CONTRIBUTING.md](../../../CONTRIBUTING.md) and [.github/pull_request_template.md](../../../.github/pull_request_template.md), stripping HTML comments, never asking to be added to `.github/VOUCHED.td`, and adding `Fixes #<n>` when closing an issue. Rules beyond the template:

- **Models:** For upstream `pingdotgg/t3code` PRs only, end PR bodies with an honest `Model: <exact model> (<harness>)` line using the exact accepted model name from `CONTRIBUTING.md#models` when it wrote code. Omit it on `fcakyon/alcode` PRs.
- **Diff & commit hygiene:** Branch cleanly from `upstream/main`, prefer 1 squashed commit, and exclude fork patches, `alcode-changelog.md`, and repro scripts. Upstream PR titles take a scope per the template. Local repo commits omit it and add a short "why" body, a blank line, and a lowercase `verification:` trailer.
- **Verification bar:** Include `vp run check:changed upstream/main` results + focused test counts, failing-before / passing-after proof (with a before/after table against `upstream/main` and live provider/app reproduction such as `agy acp` or an isolated `statev2.sqlite` dev server for runtime/provider changes), explicit **Not checked** bullets, and a collapsible `<details>` block for standalone repro scripts/output.
- **Issues:** Check open and closed issues/PRs per `CONTRIBUTING.md#the-best-way-to-help` first. When filing a bug, include minimal repro steps, version/OS, expected vs actual behavior, and verbatim logs.
