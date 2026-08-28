"use client";

import { Badge, Button, CodeBlock, Panel } from "@/components/ui";

export interface ExecEntry {
  id: string;
  sandbox: string;
  command: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  error?: string;
  at: string;
}

/**
 * Every command the copilot ran, newest first.
 *
 * Kept separate from the chat on purpose: the chat is a conversation and can be cleared
 * or scrolled away, whereas this is the record of what actually touched the client's
 * files.
 */
export function TerminalPane({ entries, onClear }: { entries: ExecEntry[]; onClear: () => void }) {
  return (
    <Panel
      title="Activity"
      subtitle="Commands executed inside client environments"
      className="flex min-h-0 flex-1 flex-col"
      actions={
        entries.length > 0 ? (
          <Button variant="ghost" onClick={onClear}>
            Clear
          </Button>
        ) : null
      }
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        {entries.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-ink-subtle">
            Nothing has run yet.
          </p>
        ) : (
          <ul className="divide-y divide-border-hair">
            {entries.map((entry) => (
              <li key={entry.id} className="px-4 py-3">
                <div className="mb-1.5 flex flex-wrap items-center gap-2">
                  <Badge tone={entry.error ? "negative" : "accent"}>{entry.sandbox}</Badge>
                  <code className="min-w-0 flex-1 truncate font-mono text-xs text-ink-muted">
                    $ {entry.command}
                  </code>
                  {entry.exitCode !== undefined && entry.exitCode !== 0 && (
                    <Badge tone="caution">exit {entry.exitCode}</Badge>
                  )}
                  <span className="tnum shrink-0 text-[11px] text-ink-subtle">{entry.at}</span>
                </div>

                {entry.error ? (
                  <p className="rounded-md border border-negative/30 bg-negative-soft p-2 text-xs text-negative">
                    {entry.error}
                  </p>
                ) : (
                  <CodeBlock className="max-h-40">
                    {[entry.stdout, entry.stderr].filter(Boolean).join("\n").trim() || "(no output)"}
                  </CodeBlock>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}
