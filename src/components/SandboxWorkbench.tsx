"use client";

import {
  CopilotSidebar,
  type JsonSerializable,
  UseAgentUpdate,
  useAgent,
  useAgentContext,
  useFrontendTool,
  useHumanInTheLoop,
} from "@copilotkit/react-core/v2";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";

import { ConfirmCard } from "@/components/ConfirmCard";
import { SandboxDashboard } from "@/components/SandboxDashboard";
import { TerminalPane, type ExecEntry } from "@/components/TerminalPane";
import { Badge, CodeBlock, Spinner, ToolCard } from "@/components/ui";
import { useSandboxes } from "@/hooks/use-sandboxes";
import * as api from "@/lib/api-client";
import { SANDBOX_AGENTS } from "@/lib/sandbox-shared";

const MAX_EXEC_ENTRIES = 50;

export function SandboxWorkbench({ modelLabel }: { modelLabel: string }) {
  const state = useSandboxes();
  const { sandboxes, workspaceRoot, refresh } = state;

  const [entries, setEntries] = useState<ExecEntry[]>([]);

  const appendEntry = useCallback((entry: ExecEntry) => {
    setEntries((prev) => [entry, ...prev].slice(0, MAX_EXEC_ENTRIES));
  }, []);

  // ---------------------------------------------------------------------------
  // Live state → agent. Pushed as context so the model reads current state
  // instead of spending a tool call to discover it.
  // ---------------------------------------------------------------------------

  const context = useMemo<JsonSerializable>(() => {
    const value = {
      workspaceRoot,
      sandboxCount: sandboxes.length,
      // `raw` is included deliberately: the CLI's JSON schema is undocumented, so the
      // model may find useful fields this app does not model.
      sandboxes,
    };

    // useAgentContext requires JsonSerializable, and `undefined` is not part of it.
    // The round-trip drops undefined fields, which is exactly what we want to send.
    return JSON.parse(JSON.stringify(value)) as JsonSerializable;
  }, [sandboxes, workspaceRoot]);

  useAgentContext({ description: "Live Docker Sandboxes state on this host", value: context });

  // ---------------------------------------------------------------------------
  // Read tools
  // ---------------------------------------------------------------------------

  useFrontendTool(
    {
      name: "listSandboxes",
      description:
        "Re-read the sandbox list from the host. Live state is already in your context — " +
        "only call this to force a refresh after a change.",
      parameters: z.object({}),
      handler: async () => {
        await refresh();
        return sandboxes.length === 0
          ? "No sandboxes exist on this host."
          : `${sandboxes.length} sandbox(es): ${sandboxes.map((s) => s.name).join(", ")}`;
      },
      render: ({ status }) => (
        <ToolCard label="listSandboxes" tone="blue">
          {status === "complete" ? (
            <span className="text-xs text-neutral-600 dark:text-neutral-400">
              Sandbox list refreshed.
            </span>
          ) : (
            <Spinner label="reading sandbox list" />
          )}
        </ToolCard>
      ),
    },
    [refresh, sandboxes],
  );

  useFrontendTool({
    name: "readNetworkLog",
    description:
      "Read the sandbox network log. This log is global across all sandboxes — the CLI " +
      "has no per-sandbox variant.",
    parameters: z.object({
      limit: z.number().int().min(1).max(1000).optional().describe("Max entries, default 100"),
    }),
    handler: async ({ limit }, { signal }) => {
      const result = await api.fetchNetworkLog(limit ?? 100, signal);
      return result.output || "(network log is empty)";
    },
    render: ({ status, result }) => (
      <ToolCard label="readNetworkLog" tone="blue">
        {status === "complete" ? (
          <CodeBlock className="max-h-56">{String(result ?? "")}</CodeBlock>
        ) : (
          <Spinner label="reading network log" />
        )}
      </ToolCard>
    ),
  });

  // ---------------------------------------------------------------------------
  // Mutating tools (non-destructive)
  // ---------------------------------------------------------------------------

  useFrontendTool(
    {
      name: "createSandbox",
      description:
        "Create a sandbox for an agent, mounting a host directory into the microVM. " +
        "The directory must live under the workspace root shown in your context. " +
        "This can take minutes on first use because a template image is pulled.",
      parameters: z.object({
        agent: z.enum(SANDBOX_AGENTS).describe("Which agent the sandbox is for"),
        workspace: z.string().describe("Absolute host path to mount; must be under the root"),
        name: z
          .string()
          .optional()
          .describe("Optional sandbox name; defaults to <agent>-<workdir>"),
        extraWorkspaces: z
          .array(z.string())
          .optional()
          .describe("Extra mounts. Append ':ro' for read-only."),
      }),
      handler: async (args, { signal }) => {
        const result = await api.createSandbox(args, signal);
        await refresh();
        return `Created sandbox${result.name ? ` "${result.name}"` : ""}.\n${result.output}`;
      },
      render: ({ status, args, result }) => (
        <ToolCard label="createSandbox" tone={status === "complete" ? "green" : "blue"}>
          <div className="mb-2 text-xs text-neutral-600 dark:text-neutral-400">
            <code className="font-mono">{args?.agent ?? "…"}</code>
            {args?.workspace && (
              <>
                {" · "}
                <code className="font-mono break-all">{args.workspace}</code>
              </>
            )}
          </div>
          {status === "complete" ? (
            <CodeBlock className="max-h-40">{String(result ?? "")}</CodeBlock>
          ) : (
            <Spinner label="creating sandbox (pulling image if needed)" />
          )}
        </ToolCard>
      ),
    },
    [refresh],
  );

  useFrontendTool(
    {
      name: "execInSandbox",
      description:
        "Run a shell command inside a sandbox and return its output. The command runs " +
        "under `sh -lc` inside the microVM. Prefer one composed command over many calls.",
      parameters: z.object({
        sandbox: z.string().describe("Sandbox name"),
        command: z.string().describe("Shell command to run inside the sandbox"),
        workdir: z.string().optional().describe("Working directory inside the sandbox"),
      }),
      handler: async ({ sandbox, command, workdir }, { signal }) => {
        const at = new Date().toLocaleTimeString();
        const id = crypto.randomUUID();

        try {
          const result = await api.execInSandbox(sandbox, { command, workdir }, signal);
          appendEntry({ id, sandbox, command, at, ...result });

          const combined = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
          return combined || "(command produced no output)";
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          appendEntry({ id, sandbox, command, at, error: message });
          // Re-throw so the agent sees the failure rather than a success with no output.
          throw err;
        }
      },
      render: ({ status, args, result }) => (
        <ToolCard label="execInSandbox" tone={status === "complete" ? "green" : "blue"}>
          <code className="mb-2 block font-mono text-xs break-all text-neutral-700 dark:text-neutral-300">
            {args?.sandbox ? `${args.sandbox} $ ` : "$ "}
            {args?.command ?? ""}
          </code>
          {status === "complete" ? (
            <CodeBlock className="max-h-56">{String(result ?? "")}</CodeBlock>
          ) : (
            <Spinner label="running" />
          )}
        </ToolCard>
      ),
    },
    [appendEntry],
  );

  // ---------------------------------------------------------------------------
  // Destructive tools — human-in-the-loop.
  //
  // These have NO handler. The only path to the endpoint is the button inside the
  // rendered card, so approval is structural rather than prompt-dependent.
  // ---------------------------------------------------------------------------

  useHumanInTheLoop(
    {
      name: "stopSandbox",
      description:
        "Stop a running sandbox without removing it. Requires the user to approve a card " +
        "in the UI; call it directly rather than asking for confirmation in chat first.",
      parameters: z.object({ sandbox: z.string().describe("Sandbox name to stop") }),
      render: ({ status, args, respond }) => {
        // While status is "inProgress" the args are still streaming in, so `sandbox`
        // may not be set yet.
        const target = args?.sandbox;

        return (
          <ConfirmCard
            status={status}
            respond={respond}
            title={`Stop sandbox "${target ?? "…"}"?`}
            description="The sandbox can be restarted later. Running work inside it will be interrupted."
            confirmLabel="Stop sandbox"
            action={async () => {
              if (!target) throw new Error("No sandbox name was provided.");
              return (await api.stopSandbox(target)).output;
            }}
            onSettled={() => void refresh()}
          />
        );
      },
    },
    [refresh],
  );

  useHumanInTheLoop(
    {
      name: "removeSandbox",
      description:
        "Permanently remove a sandbox and all its resources. Requires the user to approve " +
        "a card in the UI; call it directly rather than asking for confirmation in chat first.",
      parameters: z.object({ sandbox: z.string().describe("Sandbox name to remove") }),
      render: ({ status, args, respond }) => {
        const target = args?.sandbox;

        return (
          <ConfirmCard
            status={status}
            respond={respond}
            title={`Remove sandbox "${target ?? "…"}"?`}
            description="This deletes the sandbox and its associated resources. It cannot be undone. Files in mounted host directories are not affected."
            confirmLabel="Remove permanently"
            action={async () => {
              if (!target) throw new Error("No sandbox name was provided.");
              return (await api.removeSandbox(target)).output;
            }}
            onSettled={() => void refresh()}
          />
        );
      },
    },
    [refresh],
  );

  // If the page unmounts while a HITL card is waiting, the pending promise is abandoned
  // and the run hangs with the thread locked. Abort instead.
  const { agent } = useAgent({
    agentId: "default",
    updates: [UseAgentUpdate.OnRunStatusChanged],
  });

  const runningRef = useRef(false);
  useEffect(() => {
    runningRef.current = agent.isRunning;
  }, [agent.isRunning]);

  useEffect(
    () => () => {
      if (runningRef.current) agent.abortRun();
    },
    [agent],
  );

  return (
    <>
      <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6">
        <header>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
              Docker Sandboxes Controller
            </h1>
            {/* Which model is driving matters when comparing providers side by side. */}
            <Badge tone="neutral">{modelLabel}</Badge>
          </div>
          <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
            A CopilotKit agent driving the local <code className="font-mono">docker sandbox</code>{" "}
            CLI. {agent.isRunning ? "Working…" : "Idle."}
          </p>
        </header>

        <SandboxDashboard state={state} />
        <TerminalPane entries={entries} onClear={() => setEntries([])} />

        <footer className="text-xs text-neutral-400 dark:text-neutral-500">
          Stop and remove require your approval. Interactive{" "}
          <code className="font-mono">docker sandbox run</code> sessions are not exposed — use a
          terminal for those.
        </footer>
      </main>

      {/*
        CopilotSidebar is an overlay, and its `children` prop is the chat-view slot
        render-prop — not page content. The app content is therefore a sibling above,
        not a child.
      */}
      <CopilotSidebar
        agentId="default"
        defaultOpen
        // Required: without an explicit width the aside collapses to ~1px and the chat
        // is invisible even though it is mounted and functional.
        width={420}
        labels={{ chatInputPlaceholder: "Create a sandbox, run a command, check state…" }}
      />
    </>
  );
}
