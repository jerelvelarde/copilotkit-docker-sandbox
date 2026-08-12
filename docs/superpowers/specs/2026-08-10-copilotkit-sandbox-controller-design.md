# CopilotKit ⇄ Docker Sandboxes Controller — Design

Date: 2026-08-10
Status: Approved

## Purpose

A localhost control panel that lets a CopilotKit agent operate
[Docker Sandboxes](https://www.docker.com/products/docker-sandboxes/) — the microVM
sandbox product for AI coding agents — from natural language. List, create, inspect,
exec into, stop, and remove sandboxes by asking for it.

## Constraint that shapes everything

Docker Sandboxes has **no HTTP API and no SDK**. The only control surface is the
`docker sandbox` CLI plugin (v0.12.0 verified locally). Consequences:

- Every mutation is a subprocess spawn on the host. The Next.js server must run on the
  same machine as `sandboxd`.
- **This app cannot be deployed.** It is a localhost tool by nature. Deploying it to
  Vercel or any container would put the server somewhere without the host's
  `docker sandbox` binary and `sandboxd` socket.
- `docker sandbox run` attaches a TTY for an interactive agent session. It is
  deliberately **not** exposed — it does not map onto a request/response web app.
  `exec` is the programmatic workhorse.

`sandboxd` auto-starts on first use and does **not** require the Docker daemon.
Only `docker sandbox save` needs the Docker daemon running.

## Architecture

```
src/app/page.tsx              dashboard shell (server component)
 └─ src/components/SandboxController.tsx   "use client" — tool + HITL registration
      │  useFrontendTool / useHumanInTheLoop / useAgentContext
      ▼
src/lib/api-client.ts         typed fetch wrappers, AbortSignal-aware
      ▼
src/app/api/sandboxes/**      route handlers — zod validation, uniform envelope
src/app/api/copilotkit/[...slug]  CopilotRuntime (BuiltInAgent, AI SDK factory)
      ▼
src/lib/sandbox.ts            the ONLY module that spawns `docker sandbox`
```

Each layer has one job. `lib/sandbox.ts` knows the CLI and nothing about HTTP.
Route handlers know HTTP and nothing about the CLI's argv. Components know neither.

## API surface (CopilotKit v2)

CopilotKit 1.66.4's current API is **v2**, imported from the `/v2` subpaths. The v1
names (`useCopilotAction`, `renderAndWaitForResponse`, `useCopilotReadable`,
`CopilotSidebar` from `react-ui`) are legacy and are not used here.

| Concern | v2 API |
|---|---|
| Provider | `CopilotKit` from `@copilotkit/react-core/v2` |
| Chat surface | `CopilotSidebar` from `@copilotkit/react-core/v2` |
| Live state → agent | `useAgentContext` |
| Read/write tools | `useFrontendTool` |
| Destructive tools | `useHumanInTheLoop` |
| Runtime | `createCopilotRuntimeHandler` from `@copilotkit/runtime/v2` |

The agent is a `BuiltInAgent` in **AI SDK factory mode** rather than the preferred
TanStack AI mode. Reason: every tool in this app is a frontend tool arriving in
`input.tools`, and the AI SDK path has `convertToolsToVercelAITools(input.tools)` to
forward them. TanStack AI's `convertInputToTanStackAI` returns only
`{ messages, systemPrompts }` and would need the tools rewired by hand.

Model: `claude-opus-5` via `@ai-sdk/anthropic`, overridable with
`SANDBOX_COPILOT_MODEL`. `stopWhen: stepCountIs(8)` enables the tool-call loop.

`agents` is passed as a **factory function**, so each request gets a fresh
`BuiltInAgent`. A shared instance rejects concurrent `run()` calls.

## Tools

| Tool | Kind | Notes |
|---|---|---|
| `listSandboxes` | frontend | refreshes the dashboard as a side effect |
| `createSandbox` | frontend | `agent` + `workspace`, 10-min timeout (image pull) |
| `execInSandbox` | frontend | runs via `sh -lc` inside the sandbox |
| `readNetworkLog` | frontend | global log, `--limit`; not per-sandbox |
| `stopSandbox` | **HITL** | requires a click |
| `removeSandbox` | **HITL** | requires a click |

`readNetworkLog` is global because `docker sandbox network log` takes no sandbox
argument — verified against `--help`.

## Safety boundaries

Two, and they are the load-bearing part of the design.

### 1. Workspace allowlist

`createSandbox` mounts a host directory into a VM. Unconstrained, the agent could
mount `~/.ssh` or `/`. So:

- Resolve the requested path (`~` expansion, `path.resolve`).
- `fs.realpath` **both** the request and the allowlist root, so `../` traversal and
  symlink escapes both collapse before comparison. Required on macOS, where
  `/tmp` → `/private/tmp`.
- Require `resolved === root || resolved.startsWith(root + path.sep)`.

Root is `SANDBOX_WORKSPACE_ROOT`, default `~/Projects`.

### 2. Destructive operations are structurally gated

`stopSandbox` and `removeSandbox` are `useHumanInTheLoop` tools. Such a tool has **no
handler** — the only code path that reaches the CLI is the `onClick` inside its
`render`. The gate therefore cannot be skipped by a model that decides not to ask,
which is exactly the failure mode a prompt-level "please confirm first" instruction
has. Every branch calls `respond()`, including denial, or the run hangs with the
thread locked.

### 3. Subprocess hygiene

`execFile` with an argv **array** and no shell on the host side, so no host-level
shell injection is possible. Sandbox names are validated against
`/^[A-Za-z0-9][A-Za-z0-9._+-]*$/` — the leading-character rule matters because a name
like `--debug` would otherwise be parsed as a flag.

Arbitrary shell **inside** a sandbox is intentionally allowed. That is what the microVM
boundary exists for, and refusing it would defeat the product.

## Error handling

Fail loud, never silently. `lib/sandbox.ts` maps subprocess failures to a
`SandboxError` with a `kind` discriminant, and route handlers pass `error` through to
the tool result so the agent can explain the problem in chat:

| kind | Trigger | Message intent |
|---|---|---|
| `cli-missing` | `ENOENT` on spawn | Docker CLI or sandbox plugin not installed |
| `docker-daemon-down` | stderr matches `Cannot connect to the Docker daemon` | Start Docker Desktop; only `save` needs it |
| `timeout` | killed by `SIGTERM` | which command, what limit |
| `bad-request` | validation failure | which field and why |
| `cli-error` | non-zero exit | exit code + stderr verbatim |

Output is capped at 100 KB with an explicit truncation marker, so a runaway command
produces a visibly-truncated result rather than a buffer error.

## `ls --json` schema

**Resolved by live verification.** The initial design assumed the envelope key was
`sandboxes`, because that is what the CLI emits when no sandboxes exist. Creating a real
sandbox showed the populated shape uses a *different* key:

```jsonc
// with a sandbox present
{ "vms": [ { "name": "…", "agent": "shell", "status": "running",
             "socket_path": "…", "workspaces": ["/Users/me/Projects/x"] } ] }

// with none
{ "sandboxes": [] }
```

Reading only `sandboxes` made a running sandbox invisible — the dashboard reported "No
sandboxes yet" while one was live. `parseSandboxList` now accepts `vms`, `sandboxes`, or
a bare array, and **throws** on an envelope with none of them rather than returning `[]`,
because "no sandboxes" must never be indistinguishable from "I could not read the list".
Both real payloads are pinned as regression fixtures in `sandbox.test.ts`.

`workspaces` is an array, not a scalar. Unknown fields are still preserved on `raw`,
which is what reaches the agent via `useAgentContext`.

Lesson worth keeping: an empty-collection response is not evidence of a schema.

## Interrupted runs must not brick a thread

Found while recording the demo. If a run is interrupted between the model emitting a tool
call and the tool result being appended — the user submits again mid-run, closes the tab,
or a handler throws — the thread keeps an assistant tool call with no matching result.
Anthropic rejects that history through the AI SDK:

```
AI_MissingToolResultsError: Tool result is missing for tool call toolu_…
```

and it rejects **every subsequent turn in that thread**, so the copilot silently stops
working forever. The tools still execute; only the model's view breaks.

`src/lib/message-history.ts` repairs the history in the agent factory before conversion:
unresolved tool calls are dropped (keeping any assistant prose), and orphan tool results
are dropped too. Cost is one forgotten action; benefit is a recoverable thread. Dropped
ids are logged with `console.warn` rather than swallowed.

The demo script separately avoids *provoking* this by waiting for the agent to go idle
between turns. Note that **dashboard state is not a completion signal** — `refresh()`
runs inside the tool handler, well before the turn ends. The header's Working/Idle text
mirrors `agent.isRunning` and is the real one.

### Observed CLI quirk

After `stop` reported `✓ Sandbox … stopped`, `ls --json` still returned
`status: "running"`. Not diagnosed further — the status field appears to lag. Consequence:
the dashboard's amber "stopped" tone may rarely appear.

## Testing

`vitest` over `src/lib/sandbox.ts` with `node:child_process` mocked:

- exact argv construction for every command (this is the injection-relevant surface)
- `ls --json` parsing: empty, populated, malformed, unexpected shape
- output truncation at the cap
- error mapping for each `kind`
- allowlist: accepts in-root paths; rejects `../` escape, absolute out-of-root,
  symlink-out-of-root, and nonexistent paths
- name validation rejects leading `-`, empty, and illegal characters

Live microVM behavior is verified manually — creating a sandbox pulls a template image
and boots a VM, which is too slow and too stateful for the unit suite.

## Out of scope

- Interactive `docker sandbox run` sessions (no request/response mapping)
- `docker sandbox save` (needs the Docker daemon; adds no control-plane value)
- `network proxy` configuration
- Auth. This binds to localhost and is single-user by construction.
