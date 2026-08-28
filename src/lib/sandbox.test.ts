/**
 * Unit tests for the CLI adapter.
 *
 * `node:child_process` is mocked, so these assert argv construction, parsing, and error
 * mapping — the parts that are logic. Live microVM behavior is verified by hand; booting
 * a VM is too slow and too stateful for a unit suite.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, realpath, symlink, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const execFileMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({
  // promisify() reads this symbol to find the promise-returning variant.
  execFile: Object.assign(execFileMock, {
    [Symbol.for("nodejs.util.promisify.custom")]: execFileMock,
  }),
}));

let sandbox: typeof import("./sandbox");

/** Root for allowlist tests; assigned per-test so each gets a clean tree. */
let tmpRoot: string;

beforeEach(async () => {
  vi.resetModules();
  execFileMock.mockReset();
  execFileMock.mockResolvedValue({ stdout: "", stderr: "" });

  tmpRoot = await mkdtemp(path.join(os.tmpdir(), "sbx-test-"));
  process.env.SANDBOX_WORKSPACE_ROOT = tmpRoot;

  sandbox = await import("./sandbox");
});

afterEach(async () => {
  delete process.env.SANDBOX_WORKSPACE_ROOT;
  await rm(tmpRoot, { recursive: true, force: true });
});

/** argv passed to execFile, excluding the leading "sandbox". */
function lastArgs(): string[] {
  const call = execFileMock.mock.calls.at(-1);
  expect(call, "expected execFile to have been called").toBeDefined();
  const [bin, args] = call as [string, string[]];
  expect(bin).toBe("docker");
  expect(args[0]).toBe("sandbox");
  return args.slice(1);
}

describe("argv construction", () => {
  it("lists with --json", async () => {
    execFileMock.mockResolvedValue({ stdout: '{"sandboxes":[]}', stderr: "" });
    await sandbox.listSandboxes();
    expect(lastArgs()).toEqual(["ls", "--json"]);
  });

  it("puts --name before the agent subcommand", async () => {
    const ws = path.join(tmpRoot, "proj");
    await mkdir(ws);

    await sandbox.createSandbox({ agent: "claude", workspace: ws, name: "my-box" });

    // `create --name X claude WORKSPACE` — the flag belongs to `create`, not the agent.
    // The workspace reaches argv realpath'd, which on macOS means /private/var/…
    expect(lastArgs()).toEqual([
      "create",
      "--name",
      "my-box",
      "claude",
      await realpath(ws),
    ]);
  });

  it("resolves extra workspaces and preserves the :ro suffix", async () => {
    const ws = path.join(tmpRoot, "proj");
    const docs = path.join(tmpRoot, "docs");
    await mkdir(ws);
    await mkdir(docs);

    await sandbox.createSandbox({
      agent: "shell",
      workspace: ws,
      extraWorkspaces: [`${docs}:ro`],
    });

    expect(lastArgs()).toEqual([
      "create",
      "shell",
      await realpath(ws),
      `${await realpath(docs)}:ro`,
    ]);
  });

  it("passes the exec command as a single argv element under sh -lc", async () => {
    await sandbox.execInSandbox({ sandbox: "box", command: "echo hi && ls /" });

    const args = lastArgs();
    expect(args).toEqual(["exec", "box", "sh", "-lc", "echo hi && ls /"]);
    // The whole command is one element — a host shell never sees the metacharacters.
    expect(args.at(-1)).toBe("echo hi && ls /");
  });

  it("passes workdir and env flags before the sandbox name", async () => {
    await sandbox.execInSandbox({
      sandbox: "box",
      command: "env",
      workdir: "/work",
      env: { FOO: "bar" },
    });

    expect(lastArgs()).toEqual([
      "exec",
      "--workdir",
      "/work",
      "--env",
      "FOO=bar",
      "box",
      "sh",
      "-lc",
      "env",
    ]);
  });

  it("stops and removes by name", async () => {
    await sandbox.stopSandbox("box");
    expect(lastArgs()).toEqual(["stop", "box"]);

    await sandbox.removeSandbox("box");
    expect(lastArgs()).toEqual(["rm", "box"]);
  });

  it("reads the network log globally, with no sandbox argument", async () => {
    execFileMock.mockResolvedValue({ stdout: "[]", stderr: "" });
    await sandbox.readNetworkLog(25);

    // `network log` takes no sandbox arg — regression guard against adding one.
    expect(lastArgs()).toEqual(["network", "log", "--json", "--limit", "25"]);
  });
});

