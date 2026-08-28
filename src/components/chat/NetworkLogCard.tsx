"use client";

import { asToolResult } from "@/components/chat/tool-result";
import { Badge, Dot, Spinner, ToolCard } from "@/components/ui";

export interface HostRow {
  host: string;
  rule?: string;
  sandbox?: string;
  hits?: number;
}

export interface NetworkLogView {
  scope: string;
  allowed: HostRow[];
  blocked: HostRow[];
}

function HostTable({ rows, tone }: { rows: HostRow[]; tone: "positive" | "negative" }) {
  return (
    <div className="overflow-hidden rounded-md border border-border-hair">
      {rows.map((row) => (
        <div
          key={`${row.host}-${row.rule ?? ""}`}
          className="flex items-baseline gap-2 border-b border-border-hair px-2 py-1.5 last:border-0"
        >
          <Dot tone={tone} />
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink">{row.host}</span>
          {row.rule && (
            <span className="shrink-0 font-mono text-[10px] text-ink-subtle">{row.rule}</span>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Egress attempts recorded by the sandbox proxy.
 *
 * The blocked list is shown first and always — including when it is empty — because
 * "nothing was refused" is a finding, not the absence of one.
 */
export function NetworkLogCard({
  status,
  result,
}: {
  status: "inProgress" | "executing" | "complete";
  result?: unknown;
}) {
  const log = asToolResult<NetworkLogView>(result);

  if (status !== "complete" || !log) {
    return (
      <ToolCard label="Egress log" tone="accent">
        <Spinner label="reading network log" />
      </ToolCard>
    );
  }

  const blocked = log.blocked ?? [];
  const allowed = log.allowed ?? [];

  return (
    <ToolCard label="Egress log" tone={blocked.length ? "negative" : "positive"} meta={log.scope}>
      <div className="space-y-3">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <p className="text-[11px] font-semibold tracking-wide text-ink-subtle uppercase">
              Refused
            </p>
            <Badge tone={blocked.length ? "negative" : "neutral"}>
              {blocked.length}
            </Badge>
          </div>
          {blocked.length > 0 ? (
            <HostTable rows={blocked} tone="negative" />
          ) : (
            <p className="text-xs text-ink-muted">Nothing was refused.</p>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <p className="text-[11px] font-semibold tracking-wide text-ink-subtle uppercase">
              Permitted
            </p>
            <Badge tone={allowed.length ? "positive" : "neutral"}>{allowed.length}</Badge>
          </div>
          {allowed.length > 0 ? (
            <HostTable rows={allowed} tone="positive" />
          ) : (
            <p className="text-xs text-ink-muted">No outbound connection was permitted.</p>
          )}
        </div>
      </div>
    </ToolCard>
  );
}
