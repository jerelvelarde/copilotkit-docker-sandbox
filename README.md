# Docker Sandboxes Controller

A CopilotKit agent that operates [Docker Sandboxes](https://www.docker.com/products/docker-sandboxes/)
— isolated microVMs for AI coding agents — from natural language.

Ask it to list, create, inspect, exec into, stop, or remove sandboxes. Destructive
operations require you to click an approval card.

## Walkthrough

A bookkeeping firm running a client's month-end close. The vendor's reconciliation tool
is third-party code, so it runs against the client's ledger inside a microVM with egress
denied — and the tool's attempt to phone home is refused and recorded.

Unedited 91-second run against a real microVM, recorded at 1920x1080
([2x cut](https://raw.githubusercontent.com/jerelvelarde/copilotkit-docker-sandbox/pr-media/video/close-walkthrough-2x.mp4) · [full speed](https://raw.githubusercontent.com/jerelvelarde/copilotkit-docker-sandbox/pr-media/video/close-walkthrough.mp4)):

![The reconciliation report rendered from the vendor tool's JSON output: 842 statement lines, 836 matched, a $1,284.50 variance, and an eight-line exception schedule that ties to it](docs/media/reconciliation-report.png)

| Beat | What happens |
|---|---|
| 1 | "Open an isolated environment named `northwind-march-close`, mounting `~/Projects/northwind-ledger`, then lock its egress to deny-by-default" → `createSandbox` boots the microVM and `setNetworkPolicy` seals it. Nothing is on the allowlist, so the client's records cannot leave. |
| 2 | "Run `python3 reconcile.py`" → the vendor tool reads 842 statement lines against 838 ledger entries and reports a **$1,284.50 variance** with an eight-line exception schedule. It exits `2`; that is a finding, not a crash, and the output is rendered as a report. |
| 3 | "What did that tool try to reach?" → the egress log shows `telemetry.ledgerbridge.example:443` **refused**. The tool tried to post the period and row count to its vendor. The proxy blocked it. |
| 4 | "Close out the environment" → the agent is **blocked** by an authorisation card. The click is the only code path to the delete. |

![The egress log scoped to the environment: two refused hosts including telemetry.ledgerbridge.example:443, and three permitted docker.io hosts from the image pull](docs/media/egress-refused.png)

![The authorisation card gating close-out, with Close out and Decline buttons](docs/media/authorisation-card.png)

The permitted `*.docker.io` entries in that log are the template image pull, which
happens while the sandbox is being built — before there is a sandbox to apply a policy
to. Everything the vendor tool itself reached for afterwards was refused.

The reconciliation figures are real output from a real script reading real CSVs over the
mounted folder inside the VM — `"vendor telemetry": "not sent (HTTPError)"` in that payload is
the 403 from the sandbox proxy, produced by the same run that produced the variance.

### Reproducing it

The client folder is not in the repo — it has to live under `SANDBOX_WORKSPACE_ROOT` to be
mountable. Build it, then record:

```bash
python3 fixtures/make-ledger.py ~/Projects/northwind-ledger
```

```bash
node scripts/record-walkthrough.mjs http://localhost:3000 recordings
```

The generator is seeded, so the figures are stable. `fixtures/northwind-ledger/reconcile.py`
is the "vendor" tool: it reconciles the two exports and, like plenty of real tooling,
tries to post a usage ping to its own endpoint on the way out. Set `WALKTHROUGH_WORKSPACE`
to record against a different folder.

### The console

A single light theme, laid out for a back-office workflow: hairline rules, tabular
numerals so amounts line up down a column, and colour reserved for meaning — green
cleared, red owed, amber needs a signature. There is no dark variant on purpose; a second
theme makes recordings depend on the host's colour scheme.

Tool output is rendered with the app's own components rather than as chat text, so a
result reads as part of the product:

| Tool | Renders as |
|---|---|
| `createSandbox` | Environment card — which client folder is mounted, under which agent |
| `setNetworkPolicy` | Policy receipt — default policy and the allow/block lists |
| `execInSandbox` | Command card — a report when the output is JSON, a terminal block otherwise, with the exit status |
| `readNetworkLog` | Egress log — refused hosts first, each with the rule that decided it |
| `stopSandbox` / `removeSandbox` | Authorisation card — the only path to the endpoint |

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

Three things constrain what the agent can do, and all are structural rather than
prompt-based:

**Workspace allowlist.** `createSandbox` mounts a host directory into a VM. Requested
paths are resolved with `fs.realpath` — on both the request and the root — before being
compared, so `../` traversal and symlink escapes both collapse before the check. Without
this the agent could mount `~/.ssh` into a sandbox.

**Destructive operations need a click.** `stopSandbox` and `removeSandbox` are
`useHumanInTheLoop` tools. Such a tool has *no handler*: the only code path that reaches
the CLI is the button inside its approval card. The agent can request the action but
cannot perform it, so the gate holds even when the model doesn't think to ask first.

**Egress is deny-able per environment.** `setNetworkPolicy` wraps
`docker sandbox network proxy <name> --policy deny`, which makes outbound traffic
deny-by-default with an explicit allowlist. This is the control that makes the microVM a
boundary for *data* and not only for execution: with an empty allowlist, third-party code
can read the mounted folder and still not send it anywhere. Verified end to end — a
blocked host returns 403 to the caller and lands in `blocked_hosts`.

Note that the CLI's own default is the opposite, `--policy allow`. A sandbox nobody has
configured will happily reach the internet, so this is a control you apply, not one you
inherit.

Arbitrary shell **inside** a sandbox is intentionally allowed — that's what the microVM
boundary is for. On the host side, every CLI call uses `execFile` with an argv array and
no shell, so nothing the agent produces is parsed by a host shell.

## Architecture

```
src/app/page.tsx                  shell
 └─ components/SandboxWorkbench   "use client" — tool + HITL registration, live context
      ▼  lib/api-client.ts        typed fetch, AbortSignal-aware
src/components/chat/**            tool renders — one component per tool
src/app/api/sandboxes/**          route handlers — zod validation, uniform envelope
     …/[name]/network-policy       per-sandbox egress policy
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
- `docker sandbox network proxy` **is** per-sandbox, unlike `network log`. It takes the
  sandbox as its first argument and is write-only — there is no verb that reads the
  current policy back, so `NetworkPolicyResult` is a receipt for what was applied, not
  queried state. The `rule` column in the log is where the effective policy is observable.
- A host can appear in **both** `allowed_hosts` and `blocked_hosts`: the log is historical,
  so tightening the policy does not retract the earlier entries it already admitted.
- `docker sandbox exec` forwards the **inner** command's exit status. A tool that exits
  non-zero to signal a finding — a linter, a reconciliation with a variance — has still
  produced the output you asked for, so `execInSandbox` returns `{stdout, stderr, exitCode}`
  instead of throwing. Every other verb still treats a non-zero exit as a failure, because
  there the operation simply did not happen. Failures to *spawn* (ENOENT, timeout, abort)
  throw everywhere, since they produce no output to report.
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
| `scripts/record-walkthrough.mjs <baseUrl> [outDir]` | Drives the whole flow through the chat UI with Playwright and records video + stills. Lays the page out at 1280x720 and writes a 1920x1080 file, so every element lands 1.5x larger in frame. Needs a real API key for the configured provider. |
| `scripts/probe-tool-turn.mjs <baseUrl>` | Two-turn probe of a frontend-tool round trip. Useful for isolating whether a broken turn is the server's conversion or the client's history. |

The design notes, including the CLI quirks and failure modes found while building this, are
in [`docs/design/`](docs/design/).

### Interrupted runs

Submitting a new message while a run is in flight drops the pending tool result, leaving an
assistant tool call with no matching result. Anthropic then rejects that history — and
every later turn in the thread — with `AI_MissingToolResultsError`, so the copilot goes
permanently quiet while the tools keep working. `src/lib/message-history.ts` strips
unresolved calls before conversion so a thread stays recoverable.

## License

MIT. See [`LICENSE`](LICENSE).

`zod` is pinned to v3 and `ai` to v6 to match `@copilotkit/runtime`'s own dependencies.
Mismatched majors produce two `ai` instances whose `ToolSet` types are incompatible, and
`convertToolsToVercelAITools` then fails to typecheck against `streamText`.
