"use client";

import { Badge, Button, CodeBlock, Panel } from "@/components/ui";

export interface ExecEntry {
  id: string;
  sandbox: string;
  command: string;
  stdout?: string;
  stderr?: string;
  error?: string;
  at: string;
}

/** Running history of every command the copilot ran, newest first. */
export function TerminalPane({
  entries,
  onClear,
}: {
  entries: ExecEntry[];
  onClear: () => void;
}) {
  return (
    <Panel
      title="Command output"
      actions={
        entries.length > 0 ? (
          <Button variant="ghost" onClick={onClear}>
            Clear
          </Button>
        ) : null
      }
    >
      <div className="space-y-3 p-4">
        {entries.length === 0 ? (
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            Nothing run yet. Ask the copilot to execute something in a sandbox.
          </p>
        ) : (
          entries.map((entry) => (
            <div key={entry.id}>
              <div className="mb-1.5 flex flex-wrap items-center gap-2">
                <Badge tone={entry.error ? "red" : "blue"}>{entry.sandbox}</Badge>
                <code className="font-mono text-xs break-all text-neutral-700 dark:text-neutral-300">
                  $ {entry.command}
                </code>
                <span className="ml-auto text-xs text-neutral-400">{entry.at}</span>
              </div>

              {entry.error ? (
                <p className="rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
                  {entry.error}
                </p>
              ) : (
                <CodeBlock>
                  {[entry.stdout, entry.stderr].filter(Boolean).join("\n").trim() ||
                    "(no output)"}
                </CodeBlock>
              )}
            </div>
          ))
        )}
      </div>
    </Panel>
  );
}
