/**
 * Rendered markdown of a document, updated live from the buffer (also while it is edited in
 * another pane). Links never navigate the app: external ones open in the browser on click,
 * anchors scroll, relative ones open the file in the workspace.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { fileKind, parentDirectory } from '@shared/documents/files';
import type { Workspace } from '@shared/state/schema';
import { bridge, call } from '../../ipc';
import { t as translate, useT } from '../../i18n';
import { openFile } from '../../workbench/open';
import { basename } from '../../workbench/paths';
import { reportError } from '../../workbench/report';
import type { TextDocument } from '../editor/model';
import { fileUrl } from './fileUrl';
import { highlightCodeBlocks } from './markdown/highlight';
import { renderMarkdown } from './markdown/render';
import { sanitizeMarkdownHtml } from './markdown/sanitize';
import { classifyLink } from './markdown/urls';
import './preview.css';
import { userMessage } from '../../workbench/errors';

const RENDER_DELAY_MS = 120;

export interface MarkdownViewProps {
  readonly workspace: Workspace;
  readonly path: string;
  readonly document: TextDocument;
  /** Editor's first visible line in side-by-side mode (scroll sync). */
  readonly syncLine?: number;
  /** The first source line in view, reported while the reader scrolls. */
  readonly onTopLine?: (line: number) => void;
}

function replaceBlockedImages(root: HTMLElement): void {
  for (const image of root.querySelectorAll<HTMLImageElement>('img[data-blocked-src]')) {
    const note = document.createElement('span');
    note.className = 'markdown__blocked-image';
    note.textContent = translate('preview.markdown.remoteImage', {
      url: image.dataset.blockedSrc ?? '',
    });
    image.replaceWith(note);
  }
  for (const link of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = link.getAttribute('href') ?? '';
    if (/^(https?|mailto):/i.test(href))
      link.title = translate('preview.markdown.linkHint', { url: href });
  }
}

export function MarkdownView({
  workspace,
  path,
  document: doc,
  syncLine,
  onTopLine,
}: MarkdownViewProps): React.JSX.Element {
  const t = useT();
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const emptyRef = useRef<HTMLParagraphElement>(null);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return undefined;
    let generation = 0;
    let timer: number | null = null;
    const baseDir = parentDirectory(path);
    const render = (): void => {
      timer = null;
      const current = ++generation;
      const source = doc.text.toString();
      const fragment = sanitizeMarkdownHtml(renderMarkdown(source), {
        baseDir,
        imageUrl: (imagePath) => fileUrl(workspace.id, imagePath),
      });
      content.replaceChildren(fragment);
      replaceBlockedImages(content);
      if (emptyRef.current) emptyRef.current.hidden = source.trim() !== '';
      void highlightCodeBlocks(content, () => current === generation);
    };
    render();
    const unsubscribe = doc.onChange(() => {
      timer ??= window.setTimeout(render, RENDER_DELAY_MS);
    });
    return () => {
      unsubscribe();
      generation++;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [doc, path, workspace.id]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || syncLine === undefined) return;
    let target: HTMLElement | null = null;
    for (const element of container.querySelectorAll<HTMLElement>('[data-source-line]')) {
      if (Number(element.dataset.sourceLine) <= syncLine) target = element;
      else break;
    }
    container.scrollTop = target ? target.offsetTop - container.offsetTop : 0;
  }, [syncLine]);

  const onScroll = (): void => {
    const container = containerRef.current;
    if (!container || !onTopLine) return;
    const top = container.scrollTop + container.offsetTop;
    let line = 1;
    for (const element of container.querySelectorAll<HTMLElement>('[data-source-line]')) {
      if (element.offsetTop > top) break;
      line = Number(element.dataset.sourceLine) || line;
    }
    onTopLine(line);
  };

  const onClick = (event: React.MouseEvent): void => {
    const anchor = (event.target as Element).closest('a');
    if (!anchor) return;
    event.preventDefault();
    const target = classifyLink(anchor.getAttribute('href') ?? '', parentDirectory(path));
    switch (target.kind) {
      case 'external':
        call(bridge.system.openExternal(target.url)).catch((error: unknown) => {
          reportError(
            'notices.openFailed',
            { target: target.url, message: userMessage(error) },
            error,
          );
        });
        break;
      case 'anchor':
        containerRef.current
          ?.querySelector(`[id="${CSS.escape(target.id)}"]`)
          ?.scrollIntoView({ block: 'start' });
        break;
      case 'file':
        // Another Markdown file opens rendered too.
        if (fileKind(target.path) === 'markdown') openFile({ path: target.path, view: 'preview' });
        else openFile({ path: target.path });
        break;
      case 'ignore':
        break;
    }
  };

  return (
    <div
      ref={containerRef}
      onScroll={onScroll}
      className="markdown-scroll"
      tabIndex={0}
      role="document"
      aria-label={t('preview.markdown.label', { name: basename(path) })}
      onClick={onClick}
    >
      <p ref={emptyRef} className="markdown__empty" hidden>
        {t('preview.markdown.empty')}
      </p>
      <div ref={contentRef} className="markdown" data-markdown={path} />
    </div>
  );
}
