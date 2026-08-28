/**
 * The only module in this app that spawns `docker sandbox`.
 *
 * Docker Sandboxes has no HTTP API and no SDK, so every operation is a subprocess.
 * Two rules hold everywhere below:
 *
 *   1. `execFile` with an argv array and no shell. Nothing this module receives can
 *      influence host shell parsing.
 *   2. Anything that names a sandbox or a host path is validated before it becomes argv.
 */

import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import {
  SANDBOX_AGENTS,
  type NetworkHost,
  type NetworkLog,
  type NetworkPolicy,
  type NetworkPolicyResult,
  type SandboxAgent,
  type SandboxErrorKind,
  type SandboxSummary,
} from "./sandbox-shared";

// Re-exported so server-side callers can import everything from one place. Client code
// must import these from ./sandbox-shared instead — see the note in that file.
export { SANDBOX_AGENTS };
export type {
  NetworkHost,
  NetworkLog,
  NetworkPolicy,
  NetworkPolicyResult,
  SandboxAgent,
  SandboxErrorKind,
  SandboxSummary,
};

export interface NetworkPolicyInput {
  sandbox: string;
  policy?: NetworkPolicy;
  allowHosts?: string[];
  blockHosts?: string[];
}

const execFileAsync = promisify(execFile);

const DOCKER_BIN = process.env.SANDBOX_DOCKER_BIN ?? "docker";

/** Displayed output is capped here; the marker below is appended when we cut. */
export const MAX_OUTPUT_CHARS = 100_000;
export const TRUNCATION_MARKER = "\n… [output truncated at 100 KB]";

/** Room above MAX_OUTPUT_CHARS so we truncate deliberately instead of hitting ENOBUFS. */
const MAX_BUFFER_BYTES = 4 * 1024 * 1024;

const DEFAULT_TIMEOUT_MS = 60_000;
/** Creating a sandbox may pull a template image and boot a microVM. */
const CREATE_TIMEOUT_MS = 600_000;

/**
 * Per `docker sandbox create --help`: letters, numbers, hyphens, underscores, periods,
 * plus and minus. The leading-character restriction is ours — a name like `--debug`
 * would otherwise reach argv as a flag.
 */
const SANDBOX_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

export class SandboxError extends Error {
  readonly kind: SandboxErrorKind;
  readonly detail?: string;

  constructor(kind: SandboxErrorKind, message: string, detail?: string) {
    super(message);
    this.name = "SandboxError";
    this.kind = kind;
    this.detail = detail;
  }
}

/** Host directory tree that may be mounted into a sandbox. */
export function workspaceRoot(): string {
  return expandHome(process.env.SANDBOX_WORKSPACE_ROOT ?? path.join(os.homedir(), "Projects"));
}

function expandHome(input: string): string {
  if (input === "~") return os.homedir();
  if (input.startsWith("~/")) return path.join(os.homedir(), input.slice(2));
  return input;
}

/**
 * Resolve a requested workspace and prove it lives under the allowlist root.
 *
 * Both sides are passed through `realpath` so `../` traversal and symlink escapes
 * collapse before comparison. Required on macOS, where `/tmp` is a symlink to
 * `/private/tmp` and a naive string prefix check would reject legitimate paths (and,
 * worse, accept some illegitimate ones).
 */
export async function assertAllowedWorkspace(requested: string): Promise<string> {
  if (!requested || !requested.trim()) {
    throw new SandboxError("bad-request", "workspace is required");
  }

  const root = workspaceRoot();

  let realRoot: string;
  try {
    // turbopackIgnore: the path is runtime host state, not a bundleable module path.
    realRoot = await realpath(/* turbopackIgnore: true */ root);
  } catch {
    throw new SandboxError(
      "bad-request",
      `Workspace root ${root} does not exist. Set SANDBOX_WORKSPACE_ROOT to a directory that does.`,
    );
  }

  const candidate = path.resolve(expandHome(requested.trim()));

  let realCandidate: string;
  try {
    // turbopackIgnore: see above.
    realCandidate = await realpath(/* turbopackIgnore: true */ candidate);
  } catch {
    throw new SandboxError("bad-request", `Workspace ${candidate} does not exist.`);
  }

  const withinRoot =
    realCandidate === realRoot || realCandidate.startsWith(realRoot + path.sep);

  if (!withinRoot) {
    throw new SandboxError(
      "bad-request",
      `Workspace ${realCandidate} is outside the allowed root ${realRoot}. ` +
        `Only directories under the root may be mounted into a sandbox.`,
    );
  }

  return realCandidate;
}

