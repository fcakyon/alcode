// HTTP routes relay bytes verbatim and add the upstream token on the last hop.
// Claude command routes use the same session check before bridging JSON-RPC to stdio.
import { mcpServerVariableRecord } from "@t3tools/contracts/agentTools";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { parseBearerToken } from "../auth/EnvironmentAuth.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { requestUrl } from "../requestUrl.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import * as McpGateway from "./McpGateway.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import { gatewayStillAllows } from "./mcpGatewayPolicy.ts";
import * as McpSignInNotices from "./McpSignInNotices.ts";

/** JSON-RPC requests are small; a body past this is not one an MCP client sends. */
const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const SESSION_HEADER = "mcp-session-id";

const isForwardedRequestHeader = (name: string) =>
  name === "accept" ||
  name === "content-type" ||
  name === "last-event-id" ||
  // mcp-protocol-version and the per-message headers of newer protocols; the session id is
  // checked against the route first.
  (name.startsWith("mcp-") && name !== SESSION_HEADER);

const isForwardedResponseHeader = (name: string) =>
  name === "content-type" || name.startsWith("mcp-");

const refuse = (status: number, error: string, message: string) =>
  HttpServerResponse.jsonUnsafe(
    { error, message },
    { status, headers: { "cache-control": "no-store" } },
  );

class RequestTooLarge {
  readonly _tag = "RequestTooLarge";
}

/** Reads at most `MAX_REQUEST_BYTES`, whatever Content-Length claims. */
const readBounded = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.suspend(() => {
    const chunks: Array<Uint8Array> = [];
    let size = 0;
    return request.stream.pipe(
      Stream.runForEach((chunk) =>
        Effect.suspend(() => {
          size += chunk.byteLength;
          if (size > MAX_REQUEST_BYTES) return Effect.fail(new RequestTooLarge());
          chunks.push(chunk);
          return Effect.void;
        }),
      ),
      Effect.map(() => {
        const body = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          body.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return body;
      }),
    );
  });

const IDENTIFIER_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const textDecoder = new TextDecoder();
const fatalTextDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const textEncoder = new TextEncoder();

type KeyEdit = { readonly start: number; readonly end: number; readonly replacement: string };
type KeyCandidate = { readonly start: number; readonly end: number; readonly target: string };
type Expect = "entry_or_end" | "entry" | "colon" | "value" | "comma_or_end";
type MessageFrame = {
  readonly kind: "object";
  readonly role: "message";
  expect: Expect;
  currentKey?: string;
  methodIsToolsCall: boolean;
  seenMethod: boolean;
  seenParams: boolean;
  ambiguous: boolean;
  readonly argsEdits: Array<KeyEdit>;
};
type ParamsFrame = {
  readonly kind: "object";
  readonly role: "params";
  expect: Expect;
  currentKey?: string;
  seenArguments: boolean;
  readonly msgFrame: MessageFrame;
};
type ArgsObjectFrame = {
  readonly kind: "object";
  readonly role: "args";
  expect: Expect;
  readonly msgFrame: MessageFrame;
  readonly rawKeys: Set<string>;
  candidates?: Array<KeyCandidate>;
};
type OtherObjectFrame = {
  readonly kind: "object";
  readonly role: "other";
  expect: Expect;
};
type ArrayFrame =
  | { readonly kind: "array"; readonly role: "batch" | "other"; expect: Expect }
  | {
      readonly kind: "array";
      readonly role: "args";
      expect: Expect;
      readonly msgFrame: MessageFrame;
    };
type StackFrame = MessageFrame | ParamsFrame | ArgsObjectFrame | OtherObjectFrame | ArrayFrame;

const hasEscapedQuoteBytes = (body: Uint8Array): boolean => {
  let pos = 1;
  while (true) {
    const slash = body.indexOf(0x5c, pos);
    if (slash < 0 || slash + 1 >= body.length) return false;
    pos = slash + 2;
    if (body[slash - 1] !== 0x22) continue;
    const next = body[slash + 1];
    if (next === 0x22) return true;
    if (
      next === 0x75 &&
      slash + 5 < body.length &&
      body[slash + 2] === 0x30 &&
      body[slash + 3] === 0x30 &&
      body[slash + 4] === 0x32 &&
      body[slash + 5] === 0x32
    ) {
      return true;
    }
  }
};

