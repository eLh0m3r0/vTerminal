/**
 * Markdown → HTML (before sanitising): GFM tables and strikethrough (markdown-it defaults),
 * autolinks, task-list checkboxes, heading anchors (prefixed ids, so no DOM clobbering) and
 * `data-source-line` on block elements for editor → preview scroll sync. Raw HTML is passed
 * through here and neutralised by ./sanitize.ts.
 */
import MarkdownIt, { type StateCore, type Token } from 'markdown-it';

/** Prefix of heading ids; in-document links (#slug) resolve to `md-<slug>`. */
export const HEADING_ID_PREFIX = 'md-';

export function slugify(text: string): string {
  return (
    text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      // Like GitHub: every space becomes a hyphen, so links written for GitHub work here.
      .replace(/\s/g, '-')
  );
}

function sourceLines(state: StateCore): void {
  for (const token of state.tokens) {
    if (token.map && token.nesting === 1)
      token.attrSet('data-source-line', String(token.map[0] + 1));
  }
}

function headingIds(state: StateCore): void {
  const used = new Map<string, number>();
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as Token;
    if (token.type !== 'heading_open') continue;
    const inline = tokens[i + 1];
    const base = slugify(inline?.children?.map((child) => child.content).join('') ?? '');
    if (base === '') continue;
    const seen = used.get(base) ?? 0;
    used.set(base, seen + 1);
    token.attrSet('id', `${HEADING_ID_PREFIX}${seen === 0 ? base : `${base}-${seen}`}`);
  }
}

const TASK = /^\[([ xX])\]\s+/;

function taskLists(state: StateCore): void {
  const tokens = state.tokens;
  for (let i = 2; i < tokens.length; i++) {
    const inline = tokens[i] as Token;
    if (inline.type !== 'inline' || tokens[i - 1]?.type !== 'paragraph_open') continue;
    if (tokens[i - 2]?.type !== 'list_item_open') continue;
    const first = inline.children?.[0];
    const match = first?.type === 'text' ? TASK.exec(first.content) : null;
    if (!first || !match) continue;
    first.content = first.content.slice(match[0].length);
    const checkbox = new state.Token('html_inline', '', 0);
    checkbox.content = `<input type="checkbox" disabled${match[1] === ' ' ? '' : ' checked'}> `;
    inline.children?.unshift(checkbox);
    (tokens[i - 2] as Token).attrJoin('class', 'task-list-item');
  }
}

function createMarkdown() {
  const md = new MarkdownIt({ html: true, linkify: true, typographer: false });
  md.core.ruler.push('vterm_task_lists', (state) => {
    taskLists(state);
  });
  md.core.ruler.push('vterm_heading_ids', (state) => {
    headingIds(state);
  });
  md.core.ruler.push('vterm_source_lines', (state) => {
    sourceLines(state);
  });
  return md;
}

let instance: ReturnType<typeof createMarkdown> | null = null;

function markdown(): ReturnType<typeof createMarkdown> {
  instance ??= createMarkdown();
  return instance;
}

export function renderMarkdown(source: string): string {
  return markdown().render(source);
}
