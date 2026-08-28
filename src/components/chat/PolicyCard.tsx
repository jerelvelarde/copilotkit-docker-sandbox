"use client";

import { asToolResult } from "@/components/chat/tool-result";
import { Badge, Spinner, ToolCard } from "@/components/ui";
import type { NetworkPolicyResult } from "@/lib/sandbox-shared";

function HostList({
  label,
  hosts,
  tone,
}: {
  label: string;
  hosts?: string[];
  tone: "positive" | "negative";
}) {
  if (!hosts?.length) return null;
  return (
    <div>
      <p className="text-[11px] font-medium tracking-wide text-ink-subtle uppercase">{label}</p>
      <div className="mt-1 flex flex-wrap gap-1">
        {hosts.map((host) => (
          <Badge key={host} tone={tone}>
            <span className="font-mono">{host}</span>
          </Badge>
        ))}
      </div>
    </div>
  );
}

/**
 * Receipt for an egress policy change.
 *
 * `docker sandbox network proxy` has no read verb, so this shows what was applied rather
 * than a queried state. The observable proof is the `rule` column in the network log.
 */
export function PolicyCard({
  status,
  result,
}: {
  status: "inProgress" | "executing" | "complete";
  result?: unknown;
}) {
  const applied = asToolResult<NetworkPolicyResult>(result);

  if (status !== "complete" || !applied) {
    return (
      <ToolCard label="Egress policy" tone="accent">
        <Spinner label="applying policy" />
      </ToolCard>
    );
  }

  const denied = applied.policy === "deny";

  return (
    <ToolCard
      label="Egress policy"
      tone={denied ? "positive" : "caution"}
      meta={applied.sandbox}
    >
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <Badge tone={denied ? "positive" : "caution"}>
            {denied ? "deny by default" : "allow by default"}
          </Badge>
          {denied && !applied.allowHosts?.length && (
            <span className="text-xs text-ink-muted">no destinations permitted</span>
          )}
        </div>

        <HostList label="Permitted" hosts={applied.allowHosts} tone="positive" />
        <HostList label="Blocked" hosts={applied.blockHosts} tone="negative" />

        <p className="text-xs text-ink-muted">
          {denied
            ? "Client records cannot leave this environment. Anything the tooling tries to reach is refused at the proxy and recorded."
            : "Outbound traffic is permitted by default and recorded in the network log."}
        </p>
      </div>
    </ToolCard>
  );
}