const unwrapAntigravityQuotedKey = (key: string): string | undefined => {
  if (key.length < 3 || !key.startsWith('"') || !key.endsWith('"')) return undefined;
  const inner = key.slice(1, -1);
  if (inner.includes("\\") || IDENTIFIER_KEY.test(inner) || UNSAFE_OBJECT_KEYS.has(inner)) {
    return undefined;
  }
  return inner;
};

const isWs = (code: number) => code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
const isDigit = (code: number) => code >= 0x30 && code <= 0x39;
const isHex = (code: number) =>
  isDigit(code) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);

const skipWs = (text: string, pos: number): number => {
  let cursor = pos;
  while (cursor < text.length && isWs(text.charCodeAt(cursor))) cursor++;
  return cursor;
};

const scanDigits = (text: string, start: number): number => {
  let pos = start;
  while (pos < text.length && isDigit(text.charCodeAt(pos))) pos++;
  return pos;
};

let lastStringHadEscape = false;

const scanString = (text: string, start: number): number => {
  lastStringHadEscape = false;
  let pos = start + 1;
  while (pos < text.length) {
    const code = text.charCodeAt(pos);
    if (code === 0x22) return pos + 1;
    if (code < 0x20) return -1;
    if (code === 0x5c) {
      lastStringHadEscape = true;
      pos++;
      if (pos >= text.length) return -1;
      const esc = text.charCodeAt(pos);
      if (esc === 0x75) {
        if (pos + 4 >= text.length) return -1;
        for (let k = 1; k <= 4; k++) {
          if (!isHex(text.charCodeAt(pos + k))) return -1;
        }
        pos += 5;
        continue;
      }
      if (
        esc !== 0x22 &&
        esc !== 0x5c &&
        esc !== 0x2f &&
        esc !== 0x62 &&
        esc !== 0x66 &&
        esc !== 0x6e &&
        esc !== 0x72 &&
        esc !== 0x74
      ) {
        return -1;
      }
    }
    pos++;
  }
  return -1;
};

const scanNumber = (text: string, start: number): number => {
  let pos = start;
  if (text.charCodeAt(pos) === 0x2d) pos++;
  if (pos >= text.length) return -1;
  const first = text.charCodeAt(pos);
  if (first === 0x30) {
    pos++;
  } else if (first >= 0x31 && first <= 0x39) {
    pos = scanDigits(text, pos + 1);
  } else {
    return -1;
  }
  if (pos < text.length && text.charCodeAt(pos) === 0x2e) {
    pos++;
    if (pos >= text.length || !isDigit(text.charCodeAt(pos))) return -1;
    pos = scanDigits(text, pos + 1);
  }
  if (pos < text.length && (text.charCodeAt(pos) === 0x65 || text.charCodeAt(pos) === 0x45)) {
    pos++;
    if (pos < text.length && (text.charCodeAt(pos) === 0x2b || text.charCodeAt(pos) === 0x2d)) {
      pos++;
    }
    if (pos >= text.length || !isDigit(text.charCodeAt(pos))) return -1;
    pos = scanDigits(text, pos + 1);
  }
  return pos;
};

