import { assert, it } from "@effect/vitest";

import { makeEvents } from "./events.ts";

const setup = (maxLogChars?: number) => {
  const lines: Array<Record<string, unknown>> = [];
  const events = makeEvents((line) => lines.push(JSON.parse(line)), maxLogChars);
  const text = (delta: string) =>
    events.emitChat({ event: "text", chat: "a", message: "m", delta });
  const resume = (after: number, pending: ReadonlyArray<string> = []) => {
    lines.length = 0;
    return events.resume({ chat: "a", after }, true, (call) => pending.includes(call));
  };
  return { events, lines, text, resume };
};

it("sends a host what it missed, without the tool calls it already answered", () => {
  const { events, lines, text, resume } = setup();
  events.beginTurn("a");
  text("one");
  events.emitChat({ event: "tool", chat: "a", call: "answered", name: "search", arguments: {} });
  events.emitChat({ event: "tool", chat: "a", call: "open", name: "search", arguments: {} });
  text("two");

  assert.isTrue(resume(1, ["open"]));
  assert.deepEqual(lines[0], {
    event: "resumed",
    chat: "a",
    seq: 4,
    complete: true,
    answering: true,
  });
  assert.deepEqual(
    lines.slice(1).map(({ seq, call, delta }) => [seq, call ?? delta]),
    [
      [3, "open"],
      [4, "two"],
    ],
  );

  // Numbers go on in the next turn, whose start drops the last one.
  events.beginTurn("a");
  text("three");
  resume(2);
  assert.deepInclude(lines[0], { seq: 5, complete: false });
  assert.deepEqual(
    lines.slice(1).map(({ seq }) => seq),
    [5],
  );

  events.close("a");
  assert.isFalse(resume(5));
  text("late");
  assert.lengthOf(lines, 0);
});

it("says so when the answer outgrew what it keeps", () => {
  const { events, lines, text, resume } = setup(200);
  events.beginTurn("a");
  for (let index = 0; index < 5; index++) text("x".repeat(30));

  resume(1);
  assert.deepInclude(lines[0], { seq: 5, complete: false });
  assert.deepEqual(
    lines.slice(1).map(({ seq }) => seq),
    [4, 5],
  );
  resume(3);
  assert.deepInclude(lines[0], { complete: true });
});
