/**
 * Decide whether a command's output is a report or just text.
 *
 * Kept out of the component because it is the part with failure modes: everything the
 * console renders as a table flows through here, and a wrong answer either hides a real
 * report or turns a log line into a one-cell table.
 */

/** Any value `JSON.parse` can produce. */
export type Json = unknown;

/**
 * Pull a JSON object or array out of command output.
 *
 * Never a bare number or string: those are not reports, and rendering `42` as a table
 * would be worse than the terminal block.
 *
 * Real output is rarely pure JSON — a shell wrapper appends an exit-code line, a tool
 * logs a banner first — so this also accepts JSON with text around it by scanning for a
 * balanced object from the first brace. Strings are tracked so a brace *inside* a value
 * cannot end the scan early.
 */
export function parseJsonReport(text: string): Json | null {
  const trimmed = text.trim();

  if (/^[[{]/.test(trimmed)) {
    try {
      return JSON.parse(trimmed) as Json;
    } catch {
      // Fall through: probably JSON plus a trailing line.
    }
  }

  const start = trimmed.search(/[[{]/);
  if (start === -1) return null;

  const open = trimmed[start];
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < trimmed.length; i += 1) {
    const ch = trimmed[i];

    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }

    if (ch === '"') inString = true;
    else if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(trimmed.slice(start, i + 1)) as Json;
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}
