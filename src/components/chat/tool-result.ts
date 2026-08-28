/**
 * Normalize a CopilotKit tool result into a typed object.
 *
 * `render` receives whatever crossed the agent boundary, which for a handler that
 * returns an object is its JSON *string*, not the object — so a card that reaches
 * straight for a field gets `undefined` and throws on the first `.length`. Parse first,
 * and hand back `undefined` for anything that is not an object so callers keep their
 * loading branch instead of rendering half a card.
 */
export function asToolResult<T>(result: unknown): T | undefined {
  if (result == null) return undefined;

  if (typeof result === "string") {
    const trimmed = result.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      return undefined;
    }
  }

  return typeof result === "object" ? (result as T) : undefined;
}
