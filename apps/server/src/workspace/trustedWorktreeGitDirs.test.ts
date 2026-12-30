import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { resolveTrustedWorktreeGitCommonDirs } from "./trustedWorktreeGitDirs.ts";

const layerTest = GitVcsDriver.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-trusted-wt-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const runGit = (
  git: GitVcsDriver.GitVcsDriver["Service"],
  cwd: string,
  args: ReadonlyArray<string>,
) =>
  git.execute({
    operation: "trustedWorktreeGitDirsTest.git",
    cwd,
    args,
  });

const initRepo = Effect.fn("trustedWorktreeGitDirsTest.initRepo")(function* (
  git: GitVcsDriver.GitVcsDriver["Service"],
  directory: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  yield* fileSystem.makeDirectory(directory, { recursive: true });
  yield* runGit(git, directory, ["init", "-q"]);
  yield* runGit(git, directory, [
    "-c",
    "user.name=T3",
    "-c",
    "user.email=t3@example.org",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "Initial commit",
  ]);
});

it.layer(layerTest)("resolveTrustedWorktreeGitCommonDirs", (it) => {
  it.effect(
    "resolves the common .git dir only for worktrees registered under the trusted repo",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const git = yield* GitVcsDriver.GitVcsDriver;
          const root = yield* fileSystem.realPath(
            yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-trusted-wt-case-" }),
          );
          const repo = path.join(root, "repo");
          const otherRepo = path.join(root, "other-repo");
          const linked = path.join(root, "linked");
          const linkedTwo = path.join(root, "linked-two");
          const forged = path.join(root, "forged");
          const forgedShared = path.join(root, "forged-shared");

          yield* initRepo(git, repo);
          yield* initRepo(git, otherRepo);
          yield* runGit(git, repo, ["worktree", "add", "-qb", "linked", linked]);
          yield* runGit(git, repo, ["worktree", "add", "-qb", "linked-two", linkedTwo]);

          // Forged .git pointers outside the trusted repo must never resolve a common .git dir.
          yield* fileSystem.makeDirectory(forged);
          yield* fileSystem.writeFileString(
            path.join(forged, ".git"),
            `gitdir: ${path.join(otherRepo, ".git", "worktrees", "x")}\n`,
          );
          yield* fileSystem.makeDirectory(forgedShared);
          yield* fileSystem.writeFileString(
            path.join(forgedShared, ".git"),
            `gitdir: ${path.join(otherRepo, ".git")}\n`,
          );

          assert.deepEqual(
            yield* resolveTrustedWorktreeGitCommonDirs({
              fileSystem,
              path,
              git,
              pairs: [
                { repositoryPath: repo, worktreePath: linked },
                { repositoryPath: repo, worktreePath: linked },
                { repositoryPath: repo, worktreePath: linkedTwo },
              ],
            }),
            [path.join(repo, ".git")],
          );

          assert.deepEqual(
            yield* resolveTrustedWorktreeGitCommonDirs({
              fileSystem,
              path,
              git,
              pairs: [
                { repositoryPath: repo, worktreePath: forged },
                { repositoryPath: repo, worktreePath: forgedShared },
              ],
            }),
            [],
          );

          // The main checkout already contains its own .git directory, so no extra dir is returned.
          assert.deepEqual(
            yield* resolveTrustedWorktreeGitCommonDirs({
              fileSystem,
              path,
              git,
              pairs: [{ repositoryPath: repo, worktreePath: repo }],
            }),
            [],
          );

          // Self-pairs work only for verified linked worktrees, never forged pointers.
          assert.deepEqual(
            yield* resolveTrustedWorktreeGitCommonDirs({
              fileSystem,
              path,
              git,
              pairs: [
                { repositoryPath: linked, worktreePath: linked },
                { repositoryPath: forged, worktreePath: forged },
                { repositoryPath: forgedShared, worktreePath: forgedShared },
              ],
            }),
            [path.join(repo, ".git")],
          );
        }),
      ),
  );
});
