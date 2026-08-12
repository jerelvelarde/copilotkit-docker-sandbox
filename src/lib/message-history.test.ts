import { describe, expect, it } from "vitest";

import { repairToolCallPairs, type HistoryMessage } from "./message-history";

/**
 * Stand-in for the AG-UI message type: `HistoryMessage` plus the `id` every real message
 * carries. Using a concrete subtype here also proves the generic returns the caller's own
 * type rather than widening to HistoryMessage.
 */
interface TestMessage extends HistoryMessage {
  id: string;
}

const user = (content: string, id = "u"): TestMessage => ({ role: "user", id, content });
const assistant = (toolCallIds: string[], content = "", id = "a"): TestMessage => ({
  role: "assistant",
  id,
  content,
  toolCalls: toolCallIds.map((tid) => ({
    id: tid,
    type: "function",
    function: { name: "doThing", arguments: "{}" },
  })),
});
const toolResult = (toolCallId: string, content = "ok", id = "t"): TestMessage => ({
  role: "tool",
  id,
  toolCallId,
  content,
});

describe("repairToolCallPairs", () => {
  it("leaves a well-formed history untouched", () => {
    const history = [user("hi"), assistant(["c1"], "working"), toolResult("c1")];
    const r = repairToolCallPairs(history);

    expect(r.messages).toEqual(history);
    expect(r.droppedToolCallIds).toEqual([]);
    expect(r.droppedOrphanResultIds).toEqual([]);
  });

  it("drops an assistant message whose only tool call was never resolved", () => {
    // The exact shape that bricked a thread: run interrupted between call and result.
    const r = repairToolCallPairs([
      user("create a sandbox", "u1"),
      assistant(["orphan"], "", "a1"),
      user("now exec something", "u2"),
    ]);

    expect(r.messages.map((m) => m.role)).toEqual(["user", "user"]);
    expect(r.droppedToolCallIds).toEqual(["orphan"]);
  });

  it("keeps the assistant text when it had something to say", () => {
    const r = repairToolCallPairs([
      user("create a sandbox"),
      assistant(["orphan"], "I'll create that sandbox now."),
      user("now exec"),
    ]);

    const kept = r.messages.find((m) => m.role === "assistant");
    expect(kept).toBeDefined();
    expect(kept?.content).toBe("I'll create that sandbox now.");
    // The dangling call is gone, so the model won't be asked to account for it.
    expect(kept?.toolCalls).toBeUndefined();
    expect(r.droppedToolCallIds).toEqual(["orphan"]);
  });

  it("keeps resolved calls and drops only the unresolved one in a parallel batch", () => {
    const r = repairToolCallPairs([
      user("do two things"),
      assistant(["c1", "c2"], ""),
      toolResult("c1"),
    ]);

    const a = r.messages.find((m) => m.role === "assistant");
    expect(a?.toolCalls?.map((t) => t.id)).toEqual(["c1"]);
    expect(r.droppedToolCallIds).toEqual(["c2"]);
  });

  it("drops a tool result that references no call", () => {
    const r = repairToolCallPairs([user("hi"), toolResult("ghost")]);

    expect(r.messages.map((m) => m.role)).toEqual(["user"]);
    expect(r.droppedOrphanResultIds).toEqual(["ghost"]);
  });

  it("does not mutate the input", () => {
    const history = [user("hi"), assistant(["c1", "c2"]), toolResult("c1")];
    const snapshot = structuredClone(history);

    repairToolCallPairs(history);

    expect(history).toEqual(snapshot);
  });

  it("handles an empty history", () => {
    expect(repairToolCallPairs([]).messages).toEqual([]);
  });

  it("preserves ordering", () => {
    const r = repairToolCallPairs([
      user("one", "u1"),
      assistant(["c1"], "", "a1"),
      toolResult("c1", "ok", "t1"),
      user("two", "u2"),
      assistant(["c2"], "", "a2"),
      toolResult("c2", "ok", "t2"),
    ]);

    expect(r.messages.map((m) => m.id)).toEqual(["u1", "a1", "t1", "u2", "a2", "t2"]);
  });
});
