/**
 * Types and constants shared by client and server.
 *
 * This module must stay free of Node imports. `lib/sandbox.ts` spawns subprocesses via
 * `node:child_process`, so a client component importing a *value* from it would pull
 * that into the browser bundle and fail the build. Anything both sides need lives here.
 */

/** Agent subcommands of `docker sandbox create`, verified against `--help`. */
export const SANDBOX_AGENTS = [
  "shell",
  "claude",
  "codex",
  "gemini",
  "copilot",
  "cagent",
  "kiro",
  "opencode",
] as const;

export type SandboxAgent = (typeof SANDBOX_AGENTS)[number];

export type SandboxErrorKind =
  | "cli-missing"
  | "docker-daemon-down"
  | "timeout"
  | "bad-request"
  | "cli-error";

/**
 * A sandbox as reported by `docker sandbox ls --json`.
 *
 * Verified against the real CLI (v0.12.0), which emits:
 *
 *   { "vms": [ { "name", "agent", "status", "socket_path", "workspaces": [...] } ] }
 *
 * Note the empty case emits `{"sandboxes":[]}` instead — a different top-level key for
 * the same query. The parser tolerates both; see `parseSandboxList`.
 *
 * Unknown fields are preserved on `raw`, which is also what reaches the agent, so it can
 * reason about anything this interface does not model.
 */
export interface SandboxSummary {
  name: string;
  agent?: string;
  status?: string;
  /** Host paths mounted into the VM. The CLI reports an array. */
  workspaces: string[];
  socketPath?: string;
  raw: unknown;
}

/**
 * One host entry from `docker sandbox network log --json`.
 *
 * Verified against the real CLI: the log is a single object holding `allowed_hosts` and
 * `blocked_hosts` arrays — not a flat list of events. It is also **global and historical**:
 * entries survive the removal of the sandbox that produced them, and `vm_name` is how you
 * tell them apart.
 */
export interface NetworkHost {
  host: string;
  vmName?: string;
  /** The policy that admitted or rejected it, e.g. `*.docker.io:443` or `<default policy>`. */
  rule?: string;
  lastSeen?: string;
  since?: string;
  countSince?: number;
  raw: unknown;
}

export interface NetworkLog {
  allowedHosts: NetworkHost[];
  blockedHosts: NetworkHost[];
  /** Raw CLI JSON, forwarded verbatim to the agent. */
  output: string;
}

export interface ApiFailure {
  ok: false;
  error: { kind: SandboxErrorKind | "internal"; message: string; detail?: string };
}

export type ApiResponse<T> = { ok: true; data: T } | ApiFailure;
