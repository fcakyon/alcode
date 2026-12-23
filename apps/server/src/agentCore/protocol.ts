import * as Schema from "effect/Schema";

import type { HostToolCall } from "./hostTools.ts";

export const CoreProvider = Schema.Literals(["claude", "chatgpt", "antigravity"]);
export type CoreProvider = typeof CoreProvider.Type;

const ChatRequest = Schema.Struct({
  method: Schema.Literal("chat"),
  /** Repeat the id after `done` to ask a follow-up in the same chat. */
  chat: Schema.String,
  provider: CoreProvider,
  model: Schema.String,
  /** Read when the chat opens, like `tools`. */
  system: Schema.String,
  tools: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.String,
      inputSchema: Schema.Record(Schema.String, Schema.Unknown),
    }),
  ),
  text: Schema.String,
});
export type ChatRequest = typeof ChatRequest.Type;

export const AgentCoreRequest = Schema.Union([
  Schema.Struct({ method: Schema.Literal("status"), provider: CoreProvider }),
  /** Installs a missing CLI and signs in when signed out. Ends in `connected` or `failed`. */
  Schema.Struct({ method: Schema.Literal("connect"), provider: CoreProvider }),
  /** The code the user copied from the sign-in page, after a `connection` with `needsCode`. */
  Schema.Struct({
    method: Schema.Literal("connect.code"),
    provider: CoreProvider,
    code: Schema.String,
  }),
  ChatRequest,
  Schema.Struct({
    method: Schema.Literal("tool.result"),
    chat: Schema.String,
    call: Schema.String,
    output: Schema.String,
    isError: Schema.Boolean,
  }),
  Schema.Struct({ method: Schema.Literals(["stop", "close"]), chat: Schema.String }),
]);
export type AgentCoreRequest = typeof AgentCoreRequest.Type;

export type AgentCoreEvent =
  | { readonly event: "ready" }
  | {
      readonly event: "status";
      readonly provider: CoreProvider;
      readonly installed: boolean;
      readonly connected: boolean;
      readonly plan: string | null;
      /** Never known for Antigravity, like its usage: reading them needs the person's consent. */
      readonly email: string | null;
      /** The plan's limits in the provider's own words. Empty until the provider reports them. */
      readonly usage: ReadonlyArray<{
        readonly label: string;
        readonly usedPercent: number;
        readonly resetsAt: string | null;
      }>;
      readonly models: ReadonlyArray<{
        readonly id: string;
        readonly name: string;
        readonly isDefault: boolean;
      }>;
    }
  | {
      readonly event: "connection";
      readonly provider: CoreProvider;
      readonly phase: "installing" | "signing-in" | "connected" | "failed";
      /** The provider's sign-in page, for the host to open. */
      readonly url?: string;
      /** That page ends with a code instead of returning by itself. Send it as `connect.code`. */
      readonly needsCode?: true;
      readonly message?: string;
    }
  | {
      readonly event: "text";
      readonly chat: string;
      readonly message: string;
      readonly delta: string;
    }
  | ({ readonly event: "tool" } & HostToolCall)
  | {
      readonly event: "done";
      readonly chat: string;
      readonly status: "completed" | "interrupted" | "cancelled" | "failed";
      /** Kind `closed` means the CLI is gone: the next message starts the chat without history. */
      readonly error?: { readonly kind: string; readonly message: string };
    }
  | { readonly event: "error"; readonly message: string };