describe("sandbox name validation", () => {
  it("rejects a name that would be parsed as a flag", () => {
    expect(() => sandbox.assertValidSandboxName("--debug")).toThrow(/Invalid sandbox name/);
    expect(() => sandbox.assertValidSandboxName("-D")).toThrow(/Invalid sandbox name/);
  });

  it("rejects empty and illegal characters", () => {
    for (const bad of ["", "  ", "has space", "semi;colon", "sl/ash", "$(whoami)"]) {
      expect(() => sandbox.assertValidSandboxName(bad), bad).toThrow(/Invalid sandbox name/);
    }
  });

  it("accepts the documented character set", () => {
    for (const good of ["box", "claude-Projects", "a.b_c+d-e", "9lives"]) {
      expect(sandbox.assertValidSandboxName(good)).toBe(good);
    }
  });

  it("never spawns when the name is invalid", async () => {
    await expect(sandbox.stopSandbox("--debug")).rejects.toThrow(/Invalid sandbox name/);
    expect(execFileMock).not.toHaveBeenCalled();
  });
});

describe("agent validation", () => {
  it("rejects an unknown agent", () => {
    expect(() => sandbox.assertValidAgent("bash")).toThrow(/Unknown agent/);
  });

  it("accepts every documented agent", () => {
    for (const agent of sandbox.SANDBOX_AGENTS) {
      expect(sandbox.assertValidAgent(agent)).toBe(agent);
    }
  });
});

