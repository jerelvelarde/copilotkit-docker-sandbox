# Docker Sandboxes Controller

A CopilotKit agent that operates [Docker Sandboxes](https://www.docker.com/products/docker-sandboxes/)
— isolated microVMs for AI coding agents — from natural language.

Ask it to list, create, inspect, exec into, stop, or remove sandboxes. Destructive
operations require you to click an approval card.

## Demo

Unedited 57-second run against a real microVM, shown here at 2× speed
([full-speed MP4](docs/media/demo.mp4)):

![The agent creates a sandbox, runs a command inside the microVM, and is blocked by an approval card before deleting it](docs/media/demo.gif)

| Beat | What happens |
|---|---|
| 1 | "Create a shell sandbox named `demo-box` mounting `~/Projects/sbx-demo`" → the agent calls `createSandbox`, the tool card shows the real CLI output, and the dashboard card turns green. |
| 2 | `uname -sr && whoami && cat data.txt` → `Linux 6.12.67-linuxkit` / `agent` / `secret-value-42`. The linuxkit kernel is the proof it ran inside the VM, not on the host; `secret-value-42` is the proof the host directory is really mounted. |
| 3 | "Remove the `demo-box` sandbox" → the agent is **blocked** by a confirmation card. The click is the only code path to the delete. |

![Approval card gating the removal, with the microVM command output beside it](docs/media/approval-card.png)

The agent can *request* a deletion but cannot perform one: `stopSandbox` and
`removeSandbox` are `useHumanInTheLoop` tools with no handler, so the card's button is the
only route to the endpoint. Regenerate the recording with
[`scripts/record-demo.mjs`](scripts/record-demo.mjs).

## Setup

```bash
pnpm install
```

Add a key for whichever provider you want to drive it, in `.env.local`:

```bash
ANTHROPIC_API_KEY=sk-ant-...
```

Then:

```bash
pnpm dev
```

### Requirements

- Docker Desktop with the `docker sandbox` CLI plugin (`brew install docker/tap/sbx`)
- The `sandboxd` daemon starts automatically on first use
- The **Docker daemon itself is not required** — only `docker sandbox save` needs it,
  and this app does not expose that command

## This runs on localhost only

Docker Sandboxes has no HTTP API or SDK. Every operation shells out to the local
`docker sandbox` CLI, so the Next.js server must run on the same machine as `sandboxd`.
**Deploying this to Vercel or a container will not work** — the server would land
somewhere without the CLI binary or the daemon socket.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | — | Required when the model is an Anthropic one. Server-side only. |
| `XAI_API_KEY` | — | Required when the model is an xAI one. Server-side only. |
| `SANDBOX_COPILOT_MODEL` | `anthropic/claude-opus-5` | `provider/model`. See Models below. |
| `SANDBOX_WORKSPACE_ROOT` | `~/Projects` | Only directories under this root may be mounted. |
| `SANDBOX_DOCKER_BIN` | `docker` | Full path to the binary if it is not on `PATH`. |

## Models

`SANDBOX_COPILOT_MODEL` takes a `provider/model` spec. A bare id is assumed to be
Anthropic, so older configs keep working.

```bash
SANDBOX_COPILOT_MODEL=anthropic/claude-opus-5   # default
SANDBOX_COPILOT_MODEL=xai/grok-4.6
```

Only the selected provider's key is needed. If it's missing, the first message fails with
a message naming the exact variable rather than an opaque `401`. The active model is shown
as a badge in the header, which is what makes side-by-side provider comparisons legible.

Valid ids come from the installed AI SDK provider package, not from this repo — check
`node_modules/@ai-sdk/<provider>/dist/*.d.ts` for the declared union. At the pinned
versions that includes `grok-4.6`, `grok-4.5`, and `grok-4.3` for xAI. Note that xAI's
public docs lag the SDK: `grok-4.6` shipped 2026-08-07 but is not yet in their published
model catalogue, so treat the SDK's list as the source of truth.

Adding a provider is one entry in `MODEL_PROVIDERS` in [`src/lib/model.ts`](src/lib/model.ts)
plus its `@ai-sdk/*` package.

## Safety boundaries

Two things constrain what the agent can do, and both are structural rather than
prompt-based:

**Workspace allowlist.** `createSandbox` mounts a host directory into a VM. Requested
paths are resolved with `fs.realpath` — on both the request and the root — before being
compared, so `../` traversal and symlink escapes both collapse before the check. Without
this the agent could mount `~/.ssh` into a sandbox.

**Destructive operations need a click.** `stopSandbox` and `removeSandbox` are
`useHumanInTheLoop` tools. Such a tool has *no handler*: the only code path that reaches
the CLI is the button inside its approval card. The agent can request the action but
cannot perform it, so the gate holds even when the model doesn't think to ask first.

Arbitrary shell **inside** a sandbox is intentionally allowed — that's what the microVM
boundary is for. On the host side, every CLI call uses `execFile` with an argv array and
no shell, so nothing the agent produces is parsed by a host shell.

## Architecture

```
src/app/page.tsx                  shell
 └─ components/SandboxWorkbench   "use client" — tool + HITL registration, live context
      ▼  lib/api-client.ts        typed fetch, AbortSignal-aware
src/app/api/sandboxes/**          route handlers — zod validation, uniform envelope
src/app/api/copilotkit/[[...slug]]  CopilotRuntime (BuiltInAgent, AI SDK factory)
      ▼
src/lib/sandbox.ts                the only module that spawns `docker sandbox`
src/lib/sandbox-shared.ts         types/constants safe to import from the browser
```

`sandbox-shared.ts` exists because `sandbox.ts` imports `node:child_process`. A client
component importing a *value* from `sandbox.ts` pulls that into the browser bundle and
fails the build.

## Notes on the CLI

- `docker sandbox network log` is **global** — it takes no sandbox argument.
- `docker sandbox run` attaches a TTY for an interactive agent session. It is not
  exposed here; it doesn't map onto a request/response web app. Use a terminal.
- `ls --json` uses **two different envelope keys**: `{"vms":[…]}` when sandboxes exist,
  `{"sandboxes":[]}` when none do. The parser accepts either (plus a bare array) and
  throws on anything else, so a schema change fails loudly instead of looking like an
  empty list. Both real payloads are pinned as test fixtures.
- `network log --json` is **one object with `allowed_hosts` / `blocked_hosts` arrays**, not
  a flat event list. Each host carries the `rule` that admitted it (`*.docker.io:443`,
  `<default policy>`), so it doubles as a view of the effective network policy. The log is
  global *and historical*: entries outlive the sandbox that produced them, and `vm_name` is
  how you attribute them.
- Unknown item fields are preserved on `raw`, which also reaches the agent, so it can
  reason about fields this code doesn't model.
- After `stop` succeeds, `ls --json` may still report `status: "running"` — the CLI's
  status field appears to lag.

## Development

```bash
pnpm test        # vitest — CLI adapter + message-history repair
pnpm typecheck
pnpm lint
pnpm build
```

### Scripts

| Script | Purpose |
|---|---|
| `scripts/record-demo.mjs <baseUrl> [outDir]` | Drives the whole flow through the chat UI with Playwright and records video + stills. Needs a real `ANTHROPIC_API_KEY`. |
| `scripts/probe-tool-turn.mjs <baseUrl>` | Two-turn probe of a frontend-tool round trip. Useful for isolating whether a broken turn is the server's conversion or the client's history. |

The design notes, including the CLI quirks and failure modes found while building this, are
in [`docs/superpowers/specs/`](docs/superpowers/specs/).

### Interrupted runs

Submitting a new message while a run is in flight drops the pending tool result, leaving an
assistant tool call with no matching result. Anthropic then rejects that history — and
every later turn in the thread — with `AI_MissingToolResultsError`, so the copilot goes
permanently quiet while the tools keep working. `src/lib/message-history.ts` strips
unresolved calls before conversion so a thread stays recoverable.

## License

No license file yet — add one before treating this as reusable by others.

`zod` is pinned to v3 and `ai` to v6 to match `@copilotkit/runtime`'s own dependencies.
Mismatched majors produce two `ai` instances whose `ToolSet` types are incompatible, and
`convertToolsToVercelAITools` then fails to typecheck against `streamText`.