export function assertValidSandboxName(name: string): string {
  const trimmed = (name ?? "").trim();
  if (!SANDBOX_NAME_RE.test(trimmed)) {
    throw new SandboxError(
      "bad-request",
      `Invalid sandbox name ${JSON.stringify(name)}. Must start with a letter or digit ` +
        `and contain only letters, digits, and . _ + -`,
    );
  }
  return trimmed;
}

export function assertValidAgent(agent: string): SandboxAgent {
  if (!(SANDBOX_AGENTS as readonly string[]).includes(agent)) {
    throw new SandboxError(
      "bad-request",
      `Unknown agent ${JSON.stringify(agent)}. Expected one of: ${SANDBOX_AGENTS.join(", ")}`,
    );
  }
  return agent as SandboxAgent;
}

export function truncate(output: string): string {
  if (output.length <= MAX_OUTPUT_CHARS) return output;
  return output.slice(0, MAX_OUTPUT_CHARS) + TRUNCATION_MARKER;
}

interface CliResult {
  stdout: string;
  stderr: string;
  /** Present only when the caller opted into non-zero exits. */
  exitCode?: number;
}

interface RunOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * Return a non-zero exit as a result instead of throwing.
   *
   * Only `exec` sets this. For every other verb a non-zero exit means the operation did
   * not happen, but `docker sandbox exec` forwards the *inner* command's status: a linter
   * finding 3 problems, or a reconciliation finding a variance, exits non-zero and is
   * still a completed run whose output is the whole point. Throwing there discards the
   * stdout the caller asked for.
   *
   * Failures to spawn or reach the CLI (ENOENT, timeout, abort) still throw, because
   * those produce no output to report.
   */
  allowNonZeroExit?: boolean;
}

/** Node attaches the child's captured output and status to the thrown error. */
function exitFailure(err: unknown): { stdout: string; stderr: string; exitCode: number } | null {
  const e = err as NodeJS.ErrnoException & {
    stdout?: string;
    stderr?: string;
    code?: string | number;
    killed?: boolean;
  };

  // `killed` covers the timeout path, where `code` is also numeric but the run was cut
  // short rather than finished.
  if (e.killed || typeof e.code !== "number") return null;

  return { stdout: e.stdout ?? "", stderr: e.stderr ?? "", exitCode: e.code };
}

/**
 * Spawn `docker sandbox <args>`. Non-zero exits become SandboxError unless the caller
 * passes `allowNonZeroExit`; the stderr text is never swallowed either way, because the
 * agent needs it to explain what happened.
 */
