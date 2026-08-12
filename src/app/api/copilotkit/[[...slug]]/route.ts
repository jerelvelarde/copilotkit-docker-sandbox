/**
 * CopilotKit runtime endpoint (v2).
 *
 * BuiltInAgent runs in **AI SDK factory mode** rather than the generally-preferred
 * TanStack AI mode. Every tool in this app is a frontend tool that arrives on
 * `input.tools`, and only the AI SDK path has `convertToolsToVercelAITools` to forward
 * them to the model. TanStack's `convertInputToTanStackAI` yields just
 * `{ messages, systemPrompts }`, which would leave the tools unwired.
 */

import {
  BuiltInAgent,
  CopilotRuntime,
  convertMessagesToVercelAISDKMessages,
  convertToolsToVercelAITools,
  createCopilotRuntimeHandler,
} from "@copilotkit/runtime/v2";
import { stepCountIs, streamText } from "ai";

import { repairToolCallPairs } from "@/lib/message-history";
import { DEFAULT_MODEL_SPEC, resolveModel } from "@/lib/model";
import { SANDBOX_AGENTS } from "@/lib/sandbox";

export const runtime = "nodejs";

const MODEL_SPEC = process.env.SANDBOX_COPILOT_MODEL ?? DEFAULT_MODEL_SPEC;

/** Steps in one turn. Enough for list → reason → act → report without looping forever. */
const MAX_STEPS = 8;

const SYSTEM_PROMPT = `You are the controller for Docker Sandboxes — isolated microVMs
that run AI coding agents safely on this machine.

You operate the local \`docker sandbox\` CLI through tools. The live sandbox list is
pushed to you as context on every run; read it rather than calling listSandboxes when
you only need current state.

Available sandbox agent types: ${SANDBOX_AGENTS.join(", ")}.

How to work:
- Sandboxes may only mount directories under the configured workspace root. If a
  create is rejected as outside the root, tell the user the root and stop — do not
  retry other paths hunting for one that passes.
- execInSandbox runs a shell command inside the VM. Prefer one composed command over
  many round trips. Report the actual stdout/stderr; never invent output.
- stopSandbox and removeSandbox require the user to approve a card in the UI. Call the
  tool and let the card appear. Do not ask for confirmation in chat first — that is
  duplicate friction — and if the user denies it, say so plainly and stop.
- When a tool fails, relay the real error message. Docker Sandboxes needs Docker
  Desktop running only for image saving; sandboxd itself starts on demand.
- Be terse. Report what happened and what state things are in now.`;

const handler = createCopilotRuntimeHandler({
  runtime: new CopilotRuntime({
    // Factory form: a fresh agent per request. A shared BuiltInAgent instance rejects
    // concurrent run() calls with "Agent is already running".
    agents: () => ({
      default: new BuiltInAgent({
        type: "aisdk",
        factory: ({ input, abortSignal }) => {
          // Strip tool calls left unresolved by an interrupted run. Without this, one
          // interrupted run makes every later turn in the thread fail with
          // AI_MissingToolResultsError — the thread never recovers.
          const repaired = repairToolCallPairs(input.messages);
          if (repaired.droppedToolCallIds.length || repaired.droppedOrphanResultIds.length) {
            console.warn(
              "[copilotkit] repaired an interrupted thread:",
              `${repaired.droppedToolCallIds.length} unresolved tool call(s),`,
              `${repaired.droppedOrphanResultIds.length} orphan result(s).`,
            );
          }

          // Resolved per request so a missing credential surfaces as a run error naming
          // the env var, instead of crashing the route at module load.
          const { model } = resolveModel(MODEL_SPEC);

          return streamText({
            model,
            system: SYSTEM_PROMPT,
            messages: convertMessagesToVercelAISDKMessages(repaired.messages),
            tools: convertToolsToVercelAITools(input.tools),
            abortSignal,
            stopWhen: stepCountIs(MAX_STEPS),
          });
        },
      }),
    }),
  }),
  basePath: "/api/copilotkit",
});

export const GET = handler;
export const POST = handler;
export const OPTIONS = handler;
