import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ServerProvider } from "@t3tools/contracts/server";
import {
  type UsageLimitSourceSnapshots,
  type UsageLimitsSummary,
} from "@t3tools/contracts/providerUsageLimits";
import * as DateTime from "effect/DateTime";

import {
  collectLimitAccounts,
  collectLimitNotices,
  collectLimitPools,
  displayLimitWindows,
  type LimitPresentations,
} from "./usageLimits.ts";

export function collectUsageLimitsSummary(
  environmentId: EnvironmentId,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): UsageLimitsSummary {
  const presentations: LimitPresentations = new Map([
    [
      environmentId,
      {
        entry: { target: { label: environmentId } },
        serverConfig: { providers, usageLimitSources: sources },
      },
    ],
  ]);
  return {
    calculatedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
    pools: collectLimitPools(collectLimitAccounts(presentations), now).map((pool) => ({
      driver: pool.driver,
      accounts: pool.accounts.map((account) => ({
        id: account.key,
        providerInstanceIds: account.providerInstances.map((instance) => instance.instanceId),
        checkedAt: account.limits.checkedAt,
        windows: account.limits.windows,
      })),
      windows: displayLimitWindows(pool).map(
        ({ members: _members, columns: _columns, paceRemainingPercent, resets, ...window }) => ({
          ...window,
          evenPaceRemainingPercent: paceRemainingPercent,
          resets: resets.map(({ at, restoresPercent }) => ({
            at: DateTime.formatIso(DateTime.makeUnsafe(at)),
            restoresPercent,
          })),
        }),
      ),
    })),
    notices: collectLimitNotices(presentations),
  };
}
