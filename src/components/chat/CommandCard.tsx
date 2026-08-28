"use client";

import { JsonReport } from "@/components/chat/JsonReport";
import { asToolResult } from "@/components/chat/tool-result";
import { Badge, CodeBlock, Spinner, ToolCard } from "@/components/ui";
import { parseJsonReport } from "@/lib/json-report";

/**
 * Output of one command run inside a sandbox.
 *
 * Structured output is rendered as a report; everything else falls back to the terminal
 * block. The raw text stays one click away either way — a reconciliation that is only
 * readable as a summary is not auditable.
 */
export function CommandCard({
  status,
  sandbox,
  command,
  result,
}: {
  status: "inProgress" | "executing" | "complete";
  sandbox?: string;
  command?: string;
  result?: unknown;
}) {
  const done = status === "complete";

  // The handler returns { output, exitCode }; tolerate a bare string so an older
  // thread replayed into this card still renders.
  const structured = asToolResult<{ output?: string; exitCode?: number }>(result);
  const output = typeof structured?.output === "string" ? structured.output : done ? String(result ?? "") : undefined;
  const exitCode = structured?.exitCode;
  const failed = typeof exitCode === "number" && exitCode !== 0;

  const report = done && output ? parseJsonReport(output) : null;

  return (
    <ToolCard
      label="Ran in environment"
      tone={!done ? "accent" : failed ? "caution" : "positive"}
      meta={sandbox}
    >
      <div className="space-y-2.5">
        <code className="block overflow-x-auto rounded bg-surface-inset px-2 py-1.5 font-mono text-[11px] whitespace-pre text-ink-muted">
          <span className="text-ink-subtle">$ </span>
          {command ?? ""}
        </code>

        {failed && (
          <Badge tone="caution">
            exited {exitCode} — the tool reported a finding, not a crash
          </Badge>
        )}

        {!done ? (
          <Spinner label="running" />
        ) : report ? (
          <>
            <JsonReport value={report} />
            <details className="group">
              <summary className="cursor-pointer text-[11px] text-ink-subtle hover:text-ink-muted">
                Raw output
              </summary>
              <CodeBlock className="mt-1.5 max-h-48">{output ?? ""}</CodeBlock>
            </details>
          </>
        ) : (
          <CodeBlock className="max-h-56">{output || "(no output)"}</CodeBlock>
        )}
      </div>
    </ToolCard>
  );
}
