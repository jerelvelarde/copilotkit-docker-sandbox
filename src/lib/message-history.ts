/**
 * Repairs an AG-UI message history before it reaches the model.
 *
 * If a run is interrupted after the model emits a tool call but before the tool result is
 * appended — the user submits a new message mid-run, closes the tab, or the tool throws —
 * the thread is left holding an assistant tool call with no matching result. Anthropic
 * (via the AI SDK) rejects that history with:
 *
 *   AI_MissingToolResultsError: Tool result is missing for tool call <id>
 *
 * and it rejects *every subsequent turn too*, so one interrupted run bricks the thread
 * permanently. Dropping the unresolved call costs one forgotten action and keeps the
 * conversation usable.
 */

/**
 * The subset of the AG-UI message shape this module needs. Deliberately structural and
 * generic, so the repaired array keeps the caller's own message type and can be handed
 * straight back to `convertMessagesToVercelAISDKMessages`.
 */
export interface HistoryMessage {
  role: string;
  content?: unknown;
  toolCallId?: string;
  toolCalls?: ReadonlyArray<{ id?: string }>;
}

export interface RepairResult<T> {
  messages: T[];
  /** Tool call ids that had no result and were removed. */
  droppedToolCallIds: string[];
  /** Tool result ids that referenced no call and were removed. */
  droppedOrphanResultIds: string[];
}

function hasText(content: unknown): boolean {
  if (typeof content === "string") return content.trim().length > 0;
  if (Array.isArray(content)) return content.length > 0;
  return false;
}

export function repairToolCallPairs<T extends HistoryMessage>(
  messages: readonly T[],
): RepairResult<T> {
  const resolvedIds = new Set<string>();
  const announcedIds = new Set<string>();

  for (const m of messages) {
    if (m.role === "tool" && typeof m.toolCallId === "string") resolvedIds.add(m.toolCallId);
    for (const tc of m.toolCalls ?? []) {
      if (typeof tc?.id === "string") announcedIds.add(tc.id);
    }
  }

  const droppedToolCallIds: string[] = [];
  const droppedOrphanResultIds: string[] = [];
  const out: T[] = [];

  for (const m of messages) {
    // A result with no matching call is equally invalid.
    if (m.role === "tool" && typeof m.toolCallId === "string" && !announcedIds.has(m.toolCallId)) {
      droppedOrphanResultIds.push(m.toolCallId);
      continue;
    }

    const calls = m.toolCalls;
    if (calls && calls.length > 0) {
      const kept = calls.filter((tc) => typeof tc?.id === "string" && resolvedIds.has(tc.id));

      if (kept.length !== calls.length) {
        for (const tc of calls) {
          if (typeof tc?.id === "string" && !resolvedIds.has(tc.id)) droppedToolCallIds.push(tc.id);
        }

        // Nothing left to say and nothing left to call — drop the message entirely rather
        // than send an empty assistant turn.
        if (kept.length === 0 && !hasText(m.content)) continue;

        if (kept.length > 0) {
          out.push({ ...m, toolCalls: kept });
        } else {
          // Keep the prose, shed the dangling call. `toolCalls` is optional on
          // HistoryMessage but may be required on T, hence the narrow cast.
          const rest = { ...m } as T & { toolCalls?: unknown };
          delete rest.toolCalls;
          out.push(rest);
        }
        continue;
      }
    }

    out.push(m);
  }

  return { messages: out, droppedToolCallIds, droppedOrphanResultIds };
}
