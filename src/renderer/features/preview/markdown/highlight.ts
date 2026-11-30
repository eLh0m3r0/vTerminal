/**
 * Syntax highlighting of fenced code blocks in previews, with the editor's language packs; the
 * `tok-*` classes are coloured with the theme's syntax tokens in preview.css. Runs after the sanitised HTML is in the DOM; blocks
 * are only read as text and rebuilt from text nodes and spans, so no markup is ever injected.
 */
import { LanguageDescription, type Language } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { classHighlighter, highlightTree } from '@lezer/highlight';

const loaded = new Map<string, Promise<Language | null>>();

function languageNamed(name: string): Promise<Language | null> {
  const description = LanguageDescription.matchLanguageName(languages, name, true);
  if (!description) return Promise.resolve(null);
  let pending = loaded.get(description.name);
  if (!pending) {
    pending = description
      .load()
      .then((support) => support.language)
      .catch(() => null);
    loaded.set(description.name, pending);
  }
  return pending;
}

function highlightBlock(code: HTMLElement, language: Language): void {
  const text = code.textContent;
  const tree = language.parser.parse(text);
  const fragment = document.createDocumentFragment();
  let position = 0;
  highlightTree(tree, classHighlighter, (from, to, classes) => {
    if (from > position) fragment.append(text.slice(position, from));
    const span = document.createElement('span');
    span.className = classes;
    span.textContent = text.slice(from, to);
    fragment.append(span);
    position = to;
  });
  if (position < text.length) fragment.append(text.slice(position));
  code.replaceChildren(fragment);
}

/** Highlights every `<pre><code class="language-x">` below `root`. */
export async function highlightCodeBlocks(
  root: HTMLElement,
  isCurrent: () => boolean,
): Promise<void> {
  const blocks = [...root.querySelectorAll<HTMLElement>('pre > code[class*="language-"]')];
  if (blocks.length === 0) return;
  for (const code of blocks) {
    const name = /language-([\w+#.-]+)/.exec(code.className)?.[1];
    if (!name) continue;
    const language = await languageNamed(name);
    if (!isCurrent()) return;
    if (language && code.textContent.length < 200_000) highlightBlock(code, language);
  }
}