describe("workspace allowlist", () => {
  it("accepts a directory inside the root", async () => {
    const ws = path.join(tmpRoot, "proj");
    await mkdir(ws);
    // Compared against realpath: macOS tmpdir is itself a symlink.
    await expect(sandbox.assertAllowedWorkspace(ws)).resolves.toContain("proj");
  });

  it("accepts the root itself", async () => {
    await expect(sandbox.assertAllowedWorkspace(tmpRoot)).resolves.toBeTruthy();
  });

  it("rejects a ../ escape", async () => {
    const escape = path.join(tmpRoot, "..");
    await expect(sandbox.assertAllowedWorkspace(escape)).rejects.toThrow(
      /outside the allowed root/,
    );
  });

  it("rejects an absolute path outside the root", async () => {
    await expect(sandbox.assertAllowedWorkspace(os.homedir())).rejects.toThrow(
      /outside the allowed root/,
    );
  });

  it("rejects a symlink pointing outside the root", async () => {
    // The attack the realpath comparison exists to stop: an in-root name that
    // resolves out of root.
    const link = path.join(tmpRoot, "escape-hatch");
    await symlink(os.homedir(), link, "dir");

    await expect(sandbox.assertAllowedWorkspace(link)).rejects.toThrow(
      /outside the allowed root/,
    );
  });

  it("rejects a nonexistent path", async () => {
    await expect(
      sandbox.assertAllowedWorkspace(path.join(tmpRoot, "nope")),
    ).rejects.toThrow(/does not exist/);
  });

  it("rejects empty input", async () => {
    await expect(sandbox.assertAllowedWorkspace("  ")).rejects.toThrow(/required/);
  });

  it("never spawns when the workspace is rejected", async () => {
    await expect(
      sandbox.createSandbox({ agent: "shell", workspace: os.homedir() }),
    ).rejects.toThrow(/outside the allowed root/);
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it("validates extra workspaces too", async () => {
    const ws = path.join(tmpRoot, "proj");
    await mkdir(ws);

    await expect(
      sandbox.createSandbox({
        agent: "shell",
        workspace: ws,
        extraWorkspaces: [`${os.homedir()}:ro`],
      }),
    ).rejects.toThrow(/outside the allowed root/);
  });
});

describe("parseSandboxList", () => {
  // Captured verbatim from `docker sandbox ls --json` v0.12.0 with one live sandbox.
  // The top-level key is `vms` here but `sandboxes` when the list is empty; reading only
  // one of the two made a running sandbox invisible in the dashboard.
  const REAL_POPULATED_OUTPUT = JSON.stringify({
    vms: [
      {
        name: "cpk-smoke-test",
        agent: "shell",
        status: "running",
        socket_path: "/Users/me/.docker/sandboxes/vm/cpk-smoke-test/docker.sock",
        workspaces: ["/Users/me/Projects/sbx-smoke-test"],
      },
    ],
  });

  /** Captured verbatim from the same CLI with no sandboxes. */
  const REAL_EMPTY_OUTPUT = '{"sandboxes":[]}';

  it("parses the real populated output, which uses the `vms` key", () => {
    const [s] = sandbox.parseSandboxList(REAL_POPULATED_OUTPUT);

    expect(s.name).toBe("cpk-smoke-test");
    expect(s.agent).toBe("shell");
    expect(s.status).toBe("running");
    expect(s.workspaces).toEqual(["/Users/me/Projects/sbx-smoke-test"]);
    expect(s.socketPath).toBe("/Users/me/.docker/sandboxes/vm/cpk-smoke-test/docker.sock");
  });

  it("parses the real empty output, which uses the `sandboxes` key", () => {
    expect(sandbox.parseSandboxList(REAL_EMPTY_OUTPUT)).toEqual([]);
  });

  it("returns [] for empty output", () => {
    expect(sandbox.parseSandboxList("   ")).toEqual([]);
  });

  it("keeps unknown fields on raw", () => {
    const item = { name: "claude-proj", agent: "claude", extra: 42 };
    const [s] = sandbox.parseSandboxList(JSON.stringify({ vms: [item] }));

    // The agent sees `extra` even though this code doesn't model it.
    expect(s.raw).toEqual(item);
  });

  it("accepts a lone workspace string as a one-element array", () => {
    expect(sandbox.parseSandboxList('{"vms":[{"name":"a","workspace":"/tmp/x"}]}')[0].workspaces)
      .toEqual(["/tmp/x"]);
  });

  it("defaults workspaces to [] when absent", () => {
    expect(sandbox.parseSandboxList('{"vms":[{"name":"a"}]}')[0].workspaces).toEqual([]);
  });

  it("accepts a bare array", () => {
    expect(sandbox.parseSandboxList('[{"name":"a"}]')).toHaveLength(1);
  });

  it("drops items with no usable name instead of inventing one", () => {
    expect(sandbox.parseSandboxList('{"vms":[{"status":"running"},null,7]}')).toEqual([]);
  });

  it("falls back to alternate name keys", () => {
    expect(sandbox.parseSandboxList('{"vms":[{"id":"vm-1"}]}')[0].name).toBe("vm-1");
  });

  it("throws on non-JSON rather than returning an empty list", () => {
    // Silently returning [] here would read as "no sandboxes" — a lie.
    expect(() => sandbox.parseSandboxList("Starting sandboxd daemon...")).toThrow(
      /Could not parse/,
    );
  });

  it("throws when the envelope has neither `vms` nor `sandboxes`", () => {
    // A renamed key must fail loudly; "no sandboxes" would be indistinguishable
    // from the truth. This is the bug this whole block guards against.
    expect(() => sandbox.parseSandboxList('{"machines":[{"name":"a"}]}')).toThrow(
      /unrecognized shape/,
    );
  });
});

describe("output truncation", () => {
  it("leaves short output alone", () => {
    expect(sandbox.truncate("hello")).toBe("hello");
  });

  it("caps long output and marks the cut", () => {
    const out = sandbox.truncate("x".repeat(sandbox.MAX_OUTPUT_CHARS + 5_000));
    expect(out).toHaveLength(sandbox.MAX_OUTPUT_CHARS + sandbox.TRUNCATION_MARKER.length);
    expect(out.endsWith(sandbox.TRUNCATION_MARKER)).toBe(true);
  });

  it("truncates exec stdout", async () => {
    execFileMock.mockResolvedValue({
      stdout: "y".repeat(sandbox.MAX_OUTPUT_CHARS + 10),
      stderr: "",
    });

    const res = await sandbox.execInSandbox({ sandbox: "box", command: "yes" });
    expect(res.stdout.endsWith(sandbox.TRUNCATION_MARKER)).toBe(true);
  });
});

describe("error mapping", () => {
  it("maps ENOENT to cli-missing", async () => {
    execFileMock.mockRejectedValue(Object.assign(new Error("spawn failed"), { code: "ENOENT" }));

    await expect(sandbox.listSandboxes()).rejects.toMatchObject({
      kind: "cli-missing",
      message: expect.stringMatching(/not found on PATH/),
    });
  });

  it("maps a daemon-down stderr to docker-daemon-down", async () => {
    execFileMock.mockRejectedValue(
      Object.assign(new Error("exit 1"), {
        code: 1,
        stderr: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock.",
      }),
    );

    await expect(sandbox.stopSandbox("box")).rejects.toMatchObject({
      kind: "docker-daemon-down",
    });
  });

  it("maps a SIGTERM kill to timeout", async () => {
    execFileMock.mockRejectedValue(
      Object.assign(new Error("killed"), { killed: true, signal: "SIGTERM" }),
    );

    await expect(sandbox.execInSandbox({ sandbox: "box", command: "sleep 999" })).rejects.toMatchObject(
      { kind: "timeout" },
    );
  });

  it("surfaces exit code and stderr verbatim for a generic failure", async () => {
    execFileMock.mockRejectedValue(
      Object.assign(new Error("exit 2"), { code: 2, stderr: "sandbox not found: box" }),
    );

    await expect(sandbox.removeSandbox("box")).rejects.toMatchObject({
      kind: "cli-error",
      message: expect.stringMatching(/exit code 2.*sandbox not found: box/s),
    });
  });

  it("maps ENOBUFS to an actionable cli-error", async () => {
    execFileMock.mockRejectedValue(
      Object.assign(new Error("too big"), { code: "ENOBUFS" }),
    );

    await expect(sandbox.execInSandbox({ sandbox: "box", command: "cat huge" })).rejects.toMatchObject(
      { kind: "cli-error", message: expect.stringMatching(/more output than/) },
    );
  });
});

describe("exec input validation", () => {
  it("requires a command", async () => {
    await expect(sandbox.execInSandbox({ sandbox: "box", command: "  " })).rejects.toThrow(
      /command is required/,
    );
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it("rejects an illegal env var name", async () => {
    await expect(
      sandbox.execInSandbox({ sandbox: "box", command: "env", env: { "BAD NAME": "x" } }),
    ).rejects.toThrow(/Invalid environment variable name/);
  });
});

describe("network log limit validation", () => {
  it("rejects out-of-range and non-integer limits", async () => {
    for (const bad of [0, -1, 10_001, 1.5]) {
      await expect(sandbox.readNetworkLog(bad)).rejects.toThrow(/limit must be an integer/);
    }
  });
});

describe("parseNetworkLog", () => {
  // Captured verbatim from `docker sandbox network log --json` after making two requests
  // from inside a sandbox. The real shape is ONE object with two host arrays — not a flat
  // list of events, and not one entry per line.
  const REAL_OUTPUT = JSON.stringify({
    blocked_hosts: [],
    allowed_hosts: [
      {
        host: "api.github.com:443",
        vm_name: "netlog-test",
        rule: "api.github.com:443",
        last_seen: "2026-08-12T09:14:03.425016-07:00",
        since: "2026-08-12T09:14:03.425016-07:00",
        count_since: 1,
      },
      {
        host: "registry-1.docker.io:443",
        // Entry from a sandbox that no longer exists — the log is historical.
        vm_name: "cpk-smoke-test",
        rule: "*.docker.io:443",
        last_seen: "2026-08-11T03:58:32.479587-07:00",
        since: "2026-08-11T03:58:28.417654-07:00",
        count_since: 24,
      },
    ],
  });

  it("parses the real populated output", () => {
    const log = sandbox.parseNetworkLog(REAL_OUTPUT);

    expect(log.blockedHosts).toEqual([]);
    expect(log.allowedHosts).toHaveLength(2);

    const [first] = log.allowedHosts;
    expect(first.host).toBe("api.github.com:443");
    expect(first.vmName).toBe("netlog-test");
    expect(first.rule).toBe("api.github.com:443");
    expect(first.countSince).toBe(1);
    expect(first.raw).toMatchObject({ host: "api.github.com:443" });
  });

  it("keeps entries whose sandbox was already removed", () => {
    // Regression guard: these must not be filtered out as stale.
    const log = sandbox.parseNetworkLog(REAL_OUTPUT);
    expect(log.allowedHosts.map((h) => h.vmName)).toContain("cpk-smoke-test");
  });

  it("parses the real empty output", () => {
    const log = sandbox.parseNetworkLog('{"blocked_hosts":[],"allowed_hosts":[]}');
    expect(log).toEqual({ allowedHosts: [], blockedHosts: [] });
  });

  it("degrades to no structured hosts rather than throwing", () => {
    // The raw text still reaches the agent, so a shape change must not fail the call.
    for (const bad of ["", "   ", "not json", "[]", "null", '{"something_else":[]}']) {
      expect(sandbox.parseNetworkLog(bad), bad).toEqual({ allowedHosts: [], blockedHosts: [] });
    }
  });

  it("drops host entries with no host field", () => {
    const log = sandbox.parseNetworkLog('{"allowed_hosts":[{"vm_name":"x"},null,7]}');
    expect(log.allowedHosts).toEqual([]);
  });

  it("returns structured hosts plus raw output from the CLI", async () => {
    execFileMock.mockResolvedValue({ stdout: REAL_OUTPUT, stderr: "" });

    const log = await sandbox.readNetworkLog(20);
    expect(log.allowedHosts).toHaveLength(2);
    expect(log.output).toBe(REAL_OUTPUT);
  });
});

describe("setNetworkPolicy", () => {
  it("builds argv with the policy and one flag per host", async () => {
    execFileMock.mockResolvedValue({ stdout: "", stderr: "" });

    await sandbox.setNetworkPolicy({
      sandbox: "close-box",
      policy: "deny",
      allowHosts: ["api.bank.example:443", "*.docker.io"],
      blockHosts: ["telemetry.vendor.example"],
    });

    expect(execFileMock).toHaveBeenCalledTimes(1);
    expect(execFileMock.mock.calls[0][1]).toEqual([
      "sandbox",
      "network",
      "proxy",
      "close-box",
      "--policy",
      "deny",
      "--allow-host",
      "api.bank.example:443",
      "--allow-host",
      "*.docker.io",
      "--block-host",
      "telemetry.vendor.example",
    ]);
  });

  it("reports what was applied when the CLI is silent on success", async () => {
    execFileMock.mockResolvedValue({ stdout: "", stderr: "" });

    const result = await sandbox.setNetworkPolicy({ sandbox: "close-box", policy: "deny" });

    expect(result).toMatchObject({ sandbox: "close-box", policy: "deny", allowHosts: [] });
    expect(result.output).toMatch(/Applied to close-box/);
  });

  it("rejects a host that would reach argv as a flag", async () => {
    await expect(
      sandbox.setNetworkPolicy({ sandbox: "close-box", allowHosts: ["--policy"] }),
    ).rejects.toThrow(/Invalid host/);
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it("refuses a call that would change nothing", async () => {
    await expect(sandbox.setNetworkPolicy({ sandbox: "close-box" })).rejects.toThrow(
      /Nothing to apply/,
    );
    expect(execFileMock).not.toHaveBeenCalled();
  });
});

describe("exec exit status", () => {
  /**
   * `docker sandbox exec` forwards the inner command's status. A vendor tool that exits
   * non-zero to signal a finding still produced the output the caller wanted, so the
   * output must survive.
   */
  it("returns output and the code when the inner command exits non-zero", async () => {
    execFileMock.mockRejectedValue(
      Object.assign(new Error("Command failed"), {
        code: 2,
        stdout: '{"variance": 1284.5}\n',
        stderr: "",
      }),
    );

    const result = await sandbox.execInSandbox({ sandbox: "box", command: "reconcile" });

    expect(result).toEqual({ stdout: '{"variance": 1284.5}\n', stderr: "", exitCode: 2 });
  });

  it("reports exit code 0 on success", async () => {
    execFileMock.mockResolvedValue({ stdout: "ok", stderr: "" });

    await expect(sandbox.execInSandbox({ sandbox: "box", command: "true" })).resolves.toEqual({
      stdout: "ok",
      stderr: "",
      exitCode: 0,
    });
  });

  it("still throws when the CLI itself cannot run", async () => {
    execFileMock.mockRejectedValue(Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }));

    await expect(sandbox.execInSandbox({ sandbox: "box", command: "true" })).rejects.toThrow(
      /docker/i,
    );
  });

  it("still throws on a timeout, which has a numeric code but no usable output", async () => {
    execFileMock.mockRejectedValue(
      Object.assign(new Error("timeout"), { code: 1, killed: true, signal: "SIGTERM" }),
    );

    await expect(sandbox.execInSandbox({ sandbox: "box", command: "sleep 999" })).rejects.toThrow();
  });

  it("does not swallow a non-zero exit for other verbs", async () => {
    execFileMock.mockRejectedValue(
      Object.assign(new Error("Command failed"), { code: 1, stdout: "", stderr: "no such sandbox" }),
    );

    await expect(sandbox.removeSandbox("gone")).rejects.toThrow(/no such sandbox/);
  });
});