async function runCli(args: string[], opts: RunOptions = {}): Promise<CliResult> {
  try {
    const { stdout, stderr } = await execFileAsync(DOCKER_BIN, ["sandbox", ...args], {
      timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER_BYTES,
      shell: false,
      signal: opts.signal,
    });
    return { stdout: stdout ?? "", stderr: stderr ?? "", exitCode: 0 };
  } catch (err) {
    if (opts.allowNonZeroExit) {
      const failed = exitFailure(err);
      if (failed) return failed;
    }
    throw toSandboxError(err, args, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  }
}

function toSandboxError(err: unknown, args: string[], timeoutMs: number): SandboxError {
  if (err instanceof SandboxError) return err;

  const e = err as NodeJS.ErrnoException & {
    stdout?: string;
    stderr?: string;
    code?: string | number;
    killed?: boolean;
    signal?: string;
  };

  const stderr = (e.stderr ?? "").trim();
  const command = `docker sandbox ${args.join(" ")}`;

  if (e.code === "ENOENT") {
    return new SandboxError(
      "cli-missing",
      `\`${DOCKER_BIN}\` was not found on PATH. Install Docker Desktop and the sandbox ` +
        `plugin, or set SANDBOX_DOCKER_BIN to the binary's full path.`,
    );
  }

  if (/cannot connect to the docker daemon/i.test(stderr)) {
    return new SandboxError(
      "docker-daemon-down",
      "The Docker daemon is not running. Start Docker Desktop and retry. " +
        "(Note: sandboxd itself does not need the daemon — only `save` does.)",
      stderr,
    );
  }

  if (e.killed && (e.signal === "SIGTERM" || e.code === "ETIMEDOUT")) {
    return new SandboxError(
      "timeout",
      `\`${command}\` exceeded its ${Math.round(timeoutMs / 1000)}s timeout and was killed.`,
      stderr,
    );
  }

  if (e.code === "ENOBUFS") {
    return new SandboxError(
      "cli-error",
      `\`${command}\` produced more output than the ${MAX_BUFFER_BYTES} byte buffer allows. ` +
        `Redirect or filter the command's output inside the sandbox.`,
      stderr,
    );
  }

  const exitCode = typeof e.code === "number" ? e.code : undefined;
  return new SandboxError(
    "cli-error",
    `\`${command}\` failed${exitCode !== undefined ? ` with exit code ${exitCode}` : ""}` +
      `${stderr ? `: ${stderr}` : "."}`,
    stderr || e.message,
  );
}

/** Field names follow the real CLI output; aliases are tolerated. */
function normalizeSandbox(item: unknown): SandboxSummary | null {
  if (typeof item !== "object" || item === null) return null;
  const rec = item as Record<string, unknown>;

  const str = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = rec[k];
      if (typeof v === "string" && v.length > 0) return v;
    }
    return undefined;
  };

  const name = str("name", "sandbox", "id");
  if (!name) return null;

  // The CLI reports `workspaces` as an array; accept a lone string as well.
  const workspaces: string[] = Array.isArray(rec.workspaces)
    ? rec.workspaces.filter((w): w is string => typeof w === "string")
    : (() => {
        const single = str("workspace", "workdir", "path");
        return single ? [single] : [];
      })();

  return {
    name,
    agent: str("agent", "agentType", "type"),
    status: str("status", "state"),
    workspaces,
    socketPath: str("socket_path", "socketPath"),
    raw: item,
  };
}

/**
 * Extract the sandbox array from `ls --json`.
 *
 * The CLI is inconsistent about the top-level key: it emits `{"vms":[...]}` when
 * sandboxes exist but `{"sandboxes":[]}` when none do. Reading only one of those makes a
 * running sandbox invisible, so both are accepted (plus a bare array).
 */
export function parseSandboxList(stdout: string): SandboxSummary[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new SandboxError(
      "cli-error",
      "Could not parse `docker sandbox ls --json` output as JSON.",
      trimmed.slice(0, 2_000),
    );
  }

  if (Array.isArray(parsed)) {
    return normalizeAll(parsed);
  }

  if (typeof parsed !== "object" || parsed === null) return [];
  const rec = parsed as Record<string, unknown>;

  for (const key of ["vms", "sandboxes"]) {
    if (Array.isArray(rec[key])) return normalizeAll(rec[key] as unknown[]);
  }

  // A recognized envelope with neither key means the CLI changed shape. Say so rather
  // than reporting "no sandboxes", which would be indistinguishable from the real thing.
  throw new SandboxError(
    "cli-error",
    "`docker sandbox ls --json` returned an unrecognized shape: expected a `vms` or " +
      `\`sandboxes\` array, got keys [${Object.keys(rec).join(", ")}].`,
    trimmed.slice(0, 2_000),
  );
}

function normalizeAll(items: unknown[]): SandboxSummary[] {
  return items.map(normalizeSandbox).filter((s): s is SandboxSummary => s !== null);
}

export async function listSandboxes(opts: RunOptions = {}): Promise<SandboxSummary[]> {
  const { stdout } = await runCli(["ls", "--json"], opts);
  return parseSandboxList(stdout);
}

export interface CreateSandboxInput {
  agent: string;
  workspace: string;
  name?: string;
  /** Extra mounts. `:ro` suffix is honored by the CLI and preserved here. */
  extraWorkspaces?: string[];
}

