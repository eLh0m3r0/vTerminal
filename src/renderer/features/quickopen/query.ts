/** Quick-open query syntax: `path`, `path:line`, `path:line:column`, or `:line` alone. */
/** "src/app.ts:12:4" → path query + position; a lone ":12" is a position for the active file. */
export function parseQuickOpenQuery(raw: string): {
  query: string;
  line?: number;
  column?: number;
} {
  const trimmed = raw.trim();
  const match = /^(.*?):(\d+)(?::(\d+))?$/.exec(trimmed);
  if (!match) return { query: trimmed };
  const line = Number(match[2]);
  const column = match[3] !== undefined ? Number(match[3]) : undefined;
  return {
    query: (match[1] ?? '').trim(),
    ...(line > 0 ? { line } : {}),
    ...(column !== undefined && column > 0 ? { column } : {}),
  };
}
