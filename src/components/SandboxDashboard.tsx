"use client";

import { Badge, Button, Panel, Spinner, type Tone } from "@/components/ui";
import type { SandboxesState } from "@/hooks/use-sandboxes";
import type { SandboxSummary } from "@/lib/sandbox-shared";

/** Status strings are undocumented, so match loosely and fall back to neutral. */
function statusTone(status?: string): Tone {
  if (!status) return "neutral";
  const s = status.toLowerCase();
  if (s.includes("run")) return "green";
  if (s.includes("stop") || s.includes("exit")) return "amber";
  if (s.includes("error") || s.includes("fail")) return "red";
  return "neutral";
}

function SandboxCard({ sandbox }: { sandbox: SandboxSummary }) {
  const { name, agent, status, workspaces } = sandbox;

  return (
    <li className="rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-950">
      <div className="flex items-start justify-between gap-2">
        <span className="font-mono text-sm font-medium break-all text-neutral-900 dark:text-neutral-100">
          {name}
        </span>
        {status && <Badge tone={statusTone(status)}>{status}</Badge>}
      </div>

      <dl className="mt-2 space-y-1 text-xs text-neutral-600 dark:text-neutral-400">
        {agent && (
          <div className="flex gap-2">
            <dt className="shrink-0 text-neutral-500">agent</dt>
            <dd className="font-mono">{agent}</dd>
          </div>
        )}
        {workspaces.length > 0 && (
          <div className="flex gap-2">
            <dt className="shrink-0 text-neutral-500">
              {workspaces.length === 1 ? "mount" : "mounts"}
            </dt>
            <dd className="space-y-0.5 font-mono break-all">
              {workspaces.map((w) => (
                <div key={w}>{w}</div>
              ))}
            </dd>
          </div>
        )}
      </dl>
    </li>
  );
}

export function SandboxDashboard({ state }: { state: SandboxesState }) {
  const { sandboxes, workspaceRoot, error, isLoading, refresh } = state;

  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          Sandboxes
          <span className="text-xs font-normal text-neutral-500">{sandboxes.length}</span>
        </span>
      }
      actions={
        <span className="flex items-center gap-3">
          {isLoading && <Spinner label="loading" />}
          <Button variant="ghost" onClick={() => void refresh()}>
            Refresh
          </Button>
        </span>
      }
    >
      <div className="p-4">
        {error ? (
          <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm dark:border-red-900 dark:bg-red-950/40">
            <div className="mb-1 flex items-center gap-2">
              <Badge tone="red">{error.kind}</Badge>
            </div>
            <p className="text-red-800 dark:text-red-300">{error.message}</p>
          </div>
        ) : sandboxes.length === 0 ? (
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            {isLoading
              ? "Reading sandbox list…"
              : "No sandboxes yet. Ask the copilot to create one."}
          </p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {sandboxes.map((s) => (
              <SandboxCard key={s.name} sandbox={s} />
            ))}
          </ul>
        )}

        {workspaceRoot && (
          <p className="mt-4 text-xs text-neutral-500 dark:text-neutral-400">
            Mounts are restricted to{" "}
            <code className="font-mono text-neutral-700 dark:text-neutral-300">
              {workspaceRoot}
            </code>
          </p>
        )}
      </div>
    </Panel>
  );
}
