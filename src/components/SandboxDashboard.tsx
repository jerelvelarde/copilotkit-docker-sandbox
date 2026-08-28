"use client";

import { Badge, Button, Dot, Panel, Spinner, type Tone } from "@/components/ui";
import type { SandboxesState } from "@/hooks/use-sandboxes";
import type { SandboxSummary } from "@/lib/sandbox-shared";

/** Status strings are undocumented, so match loosely and fall back to neutral. */
function statusTone(status?: string): Tone {
  if (!status) return "neutral";
  const s = status.toLowerCase();
  if (s.includes("run")) return "positive";
  if (s.includes("stop") || s.includes("exit")) return "caution";
  if (s.includes("error") || s.includes("fail")) return "negative";
  return "neutral";
}

/** The mounted folder is the engagement, so its name is the most useful label. */
function folderName(workspace: string): string {
  const parts = workspace.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? workspace;
}

function Row({ sandbox }: { sandbox: SandboxSummary }) {
  const { name, agent, status, workspaces } = sandbox;

  return (
    <tr className="border-b border-border-hair last:border-0">
      <td className="px-4 py-2.5">
        <span className="font-mono text-xs font-medium text-ink">{name}</span>
      </td>
      <td className="px-4 py-2.5">
        {workspaces.length > 0 ? (
          <div className="min-w-0">
            <div className="truncate text-xs font-medium text-ink">
              {folderName(workspaces[0])}
            </div>
            <div className="truncate font-mono text-[10px] text-ink-subtle">{workspaces[0]}</div>
            {workspaces.length > 1 && (
              <div className="text-[10px] text-ink-subtle">
                +{workspaces.length - 1} more mount{workspaces.length > 2 ? "s" : ""}
              </div>
            )}
          </div>
        ) : (
          <span className="text-xs text-ink-subtle">—</span>
        )}
      </td>
      <td className="px-4 py-2.5">
        <span className="font-mono text-xs text-ink-muted">{agent ?? "—"}</span>
      </td>
      <td className="px-4 py-2.5 text-right">
        {status && (
          <Badge tone={statusTone(status)}>
            <Dot tone={statusTone(status)} />
            {status}
          </Badge>
        )}
      </td>
    </tr>
  );
}

export function SandboxDashboard({ state }: { state: SandboxesState }) {
  const { sandboxes, workspaceRoot, error, isLoading, refresh } = state;

  return (
    <Panel
      title="Engagement environments"
      subtitle={workspaceRoot ? `Mounts restricted to ${workspaceRoot}` : undefined}
      actions={
        <span className="flex items-center gap-3">
          {isLoading && <Spinner label="loading" />}
          <Button variant="ghost" onClick={() => void refresh()}>
            Refresh
          </Button>
        </span>
      }
    >
      {error ? (
        <div className="m-4 rounded-md border border-negative/30 bg-negative-soft p-3">
          <Badge tone="negative">{error.kind}</Badge>
          <p className="mt-2 text-sm text-negative">{error.message}</p>
        </div>
      ) : sandboxes.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-ink-subtle">
          {isLoading ? "Reading environments…" : "No environments open."}
        </p>
      ) : (
        <table className="w-full table-fixed border-collapse text-left">
          <thead>
            <tr className="border-b border-border-hair bg-surface-inset">
              {[
                ["Environment", "w-[26%]"],
                ["Client folder", "w-[42%]"],
                ["Agent", "w-[16%]"],
                ["Status", "w-[16%] text-right"],
              ].map(([label, cls]) => (
                <th
                  key={label}
                  className={`px-4 py-2 text-[11px] font-semibold tracking-wide text-ink-subtle uppercase ${cls}`}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sandboxes.map((s) => (
              <Row key={s.name} sandbox={s} />
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}
