/**
 * Verifies the interrupted-run repair against the live runtime.
 *
 * Sends the exact poisoned history an interrupted run leaves behind: an assistant tool
 * call with NO matching tool result, followed by a new user message. Before the repair in
 * src/lib/message-history.ts this failed with
 * `AI_MissingToolResultsError: Tool result is missing for tool call <id>` — and kept
 * failing for every later turn in the thread.
 *
 * Pass = the model answers. Fail = a RUN_ERROR / missing-tool-results error.
 *
 * Usage: node scripts/probe-interrupted-thread.mjs <baseUrl>
 */

const BASE = process.argv[2];
if (!BASE) {
  console.error("usage: node scripts/probe-interrupted-thread.mjs <baseUrl>");
  process.exit(1);
}

const DANGLING_ID = "toolu_dangling_from_interrupted_run";

const poisonedHistory = [
  { id: "u1", role: "user", content: "Create a sandbox named demo-box." },
  {
    id: "a1",
    role: "assistant",
    content: "I'll create that sandbox now.",
    toolCalls: [
      {
        id: DANGLING_ID,
        type: "function",
        function: { name: "createSandbox", arguments: '{"agent":"shell","workspace":"/tmp"}' },
      },
    ],
  },
  // No tool result for DANGLING_ID — this is the interruption.
  { id: "u2", role: "user", content: "Never mind. Just reply with the single word OK." },
];

const res = await fetch(`${BASE}/api/copilotkit/agent/default/run`, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "text/event-stream" },
  body: JSON.stringify({
    threadId: "interrupted-probe",
    runId: `interrupted-probe-${poisonedHistory.length}`,
    messages: poisonedHistory,
    tools: [],
    context: [],
    state: {},
    forwardedProps: {},
  }),
});

const raw = await res.text();
const events = [];
for (const line of raw.split("\n")) {
  if (!line.startsWith("data:")) continue;
  try {
    events.push(JSON.parse(line.slice(5).trim()));
  } catch {
    /* keepalive */
  }
}

const text = events
  .filter((e) => e.type === "TEXT_MESSAGE_CONTENT")
  .map((e) => e.delta)
  .join("");
const errors = events.filter((e) => e.type === "RUN_ERROR" || e.type === "ERROR");
const missingToolResults = /MissingToolResults|Tool result is missing/i.test(raw);

console.log("HTTP:", res.status);
console.log("event types:", [...new Set(events.map((e) => e.type))].join(", ") || "(none)");
console.log("assistant text:", JSON.stringify(text));
console.log("MissingToolResults in stream:", missingToolResults);
for (const e of errors) console.log("ERROR:", JSON.stringify(e).slice(0, 300));

const passed = !missingToolResults && errors.length === 0 && text.trim().length > 0;
console.log(passed ? "\n✓ PASS — thread recovered from the interrupted run" : "\n✗ FAIL");
process.exitCode = passed ? 0 : 1;
