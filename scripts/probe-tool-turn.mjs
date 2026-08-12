/**
 * Minimal two-turn probe of a frontend-tool round trip.
 *
 * Turn 1: send a user message with a tool declared; expect the model to emit a tool call.
 * Turn 2: replay the assistant tool call plus a tool result, exactly as the client would,
 *         and see whether the model accepts the history.
 *
 * Usage: node scripts/probe-tool-turn.mjs <baseUrl>
 */

const BASE = process.argv[2];
if (!BASE) {
  console.error("usage: node scripts/probe-tool-turn.mjs <baseUrl>");
  process.exit(1);
}

const TOOL = {
  name: "getWeather",
  description: "Get the weather for a city",
  parameters: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  },
};

async function run(label, messages) {
  console.log(`\n=== ${label} ===`);
  const res = await fetch(`${BASE}/api/copilotkit/agent/default/run`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify({
      threadId: "probe-thread",
      runId: `probe-${label.replace(/\W/g, "-")}-${messages.length}`,
      messages,
      tools: [TOOL],
      context: [],
      state: {},
      forwardedProps: {},
    }),
  });

  const text = await res.text();
  const events = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    try {
      const e = JSON.parse(line.slice(5).trim());
      events.push(e);
    } catch {
      /* keepalive / partial */
    }
  }

  const types = [...new Set(events.map((e) => e.type))];
  console.log("event types:", types.join(", "));

  const toolCalls = events.filter((e) => e.type === "TOOL_CALL_START");
  for (const tc of toolCalls) {
    console.log("tool call:", tc.toolCallName, "id:", tc.toolCallId);
  }

  const textDeltas = events
    .filter((e) => e.type === "TEXT_MESSAGE_CONTENT")
    .map((e) => e.delta)
    .join("");
  if (textDeltas) console.log("assistant text:", JSON.stringify(textDeltas.slice(0, 200)));

  const errors = events.filter((e) => e.type === "RUN_ERROR" || e.type === "ERROR");
  for (const e of errors) console.log("ERROR EVENT:", JSON.stringify(e).slice(0, 300));

  return { events, toolCalls, textDeltas, errors };
}

const turn1 = await run("turn 1 (expect tool call)", [
  { id: "u1", role: "user", content: "What is the weather in Paris? Use the tool." },
]);

const call = turn1.toolCalls[0];
if (!call) {
  console.log("\nNo tool call emitted — cannot probe the round trip.");
  process.exit(1);
}

// Replay the way the CopilotKit client does: assistant message carrying the tool call,
// then a tool-role message carrying the result.
await run("turn 2 (replay with tool result)", [
  { id: "u1", role: "user", content: "What is the weather in Paris? Use the tool." },
  {
    id: "a1",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: call.toolCallId,
        type: "function",
        function: { name: call.toolCallName, arguments: JSON.stringify({ city: "Paris" }) },
      },
    ],
  },
  { id: "t1", role: "tool", toolCallId: call.toolCallId, content: "18C and sunny" },
]);
