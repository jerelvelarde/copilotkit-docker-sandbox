"use client";

import { Badge, CodeBlock, Field, Spinner, ToolCard } from "@/components/ui";

/**
 * Result of provisioning a sandbox.
 *
 * Leads with what an engagement record needs — which client folder is mounted, and under
 * what agent — rather than with the CLI's confirmation text, which is kept below.
 */
export function EnvironmentCard({
  status,
  name,
  agent,
  workspace,
  output,
}: {
  status: "inProgress" | "executing" | "complete";
  name?: string;
  agent?: string;
  workspace?: string;
  output?: string;
}) {
  const done = status === "complete";

  return (
    <ToolCard
      label="Isolated environment"
      tone={done ? "positive" : "accent"}
      meta={done ? "provisioned" : undefined}
    >
      {done ? (
        <div className="space-y-3">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
            <Field label="Environment">
              <span className="font-mono text-xs">{name ?? "—"}</span>
            </Field>
            <Field label="Runtime">
              <Badge tone="positive">microVM · running</Badge>
            </Field>
          </dl>

          <div>
            <p className="text-[11px] font-medium tracking-wide text-ink-subtle uppercase">
              Mounted working papers
            </p>
            <p className="mt-0.5 font-mono text-xs break-all text-ink">{workspace ?? "—"}</p>
          </div>

          {output && <CodeBlock className="max-h-32">{output}</CodeBlock>}
        </div>
      ) : (
        <div className="space-y-2">
          <p className="font-mono text-xs break-all text-ink-muted">
            {agent ?? "…"}
            {workspace ? ` · ${workspace}` : ""}
          </p>
          <Spinner label="booting microVM" />
        </div>
      )}
    </ToolCard>
  );
}
