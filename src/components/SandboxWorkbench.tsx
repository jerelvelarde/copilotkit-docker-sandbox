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

import { CommandCard } from "@/components/chat/CommandCard";
import { EnvironmentCard } from "@/components/chat/EnvironmentCard";
import { NetworkLogCard, type NetworkLogView } from "@/components/chat/NetworkLogCard";
import { PolicyCard } from "@/components/chat/PolicyCard";
import { ConfirmCard } from "@/components/ConfirmCard";
import { SandboxDashboard } from "@/components/SandboxDashboard";
import { TerminalPane, type ExecEntry } from "@/components/TerminalPane";
import { Badge, Dot, Spinner, ToolCard } from "@/components/ui";
import { useSandboxes } from "@/hooks/use-sandboxes";
import * as api from "@/lib/api-client";
import { SANDBOX_AGENTS } from "@/lib/sandbox-shared";

const MAX_EXEC_ENTRIES = 50;

/** The chat column. The sidebar subtracts this from the page width itself. */
const CHAT_WIDTH = 440;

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
        "Re-read the environment list from the host. Live state is already in your " +
        "context — only call this to force a refresh after a change.",
      parameters: z.object({}),
      handler: async () => {
        await refresh();
        return sandboxes.length === 0
          ? "No environments exist on this host."
          : `${sandboxes.length} environment(s): ${sandboxes.map((s) => s.name).join(", ")}`;
      },
      render: ({ status }) => (
        <ToolCard label="Environment list" tone={status === "complete" ? "positive" : "accent"}>
          {status === "complete" ? (
            <span className="text-xs text-ink-muted">List refreshed.</span>
          ) : (
            <Spinner label="reading environments" />
          )}
        </ToolCard>
      ),
    },
    [refresh, sandboxes],
  );

  useFrontendTool({
    name: "readNetworkLog",
    description:
      "Read the egress log: which hosts sandboxes tried to reach, and whether the proxy " +
      "permitted or refused each one. Pass `sandbox` to narrow it to one environment.",
    parameters: z.object({
      sandbox: z.string().optional().describe("Only report hosts attributed to this environment"),
      limit: z.number().int().min(1).max(1000).optional().describe("Max entries, default 100"),
    }),
    handler: async ({ sandbox, limit }, { signal }): Promise<NetworkLogView> => {
      const log = await api.fetchNetworkLog(limit ?? 100, signal);

      // The CLI's log is global — there is no per-sandbox variant — so narrowing is done
      // here, over `vm_name`, which is the field the CLI provides for exactly this.
      const toRows = (hosts: typeof log.allowedHosts) =>
        hosts
          .filter((h) => !sandbox || h.vmName === sandbox)
          .map((h) => ({ host: h.host, rule: h.rule, sandbox: h.vmName, hits: h.countSince }));

      return {
        scope: sandbox ?? "all environments",
        allowed: toRows(log.allowedHosts),
        blocked: toRows(log.blockedHosts),
      };
    },
    render: ({ status, result }) => (
      <NetworkLogCard status={status} result={result} />
    ),
  });

  // ---------------------------------------------------------------------------
  // Mutating tools (non-destructive)
  // ---------------------------------------------------------------------------

  useFrontendTool(
    {
      name: "createSandbox",
      description:
        "Provision an isolated microVM for an engagement, mounting a host directory into " +
        "it. The directory must live under the workspace root shown in your context. " +
        "This can take minutes on first use because a template image is pulled.",
      parameters: z.object({
        agent: z.enum(SANDBOX_AGENTS).describe("Which agent the environment is for"),
        workspace: z.string().describe("Absolute host path to mount; must be under the root"),
        name: z
          .string()
          .optional()
          .describe("Optional environment name; defaults to <agent>-<workdir>"),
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
        <EnvironmentCard
          status={status}
          name={args?.name}
          agent={args?.agent}
          workspace={args?.workspace}
          output={status === "complete" ? String(result ?? "") : undefined}
        />
      ),
    },
    [refresh],
  );

  useFrontendTool({
    name: "setNetworkPolicy",
    description:
      "Set the egress policy for one environment. `deny` makes outbound traffic " +
      "deny-by-default, so nothing leaves the microVM except hosts named in allowHosts. " +
      "Use this before running third-party code against client data.",
    parameters: z.object({
      sandbox: z.string().describe("Environment name"),
      policy: z.enum(["allow", "deny"]).optional().describe("Default egress policy"),
      allowHosts: z.array(z.string()).optional().describe("Destinations to permit"),
      blockHosts: z.array(z.string()).optional().describe("Destinations to refuse"),
    }),
    handler: async ({ sandbox, ...policy }, { signal }) =>
      api.setNetworkPolicy(sandbox, policy, signal),
    render: ({ status, result }) => (
      <PolicyCard status={status} result={result} />
    ),
  });

  useFrontendTool(
    {
      name: "execInSandbox",
      description:
        "Run a shell command inside an environment and return its output. The command " +
        "runs under `sh -lc` inside the microVM. Prefer one composed command over many calls.",
      parameters: z.object({
        sandbox: z.string().describe("Environment name"),
        command: z.string().describe("Shell command to run inside the environment"),
        workdir: z.string().optional().describe("Working directory inside the environment"),
      }),
      handler: async ({ sandbox, command, workdir }, { signal }) => {
        const at = new Date().toLocaleTimeString();
        const id = crypto.randomUUID();

        try {
          const result = await api.execInSandbox(sandbox, { command, workdir }, signal);
          appendEntry({ id, sandbox, command, at, ...result });

          const combined = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
          // Structured, so the card can show the exit status without parsing prose out
          // of the output. A non-zero exit is reported, not thrown: third-party tools
          // signal findings that way and their output is the point.
          return {
            output: combined || "(command produced no output)",
            exitCode: result.exitCode,
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          appendEntry({ id, sandbox, command, at, error: message });
          // Re-throw so the agent sees the failure rather than a success with no output.
          throw err;
        }
      },
      render: ({ status, args, result }) => (
        <CommandCard
          status={status}
          sandbox={args?.sandbox}
          command={args?.command}
          result={result}
        />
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
        "Stop a running environment without removing it. Requires the user to approve a " +
        "card in the UI; call it directly rather than asking for confirmation in chat first.",
      parameters: z.object({ sandbox: z.string().describe("Environment name to stop") }),
      render: ({ status, args, respond }) => {
        // While status is "inProgress" the args are still streaming in, so `sandbox`
        // may not be set yet.
        const target = args?.sandbox;

        return (
          <ConfirmCard
            status={status}
            respond={respond}
            title={`Stop environment "${target ?? "…"}"?`}
            description="It can be restarted later. Work running inside it will be interrupted."
            confirmLabel="Stop environment"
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
        "Permanently remove an environment and all its resources. Requires the user to " +
        "approve a card in the UI; call it directly rather than asking for confirmation " +
        "in chat first.",
      parameters: z.object({ sandbox: z.string().describe("Environment name to remove") }),
      render: ({ status, args, respond }) => {
        const target = args?.sandbox;

        return (
          <ConfirmCard
            status={status}
            respond={respond}
            title={`Close out environment "${target ?? "…"}"?`}
            description="This deletes the environment and its resources, and cannot be undone. Files in the mounted client folder are not affected."
            confirmLabel="Close out"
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
      <main className="flex h-screen min-w-0 flex-col gap-4 p-5">
        <header className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-base font-semibold tracking-tight text-ink">
              Ledger Operations
            </h1>
            <p className="mt-0.5 text-xs text-ink-muted">
              Isolated microVMs for client work. Stop and close-out require your signature.
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {/* Stable hook for the recorder: `agent.isRunning` is the only reliable
                turn-completion signal, and scraping prose for it is brittle. */}
            <span data-testid="agent-status">
              <Badge tone={agent.isRunning ? "accent" : "neutral"}>
                <Dot tone={agent.isRunning ? "accent" : "neutral"} />
                {agent.isRunning ? "Working…" : "Idle."}
              </Badge>
            </span>
            {/* Which model is driving matters when comparing providers side by side. */}
            <Badge tone="neutral">{modelLabel}</Badge>
          </div>
        </header>

        <SandboxDashboard state={state} />
        <TerminalPane entries={entries} onClear={() => setEntries([])} />
      </main>

      {/*
        `children` here is the chat-view slot render-prop, not page content — the app
        content is a sibling above, not a child. The sidebar narrows the page rather than
        floating over it, so `main` must NOT also reserve the width: doing that subtracts
        it twice and squeezes the console into a third of the window.
      */}
      <CopilotSidebar
        agentId="default"
        defaultOpen
        // Required: without an explicit width the aside collapses to ~1px and the chat
        // is invisible even though it is mounted and functional.
        width={CHAT_WIDTH}
        labels={{
          modalHeaderTitle: "Close assistant",
          welcomeMessageText: "What are we closing today?",
          chatInputPlaceholder: "Open an environment, run a reconciliation, check egress…",
        }}
      />
    </>
  );
}
