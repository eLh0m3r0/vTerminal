/**
 * Sanitises rendered markdown (DOMPurify) for the preview: no scripts, event handlers, frames,
 * forms, embedded media, inline SVG/MathML or style attributes; `javascript:` and other unsafe
 * URLs are dropped by DOMPurify. Images are rewritten to the vterm-file protocol (local files),
 * kept (data: images) or blocked (remote) — a blocked image keeps its URL in
 * `data-blocked-src` so the view can say what was not loaded.
 *
 * Raw HTML must not be able to borrow the app's own look or identity: `class` is kept only for
 * what markdown-it itself emits (task-list items, `language-*` on code), every `id` is put into
 * the preview's `md-` namespace (in-document `#links` resolve there), and `name`, `role` and the
 * ARIA attributes that point at other elements by id are dropped. So a README cannot draw a
 * fake sheet or toast with app classes, clobber globals by id, or relabel app controls for
 * VoiceOver.
 */
import DOMPurify from 'dompurify';
import { HEADING_ID_PREFIX } from './render';
import { classifyImageSource } from './urls';

const FORBID_TAGS = [
  'script',
  'style',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'form',
  'button',
  'select',
  'textarea',
  'option',
  'video',
  'audio',
  'source',
  'track',
  'picture',
  'link',
  'meta',
  'base',
  'svg',
  'math',
  'template',
  'dialog',
  'portal',
];

/** Classes markdown-it emits, per element; everything else is removed. */
const ALLOWED_CLASSES: Readonly<Record<string, RegExp>> = {
  LI: /^task-list-item$/,
  CODE: /^language-[\w+#.-]+$/,
};

const FORBID_ATTR = [
  'style',
  'srcset',
  'formaction',
  'action',
  'ping',
  'background',
  'name',
  'role',
  'aria-labelledby',
  'aria-describedby',
  'aria-controls',
  'aria-owns',
  'aria-activedescendant',
  'aria-details',
  'aria-errormessage',
  'aria-flowto',
];

function scopeIdentity(node: Element): void {
  const classes = node.getAttribute('class');
  if (classes !== null) {
    const allowed = ALLOWED_CLASSES[node.tagName];
    const kept = allowed ? classes.split(/\s+/).filter((name) => allowed.test(name)) : [];
    if (kept.length > 0) node.setAttribute('class', kept.join(' '));
    else node.removeAttribute('class');
  }
  const id = node.getAttribute('id');
  if (id !== null && !id.startsWith(HEADING_ID_PREFIX))
    node.setAttribute('id', `${HEADING_ID_PREFIX}${id}`);
}

export interface SanitizeOptions {
  /** Directory of the markdown file (relative image paths). */
  readonly baseDir: string;
  /** URL for a local image path (vterm-file://…). */
  readonly imageUrl: (path: string) => string;
}

export function sanitizeMarkdownHtml(html: string, options: SanitizeOptions): DocumentFragment {
  const purify = DOMPurify(window);
  purify.addHook('afterSanitizeAttributes', (node) => {
    scopeIdentity(node);
    if (node.tagName === 'INPUT') {
      // Only the disabled task-list checkboxes survive.
      if (node.getAttribute('type') !== 'checkbox') node.remove();
      else node.setAttribute('disabled', '');
      return;
    }
    if (node.tagName === 'A') {
      node.removeAttribute('target');
      node.setAttribute('rel', 'noreferrer');
    }
    if (node.tagName !== 'IMG') return;
    node.removeAttribute('srcset');
    const src = node.getAttribute('src') ?? '';
    const decision = classifyImageSource(src, options.baseDir);
    if (decision.kind === 'local') node.setAttribute('src', options.imageUrl(decision.path));
    else if (decision.kind === 'blocked') {
      node.removeAttribute('src');
      node.setAttribute('data-blocked-src', src);
    }
    node.setAttribute('loading', 'lazy');
  });
  return purify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS,
    FORBID_ATTR,
    ADD_ATTR: ['data-source-line'],
    ALLOW_DATA_ATTR: false,
    USE_PROFILES: { html: true },
  });
}