// Antigravity wraps non-identifier keys inside call_mcp_tool arguments in literal double quotes.
// Replace only unambiguous property-name spans so numbers, ids, and untouched payloads stay exact.
export const normalizeAntigravityGatewayBody = (body: Uint8Array): Uint8Array => {
  if (!hasEscapedQuoteBytes(body)) return body;
  let text: string;
  try {
    text = fatalTextDecoder.decode(body);
  } catch {
    return body;
  }

  const stack: Array<StackFrame> = [];
  const allEdits: Array<KeyEdit> = [];
  let lastEditStart = -1;
  let needsSort = false;
  let pos = skipWs(text, 0);

  const pushContainer = (ch: number, parent: StackFrame | undefined) => {
    const argsMsgFrame =
      parent === undefined
        ? undefined
        : parent.role === "args"
          ? parent.msgFrame
          : parent.role === "params" &&
              parent.currentKey === "arguments" &&
              !parent.msgFrame.ambiguous
            ? parent.msgFrame
            : undefined;
    if (ch === 0x7b) {
      if (parent === undefined || parent.role === "batch") {
        stack.push({
          kind: "object",
          role: "message",
          expect: "entry_or_end",
          methodIsToolsCall: false,
          seenMethod: false,
          seenParams: false,
          ambiguous: false,
          argsEdits: [],
        });
        return;
      }
      if (parent.role === "message" && parent.currentKey === "params" && !parent.ambiguous) {
        stack.push({
          kind: "object",
          role: "params",
          expect: "entry_or_end",
          seenArguments: false,
          msgFrame: parent,
        });
        return;
      }
      if (argsMsgFrame !== undefined) {
        stack.push({
          kind: "object",
          role: "args",
          expect: "entry_or_end",
          msgFrame: argsMsgFrame,
          rawKeys: new Set(),
        });
        return;
      }
      stack.push({ kind: "object", role: "other", expect: "entry_or_end" });
      return;
    }

    if (parent === undefined) {
      stack.push({ kind: "array", role: "batch", expect: "entry_or_end" });
      return;
    }
    if (parent.role === "args") {
      stack.push({
        kind: "array",
        role: "args",
        expect: "entry_or_end",
        msgFrame: parent.msgFrame,
      });
      return;
    }
    stack.push({ kind: "array", role: "other", expect: "entry_or_end" });
  };

  const closeContainer = () => {
    const frame = stack.pop()!;
    if (frame.role === "args" && frame.kind === "object" && frame.candidates !== undefined) {
      if (frame.candidates.length === 1) {
        const only = frame.candidates[0]!;
        if (!frame.rawKeys.has(only.target)) {
          frame.msgFrame.argsEdits.push({
            start: only.start,
            end: only.end,
            replacement: JSON.stringify(only.target),
          });
        }
      } else {
        const unique = new Map<string, KeyCandidate | null>();
        for (const candidate of frame.candidates) {
          if (frame.rawKeys.has(candidate.target)) continue;
          unique.set(candidate.target, unique.has(candidate.target) ? null : candidate);
        }
        for (const [target, candidate] of unique) {
          if (candidate !== null) {
            frame.msgFrame.argsEdits.push({
              start: candidate.start,
              end: candidate.end,
              replacement: JSON.stringify(target),
            });
          }
        }
      }
    } else if (
      frame.role === "message" &&
      !frame.ambiguous &&
      frame.methodIsToolsCall &&
      frame.argsEdits.length > 0
    ) {
      for (const edit of frame.argsEdits) {
        if (edit.start < lastEditStart) needsSort = true;
        else lastEditStart = edit.start;
        allEdits.push(edit);
      }
    }
    const parent = stack[stack.length - 1];
    if (parent !== undefined) parent.expect = "comma_or_end";
  };

  const first = text.charCodeAt(pos);
  if (first !== 0x7b && first !== 0x5b) return body;
  pushContainer(first, undefined);
  pos++;

  while (stack.length > 0) {
    pos = skipWs(text, pos);
    if (pos >= text.length) return body;
    const top = stack[stack.length - 1]!;
    const ch = text.charCodeAt(pos);
    const closeCh = top.kind === "object" ? 0x7d : 0x5d;

    if (top.expect === "entry_or_end") {
      if (ch === closeCh) {
        pos++;
        closeContainer();
        continue;
      }
      top.expect = "entry";
    } else if (top.expect === "comma_or_end") {
      if (ch === closeCh) {
        pos++;
        closeContainer();
        continue;
      }
      if (ch === 0x2c) {
        pos++;
        top.expect = "entry";
        continue;
      }
      return body;
    }

    if (top.kind === "object") {
      if (top.expect === "entry") {
        if (ch !== 0x22) return body;
        const end = scanString(text, pos);
        if (end < 0) return body;
        if (top.role !== "other") {
          const decodedKey = lastStringHadEscape
            ? (JSON.parse(text.slice(pos, end)) as string)
            : text.slice(pos + 1, end - 1);
          if (top.role === "args") {
            top.rawKeys.add(decodedKey);
            const target = unwrapAntigravityQuotedKey(decodedKey);
            if (target !== undefined) {
              top.candidates ??= [];
              top.candidates.push({ start: pos, end, target });
            }
          } else {
            if (top.role === "message") {
              if (!top.ambiguous) {
                if (decodedKey === "method") {
                  if (top.seenMethod) {
                    top.ambiguous = true;
                    top.argsEdits.length = 0;
                  } else top.seenMethod = true;
                } else if (decodedKey === "params") {
                  if (top.seenParams) {
                    top.ambiguous = true;
                    top.argsEdits.length = 0;
                  } else top.seenParams = true;
                }
              }
            } else if (decodedKey === "arguments" && !top.msgFrame.ambiguous) {
              if (top.seenArguments) {
                top.msgFrame.ambiguous = true;
                top.msgFrame.argsEdits.length = 0;
              } else top.seenArguments = true;
            }
            top.currentKey = decodedKey;
          }
        }
        pos = end;
        top.expect = "colon";
        continue;
      }
      if (top.expect === "colon") {
        if (ch !== 0x3a) return body;
        pos++;
        top.expect = "value";
        continue;
      }
    }

    if (ch === 0x7b || ch === 0x5b) {
      pushContainer(ch, top);
      pos++;
      continue;
    }
    if (ch === 0x22) {
      const end = scanString(text, pos);
      if (end < 0) return body;
      if (top.role === "message" && top.currentKey === "method") {
        top.methodIsToolsCall =
          end - pos === 12 && text.startsWith('"tools/call"', pos)
            ? true
            : lastStringHadEscape && (JSON.parse(text.slice(pos, end)) as string) === "tools/call";
      }
      pos = end;
    } else if (ch === 0x2d || isDigit(ch)) {
      const end = scanNumber(text, pos);
      if (end < 0) return body;
      pos = end;
    } else if (ch === 0x74 && text.startsWith("true", pos)) {
      pos += 4;
    } else if (ch === 0x66 && text.startsWith("false", pos)) {
      pos += 5;
    } else if (ch === 0x6e && text.startsWith("null", pos)) {
      pos += 4;
    } else {
      return body;
    }
    top.expect = "comma_or_end";
  }

  if (skipWs(text, pos) !== text.length || allEdits.length === 0) return body;

  if (allEdits.length > 1 && needsSort) allEdits.sort((a, b) => a.start - b.start);
  const parts: Array<string> = [];
  let cursor = 0;
  for (const edit of allEdits) {
    parts.push(text.slice(cursor, edit.start), edit.replacement);
    cursor = edit.end;
  }
  parts.push(text.slice(cursor));
  return textEncoder.encode(parts.join(""));
};

