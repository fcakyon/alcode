// Usage: GITHUB_REPOSITORY=fcakyon/alcode node fork-release-notes.cjs <tag> [sha]
// Keeps the download links on the first line, then lists AlCode's commits before upstream's.
// The update popover parses this layout: the "**v…** · N changes" line, the bullets, the
// "### Plus N more" footer and the "Full changelog" fold (apps/desktop/src/updates/releaseNotes.ts).
const { execFileSync } = require("node:child_process");

const { previousReleaseTag } = require("./release-version.cjs");

const UPSTREAM = "pingdotgg/t3code";
// GitHub rejects bodies over 125,000 characters.
const MAX_FOLDED_COMMITS = 400;

const repo = process.env.GITHUB_REPOSITORY;
const [tag, ref = tag] = process.argv.slice(2);

const gh = (...args) =>
  execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trimEnd();

const nonMergeCommits = (range) =>
  gh(
    "api",
    "--paginate",
    `repos/${repo}/compare/${range}?per_page=100`,
    "--jq",
    '.commits[] | select(.parents | length == 1) | {sha, author: (.author.login // .commit.author.name), subject: (.commit.message | split("\\n")[0])} | tojson',
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

const previousTag = previousReleaseTag({
  channel: "nightly",
  tag,
  tags: JSON.parse(
    gh("release", "list", "--repo", repo, "--exclude-drafts", "--limit=100", "--json=tagName"),
  ).map(({ tagName }) => tagName),
});
if (!previousTag) throw new Error(`No published nightly before ${tag}`);

function parseCommit({ sha, author, subject }, source) {
  const [, type = "", scope, title] = /^(?:(\w+)(?:\(([^)]*)\))?!?: )?(.*)$/.exec(subject);
  const link = (number, owner) => `[#${number}](https://github.com/${owner}/pull/${number})`;
  // Only a squash merge's trailing number belongs to the commit's own repository.
  const own = / \(#(\d+)\)$/.exec(title);
  const text = (own ? title.slice(0, own.index) : title)
    // Code spans show as typed. An empty comment stops GitHub from notifying whoever owns a name.
    .replace(/`[^`]*`|[\\<*_[\]]|@(?=\w)/g, (match) =>
      match[0] === "`" ? match : match === "@" ? "@<!-- -->" : `\\${match}`,
    )
    .replace(/#(\d+)\b/g, (_, number) => link(number, UPSTREAM));
  const reference = own
    ? link(own[1], source)
    : `[${sha.slice(0, 7)}](https://github.com/${repo}/commit/${sha})`;
  const label = scope ? `**${scope}:** ` : "";
  const start = scope ? text : text.charAt(0).toUpperCase() + text.slice(1);
  return { author, type: type.toLowerCase(), line: `- ${label}${start} (${reference})` };
}

const forkShas = new Set(nonMergeCommits(`main...${ref}`).map(({ sha }) => sha));
const commits = nonMergeCommits(`${previousTag}...${ref}`).toReversed();
const alcode = commits.filter(({ sha }) => forkShas.has(sha)).map((c) => parseCommit(c, repo));
const upstream = commits
  .filter(({ sha }) => !forkShas.has(sha))
  .map((commit) => parseCommit(commit, UPSTREAM));

const ofType = (list, ...types) => list.filter(({ type }) => types.includes(type));
const section = (title, list) =>
  list.length ? `${title}\n\n${list.map(({ line }) => line).join("\n")}` : "";
const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;

const shownAlcode = [...ofType(alcode, "feat"), ...ofType(alcode, "fix", "perf")];
const shownUpstream = ofType(upstream, "feat");
const hidden = commits.length - shownAlcode.length - shownUpstream.length;
const people = new Set(
  commits.map(({ author }) => author).filter((author) => !author.endsWith("[bot]")),
);
const downloads = gh("release", "view", tag, "--repo", repo, "--json=body", "--jq=.body").split(
  /\r?\n/,
)[0];
const compare = `https://github.com/${repo}/compare/${previousTag}...${tag}`;

console.log(
  [
    downloads,
    `**${tag}** · ${count(commits.length, "change")} from ${count(people.size, "contributor")}`,
    section("### AlCode", shownAlcode),
    section("### New from T3 Code", shownUpstream),
    hidden ? `### Plus ${count(hidden, "more change")}.` : "",
    `<details>\n<summary>Full changelog</summary>`,
    section("#### AlCode", alcode),
    section("#### T3 Code", upstream.slice(0, MAX_FOLDED_COMMITS)),
    upstream.length > MAX_FOLDED_COMMITS
      ? `${upstream.length - MAX_FOLDED_COMMITS} older changes are in the comparison below.`
      : "",
    `</details>`,
    `[Compare with the previous nightly](${compare})`,
  ]
    .filter(Boolean)
    .join("\n\n"),
);
