import { describe, expect, it } from 'vitest';
import { renderMarkdown, slugify } from '../../../src/renderer/features/preview/markdown/render';
import {
  classifyImageSource,
  classifyLink,
} from '../../../src/renderer/features/preview/markdown/urls';

describe('renderMarkdown', () => {
  it('renders GFM tables, strikethrough and autolinks', () => {
    const html = renderMarkdown(
      '| a | b |\n|---|---|\n| 1 | 2 |\n\n~~old~~ see https://example.com',
    );
    expect(html).toContain('<table');
    expect(html).toContain('<td>1</td>');
    expect(html).toContain('<s>old</s>');
    expect(html).toContain('<a href="https://example.com">https://example.com</a>');
  });

  it('turns task lists into disabled checkboxes', () => {
    const html = renderMarkdown('- [ ] todo\n- [x] done\n- normal');
    expect(html).toContain(
      '<li class="task-list-item" data-source-line="1"><input type="checkbox" disabled> todo</li>',
    );
    expect(html).toContain('<input type="checkbox" disabled checked> done');
    expect(html).toContain('<li data-source-line="3">normal</li>');
  });

  it('gives headings prefixed, unique ids and blocks their source lines', () => {
    const html = renderMarkdown('# Hello World\n\ntext\n\n## Hello World\n\n## Čeština & co');
    expect(html).toContain('<h1 id="md-hello-world" data-source-line="1">');
    expect(html).toContain('<h2 id="md-hello-world-1" data-source-line="5">');
    expect(html).toContain('id="md-čeština--co"');
    expect(html).toContain('<p data-source-line="3">text</p>');
    expect(slugify('  A b-C ')).toBe('a-b-c');
  });

  it('keeps fenced code language classes for highlighting', () => {
    expect(renderMarkdown('```ts\nconst a = 1;\n```')).toContain('<code class="language-ts">');
  });

  it('passes raw HTML on to the sanitiser (it is never trusted here)', () => {
    expect(renderMarkdown('<script>alert(1)</script>')).toContain('<script>');
  });
});

describe('preview URL policy', () => {
  it('serves relative and absolute local images, blocks remote ones', () => {
    expect(classifyImageSource('img/a.png', '/docs')).toEqual({
      kind: 'local',
      path: '/docs/img/a.png',
    });
    expect(classifyImageSource('../a%20b.png?raw=1#x', '/docs/sub')).toEqual({
      kind: 'local',
      path: '/docs/a b.png',
    });
    expect(classifyImageSource('/abs/x.svg', '/docs')).toEqual({
      kind: 'local',
      path: '/abs/x.svg',
    });
    expect(classifyImageSource('file:///tmp/x.png', '/docs')).toEqual({
      kind: 'local',
      path: '/tmp/x.png',
    });
    expect(classifyImageSource('data:image/png;base64,AAAA', '/docs')).toEqual({ kind: 'data' });
    for (const remote of [
      'https://example.com/x.png',
      'http://example.com/x.png',
      '//cdn.example.com/x.png',
      'javascript:alert(1)',
      'data:text/html,<script>',
      'ftp://example.com/x.png',
      '',
    ]) {
      expect(classifyImageSource(remote, '/docs'), remote).toEqual({ kind: 'blocked' });
    }
  });

  it('opens web links externally, resolves files and anchors, ignores the rest', () => {
    expect(classifyLink('https://example.com/a', '/d')).toEqual({
      kind: 'external',
      url: 'https://example.com/a',
    });
    expect(classifyLink('mailto:me@example.com', '/d')).toEqual({
      kind: 'external',
      url: 'mailto:me@example.com',
    });
    expect(classifyLink('#Hello World', '/d')).toEqual({ kind: 'anchor', id: 'md-hello-world' });
    expect(classifyLink('other.md#part', '/d')).toEqual({ kind: 'file', path: '/d/other.md' });
    expect(classifyLink('javascript:alert(1)', '/d')).toEqual({ kind: 'ignore' });
    expect(classifyLink('vscode://x', '/d')).toEqual({ kind: 'ignore' });
    expect(classifyLink('//evil.example', '/d')).toEqual({ kind: 'ignore' });
    expect(classifyLink('#', '/d')).toEqual({ kind: 'ignore' });
  });
});
