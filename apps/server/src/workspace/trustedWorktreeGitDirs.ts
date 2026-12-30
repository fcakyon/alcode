import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";

import type * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { isWithinRoot } from "./KnownWorkspaces.ts";

const TRUSTED_WORKTREE_CONCURRENCY = 8;

export interface TrustedWorktreePair {
  readonly repositoryPath: string;
  readonly worktreePath: string;
}

/**
 * Resolve shared `.git` directories for linked worktrees verified against trusted repository
 * roots, never by parsing untrusted `.git` files inside the worktree itself.
 */
export const resolveTrustedWorktreeGitCommonDirs = Effect.fn(
  "WorkspaceFolders.resolveTrustedWorktreeGitCommonDirs",
)(function* (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly git: GitVcsDriver.GitVcsDriver["Service"];
  readonly probe?: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  readonly pairs: ReadonlyArray<TrustedWorktreePair>;
}): Effect.fn.Return<ReadonlyArray<string>> {
  const { fileSystem, path, git, pairs } = input;
  const withProbe = input.probe ?? (<A, E, R>(effect: Effect.Effect<A, E, R>) => effect);
  const worktreePathsByRepo = new Map<string, Array<string>>();
  const seenPairs = new Set<string>();

  for (const { repositoryPath, worktreePath } of pairs) {
    if (repositoryPath.trim().length === 0 || worktreePath.trim().length === 0) continue;
    const normalizedRepoPath = path.resolve(repositoryPath);
    const key = `${normalizedRepoPath}\0${worktreePath}`;
    if (seenPairs.has(key)) continue;
    seenPairs.add(key);
    let worktrees = worktreePathsByRepo.get(normalizedRepoPath);
    if (worktrees === undefined) {
      worktrees = [];
      worktreePathsByRepo.set(normalizedRepoPath, worktrees);
    }
    worktrees.push(worktreePath);
  }

  if (worktreePathsByRepo.size === 0) return [];

  const resolved = yield* Effect.forEach(
    [...worktreePathsByRepo.entries()],
    Effect.fnUntraced(function* ([repositoryPath, worktreePaths]) {
      const registeredWorktrees = (yield* Effect.forEach(
        worktreePaths,
        (worktreePath) =>
          git.findWorktreePath(repositoryPath, worktreePath).pipe(Effect.orElseSucceed(() => null)),
        { concurrency: TRUSTED_WORKTREE_CONCURRENCY },
      )).filter((registered): registered is string => registered !== null);
      if (registeredWorktrees.length === 0) return null;

      const result = yield* git
        .execute({
          operation: "trustedWorktreeGitDirs.resolveCommonDir",
          cwd: repositoryPath,
          args: ["rev-parse", "--git-common-dir"],
        })
        .pipe(Effect.option);
      if (Option.isNone(result) || result.value.exitCode !== 0 || result.value.stdoutTruncated) {
        return null;
      }

      const rawCommonDir = result.value.stdout.replace(/\r?\n$/u, "");
      if (rawCommonDir.length === 0) return null;

      const candidateCommonDir = path.isAbsolute(rawCommonDir)
        ? rawCommonDir
        : path.resolve(
            yield* withProbe(fileSystem.realPath(repositoryPath)).pipe(
              Effect.orElseSucceed(() => repositoryPath),
            ),
            rawCommonDir,
          );
      const [realCommonDir, realWorktreePaths] = yield* Effect.all([
        withProbe(fileSystem.realPath(candidateCommonDir)).pipe(Effect.option),
        Effect.forEach(
          registeredWorktrees,
          (registered) => withProbe(fileSystem.realPath(registered)).pipe(Effect.option),
          { concurrency: TRUSTED_WORKTREE_CONCURRENCY },
        ),
      ]);
      if (Option.isNone(realCommonDir)) return null;
      return realWorktreePaths.some(
        (realWorktreePath) =>
          Option.isSome(realWorktreePath) &&
          !isWithinRoot(path, realCommonDir.value, realWorktreePath.value),
      )
        ? realCommonDir.value
        : null;
    }),
    { concurrency: TRUSTED_WORKTREE_CONCURRENCY },
  );

  const uniqueDirs = new Set<string>();
  for (const dir of resolved) {
    if (dir !== null) uniqueDirs.add(dir);
  }
  return [...uniqueDirs];
});