export async function createSandbox(
  input: CreateSandboxInput,
  opts: RunOptions = {},
): Promise<{ name?: string; output: string }> {
  const agent = assertValidAgent(input.agent);
  const workspace = await assertAllowedWorkspace(input.workspace);
  const name = input.name ? assertValidSandboxName(input.name) : undefined;

  const extras: string[] = [];
  for (const raw of input.extraWorkspaces ?? []) {
    const readOnly = raw.endsWith(":ro");
    const bare = readOnly ? raw.slice(0, -3) : raw;
    const resolved = await assertAllowedWorkspace(bare);
    extras.push(readOnly ? `${resolved}:ro` : resolved);
  }

  const args = ["create"];
  if (name) args.push("--name", name);
  args.push(agent, workspace, ...extras);

  const { stdout, stderr } = await runCli(args, {
    timeoutMs: CREATE_TIMEOUT_MS,
    ...opts,
  });

  return { name, output: truncate([stdout, stderr].filter(Boolean).join("\n").trim()) };
}

export interface ExecInput {
  sandbox: string;
  /** Interpreted by `sh -lc` *inside* the sandbox. See the note below. */
  command: string;
  workdir?: string;
  env?: Record<string, string>;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  /** The inner command's exit status. Non-zero is reported, not thrown. */
  exitCode: number;
}

/**
 * Run a shell command inside a sandbox.
 *
 * The command string is handed to `sh -lc` as a single argv element, so it is a shell
 * command *in the VM* and never touched by a host shell. Arbitrary shell in there is
 * the intended capability — the microVM is the security boundary, and a controller that
 * refused it would defeat the product.
 */
export async function execInSandbox(
  input: ExecInput,
  opts: RunOptions = {},
): Promise<ExecResult> {
  const sandbox = assertValidSandboxName(input.sandbox);

  if (!input.command || !input.command.trim()) {
    throw new SandboxError("bad-request", "command is required");
  }

  const args = ["exec"];
  if (input.workdir) args.push("--workdir", input.workdir);
  for (const [key, value] of Object.entries(input.env ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new SandboxError("bad-request", `Invalid environment variable name ${JSON.stringify(key)}`);
    }
    args.push("--env", `${key}=${value}`);
  }
  args.push(sandbox, "sh", "-lc", input.command);

  const { stdout, stderr, exitCode } = await runCli(args, { ...opts, allowNonZeroExit: true });
  return { stdout: truncate(stdout), stderr: truncate(stderr), exitCode: exitCode ?? 0 };
}

export async function stopSandbox(name: string, opts: RunOptions = {}): Promise<string> {
  const sandbox = assertValidSandboxName(name);
  const { stdout, stderr } = await runCli(["stop", sandbox], opts);
  return truncate([stdout, stderr].filter(Boolean).join("\n").trim());
}

export async function removeSandbox(name: string, opts: RunOptions = {}): Promise<string> {
  const sandbox = assertValidSandboxName(name);
  const { stdout, stderr } = await runCli(["rm", sandbox], opts);
  return truncate([stdout, stderr].filter(Boolean).join("\n").trim());
}

function normalizeNetworkHost(item: unknown): NetworkHost | null {
  if (typeof item !== "object" || item === null) return null;
  const rec = item as Record<string, unknown>;

  const str = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = rec[k];
      if (typeof v === "string" && v.length > 0) return v;
    }
    return undefined;
  };

  const host = str("host");
  if (!host) return null;

  const count = rec.count_since ?? rec.countSince;

  return {
    host,
    vmName: str("vm_name", "vmName"),
    rule: str("rule"),
    lastSeen: str("last_seen", "lastSeen"),
    since: str("since"),
    countSince: typeof count === "number" ? count : undefined,
    raw: item,
  };
}

/**
 * Parse `network log --json`, whose real shape is a single object with two host arrays.
 *
 * Unparseable output is not fatal: the raw text is what reaches the agent, so a shape
 * change degrades to "no structured hosts" rather than failing the call.
 */