const decodeMethod = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ method: Schema.String })),
);
/** The messages a client opens a session with, before it calls anything. */
const isHandshake = (body: Uint8Array) => {
  const message = decodeMethod(textDecoder.decode(body));
  return Option.isSome(message) && ["initialize", "server/discover"].includes(message.value.method);
};

const makeHandler = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const registry = yield* McpSessionRegistry.McpSessionRegistry;
  const gateway = yield* McpGateway.McpGateway;
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const client = yield* HttpClient.HttpClient;

  /**
   * Whether current settings still give the thread this server at the routed address. Routes are
   * recorded when a session is prepared; settings or the thread's switches may have changed since.
   */
  const stillAllowed = Effect.fn("McpGatewayHttp.stillAllowed")(
    function* (
      threadId: ThreadId,
      upstream: Parameters<typeof gatewayStillAllows>[2],
      currentSettings?: Parameters<typeof gatewayStillAllows>[0],
    ) {
      return gatewayStillAllows(
        currentSettings ?? (yield* settings.getSettings),
        yield* projections.getThreadShell(threadId),
        upstream,
      );
    },
    (effect) => effect.pipe(Effect.orElseSucceed(() => false)),
  );

  const notices = yield* McpSignInNotices.McpSignInNotices;

  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    // The transport allows no browser Origin; refuse it before credentials, as the MCP spec requires.
    if (request.headers.origin !== undefined) return HttpServerResponse.empty({ status: 403 });
    const url = requestUrl(request);
    if (Option.isNone(url)) return HttpServerResponse.empty({ status: 400 });
    const name = url.value.pathname.slice(McpGateway.MCP_GATEWAY_PATH_PREFIX.length);
    if (name.length === 0 || name.includes("/")) return HttpServerResponse.empty({ status: 404 });
    const method = request.method;
    if (method !== "POST" && method !== "GET" && method !== "DELETE") {
      return HttpServerResponse.empty({ status: 405, headers: { allow: "GET, POST, DELETE" } });
    }

    // Only a provider session's own credential: outside MCP clients and linked environments
    // authenticate to /mcp, never to a user's upstreams.
    const bearer = parseBearerToken(request) ?? "";
    const scope = yield* registry.resolve(bearer);
    if (scope === undefined) {
      yield* Effect.logWarning("mcp-gateway.refused", { server: name, reason: "credential" });
      return HttpServerResponse.jsonUnsafe(
        {
          error: "invalid_mcp_credential",
          message: "A valid T3 Code MCP credential is required.",
        },
        {
          status: 401,
          headers: {
            "cache-control": "no-store",
            "www-authenticate": 'Bearer error="invalid_token"',
          },
        },
      );
    }
    const { threadId, providerSessionId } = scope.thread;
    const route = name.startsWith("~")
      ? (yield* gateway.stdio(threadId, providerSessionId))?.get(name)
      : yield* gateway.upstream(scope, name);
    const currentSettings =
      route === undefined
        ? undefined
        : yield* settings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
    const allowed =
      route !== undefined &&
      currentSettings !== undefined &&
      (yield* stillAllowed(
        threadId,
        "upstream" in route ? route.upstream : route,
        currentSettings,
      ));
    if (route === undefined || currentSettings === undefined || !allowed) {
      yield* Effect.logWarning("mcp-gateway.refused", {
        threadId: scope.thread.threadId,
        server: name,
        reason: route === undefined ? "not_routed" : "not_allowed",
      });
      return HttpServerResponse.empty({ status: 404 });
    }

    // An upstream session belongs to the credential it was created for; an unknown one is
    // answered as expired, so the agent starts its own.
    const sessionId = request.headers[SESSION_HEADER];
    if (sessionId !== undefined && "ownsSession" in route && !route.ownsSession(sessionId)) {
      return HttpServerResponse.empty({ status: 404 });
    }

    let body: Uint8Array | undefined;
    if (method === "POST") {
      const declared = Number(request.headers["content-length"] ?? "0");
      if (declared > MAX_REQUEST_BYTES) return HttpServerResponse.empty({ status: 413 });
      const read = yield* readBounded(request).pipe(
        Effect.asSome,
        Effect.catchTags({ RequestTooLarge: () => Effect.succeedNone }),
      );
      if (Option.isNone(read)) return HttpServerResponse.empty({ status: 413 });
      body = read.value;
      const driver =
        currentSettings.providerInstances[scope.thread.providerInstanceId]?.driver ??
        scope.thread.providerInstanceId;
      if (driver === "antigravity") {
        body = normalizeAntigravityGatewayBody(body);
      }
    }

    if ("handle" in route) {
      const current = yield* registry.resolve(bearer);
      if (
        current?.thread.threadId !== threadId ||
        current.thread.providerSessionId !== providerSessionId ||
        (yield* gateway.stdio(threadId, providerSessionId))?.get(name) !== route ||
        !(yield* stillAllowed(threadId, route))
      )
        return HttpServerResponse.empty({ status: 404 });
      return yield* route.handle(method, sessionId, body);
    }
    const { upstream } = route;
    const forwarded: Record<string, string> = {};
    for (const [header, value] of Object.entries(request.headers)) {
      if (value !== undefined && isForwardedRequestHeader(header)) forwarded[header] = value;
    }
    if (sessionId !== undefined) forwarded[SESSION_HEADER] = sessionId;
    // Header names are case-insensitive; the configured Authorization must not outlive the token.
    const configured = Object.fromEntries(
      Object.entries(mcpServerVariableRecord(upstream.transport.headers)).filter(
        ([header]) => header.toLowerCase() !== "authorization",
      ),
    );
    // Scoped to this request, so an agent that hangs up cancels the upstream call too.
    const http = HttpClient.withScope(client);
    const send = (token: string) => {
      let outgoing = HttpClientRequest.make(method)(upstream.transport.url).pipe(
        HttpClientRequest.setHeaders({ ...configured, ...forwarded }),
        HttpClientRequest.bearerToken(token),
      );
      if (body !== undefined) {
        outgoing = HttpClientRequest.bodyUint8Array(
          outgoing,
          body,
          request.headers["content-type"] ?? "application/json",
        );
      }
      return http.execute(outgoing).pipe(
        // A redirect would carry the token to an address nobody configured.
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        // Span attributes would record the upstream URL.
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      );
    };

    /**
     * Authorization as of now, checked right before anything goes upstream: the credential still
     * resolves to this session, the route is still current, and settings still allow it.
     */
    const authorized = Effect.gen(function* () {
      const current = yield* registry.resolve(bearer);
      return (
        current?.thread.providerSessionId === scope.thread.providerSessionId &&
        current.thread.threadId === scope.thread.threadId &&
        (yield* route.active) &&
        (yield* stillAllowed(scope.thread.threadId, upstream))
      );
    });
    const revokedResponse = HttpServerResponse.empty({ status: 404 });
    /** Runs `work` unless the route ends first; undefined when it did. */
    const whileRouted = <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.raceFirst(
        route.active.pipe(
          Effect.flatMap((active) =>
            active ? work.pipe(Effect.map((value) => ({ value }))) : Effect.undefined,
          ),
        ),
        route.ended.pipe(Effect.as(undefined)),
      );

    const signInRequired = whileRouted(
      Effect.gen(function* () {
        route.setSignInRequired(true);
        // Startup failures live in Settings. Only a failed call mid-turn needs a chat prompt.
        if (body !== undefined && !isHandshake(body)) {
          yield* notices.announce(scope.thread.threadId, name);
        }
        return refuse(
          401,
          "mcp_sign_in_required",
          `Sign in to ${name} in T3 Code, then try again.`,
        );
      }),
    ).pipe(Effect.map((result) => result?.value ?? revokedResponse));

    const token = yield* whileRouted(oauth.accessToken(upstream));
    if (token === undefined) return revokedResponse;
    if (token.value === undefined) return yield* signInRequired;
    if (!(yield* authorized)) return revokedResponse;
    const sent = yield* whileRouted(send(token.value));
    if (sent === undefined) return revokedResponse;
    let response = sent.value;
    if (response.status === 401) {
      // The upstream may have revoked it early: refresh once, then ask for a new sign-in.
      const next = yield* whileRouted(oauth.accessToken(upstream, token.value));
      if (next === undefined) return revokedResponse;
      if (next.value === undefined || next.value === token.value) return yield* signInRequired;
      // Anything may have changed while the refresh waited.
      if (!(yield* authorized)) return revokedResponse;
      const retried = yield* whileRouted(send(next.value));
      if (retried === undefined) return revokedResponse;
      response = retried.value;
      if (response.status === 401) return yield* signInRequired;
    }
    if (response.status >= 300 && response.status < 400) {
      yield* Effect.logWarning("mcp-gateway.refused", {
        threadId: scope.thread.threadId,
        server: name,
        reason: "upstream_redirect",
      });
      return refuse(502, "mcp_upstream_redirect", `${name} answered with a redirect.`);
    }
    if (!(yield* route.active)) return revokedResponse;
    const issued = response.headers[SESSION_HEADER];
    if (issued !== undefined && response.status < 300) route.claimSession(issued);
    if (response.status < 300) route.setSignInRequired(false);
    if (method === "DELETE" && sessionId !== undefined && response.status < 300) {
      route.dropSession(sessionId);
    }
    const headers: Record<string, string> = {
      // Event streams must reach the agent as they arrive, not after compression buffers them.
      "cache-control": "no-store, no-transform",
    };
    for (const [header, value] of Object.entries(response.headers)) {
      if (value !== undefined && isForwardedResponseHeader(header)) headers[header] = value;
    }
    return HttpServerResponse.stream(
      // Revoking the credential or changing settings ends a stream already open.
      response.stream.pipe(Stream.interruptWhen(route.ended)),
      {
        status: response.status,
        headers,
        ...(headers["content-type"] ? { contentType: headers["content-type"] } : {}),
      },
    );
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("mcp-gateway.upstream-failed", {
        cause:
          typeof cause === "object" && cause !== null && "_tag" in cause ? cause._tag : "unknown",
      }).pipe(
        Effect.as(refuse(502, "mcp_upstream_unreachable", "The MCP server couldn't be reached.")),
      ),
    ),
  );
});

/** Settings changes end open relays; their next request is checked against the new settings. */
const layerPolicyWatch = Layer.effectDiscard(
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const gateway = yield* McpGateway.McpGateway;
    yield* settings.streamChanges.pipe(Stream.runForEach(gateway.policyChanged), Effect.forkScoped);
  }),
);

export const layer = Layer.mergeAll(
  Layer.unwrap(
    makeHandler.pipe(
      Effect.map((handler) =>
        HttpRouter.add("*", `${McpGateway.MCP_GATEWAY_PATH_PREFIX}*`, handler),
      ),
    ),
  ),
  layerPolicyWatch,
).pipe(
  // Its own fetch client: redirect handling above depends on it.
  Layer.provide(FetchHttpClient.layer),
);