export function parseNetworkLog(stdout: string): Omit<NetworkLog, "output"> {
  const trimmed = stdout.trim();
  if (!trimmed) return { allowedHosts: [], blockedHosts: [] };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { allowedHosts: [], blockedHosts: [] };
  }

  if (typeof parsed !== "object" || parsed === null) {
    return { allowedHosts: [], blockedHosts: [] };
  }

  const rec = parsed as Record<string, unknown>;
  const pick = (...keys: string[]): NetworkHost[] => {
    for (const k of keys) {
      if (Array.isArray(rec[k])) {
        return (rec[k] as unknown[])
          .map(normalizeNetworkHost)
          .filter((h): h is NetworkHost => h !== null);
      }
    }
    return [];
  };

  return {
    allowedHosts: pick("allowed_hosts", "allowedHosts"),
    blockedHosts: pick("blocked_hosts", "blockedHosts"),
  };
}

/**
 * `docker sandbox network log` is global — it takes no sandbox argument. Verified against
 * `--help`; do not add one. The log also outlives the sandboxes it describes, so entries
 * for removed sandboxes are expected; `vmName` distinguishes them.
 */
export async function readNetworkLog(
  limit = 100,
  opts: RunOptions = {},
): Promise<NetworkLog> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) {
    throw new SandboxError("bad-request", "limit must be an integer between 1 and 10000");
  }

  const { stdout } = await runCli(["network", "log", "--json", "--limit", String(limit)], opts);
  const output = truncate(stdout.trim());

  return { ...parseNetworkLog(output), output };
}

/**
 * A domain, IP, or `host:port` accepted by `--allow-host` / `--block-host`.
 *
 * Leading `-` is excluded so a value can never reach argv as a flag, matching the rule
 * used for sandbox names above. Wildcards are allowed because the CLI's own rules use
 * them (`*.docker.io:443`).
 */
const NETWORK_HOST_RE = /^[A-Za-z0-9*][A-Za-z0-9.*_-]*(:\d{1,5})?$/;

function assertValidNetworkHost(value: string): string {
  const host = value.trim();
  if (!NETWORK_HOST_RE.test(host)) {
    throw new SandboxError(
      "bad-request",
      `Invalid host ${JSON.stringify(value)}. Expected a domain, IP, or host:port, ` +
        "optionally with a leading wildcard.",
    );
  }
  return host;
}

/**
 * Set the egress policy for one sandbox.
 *
 * Unlike `network log`, this IS per-sandbox — it takes the sandbox as its first argument.
 * `--policy deny` makes egress deny-by-default, which is what turns the microVM into a
 * boundary for data as well as for execution: an allowlist of zero means the workspace
 * cannot leave the box.
 *
 * The CLI exits non-zero on an unknown sandbox, so no existence check is needed here.
 */
export async function setNetworkPolicy(
  input: NetworkPolicyInput,
  opts: RunOptions = {},
): Promise<NetworkPolicyResult> {
  const sandbox = assertValidSandboxName(input.sandbox);

  const allowHosts = (input.allowHosts ?? []).map(assertValidNetworkHost);
  const blockHosts = (input.blockHosts ?? []).map(assertValidNetworkHost);

  if (!input.policy && allowHosts.length === 0 && blockHosts.length === 0) {
    throw new SandboxError(
      "bad-request",
      "Nothing to apply: pass a policy, an allow list, or a block list.",
    );
  }

  if (input.policy && input.policy !== "allow" && input.policy !== "deny") {
    throw new SandboxError("bad-request", `policy must be "allow" or "deny"`);
  }

  const args = ["network", "proxy", sandbox];
  if (input.policy) args.push("--policy", input.policy);
  for (const host of allowHosts) args.push("--allow-host", host);
  for (const host of blockHosts) args.push("--block-host", host);

  const { stdout, stderr } = await runCli(args, opts);

  return {
    sandbox,
    policy: input.policy,
    allowHosts,
    blockHosts,
    // The CLI is quiet on success, so fall back to a statement of what was applied
    // rather than rendering an empty card.
    output:
      truncate([stdout, stderr].filter(Boolean).join("\n").trim()) ||
      `Applied to ${sandbox}.`,
  };
}
